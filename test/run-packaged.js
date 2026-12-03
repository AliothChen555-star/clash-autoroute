'use strict';
// 单文件版独立验收，使用临时数据、私有端口和不含 node.exe 的 PATH。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');

const root = path.resolve(__dirname, '..');
const build = path.join(root, 'build');
async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

async function run() {
  fs.mkdirSync(build, { recursive: true });
  const dir = fs.mkdtempSync(path.join(build, 'exe-test-'));
  const children = [];
  const data = path.join(dir, 'data');
  const exe = path.join(dir, 'Clash AutoRoute 验收.exe');
  try {
    fs.copyFileSync(path.join(root, 'Clash-AutoRoute.exe'), exe);
    fs.mkdirSync(data);
    const ports = new Set();
    while (ports.size < 3) ports.add(await freePort());
    const [panelPort, hookPort, controllerPort] = ports;
    const url = `http://127.0.0.1:${panelPort}`;
    const cfg = {
      panelPort, hookPort, controller: `http://127.0.0.1:${controllerPort}`,
      vergeHome: dir, targetGroup: 'Demo', directDns: ['system'], tray: false,
    };
    fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify(cfg));
    const profile = { 'proxy-groups': [{ name: 'Demo', type: 'select', proxies: ['Sample'] }], rules: ['MATCH,Demo'] };
    fs.writeFileSync(path.join(dir, 'clash-verge.yaml'), JSON.stringify(profile));
    const env = { ...process.env, APPDATA: dir, PATH: path.join(process.env.SystemRoot, 'System32') };
    function launch() {
      const child = spawn(exe, ['--background'], { cwd: build, env, stdio: 'ignore', windowsHide: true });
      children.push(child);
      return once(child, 'exit').then(([code]) => code);
    }
    const first = launch();
    const second = launch();
    let status;
    const deadline = Date.now() + 20000;
    while (!status && Date.now() < deadline) {
      try { status = await (await fetch(url + '/api/status')).json(); } catch { await wait(100); }
    }
    assert.equal(status?.targetGroup, 'Demo', '独立 EXE 应读取自身旁边的 data');
    assert.equal(await Promise.race([first, second, wait(4000, -1, { ref: false })]), 0, '同时启动应复用同一实例');
    const third = launch();
    assert.equal(await Promise.race([third, wait(4000, -1, { ref: false })]), 0);
    for (const [route, file] of [['/', 'index.html'], ['/panel.js', 'panel.js'], ['/panel.css', 'panel.css'], ['/favicon.ico', 'autoroute.ico']]) {
      const response = await fetch(url + route);
      assert.equal(response.status, 200);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), fs.readFileSync(path.join(root, 'web', file)));
    }
    assert.match(await (await fetch(url + '/licenses.txt')).text(), /Node\.js/);
    const script = await (await fetch(url + '/api/verge-script')).json();
    const routed = vm.runInNewContext(script.block + '\nmain(profile)', { profile });
    assert(routed.rules.includes('MATCH,AutoRoute-Fallback'));
    assert(routed.listeners.some((listener) => listener.proxy === 'DIRECT'));
    assert.deepEqual([...routed.dns['direct-nameserver']], cfg.directDns);
    assert.equal(routed.dns['direct-nameserver-follow-policy'], false);
    await fetch(url + '/api/quit', { method: 'POST' });
    assert.deepEqual(await Promise.race([Promise.all([first, second]), wait(5000, null, { ref: false })]), [0, 0]);
    assert(fs.existsSync(path.join(data, 'state.json')));
    console.log('EXE 验收通过：独立启动、重复启动、内嵌资源、扩展脚本、退出与数据保存。');
  } finally {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'close');
        child.kill();
        await exited;
      }
    }
    if (path.dirname(fs.realpathSync(dir)) === fs.realpathSync(build)) fs.rmSync(dir, { recursive: true, force: true });
  }
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
