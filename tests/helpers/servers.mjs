import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HELPERS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(HELPERS_DIR, '../..');

/** @type {Record<string, string>} */
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.hdr': 'application/octet-stream',
  '.exr': 'application/octet-stream',
  '.zip': 'application/zip'
};

/**
 * Allocate an ephemeral free TCP port on 127.0.0.1.
 * @returns {Promise<number>}
 */
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to allocate ephemeral port.'));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

/**
 * Terminate a child process tree cleanly on Windows or POSIX.
 * @param {import('node:child_process').ChildProcess} child
 */
async function stopChildProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  try {
    if (process.platform === 'win32' && pid) {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // Ignore already exited
    }
  }
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 3000))
  ]);
}

/**
 * Start the Liquid Glass Dashboard Preview Vite server on an ephemeral 127.0.0.1 port.
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<import('../types.d.ts').ServerHandle>}
 */
export async function startPreviewServer(options = {}) {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const viteBin = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const viteConfig = path.join(ROOT_DIR, 'design', 'liquid-glass', 'components.vite.config.ts');

  if (!fs.existsSync(viteBin)) {
    throw new Error(`Vite CLI not found at ${viteBin}`);
  }
  if (!fs.existsSync(viteConfig)) {
    throw new Error(`Dashboard preview Vite config not found at ${viteConfig}`);
  }

  const port = await getFreePort();
  const child = spawn(
    process.execPath,
    [viteBin, '--config', viteConfig, '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );

  /** @type {string[]} */
  const output = [];
  child.stdout?.on('data', (chunk) => output.push(String(chunk)));
  child.stderr?.on('data', (chunk) => output.push(String(chunk)));

  const baseUrl = `http://127.0.0.1:${port}`;
  const probeUrl = `${baseUrl}/design/liquid-glass/components.html`;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Vite preview server exited early (code=${child.exitCode}):\n${output.join('')}`
      );
    }
    try {
      const res = await fetch(probeUrl, { redirect: 'manual' });
      if (res.status === 200) {
        return {
          url: baseUrl,
          port,
          close: () => stopChildProcess(child)
        };
      }
    } catch {
      // Server still booting
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  await stopChildProcess(child);
  throw new Error(
    `Timed out waiting for Vite preview server at ${probeUrl} after ${timeoutMs}ms.\n${output.join('')}`
  );
}

/**
 * Start a static HTTP server on 127.0.0.1:0 with strict path-traversal protection.
 * @param {string} rootDir
 * @returns {Promise<import('../types.d.ts').ServerHandle>}
 */
export async function startStaticServer(rootDir) {
  const realRoot = await fsPromises.realpath(path.resolve(rootDir));

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      const rawPath = (req.url ?? '/').split('?')[0].split('#')[0];
      let decoded;
      try {
        decoded = decodeURIComponent(rawPath);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      if (decoded.includes('\0')) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
      const candidate = path.resolve(realRoot, rel);
      if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      let filePath = candidate;
      let stat;
      try {
        stat = await fsPromises.stat(filePath);
        if (stat.isDirectory()) {
          filePath = path.join(filePath, 'index.html');
          stat = await fsPromises.stat(filePath);
        }
      } catch {
        if (rel === 'favicon.ico') {
          res.writeHead(204, { 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const realFile = await fsPromises.realpath(filePath);
      if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      const ext = path.extname(realFile).toLowerCase();
      const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
      const body = method === 'HEAD' ? null : await fsPromises.readFile(realFile);

      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': String(stat.size),
        'Cache-Control': 'no-store'
      });
      if (body) res.end(body);
      else res.end();
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(err instanceof Error ? err.message : 'Internal Server Error');
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(undefined);
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to resolve static server address.');
  }

  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve(undefined));
      })
  };
}
