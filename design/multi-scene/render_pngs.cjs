const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const root = __dirname;
const args = process.argv.slice(2);
const skipExisting = args.includes('--skip-existing');
const requested = new Set(args.filter(s => !s.startsWith('--')));
const browsers = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];
const browserPath = browsers.find(fs.existsSync);
if (!browserPath) throw new Error('没有可用的本机浏览器，无法导出 PNG');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-design-render-'));
const child = spawn(browserPath, [
  '--headless=new', '--disable-gpu', '--disable-background-networking',
  '--disable-component-update', '--disable-sync', '--disable-extensions',
  '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
  '--force-device-scale-factor=1', '--remote-debugging-port=0',
  '--remote-allow-origins=*', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore', windowsHide: true });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const withTimeout = (promise, ms, label) => Promise.race([
  promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} 超时`)), ms).unref()),
]);

async function main() {
  const portFile = path.join(profile, 'DevToolsActivePort');
  let port;
  for (let i = 0; i < 200; i++) {
    if (fs.existsSync(portFile)) {
      port = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0];
      if (port) break;
    }
    // Windows 浏览器启动器可能先退出，由其子进程继续创建端口文件。
    await sleep(100);
  }
  if (!port) throw new Error('浏览器未在专用配置中启动调试端口');
  const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
  if (!response.ok) throw new Error(`无法创建渲染页：HTTP ${response.status}`);
  const target = await response.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await withTimeout(new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  }), 15000, '连接浏览器');
  let nextId = 1;
  const pending = new Map();
  const waiters = new Map();
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result || {});
    } else if (message.method && waiters.has(message.method)) {
      const callbacks = waiters.get(message.method);
      waiters.delete(message.method);
      for (const resolve of callbacks) resolve(message.params || {});
    }
  });
  function call(method, params = {}) {
    const id = nextId++;
    return withTimeout(new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    }), 30000, method);
  }
  function eventOnce(method) {
    return withTimeout(new Promise(resolve => {
      if (!waiters.has(method)) waiters.set(method, []);
      waiters.get(method).push(resolve);
    }), 30000, method);
  }
  await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  let count = 0;
  for (const theme of ['light', 'dark']) {
    const dir = path.join(root, theme);
    const files = fs.readdirSync(dir).filter(name => name.endsWith('.svg')).sort();
    for (const file of files) {
      const slug = file.slice(0, -4);
      if (requested.size && !requested.has(slug)) continue;
      const dest = path.join(dir, `${slug}.png`);
      if (skipExisting && fs.existsSync(dest) && fs.statSync(dest).size > 10000) continue;
      const loaded = eventOnce('Page.loadEventFired');
      await call('Page.navigate', { url: pathToFileURL(path.join(dir, file)).href });
      await loaded;
      await call('Runtime.evaluate', { expression: 'document.fonts ? document.fonts.ready.then(() => true) : true', awaitPromise: true });
      const result = await call('Page.captureScreenshot', { format: 'png', fromSurface: true });
      fs.writeFileSync(dest, Buffer.from(result.data, 'base64'));
      count++;
      if (count % 8 === 0) console.log(`已导出 ${count} 张`);
    }
  }
  console.log(JSON.stringify({ png_exported: count, viewport: '1920x1080' }));
  try { await call('Browser.close'); } catch (_) {}
  ws.close();
}
main().catch(error => { console.error(error.stack || String(error)); process.exitCode = 1; }).finally(async () => {
  if (child.exitCode === null) child.kill();
  for (let i = 0; i < 20; i++) {
    try { fs.rmSync(profile, { recursive: true, force: true }); break; }
    catch (_) { await sleep(150); }
  }
});
