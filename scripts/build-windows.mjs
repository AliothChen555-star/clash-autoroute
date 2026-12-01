import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('请在 Windows x64 上构建单文件版。');
const root = fileURLToPath(new URL('../', import.meta.url));
const staging = path.join(root, 'build', 'windows-x64');
fs.mkdirSync(staging, { recursive: true });

// 用同一个官方 Node 发行版生成和承载 SEA。构建机本身仍可使用项目支持的 Node 20+。
const runtimeVersion = 'v26.14.0';
const toolchain = path.join(root, 'build', 'toolchain');
fs.mkdirSync(toolchain, { recursive: true });
function fetchVerified(name, url, sha256) {
  const file = path.join(toolchain, name);
  const matches = (target) => fs.existsSync(target)
    && createHash('sha256').update(fs.readFileSync(target)).digest('hex') === sha256;
  if (matches(file)) return file;
  const temporary = file + '.' + process.pid + '.part';
  try {
    console.log(`正在获取 Node.js ${runtimeVersion} 的 ${name}`);
    execFileSync('curl.exe', ['--fail', '--silent', '--show-error', '--location', '--retry', '2', '--max-time', '300', '--output', temporary, url], { stdio: 'inherit' });
    if (!matches(temporary)) throw new Error(`${name} 的 SHA-256 校验失败`);
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return file;
}
const runtime = fetchVerified('node.exe', `https://nodejs.org/dist/${runtimeVersion}/win-x64/node.exe`,
  '14c768f33959dd5678c37be4d8c31784f6821dedd3b7fe49831858d6d1345623');
const nodeLicense = fetchVerified('LICENSE', `https://raw.githubusercontent.com/nodejs/node/${runtimeVersion}/LICENSE`,
  '8e603aa87c70d36e497004f0dec63111511cb61b7d65ace12e10ea791599286c');
const app = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const bundle = path.join(staging, 'desktop.cjs');
await build({
  absWorkingDir: root, entryPoints: ['src/desktop.js'], outfile: bundle,
  platform: 'node', format: 'cjs', target: 'node26', bundle: true,
  // Verge 扩展脚本通过 Function#toString 写出，保留函数及其引用的名称。
  minify: false,
});

const assets = Object.fromEntries(['index.html', 'panel.css', 'panel.js', 'autoroute.ico']
  .map((file) => [file, path.join(root, 'web', file)]));
const notices = [['Clash AutoRoute', fs.readFileSync(path.join(root, 'LICENSE'), 'utf8')]];
for (const name of ['tldts', 'tldts-core', 'yaml']) {
  notices.push([name, fs.readFileSync(path.join(root, 'node_modules', name, 'LICENSE'), 'utf8')]);
}
notices.push(['Node.js', fs.readFileSync(nodeLicense, 'utf8')]);
assets['licenses.txt'] = path.join(staging, 'licenses.txt');
fs.writeFileSync(assets['licenses.txt'], notices.map(([name, license]) => name + '\n\n' + license).join('\n\n'));

const native = path.join(staging, 'runtime.exe');
const config = path.join(staging, 'sea.json');
fs.writeFileSync(config, JSON.stringify({
  main: bundle, output: native, assets, execArgvExtension: 'none', disableExperimentalSEAWarning: true,
}));
execFileSync(runtime, ['--build-sea', config], { stdio: 'inherit' });

const exe = NtExecutable.from(fs.readFileSync(native), { ignoreCert: true });
exe.newHeader.optionalHeader.subsystem = 2; // IMAGE_SUBSYSTEM_WINDOWS_GUI
const resources = NtExecutableResource.from(exe);
const icons = Data.IconFile.from(fs.readFileSync(assets['autoroute.ico'])).icons.map((icon) => icon.data);
for (const { id, lang } of Resource.IconGroupEntry.fromEntries(resources.entries)) {
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, icons);
}
const filename = 'Clash-AutoRoute.exe';
for (const info of Resource.VersionInfo.fromEntries(resources.entries)) {
  for (const locale of info.getAllLanguagesForStringValues()) {
    info.setFileVersion(app.version, locale.lang);
    info.setProductVersion(app.version, locale.lang);
    info.setStringValues(locale, {
      CompanyName: 'AliothChen555-star', ProductName: 'Clash AutoRoute', FileDescription: 'Clash AutoRoute',
      InternalName: 'Clash AutoRoute', OriginalFilename: filename, LegalCopyright: 'Clash AutoRoute contributors',
    });
  }
  info.outputToResourceEntries(resources.entries);
}
resources.outputResource(exe);
const ready = path.join(staging, filename);
fs.writeFileSync(ready, Buffer.from(exe.generate()));
fs.renameSync(ready, path.join(root, filename));
console.log(`已生成 ${path.join(root, filename)}`);
