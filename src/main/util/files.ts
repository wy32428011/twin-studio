import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants, type Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { ApplicationError } from '../../shared/errors';

const MAX_JSON_BYTES = 64 * 1024 * 1024;

export function validateRelativePath(value: string): string[] {
  if (typeof value !== 'string' || !value || value.length > 2048 || value.includes('\\') || value.startsWith('/') || /[\u0000-\u001f:]/.test(value)) {
    throw new ApplicationError('INVALID_PATH', '路径不是安全的相对路径。');
  }
  const parts = value.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || (process.platform === 'win32' && (/[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))))) {
    throw new ApplicationError('INVALID_PATH', '路径包含不允许的目录或文件名。');
  }
  return parts;
}

export function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export async function canonicalDirectory(directory: string): Promise<string> {
  const real = await fs.realpath(directory);
  if (!(await fs.stat(real)).isDirectory()) throw new ApplicationError('INVALID_DIRECTORY', '选择的位置不是目录。');
  return real;
}

export async function selectedFile(file: string): Promise<{ fullPath: string; base: string; filename: string }> {
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new ApplicationError('UNSAFE_SOURCE', '所选资源不是普通文件或是符号链接。');
  const base = await canonicalDirectory(path.dirname(file));
  const filename = path.basename(file);
  validateRelativePath(filename);
  const fullPath = await projectPath(base, filename);
  return { fullPath, base, filename };
}

// 项目内部不跟随符号链接或 Windows junction，避免路径在授权边界之外解析。
export async function projectPath(root: string, relative: string, allowMissing = false): Promise<string> {
  const parts = validateRelativePath(relative);
  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) throw new ApplicationError('UNSAFE_LINK', '项目路径包含符号链接或连接点。', relative);
      if (index < parts.length - 1 && !stat.isDirectory()) throw new ApplicationError('INVALID_PATH', '项目路径中的目录无效。', relative);
    } catch (error) {
      if (allowMissing && isMissing(error)) {
        for (let rest = index + 1; rest < parts.length; rest += 1) current = path.join(current, parts[rest]);
        break;
      }
      throw error;
    }
  }
  return current;
}

export async function ensureProjectDirectory(root: string, relative: string): Promise<string> {
  const parts = validateRelativePath(relative);
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      await fs.mkdir(current);
    } catch (error) {
      if (!((error as NodeJS.ErrnoException).code === 'EEXIST')) throw error;
    }
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new ApplicationError('UNSAFE_LINK', '项目目录包含不安全的链接或非目录。', relative);
  }
  return current;
}

export async function readProjectFile(root: string, relative: string, maxBytes = MAX_JSON_BYTES): Promise<Buffer> {
  const file = await projectPath(root, relative);
  const handle = await fs.open(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    const pathStat = await fs.lstat(file);
    if (!stat.isFile() || pathStat.isSymbolicLink() || stat.dev !== pathStat.dev || stat.ino !== pathStat.ino || stat.size > maxBytes || !Number.isSafeInteger(stat.size)) {
      throw new ApplicationError('INVALID_FILE', '文件不存在、类型不正确或超过允许大小。', relative);
    }
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new ApplicationError('FILE_CONFLICT', '读取期间文件发生变化。', relative, true);
      offset += bytesRead;
    }
    const after = await handle.stat();
    const current = await fs.lstat(file);
    await projectPath(root, relative);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs || current.isSymbolicLink() || current.dev !== stat.dev || current.ino !== stat.ino) {
      throw new ApplicationError('FILE_CONFLICT', '读取期间文件发生变化。', relative, true);
    }
    return bytes;
  } finally { await handle.close(); }
}

export function parseJson(bytes: Buffer, description: string): unknown {
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch (error) {
    throw new ApplicationError('INVALID_JSON', `${description}不是有效的 JSON。`, error instanceof Error ? error.message : undefined);
  }
}

export function digest(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function digestFile(file: string): Promise<{ sha256: string; size: number }> {
  const handle = await fs.open(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat();
    const current = await fs.lstat(file);
    if (!before.isFile() || current.isSymbolicLink() || before.dev !== current.dev || before.ino !== current.ino || !Number.isSafeInteger(before.size)) throw new ApplicationError('UNSAFE_SOURCE', '文件不是可安全读取的普通文件。');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let size = 0;
    while (size < before.size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, before.size - size), size);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
      size += bytesRead;
    }
    const after = await handle.stat();
    const pathStat = await fs.lstat(file);
    if (size !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || pathStat.isSymbolicLink() || pathStat.dev !== before.dev || pathStat.ino !== before.ino) throw new ApplicationError('FILE_CONFLICT', '计算摘要期间文件发生变化。', undefined, true);
    return { sha256: hash.digest('hex'), size };
  } finally { await handle.close(); }
}

export function jsonBytes(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

// 先在目标同目录完整写入并同步，再使用系统替换；绝不预删原文件。
// expectedHash 为 null 表示目标必须不存在，undefined 表示无需比较。
export async function atomicWrite(root: string, relative: string, bytes: Buffer, expectedHash?: string | null): Promise<string> {
  const parts = validateRelativePath(relative);
  const parent = parts.slice(0, -1).join('/');
  if (parent) await ensureProjectDirectory(root, parent);
  const target = await projectPath(root, relative, true);
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
  const handle = await fs.open(temp, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (expectedHash !== undefined) {
    let actual: string | null;
    try {
      const targetPath = await projectPath(root, relative);
      const stat = await fs.lstat(targetPath);
      if (!stat.isFile()) throw new ApplicationError('INVALID_FILE', '目标不是普通文件。', relative);
      actual = digest(await readProjectFile(root, relative));
    } catch (error) {
      if (!isMissing(error)) throw error;
      actual = null;
    }
    if (actual !== expectedHash) throw new ApplicationError('FILE_CONFLICT', '文件已被其他操作修改，请重新打开后重试。', `目标：${relative}；暂存文件：${temp}`, true);
  }
  if (expectedHash === null) {
    // link 的排他语义防止目标在检查与提交之间被创建后覆盖。
    try { await fs.link(temp, target); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new ApplicationError('FILE_CONFLICT', '目标文件已存在，未覆盖。', `目标：${relative}；暂存文件：${temp}`, true);
      throw new ApplicationError('ATOMIC_WRITE_UNAVAILABLE', '无法在目标文件系统安全创建文件。', `暂存文件：${temp}；${error instanceof Error ? error.message : String(error)}`, true);
    }
    await fs.unlink(temp);
  } else {
    try { await fs.rename(temp, target); }
    catch (error) { throw new ApplicationError('ATOMIC_WRITE_FAILED', '无法安全替换文件，未预先删除原文件。', `暂存文件：${temp}；${error instanceof Error ? error.message : String(error)}`, true); }
  }
  return digest(bytes);
}

export interface FileIdentityExpectation {
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs?: number;
}

const LINK_FALLBACK_CODES = new Set(['EXDEV', 'EINVAL', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP']);

export async function copyFileExclusive(source: string, destination: string, onCreated?: () => void): Promise<void> {
  // 用打开的文件句柄复制，避免复制前源文件被替换后跟随末级符号链接。
  const input = await fs.open(source, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const sourceStat = await input.stat();
    const pathStat = await fs.lstat(source);
    if (!sourceStat.isFile() || !Number.isSafeInteger(sourceStat.size) || pathStat.isSymbolicLink() || sourceStat.dev !== pathStat.dev || sourceStat.ino !== pathStat.ino) throw new ApplicationError('UNSAFE_SOURCE', '导入源文件发生变化或包含符号链接。');
    const output = await fs.open(destination, 'wx', 0o600);
    onCreated?.();
    try {
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      let position = 0;
      while (position < sourceStat.size) {
        const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, sourceStat.size - position), position);
        if (!bytesRead) break;
        let written = 0;
        while (written < bytesRead) {
          const part = await output.write(buffer, written, bytesRead - written, position + written);
          if (!part.bytesWritten) throw new ApplicationError('WRITE_FAILED', '复制资源时未能写入目标文件。');
          written += part.bytesWritten;
        }
        position += bytesRead;
      }
      await output.sync();
      const after = await input.stat();
      const currentPath = await fs.lstat(source);
      if (position !== sourceStat.size || after.size !== sourceStat.size || after.mtimeMs !== sourceStat.mtimeMs || after.ctimeMs !== sourceStat.ctimeMs || currentPath.isSymbolicLink() || currentPath.dev !== sourceStat.dev || currentPath.ino !== sourceStat.ino) {
        throw new ApplicationError('SOURCE_CHANGED', '复制期间源文件发生变化，未提交资源清单。');
      }
    } finally { await output.close(); }
  } finally { await input.close(); }
}

function matchesIdentity(stat: Stats, expected: FileIdentityExpectation, compareChangeTime = true): boolean {
  return (
    !stat.isSymbolicLink() &&
    stat.isFile() &&
    stat.dev === expected.dev &&
    stat.ino === expected.ino &&
    stat.size === expected.size &&
    stat.mtimeMs === expected.mtimeMs &&
    (!compareChangeTime || expected.ctimeMs === undefined || stat.ctimeMs === expected.ctimeMs)
  );
}

/** 优先以硬链接排他提交，跨卷时排他复制。两种路径都校验提交前后的文件身份和 SHA-256。 */
export async function linkOrCopyFile(
  source: string,
  destination: string,
  expected: FileIdentityExpectation,
  options?: { onCreated?: () => void }
): Promise<'link' | 'copy'> {
  const before = await fs.lstat(source);
  if (!matchesIdentity(before, expected)) throw new Error('暂存文件身份或内容已变化');
  const baseline = await digestFile(source);
  if (baseline.size !== expected.size || !matchesIdentity(await fs.lstat(source), before)) throw new Error('暂存文件身份或内容已变化');

  let method: 'link' | 'copy' = 'link';
  try { await fs.link(source, destination); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!code || !LINK_FALLBACK_CODES.has(code)) throw error;
    method = 'copy';
    await copyFileExclusive(source, destination, options?.onCreated);
  }
  if (method === 'link') options?.onCreated?.();

  const committed = await fs.lstat(destination);
  // link 会增加链接数并可能更新 ctime。此后两个路径必须指向同一份新状态。
  if (method === 'link' && (!matchesIdentity(committed, before, false) || committed.nlink !== before.nlink + 1)) {
    throw new Error('暂存文件身份或内容已变化');
  }
  const actual = await digestFile(destination);
  const [sourceNow, targetNow] = await Promise.all([fs.lstat(source), fs.lstat(destination)]);
  if (!matchesIdentity(sourceNow, method === 'link' ? committed : before) || !matchesIdentity(targetNow, committed) ||
      actual.size !== baseline.size || actual.sha256 !== baseline.sha256) {
    throw new Error('暂存文件身份或内容已变化');
  }
  return method;
}

export function cleanName(value: string): string {
  if (typeof value !== 'string') throw new ApplicationError('INVALID_NAME', '名称无效。');
  const result = value.trim().normalize('NFC');
  if (!result || result.length > 200 || /[\u0000-\u001f\u007f]/.test(result)) throw new ApplicationError('INVALID_NAME', '名称必须为 1 到 200 个字符，且不能包含控制字符。');
  return result;
}
