import { Inflate } from 'fflate';
import { sha256 as sha256Digest } from '@noble/hashes/sha2';
import { HistoryBundleManifestSchema, HISTORY_BUNDLE_MANIFEST, type HistoryBundleManifest } from '../shared/history-bundle';
import { isPackagePath, VIEWER_RUNTIME_VERSION } from './manifest';

const MAX_ZIP_BYTES = 128 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const MAX_RATIO = 100;
const decoder = new TextDecoder('utf-8', { fatal: true });
const executable = /\.(?:js|mjs|cjs|html?|svg|wasm|exe|dll|bat|cmd|ps1|sh|php|py|jar|com|scr)$/i;

type Entry = { name: string; compressed: number; size: number; method: number; crc: number; start: number; end: number; local: number; directory: boolean };

function invalid(message: string): never { throw new Error(`历史包无效：${message}`); }

function inspectZip(data: Uint8Array): Entry[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const need = (offset: number, length: number): void => {
    if (!Number.isSafeInteger(offset) || offset < 0 || length < 0 || offset + length > data.length) invalid('ZIP 结构不完整');
  };
  const u16 = (offset: number): number => { need(offset, 2); return view.getUint16(offset, true); };
  const u32 = (offset: number): number => { need(offset, 4); return view.getUint32(offset, true); };
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65_557); i -= 1) {
    if (u32(i) === 0x06054b50 && i + 22 + u16(i + 20) === data.length) { end = i; break; }
  }
  if (end < 0) invalid('找不到 ZIP 结束记录');
  const count = u16(end + 10);
  const centralSize = u32(end + 12);
  const centralStart = u32(end + 16);
  if (u16(end + 4) !== 0 || u16(end + 6) !== 0 || u16(end + 8) !== count ||
      count === 0xffff || centralSize === 0xffffffff || centralStart === 0xffffffff ||
      count > MAX_ENTRIES || centralStart + centralSize !== end) invalid('不支持分卷、ZIP64 或过多条目');
  const entries: Entry[] = [];
  const names = new Set<string>();
  let total = 0;
  let cursor = centralStart;
  for (let i = 0; i < count; i += 1) {
    need(cursor, 46);
    if (u32(cursor) !== 0x02014b50) invalid('中央目录损坏');
    const flags = u16(cursor + 8);
    const method = u16(cursor + 10);
    const crc = u32(cursor + 16);
    const compressed = u32(cursor + 20);
    const size = u32(cursor + 24);
    const nameLength = u16(cursor + 28);
    const extraLength = u16(cursor + 30);
    const commentLength = u16(cursor + 32);
    const external = u32(cursor + 38);
    const local = u32(cursor + 42);
    need(cursor + 46, nameLength + extraLength + commentLength);
    if ((flags & 0x61) !== 0 || ![0, 8].includes(method) || u16(cursor + 34) !== 0 ||
        compressed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) invalid('不支持加密、特殊压缩或 ZIP64');
    const nameBytes = data.subarray(cursor + 46, cursor + 46 + nameLength);
    if (!(flags & 0x800) && nameBytes.some((byte) => byte >= 128)) invalid('文件名必须为 UTF-8');
    let name: string;
    try { name = decoder.decode(nameBytes); } catch { return invalid('文件名不是有效的 UTF-8'); }
    const directory = name.endsWith('/');
    const trimmed = directory ? name.slice(0, -1) : name;
    if (!isPackagePath(trimmed) || /[:]/.test(trimmed) || trimmed.split('/').some((part) =>
      ['__proto__', 'prototype', 'constructor'].includes(part.toLowerCase()) || /%(?:2e|2f|5c)/i.test(part)) ||
      (!directory && executable.test(name)) || names.has(name)) invalid('包含重复、不安全或可执行的路径');
    names.add(name);
    const unixMode = external >>> 16;
    const type = unixMode & 0o170000;
    if (type !== 0 && type !== 0o100000 && type !== 0o040000) invalid('不允许符号链接或特殊文件');
    if ((type === 0o040000) !== directory && type !== 0) invalid('条目类型不一致');
    if (size > MAX_ENTRY_BYTES || (size > 0 && (compressed === 0 || size / compressed > MAX_RATIO))) invalid('文件过大或压缩比例过高');
    if (method === 0 && compressed !== size) invalid('未压缩条目的长度不一致');
    total += size;
    if (total > MAX_TOTAL_BYTES) invalid('解压后总大小超过限制');
    need(local, 30);
    if (u32(local) !== 0x04034b50 || u16(local + 6) !== flags || u16(local + 8) !== method) invalid('本地文件头不一致');
    const localNameLength = u16(local + 26);
    const localExtraLength = u16(local + 28);
    need(local + 30, localNameLength + localExtraLength);
    const localName = data.subarray(local + 30, local + 30 + localNameLength);
    if (localName.length !== nameBytes.length || localName.some((byte, index) => byte !== nameBytes[index])) invalid('文件名不一致');
    const start = local + 30 + localNameLength + localExtraLength;
    const dataEnd = start + compressed;
    need(start, compressed);
    if (dataEnd > centralStart) invalid('文件数据超出 ZIP 边界');
    let rangeEnd = dataEnd;
    if (flags & 8) {
      const signed = u32(dataEnd) === 0x08074b50;
      const descriptor = dataEnd + (signed ? 4 : 0);
      if (u32(descriptor) !== crc || u32(descriptor + 4) !== compressed || u32(descriptor + 8) !== size) invalid('文件描述符不一致');
      rangeEnd = descriptor + 12;
    } else if (u32(local + 14) !== crc || u32(local + 18) !== compressed || u32(local + 22) !== size) {
      invalid('本地文件大小或校验值不一致');
    }
    if (rangeEnd > centralStart) invalid('文件描述符超出 ZIP 边界');
    entries.push({ name, compressed, size, method, crc, start, end: rangeEnd, local, directory });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  if (cursor !== end) invalid('中央目录长度不一致');
  const ranges = [...entries].sort((a, b) => a.local - b.local);
  for (let i = 1; i < ranges.length; i += 1) if (ranges[i].local < ranges[i - 1].end) invalid('ZIP 条目互相重叠');
  return entries;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let i = 0; i < 8; i += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

async function extract(data: Uint8Array, entry: Entry): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  let crc = 0xffffffff;
  const receive = (chunk: Uint8Array): void => {
    length += chunk.length;
    if (length > entry.size || length > MAX_ENTRY_BYTES) invalid('实际解压大小超出声明');
    for (const byte of chunk) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    chunks.push(chunk);
  };
  if (entry.method === 0) {
    receive(data.slice(entry.start, entry.start + entry.compressed));
  } else {
    // 小块输入让 fflate 在输出超过声明时及时停止，而不是先展开整个压缩炸弹。
    const inflate = new Inflate((chunk) => receive(chunk));
    const stop = entry.start + entry.compressed;
    for (let position = entry.start; position < stop; position += 1024) {
      const next = Math.min(position + 1024, stop);
      inflate.push(data.subarray(position, next), next === stop);
      if (position > entry.start && (position - entry.start) % (1024 * 1024) === 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    if (entry.compressed === 0) invalid('压缩数据为空');
  }
  if (length !== entry.size || ((crc ^ 0xffffffff) >>> 0) !== entry.crc) invalid('文件长度或 CRC 校验失败');
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}

export function parseArchiveJson(data: Uint8Array): unknown {
  let value: unknown;
  try { value = JSON.parse(decoder.decode(data)) as unknown; } catch { return invalid('JSON 格式或字符编码无效'); }
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let count = 0;
  while (stack.length) {
    const item = stack.pop()!;
    if (++count > 2_000_000 || item.depth > 64) invalid('JSON 结构过大或嵌套过深');
    if (item.value && typeof item.value === 'object') {
      for (const [key, child] of Object.entries(item.value)) {
        if (!Array.isArray(item.value) && ['__proto__', 'prototype', 'constructor'].includes(key.toLowerCase())) invalid('JSON 包含不安全的对象键');
        stack.push({ value: child, depth: item.depth + 1 });
      }
    }
  }
  return value;
}

function sha256(data: Uint8Array): string {
  return [...sha256Digest(data)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface CheckedArchive {
  manifest: HistoryBundleManifest;
  files: Map<string, Uint8Array>;
  json(path: string): unknown;
}

export async function readHistoryArchive(file: File): Promise<CheckedArchive> {
  if (file.size > MAX_ZIP_BYTES || file.size < 22) invalid('ZIP 文件大小超过安全限制');
  const data = new Uint8Array(await file.arrayBuffer());
  const entries = inspectZip(data).filter((entry) => !entry.directory);
  const manifestEntry = entries.find((entry) => entry.name === HISTORY_BUNDLE_MANIFEST);
  if (!manifestEntry || manifestEntry.size > 4 * 1024 * 1024) invalid('缺少历史清单或清单过大');
  const manifestResult = HistoryBundleManifestSchema.safeParse(parseArchiveJson(await extract(data, manifestEntry)));
  if (!manifestResult.success) invalid(`历史清单校验失败：${manifestResult.error.issues.slice(0, 3).map((issue) => issue.message).join('；')}`);
  const manifest = manifestResult.data;
  if (manifest.minViewerRuntime !== undefined && manifest.minViewerRuntime > Number(VIEWER_RUNTIME_VERSION)) {
    invalid('历史包需要更新版本的 Viewer，请重新导出并部署 Viewer。');
  }
  const expected = new Map(manifest.files.map((item) => [item.path, item]));
  if (entries.length !== expected.size + 1 || entries.some((entry) => entry.name !== HISTORY_BUNDLE_MANIFEST && !expected.has(entry.name))) {
    invalid('归档文件与清单不一致');
  }
  const files = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (entry.name === HISTORY_BUNDLE_MANIFEST) continue;
    const record = expected.get(entry.name)!;
    if (entry.size !== record.size) invalid(`文件大小与清单不一致：${entry.name}`);
    const bytes = await extract(data, entry);
    if (sha256(bytes) !== record.sha256) invalid(`文件摘要与清单不一致：${entry.name}`);
    files.set(entry.name, bytes);
  }
  return {
    manifest, files,
    json(name: string): unknown {
      const bytes = files.get(name);
      if (!bytes) return invalid(`缺少文件：${name}`);
      return parseArchiveJson(bytes);
    }
  };
}
