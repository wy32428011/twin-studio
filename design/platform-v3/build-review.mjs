import { readFile, writeFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, 'dist');
let html = await readFile(join(dist, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g)];
const styles = [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"[^>]*>/g)];
const files = await readdir(join(dist, 'assets'));
if (scripts.length !== 1 || files.filter(file => file.endsWith('.js')).length !== 1) throw new Error('离线稿需要单一脚本包；不能交付仍引用外部脚本的 HTML。');
for (const match of scripts) {
  if (!match[1].startsWith('./assets/')) throw new Error('脚本不是本地构建资源。');
  const content = await readFile(resolve(dist, match[1]), 'utf8');
  html = html.replace(match[0], () => `<script type="module">${content.replace(/<\/script/gi, '<\\/script')}</script>`);
}
for (const match of styles) {
  if (!match[1].startsWith('./assets/')) throw new Error('样式不是本地构建资源。');
  const content = await readFile(resolve(dist, match[1]), 'utf8');
  html = html.replace(match[0], () => `<style>${content.replace(/<\/style/gi, '<\\/style')}</style>`);
}
html = html.replace(/<link\b[^>]*rel="modulepreload"[^>]*>/g, '');
html = html.replace('<title>Twin Studio · 中台管理全流程 UI 原型</title>', '<title>Twin Studio · 中台管理 UI 审阅版</title>');
const output = join(root, 'review.html');
await writeFile(output, html);
console.log(JSON.stringify({ file: output, bytes: Buffer.byteLength(html), scripts: scripts.length, styles: styles.length, offline: true }));
