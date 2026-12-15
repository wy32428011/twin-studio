import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HELPERS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(HELPERS_DIR, '../..');

export const WEBGL_ARGS = [
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-webgl',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist'
];

/**
 * @param {string} version
 */
function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(version.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? ''
  };
}

/**
 * Sort stable versions first (descending), then prerelease versions (descending).
 * @param {{ version: string }} a
 * @param {{ version: string }} b
 * @returns {number}
 */
function compareSemverDesc(a, b) {
  const pa = parseSemver(a.version);
  const pb = parseSemver(b.version);
  if (!pa && !pb) return b.version.localeCompare(a.version);
  if (!pa) return 1;
  if (!pb) return -1;
  const aStable = pa.prerelease === '';
  const bStable = pb.prerelease === '';
  if (aStable !== bStable) return aStable ? -1 : 1;
  if (pa.major !== pb.major) return pb.major - pa.major;
  if (pa.minor !== pb.minor) return pb.minor - pa.minor;
  if (pa.patch !== pb.patch) return pb.patch - pa.patch;
  return pb.prerelease.localeCompare(pa.prerelease);
}

/**
 * Resolve playwright-core package entry path from a package root directory.
 * @param {string} pkgDir
 * @returns {string | null}
 */
function resolveEntryFromPkgDir(pkgDir) {
  const indexMjs = path.join(pkgDir, 'index.mjs');
  if (fs.existsSync(indexMjs)) return indexMjs;
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) return null;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    const exportDot = pkg?.exports?.['.'];
    const candidate =
      (typeof exportDot === 'string' ? exportDot : exportDot?.import || exportDot?.default) ||
      pkg?.module ||
      pkg?.main;
    if (typeof candidate === 'string') {
      const resolved = path.resolve(pkgDir, candidate);
      if (fs.existsSync(resolved)) return resolved;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Dynamically load playwright-core from env, local node_modules, or npm _npx cache.
 * @returns {Promise<import('../types.d.ts').PwModule>}
 */
export async function loadPlaywright() {
  const envPath = process.env.PLAYWRIGHT_CORE_PATH;
  if (envPath && envPath.trim()) {
    const resolved = path.resolve(envPath.trim());
    const entry = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()
      ? resolveEntryFromPkgDir(resolved)
      : resolved;
    if (!entry || !fs.existsSync(entry)) {
      throw new Error(`PLAYWRIGHT_CORE_PATH does not point to a valid playwright-core entry: ${envPath}`);
    }
    return /** @type {Promise<import('../types.d.ts').PwModule>} */ (import(pathToFileURL(entry).href));
  }

  const localPkgDir = path.join(ROOT_DIR, 'node_modules', 'playwright-core');
  const localEntry = resolveEntryFromPkgDir(localPkgDir);
  if (localEntry) {
    return /** @type {Promise<import('../types.d.ts').PwModule>} */ (import(pathToFileURL(localEntry).href));
  }

  const localAppData = process.env.LOCALAPPDATA || (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local') : '');
  const npxCacheRoot = localAppData ? path.join(localAppData, 'npm-cache', '_npx') : '';
  /** @type {Array<{ version: string; entry: string }>} */
  const candidates = [];

  if (npxCacheRoot && fs.existsSync(npxCacheRoot)) {
    for (const dirEntry of fs.readdirSync(npxCacheRoot, { withFileTypes: true })) {
      if (!dirEntry.isDirectory()) continue;
      const pkgDir = path.join(npxCacheRoot, dirEntry.name, 'node_modules', 'playwright-core');
      const pkgJsonPath = path.join(pkgDir, 'package.json');
      if (!fs.existsSync(pkgJsonPath)) continue;
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
        const entry = resolveEntryFromPkgDir(pkgDir);
        if (entry && typeof pkg?.version === 'string') {
          candidates.push({ version: pkg.version, entry });
        }
      } catch {
        // Ignore corrupted cache entry
      }
    }
  }

  candidates.sort(compareSemverDesc);
  if (candidates.length > 0) {
    return /** @type {Promise<import('../types.d.ts').PwModule>} */ (
      import(pathToFileURL(candidates[0].entry).href)
    );
  }

  throw new Error(
    `Could not find playwright-core. Checked PLAYWRIGHT_CORE_PATH, ${localPkgDir}, and ${npxCacheRoot || '%LOCALAPPDATA%\\npm-cache\\_npx'}.`
  );
}

/**
 * Find Chromium executable on disk.
 * @param {import('../types.d.ts').PwModule} [pw]
 * @returns {string}
 */
export function findChromiumExecutable(pw) {
  const envExe = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (envExe && envExe.trim()) {
    const resolved = path.resolve(envExe.trim());
    if (!fs.existsSync(resolved)) {
      throw new Error(`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH does not exist: ${resolved}`);
    }
    return resolved;
  }

  if (pw?.chromium?.executablePath) {
    try {
      const candidate = pw.chromium.executablePath();
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // Fallback to directory scan
    }
  }

  const localAppData = process.env.LOCALAPPDATA || (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local') : '');
  const msPlaywrightRoot = localAppData ? path.join(localAppData, 'ms-playwright') : '';
  /** @type {Array<{ revision: number; exe: string }>} */
  const found = [];

  if (msPlaywrightRoot && fs.existsSync(msPlaywrightRoot)) {
    for (const dirEntry of fs.readdirSync(msPlaywrightRoot, { withFileTypes: true })) {
      if (!dirEntry.isDirectory()) continue;
      const match = /^chromium-(\d+)$/.exec(dirEntry.name);
      if (!match) continue;
      const exe = path.join(msPlaywrightRoot, dirEntry.name, 'chrome-win64', 'chrome.exe');
      if (fs.existsSync(exe)) {
        found.push({ revision: Number(match[1]), exe });
      }
    }
  }

  found.sort((a, b) => b.revision - a.revision);
  if (found.length > 0) {
    return found[0].exe;
  }

  throw new Error(
    `Could not locate Chromium executable. Checked PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, pw.chromium.executablePath(), and ${msPlaywrightRoot || '%LOCALAPPDATA%\\ms-playwright'}.`
  );
}

/**
 * Launch headless Chromium with SwiftShader WebGL enabled.
 * @param {import('../types.d.ts').PwModule} pw
 * @param {{ headless?: boolean; args?: string[]; timeout?: number }} [options]
 * @returns {Promise<import('../types.d.ts').PwBrowser>}
 */
export async function launchBrowser(pw, options = {}) {
  const executablePath = findChromiumExecutable(pw);
  const extraArgs = options.args ?? [];
  return pw.chromium.launch({
    executablePath,
    headless: options.headless ?? true,
    args: [...WEBGL_ARGS, ...extraArgs],
    timeout: options.timeout ?? 30000
  });
}
