import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const HELPERS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(HELPERS_DIR, '../..');

const GO_EXE = path.join(ROOT_DIR, '.claude', 'toolchains', 'go1.27.3', 'go', 'bin', 'go.exe');
const GO_MOD_CACHE = path.join(ROOT_DIR, '.claude', 'platform-runtime', 'go-mod-cache');

/**
 * Run a Node CLI command cleanly without shell escaping issues.
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string; env?: Record<string, string | undefined>; timeoutMs?: number }} [opts]
 */
async function runCommand(command, args, opts = {}) {
  const res = await execFileAsync(command, args, {
    cwd: opts.cwd ?? ROOT_DIR,
    env: opts.env ?? process.env,
    timeout: opts.timeoutMs ?? 120_000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true
  });
  return { stdout: res.stdout, stderr: res.stderr };
}

/**
 * Pipe JSON text to a compiled Node validator script (`validator.cjs`) and parse stdout JSON.
 * @param {string} scriptPath
 * @param {Record<string, unknown> | string} docOrJson
 * @returns {Promise<import('../types.d.ts').ValidatorResult>}
 */
function runNodeValidator(scriptPath, docOrJson) {
  if (!fs.existsSync(scriptPath)) {
    return Promise.reject(new Error(`Compiled validator not found at ${scriptPath}`));
  }
  const payload = typeof docOrJson === 'string' ? docOrJson : JSON.stringify(docOrJson);

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--max-old-space-size=512', scriptPath], {
      cwd: ROOT_DIR,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    /** @type {Buffer[]} */
    const stdoutChunks = [];
    /** @type {Buffer[]} */
    const stderrChunks = [];
    child.stdout.on('data', (chunk) => stdoutChunks.push(Buffer.from(chunk)));
    child.stderr.on('data', (chunk) => stderrChunks.push(Buffer.from(chunk)));
    child.on('error', reject);
    child.on('close', (code) => {
      const stdout = Buffer.concat(stdoutChunks).toString('utf8').trim();
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (code !== 0) {
        reject(new Error(`Validator ${scriptPath} exited with code ${code}: ${stderr || stdout}`));
        return;
      }
      try {
        /** @type {import('../types.d.ts').ValidatorResult} */
        const parsed = JSON.parse(stdout);
        resolve(parsed);
      } catch (err) {
        reject(
          new Error(
            `Failed to parse validator JSON output (${scriptPath}): ${stdout}\n${err instanceof Error ? err.message : String(err)}`
          )
        );
      }
    });

    child.stdin.end(payload, 'utf8');
  });
}

/**
 * Validate a SceneDocument payload via `platform/scene-validator/dist/validator.cjs`.
 * @param {Record<string, unknown> | string} docOrJson
 * @returns {Promise<import('../types.d.ts').ValidatorResult>}
 */
export function runSceneValidator(docOrJson) {
  return runNodeValidator(
    path.join(ROOT_DIR, 'platform', 'scene-validator', 'dist', 'validator.cjs'),
    docOrJson
  );
}

/**
 * Validate a DashboardDocument payload via `platform/dashboard-validator/dist/validator.cjs`.
 * @param {Record<string, unknown> | string} docOrJson
 * @returns {Promise<import('../types.d.ts').ValidatorResult>}
 */
export function runDashboardValidator(docOrJson) {
  return runNodeValidator(
    path.join(ROOT_DIR, 'platform', 'dashboard-validator', 'dist', 'validator.cjs'),
    docOrJson
  );
}

/**
 * Run root TypeScript strict typecheck (`tsc --noEmit --pretty false`).
 */
export async function runRootTypecheck() {
  const tscBin = path.join(ROOT_DIR, 'node_modules', 'typescript', 'bin', 'tsc');
  return runCommand(process.execPath, [tscBin, '--noEmit', '--pretty', 'false'], {
    cwd: ROOT_DIR
  });
}

/**
 * Run `platform/scene-validator/build.mjs` and `platform/dashboard-validator/build.mjs`.
 */
export async function buildPlatformValidators() {
  await runCommand(process.execPath, [path.join(ROOT_DIR, 'platform', 'scene-validator', 'build.mjs')]);
  await runCommand(process.execPath, [path.join(ROOT_DIR, 'platform', 'dashboard-validator', 'build.mjs')]);
}

/**
 * Run `platform/web` TypeScript check (`tsc -b --pretty false`), Vitest (`vitest run`), and optional Vite build.
 * @param {{ includeBuild?: boolean }} [opts]
 */
export async function runPlatformWebChecks(opts = {}) {
  const webDir = path.join(ROOT_DIR, 'platform', 'web');
  const webTsc = path.join(webDir, 'node_modules', 'typescript', 'bin', 'tsc');
  const vitestBin = path.join(webDir, 'node_modules', 'vitest', 'vitest.mjs');
  const viteBin = path.join(webDir, 'node_modules', 'vite', 'bin', 'vite.js');

  await runCommand(process.execPath, [webTsc, '-b', '--pretty', 'false'], { cwd: webDir });
  const testResult = await runCommand(process.execPath, [vitestBin, 'run'], { cwd: webDir });
  if (opts.includeBuild) {
    await runCommand(process.execPath, [viteBin, 'build'], { cwd: webDir });
  }
  return testResult;
}

/**
 * Run offline Go 1.27.3 `go vet`, `go test`, and optional `go build` in `platform/backend`.
 * @param {{ includeBuild?: boolean }} [opts]
 */
export async function runGoBackendChecks(opts = {}) {
  if (!fs.existsSync(GO_EXE)) {
    throw new Error(`Bundled Go toolchain not found at ${GO_EXE}`);
  }
  if (!fs.existsSync(GO_MOD_CACHE)) {
    throw new Error(`Offline Go module cache not found at ${GO_MOD_CACHE}`);
  }

  const backendDir = path.join(ROOT_DIR, 'platform', 'backend');
  /** @type {Record<string, string | undefined>} */
  const env = {
    ...process.env,
    GOMODCACHE: GO_MOD_CACHE,
    GOTOOLCHAIN: 'local',
    GOPROXY: 'off',
    GOSUMDB: 'off',
    GOWORK: 'off',
    CGO_ENABLED: '0'
  };

  await runCommand(GO_EXE, ['vet', '-mod=readonly', './...'], { cwd: backendDir, env });
  const testResult = await runCommand(GO_EXE, ['test', '-mod=readonly', './...'], {
    cwd: backendDir,
    env
  });
  if (opts.includeBuild) {
    await runCommand(
      GO_EXE,
      ['build', '-mod=readonly', './cmd/api', './cmd/bootstrap', './cmd/ingest'],
      { cwd: backendDir, env }
    );
  }
  return testResult;
}
