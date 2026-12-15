import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { ReadStream } from 'node:fs';
import { ApplicationError } from '../../shared/errors';
import type { ProjectSession } from '../../shared/types';
import { projectPath } from './files';

export interface VerifiedFile { handle: FileHandle; size: number; }
export interface StreamControl { opened(stream: ReadStream): void; closed(): void; }
interface StreamRecord { projectId: string; assetId: string; handle: FileHandle; stream?: ReadStream; }

export class AssetStreamRegistry {
  private readonly records = new Set<StreamRecord>();

  track(projectId: string, assetId: string, file: VerifiedFile): StreamControl {
    const record: StreamRecord = { projectId: projectId.toLowerCase(), assetId: assetId.toLowerCase(), handle: file.handle };
    this.records.add(record);
    return {
      opened: (stream) => {
        if (!this.records.has(record)) { stream.destroy(); return; }
        record.stream = stream;
        stream.once('close', () => this.records.delete(record));
      },
      closed: () => { this.records.delete(record); }
    };
  }

  hasActive(projectId: string, assetId: string): boolean {
    return [...this.records].some((record) => record.projectId === projectId.toLowerCase() && record.assetId === assetId.toLowerCase());
  }

  async closeProject(projectId: string, _closingSession?: ProjectSession): Promise<void> {
    const matching = [...this.records].filter((record) => record.projectId === projectId.toLowerCase());
    await Promise.all(matching.map(async (record) => {
      if (record.stream && !record.stream.destroyed) {
        const stream = record.stream;
        await new Promise<void>((resolve) => {
          stream.once('close', resolve);
          stream.destroy();
          if (stream.closed) resolve();
        });
      } else {
        await record.handle.close();
      }
      this.records.delete(record);
    }));
  }

  async dispose(): Promise<void> {
    for (const projectId of new Set([...this.records].map((record) => record.projectId))) await this.closeProject(projectId);
  }
}

// 摘要检查与后续响应使用同一个文件句柄，避免校验后重新按路径打开链接。
export async function openVerifiedFile(root: string, relative: string, sha256: string, expectedSize?: number): Promise<VerifiedFile> {
  const file = await projectPath(root, relative);
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat();
    const fileStat = await fs.lstat(file);
    if (!before.isFile() || fileStat.isSymbolicLink() || before.dev !== fileStat.dev || before.ino !== fileStat.ino || !Number.isSafeInteger(before.size) || (expectedSize !== undefined && before.size !== expectedSize)) {
      throw new ApplicationError('ASSET_FILE_CHANGED', '资源文件不可用或已更改。');
    }
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let offset = 0;
    while (offset < before.size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    const after = await handle.stat();
    const pathStat = await fs.lstat(file);
    await projectPath(root, relative);
    if (offset !== before.size || hash.digest('hex') !== sha256 || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || pathStat.isSymbolicLink() || pathStat.dev !== before.dev || pathStat.ino !== before.ino) {
      throw new ApplicationError('ASSET_FILE_CHANGED', '资源文件内容与清单不一致。');
    }
    return { handle, size: before.size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function fileResponse(file: VerifiedFile, request: Request, contentType: string, control?: StreamControl): Promise<Response> {
  const close = async (): Promise<void> => {
    try { await file.handle.close(); } finally { control?.closed(); }
  };
  const headers = new Headers({
    'content-type': contentType,
    'access-control-allow-origin': '*',
    'cross-origin-resource-policy': 'cross-origin',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'accept-ranges': 'bytes'
  });
  const range = request.headers.get('range');
  let start = 0;
  let end = file.size - 1;
  let status = 200;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2]) || file.size === 0) {
      await close();
      headers.set('content-range', `bytes */${file.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (!match[1]) {
      const length = Number(match[2]);
      if (!Number.isSafeInteger(length) || length <= 0) {
        await close();
        headers.set('content-range', `bytes */${file.size}`);
        return new Response(null, { status: 416, headers });
      }
      start = Math.max(0, file.size - length);
    } else {
      start = Number(match[1]);
      if (match[2]) end = Number(match[2]);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= file.size || end < start) {
        await close();
        headers.set('content-range', `bytes */${file.size}`);
        return new Response(null, { status: 416, headers });
      }
      end = Math.min(end, file.size - 1);
    }
    status = 206;
    headers.set('content-range', `bytes ${start}-${end}/${file.size}`);
  }
  headers.set('content-length', String(Math.max(0, end - start + 1)));
  if (request.method === 'HEAD' || file.size === 0) {
    await close();
    return new Response(null, { status, headers });
  }
  const stream = file.handle.createReadStream({ start, end, autoClose: true });
  control?.opened(stream);
  try {
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, { status, headers });
  } catch (error) {
    stream.destroy();
    throw error;
  }
}
