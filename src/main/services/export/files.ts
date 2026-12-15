import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ApplicationError } from '../../../shared/errors';

export function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new ApplicationError('EXPORT_CANCELLED', '导出已取消。');
}

export function safeRelative(value: string): boolean {
  return !!value && value.length <= 2048 && !value.startsWith('/') && !value.includes('\\') &&
    !/[\u0000-\u001f\u007f]/.test(value) && !/^[a-z][a-z\d+.-]*:/i.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

export function pathsOverlap(first: string, second: string): boolean {
  const inside = (parent: string, child: string): boolean => {
    const relative = path.relative(parent, child);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
  };
  return inside(first, second) || inside(second, first);
}

// 不接受项目路径中的符号链接或 junction，即使它目前指向项目内部。
export async function projectFile(root: string, relative: string): Promise<string> {
  if (!safeRelative(relative)) throw new ApplicationError('EXPORT_INVALID_PATH', '项目中存在不安全的相对路径。', relative);
  let current = root;
  const parts = relative.split('/');
  try {
    for (let i = 0; i < parts.length; i += 1) {
      current = path.join(current, parts[i]);
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) throw new ApplicationError('EXPORT_INVALID_PATH', '项目文件路径不允许包含符号链接。', relative);
      if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()) {
        throw new ApplicationError('EXPORT_MISSING_FILE', '项目文件或目录不存在。', relative);
      }
    }
    const real = await fs.realpath(current);
    const rel = path.relative(root, real);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new ApplicationError('EXPORT_INVALID_PATH', '项目文件超出授权目录。', relative);
    }
    return real;
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError('EXPORT_MISSING_FILE', '无法读取项目文件。', `${relative}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function readProjectFile(root: string, relative: string, maxBytes: number): Promise<Buffer> {
  const source = await projectFile(root, relative);
  const handle = await fs.open(source, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes) {
      throw new ApplicationError('EXPORT_INVALID_FILE', '项目文件过大或不是普通文件。', relative);
    }
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw new ApplicationError('EXPORT_PROJECT_CHANGED', '读取期间项目文件发生变化。', relative);
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) {
      throw new ApplicationError('EXPORT_PROJECT_CHANGED', '读取期间项目文件发生变化。', relative);
    }
    return data;
  } finally {
    await handle.close();
  }
}

export async function hashAndCopy(
  root: string,
  relative: string,
  expected: { sha256: string; size: number },
  destination: string | null,
  signal: AbortSignal
): Promise<void> {
  checkCancelled(signal);
  const source = await projectFile(root, relative);
  const hash = createHash('sha256');
  let size = 0;
  const hashing = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      hash.update(chunk);
      callback(null, chunk);
    }
  });
  if (destination) await fs.mkdir(path.dirname(destination), { recursive: true });
  const sink = destination
    ? createWriteStream(destination, { flags: 'wx' })
    : new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  try {
    await pipeline(createReadStream(source), hashing, sink, { signal });
  } catch (error) {
    checkCancelled(signal);
    throw new ApplicationError('EXPORT_ASSET_READ_FAILED', '读取资源失败。', `${relative}: ${error instanceof Error ? error.message : String(error)}`);
  }
  checkCancelled(signal);
  if (size !== expected.size || hash.digest('hex') !== expected.sha256) {
    throw new ApplicationError('EXPORT_ASSET_VERSION_CHANGED', '资源内容与清单版本不一致，请重新导入或修复资源后重试。', relative);
  }
}

export function digest(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}
