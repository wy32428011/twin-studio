import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadPlaywright, WEBGL_ARGS } from './playwright.mjs';

const HELPERS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(HELPERS_DIR, '../..');

/**
 * Remove a temporary directory with short retries for Windows file-handle release.
 * @param {string} targetDir
 */
async function removeDirWithRetry(targetDir) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await fsPromises.rm(targetDir, { recursive: true, force: true });
      return;
    } catch {
      if (attempt === 7) {
        // Best-effort cleanup; ignore locked leftover if process exited abnormally
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}

/**
 * Kill a process tree cleanly on Windows or POSIX.
 * @param {number | undefined} pid
 */
function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    // Process already terminated
  }
}

/**
 * Launch Twin Studio Electron application at `ROOT_DIR` (resolving `package.json` `"main"` -> `out/main/index.js`)
 * so `app.getAppPath()` resolves to the workspace root.
 *
 * Note on `options.projectDir`: this option is a reserved no-op hint kept solely for
 * `sub_orch_e2e/SCOPE.md` signature compatibility. Twin Studio does not read a startup
 * project-dir environment variable; tests must use `stubOpenDialog([projectDir])` plus
 * UI actions to create or open projects.
 *
 * @param {import('../types.d.ts').LaunchTwinStudioOptions} [options]
 * @returns {Promise<import('../types.d.ts').TwinStudioHandle>}
 */
export async function launchTwinStudio(options = {}) {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const electronExe = path.join(ROOT_DIR, 'node_modules', 'electron', 'dist', 'electron.exe');
  const mainEntry = path.join(ROOT_DIR, 'out', 'main', 'index.js');
  const packageJson = path.join(ROOT_DIR, 'package.json');

  if (!fs.existsSync(electronExe)) {
    throw new Error(`Electron executable not found at ${electronExe}`);
  }
  if (!fs.existsSync(packageJson)) {
    throw new Error(`Workspace package.json not found at ${packageJson}`);
  }
  if (!fs.existsSync(mainEntry)) {
    throw new Error(`Built main entry not found at ${mainEntry}. Run "npm run build" first.`);
  }

  let ownsUserDataDir = false;
  let userDataDir = options.userDataDir ? path.resolve(options.userDataDir) : '';
  /** @type {import('../types.d.ts').PwElectronApplication | undefined} */
  let maybeApp;
  /** @type {import('../types.d.ts').PwPage | undefined} */
  let maybePage;
  /** @type {number | undefined} */
  let childPid;

  /** @type {import('../types.d.ts').RuntimeErrorBag} */
  const errors = {
    pageErrors: [],
    consoleErrors: [],
    webglErrors: [],
    stderrLines: []
  };

  try {
    if (!userDataDir) {
      const rawTmp = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'twin-studio-e2e-ud-'));
      ownsUserDataDir = true;
      userDataDir = rawTmp;
      userDataDir = await fsPromises.realpath(rawTmp);
    } else {
      await fsPromises.mkdir(userDataDir, { recursive: true });
    }

    const pw = await loadPlaywright();
    /** @type {Record<string, string | undefined>} */
    const env = { ...process.env };
    delete env.ELECTRON_RENDERER_URL;
    // options.projectDir is intentionally a reserved no-op hint (see JSDoc).
    void options.projectDir;

    maybeApp = await pw._electron.launch({
      executablePath: electronExe,
      args: [ROOT_DIR, `--user-data-dir=${userDataDir}`, ...WEBGL_ARGS],
      cwd: ROOT_DIR,
      env,
      timeout: timeoutMs
    });
    childPid = maybeApp.process()?.pid;

    const proc = maybeApp.process();
    if (proc?.stderr) {
      proc.stderr.on('data', (chunk) => {
        const text = String(chunk);
        for (const line of text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed) errors.stderrLines.push(trimmed);
        }
      });
    }

    maybePage = await maybeApp.firstWindow({ timeout: timeoutMs });

    maybePage.on('pageerror', (err) => {
      errors.pageErrors.push(err?.stack || err?.message || String(err));
    });

    maybePage.on('console', (msg) => {
      const type = msg.type();
      const text = msg.text();
      if (type === 'error') {
        errors.consoleErrors.push(text);
      }
      if (
        (type === 'error' || type === 'warning') &&
        /(?:webgl|shader|glsl|context\s*lost|three\.webgl|gl_invalid)/i.test(text)
      ) {
        errors.webglErrors.push(`[${type}] ${text}`);
      }
    });

    await maybePage.waitForLoadState('domcontentloaded', { timeout: timeoutMs });
  } catch (err) {
    if (maybeApp) {
      childPid = childPid ?? maybeApp.process()?.pid;
      try {
        await Promise.race([
          maybeApp.close().catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 2000))
        ]);
      } catch {
        // Ignore close errors during launch-failure cleanup
      }
    }
    killProcessTree(childPid);
    if (ownsUserDataDir && userDataDir) {
      await removeDirWithRetry(userDataDir);
    }
    throw err;
  }

  const app = maybeApp;
  const page = maybePage;

  /**
   * @param {string | string[] | null} paths
   */
  async function stubOpenDialog(paths) {
    const normalized = paths === null ? [] : Array.isArray(paths) ? paths : [paths];
    await app.evaluate(({ dialog }, filePaths) => {
      const g = /** @type {Record<string, any>} */ (globalThis);
      if (!g.__twinStudioOrigDialogs) {
        g.__twinStudioOrigDialogs = {
          showOpenDialog: dialog.showOpenDialog.bind(dialog),
          showSaveDialog: dialog.showSaveDialog.bind(dialog),
          showMessageBox: dialog.showMessageBox.bind(dialog)
        };
      }
      dialog.showOpenDialog = async () => ({
        canceled: filePaths.length === 0,
        filePaths
      });
    }, normalized);
  }

  /**
   * @param {string | null} filePath
   */
  async function stubSaveDialog(filePath) {
    await app.evaluate(({ dialog }, targetPath) => {
      const g = /** @type {Record<string, any>} */ (globalThis);
      if (!g.__twinStudioOrigDialogs) {
        g.__twinStudioOrigDialogs = {
          showOpenDialog: dialog.showOpenDialog.bind(dialog),
          showSaveDialog: dialog.showSaveDialog.bind(dialog),
          showMessageBox: dialog.showMessageBox.bind(dialog)
        };
      }
      dialog.showSaveDialog = async () => ({
        canceled: targetPath === null,
        filePath: targetPath ?? undefined
      });
    }, filePath);
  }

  /**
   * @param {number} responseIndex
   */
  async function stubMessageBox(responseIndex) {
    await app.evaluate(({ dialog }, response) => {
      const g = /** @type {Record<string, any>} */ (globalThis);
      if (!g.__twinStudioOrigDialogs) {
        g.__twinStudioOrigDialogs = {
          showOpenDialog: dialog.showOpenDialog.bind(dialog),
          showSaveDialog: dialog.showSaveDialog.bind(dialog),
          showMessageBox: dialog.showMessageBox.bind(dialog)
        };
      }
      dialog.showMessageBox = async () => ({
        response,
        checkboxChecked: false
      });
    }, responseIndex);
  }

  async function restoreDialogs() {
    await app.evaluate(({ dialog }) => {
      const g = /** @type {Record<string, any>} */ (globalThis);
      const orig = g.__twinStudioOrigDialogs;
      if (!orig) return;
      dialog.showOpenDialog = orig.showOpenDialog;
      dialog.showSaveDialog = orig.showSaveDialog;
      dialog.showMessageBox = orig.showMessageBox;
    });
  }

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    const pid = app.process()?.pid;

    try {
      // Trigger close and dismiss any unsaved-changes confirmation modal if present.
      const closePromise = app.close();
      const dismissUnsaved = (async () => {
        for (let i = 0; i < 15; i += 1) {
          if (page.isClosed()) return;
          try {
            const discardBtn = page.getByRole('button', { name: /^(?:不保存|放弃草稿)$/ }).first();
            if (await discardBtn.isVisible()) {
              await discardBtn.click({ force: true, timeout: 1000 });
            }
          } catch {
            // Page may already be closing
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      })();

      await Promise.race([
        Promise.allSettled([closePromise]),
        new Promise((resolve) => setTimeout(resolve, 8000))
      ]);
      void dismissUnsaved;
    } catch {
      // Fallback to process kill below
    } finally {
      killProcessTree(pid);
      if (ownsUserDataDir && userDataDir) {
        await removeDirWithRetry(userDataDir);
      }
    }
  }

  return {
    app,
    page,
    errors,
    userDataDir,
    stubOpenDialog,
    stubSaveDialog,
    stubMessageBox,
    restoreDialogs,
    close
  };
}
