'use strict';
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { DATA_DIR, load } = require('./config');
const { startApp } = require('./index');

const background = process.argv.includes('--background');

async function panelRunning(url) {
  try {
    const res = await fetch(url + 'api/status', { redirect: 'error', signal: AbortSignal.timeout(1500) });
    if (!res.ok) return false;
    const status = await res.json();
    return typeof status.scriptActive === 'boolean' && Number.isFinite(status.stats?.startedAt)
      && Number.isInteger(status.counts?.total);
  } catch {
    return false;
  }
}

async function ensurePanel(url, port) {
  if (await panelRunning(url)) return;
  // 同时双击时，只有持有管道的进程可以读写运行数据和启动托盘。
  const guard = net.createServer((socket) => socket.end());
  try {
    await new Promise((resolve, reject) => {
      guard.once('error', reject);
      guard.listen('\\\\.\\pipe\\clash-autoroute-start-' + port, resolve);
    });
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    const deadline = Date.now() + 30000;
    do {
      await wait(250);
      if (await panelRunning(url)) return;
    } while (Date.now() < deadline);
    throw new Error('另一个实例正在启动，但面板未能按时响应。');
  }
  try {
    if (!await panelRunning(url)) await startApp();
  } finally {
    guard.close();
  }
}

async function main() {
  const panelPort = Number(load({ initialize: false }).panelPort);
  if (!Number.isInteger(panelPort) || panelPort < 1 || panelPort > 65535) throw new Error('面板端口无效，请检查 data/config.json。');
  const url = `http://127.0.0.1:${panelPort}/`;
  await ensurePanel(url, panelPort);
  if (background) return;
  const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
    detached: true, windowsHide: true, stdio: 'ignore',
  });
  child.on('error', (error) => reportError(`无法打开浏览器。面板地址为 ${url}\n${error.message}`));
  child.unref();
}

function reportError(message) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(path.join(DATA_DIR, 'autoroute.log'), `${new Date().toISOString()} [启动] ${message}\n`);
  } catch { /* 目录只读时仍显示启动错误。 */ }
  if (!background) {
    spawnSync('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
      'Add-Type -AssemblyName System.Windows.Forms; [void][Windows.Forms.MessageBox]::Show($env:AUTOROUTE_LAUNCH_ERROR, "Clash AutoRoute")'], {
      windowsHide: true, stdio: 'ignore', env: { ...process.env, AUTOROUTE_LAUNCH_ERROR: message },
    });
  }
}

main().catch((error) => {
  reportError(error.message);
  process.exit(1);
});
