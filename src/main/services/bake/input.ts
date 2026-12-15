import type { FileHandle } from 'node:fs/promises';
import { ApplicationError } from '../../../shared/errors';
import type { BakeInputManifest } from '../../../shared/bake';

const MAX_GLTF_JSON_BYTES = 32 * 1024 * 1024;
const MAX_IMAGE_HEADER_BYTES = 1024 * 1024;
const MAX_IMAGE_PIXELS = 33_554_432;
const MAX_TOTAL_IMAGE_PIXELS = 134_217_728;
const supportedExtensions = new Set([
  'KHR_lights_punctual', 'KHR_materials_clearcoat', 'KHR_materials_dispersion',
  'KHR_materials_emissive_strength', 'KHR_materials_ior', 'KHR_materials_iridescence',
  'KHR_materials_sheen', 'KHR_materials_specular', 'KHR_materials_transmission',
  'KHR_materials_unlit', 'KHR_materials_volume', 'KHR_mesh_quantization',
  'KHR_texture_transform', 'EXT_materials_bump', 'EXT_texture_webp'
]);

function cancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new ApplicationError('BAKE_CANCELLED', '烘焙已取消。');
}

function invalid(detail: string): never {
  throw new ApplicationError('BAKE_INVALID_INPUT', '烘焙场景输入无效或包含外部依赖。', detail);
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function imageDimensions(bytes: Buffer, mime: string): { width: number; height: number } {
  if (mime === 'image/png' && bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR') {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (mime === 'image/jpeg' && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 3 < bytes.length) {
      if (bytes[offset++] !== 0xff) break;
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > bytes.length) break;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 7) {
        return { height: bytes.readUInt16BE(offset + 3), width: bytes.readUInt16BE(offset + 5) };
      }
      offset += length;
    }
  }
  if (mime === 'image/webp' && bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const type = bytes.toString('ascii', offset, offset + 4);
      const length = bytes.readUInt32LE(offset + 4);
      const start = offset + 8;
      if (type === 'VP8X' && length >= 10 && start + 10 <= bytes.length) {
        return { width: bytes.readUIntLE(start + 4, 3) + 1, height: bytes.readUIntLE(start + 7, 3) + 1 };
      }
      if (type === 'VP8L' && length >= 5 && start + 5 <= bytes.length && bytes[start] === 0x2f) {
        return { width: 1 + bytes[start + 1] + ((bytes[start + 2] & 0x3f) << 8),
          height: 1 + (bytes[start + 2] >> 6) + (bytes[start + 3] << 2) + ((bytes[start + 4] & 0x0f) << 10) };
      }
      if (type === 'VP8 ' && length >= 10 && start + 10 <= bytes.length && bytes[start + 3] === 0x9d && bytes[start + 4] === 0x01 && bytes[start + 5] === 0x2a) {
        return { width: bytes.readUInt16LE(start + 6) & 0x3fff, height: bytes.readUInt16LE(start + 8) & 0x3fff };
      }
      offset = start + length + (length % 2);
    }
  }
  return invalid('GLB 图片缺少可识别的尺寸信息。');
}

async function readExactly(handle: FileHandle, buffer: Buffer, position: number, signal: AbortSignal): Promise<void> {
  let offset = 0;
  while (offset < buffer.length) {
    cancelled(signal);
    const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, position + offset);
    if (!bytesRead) invalid('GLB 文件被截断。');
    offset += bytesRead;
  }
}

export async function validateBakeInputGlb(handle: FileHandle, input: BakeInputManifest, maxBytes: number, signal: AbortSignal): Promise<void> {
  cancelled(signal);
  const before = await handle.stat();
  if (!before.isFile() || !Number.isSafeInteger(before.size) || before.size < 28 || before.size > maxBytes) invalid('GLB 文件大小无效。');
  const header = Buffer.alloc(20);
  await readExactly(handle, header, 0, signal);
  const jsonLength = header.readUInt32LE(12);
  if (header.readUInt32LE(0) !== 0x46546c67 || header.readUInt32LE(4) !== 2 ||
      header.readUInt32LE(8) !== before.size || header.readUInt32LE(16) !== 0x4e4f534a ||
      jsonLength === 0 || jsonLength % 4 !== 0 || jsonLength > MAX_GLTF_JSON_BYTES || 20 + jsonLength + 8 > before.size) {
    invalid('GLB 头部或 JSON 块无效。');
  }
  const jsonBytes = Buffer.alloc(jsonLength);
  await readExactly(handle, jsonBytes, 20, signal);
  let json: Record<string, unknown> | null;
  try { json = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(jsonBytes)) as unknown); }
  catch { invalid('GLB JSON 无法解析。'); }
  if (!json || record(json.asset)?.version !== '2.0') invalid('GLB 缺少 glTF 2.0 信息。');
  const binHeader = Buffer.alloc(8);
  await readExactly(handle, binHeader, 20 + jsonLength, signal);
  const binLength = binHeader.readUInt32LE(0);
  if (binHeader.readUInt32LE(4) !== 0x004e4942 || binLength % 4 !== 0 || 28 + jsonLength + binLength !== before.size) {
    invalid('GLB 二进制块无效。');
  }
  const buffers = json.buffers;
  if (!Array.isArray(buffers) || buffers.length !== 1) invalid('GLB 必须包含一个内嵌缓冲区。');
  const buffer = record(buffers[0]);
  if (!buffer || !Number.isSafeInteger(buffer.byteLength) || (buffer.byteLength as number) < 0 ||
      (buffer.byteLength as number) > binLength || binLength - (buffer.byteLength as number) > 3 || 'uri' in buffer) {
    invalid('GLB 缓冲区不完整或引用了外部文件。');
  }
  const views = json.bufferViews;
  const accessors = json.accessors;
  if (!Array.isArray(views) || !Array.isArray(accessors)) invalid('GLB 缺少缓冲区视图或顶点访问器。');
  for (const entry of views) {
    const view = record(entry);
    const offset = view?.byteOffset ?? 0;
    if (!view || view.buffer !== 0 || !Number.isSafeInteger(offset) || (offset as number) < 0 ||
        !Number.isSafeInteger(view.byteLength) || (view.byteLength as number) < 0 ||
        (offset as number) + (view.byteLength as number) > (buffer.byteLength as number)) {
      invalid('GLB 缓冲区视图超出内嵌数据范围。');
    }
  }
  const componentBytes: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
  const components: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  for (const entry of accessors) {
    const accessor = record(entry);
    const viewIndex = accessor?.bufferView;
    if (!accessor || accessor.sparse !== undefined || !Number.isSafeInteger(viewIndex) || (viewIndex as number) < 0 ||
        (viewIndex as number) >= views.length || !Number.isSafeInteger(accessor.count) || (accessor.count as number) <= 0) {
      invalid('GLB 顶点访问器无效或使用了稀疏数据。');
    }
    const view = record(views[viewIndex as number])!;
    const size = componentBytes[accessor.componentType as number];
    const count = components[accessor.type as string];
    const offset = accessor.byteOffset ?? 0;
    const stride = view.byteStride ?? (size * count);
    if (!size || !count || !Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) % size !== 0 ||
        !Number.isSafeInteger(stride) || (stride as number) < size * count || (stride as number) > 252 || (stride as number) % size !== 0) {
      invalid('GLB 顶点访问器的格式或步幅无效。');
    }
    const end = (offset as number) + ((accessor.count as number) - 1) * (stride as number) + size * count;
    if (!Number.isSafeInteger(end) || end > (view.byteLength as number)) invalid('GLB 顶点访问器超出缓冲区视图。');
  }
  const images = json.images ?? [];
  if (!Array.isArray(images)) invalid('GLB 图片列表无效。');
  let imagePixels = 0;
  for (const entry of images) {
    cancelled(signal);
    const image = record(entry);
    const index = image?.bufferView;
    if (!image || !Number.isSafeInteger(index) || (index as number) < 0 || (index as number) >= views.length ||
        !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType as string)) invalid('GLB 图片不是受支持的内嵌图片。');
    const view = record(views[index as number])!;
    const length = view.byteLength as number;
    if (length <= 0 || length > 128 * 1024 * 1024) invalid('GLB 图片文件过大或为空。');
    const header = Buffer.alloc(Math.min(length, MAX_IMAGE_HEADER_BYTES));
    await readExactly(handle, header, 28 + jsonLength + ((view.byteOffset ?? 0) as number), signal);
    const size = imageDimensions(header, image.mimeType as string);
    if (size.width < 1 || size.height < 1 || size.width > 16384 || size.height > 16384 || size.width * size.height > MAX_IMAGE_PIXELS) {
      invalid('GLB 图片尺寸超过限制。');
    }
    imagePixels += size.width * size.height;
    if (!Number.isSafeInteger(imagePixels) || imagePixels > MAX_TOTAL_IMAGE_PIXELS) invalid('GLB 图片总尺寸超过限制。');
  }
  if ((Array.isArray(json.animations) && json.animations.length) || (Array.isArray(json.skins) && json.skins.length)) {
    invalid('烘焙输入不能包含动画或蒙皮。');
  }
  const extensions = json.extensionsUsed ?? [];
  if (!Array.isArray(extensions) || extensions.some((entry) => typeof entry !== 'string' || !supportedExtensions.has(entry))) {
    invalid('GLB 包含未受支持的扩展。');
  }
  const pending: unknown[] = [json];
  let visited = 0;
  while (pending.length) {
    cancelled(signal);
    if (++visited > 2_000_000) invalid('GLB 结构过于复杂。');
    const item = pending.pop();
    if (Array.isArray(item)) { for (const child of item) pending.push(child); continue; }
    const object = record(item);
    if (!object) continue;
    for (const [key, value] of Object.entries(object)) {
      if (key === 'extras') continue;
      if (key === 'uri') invalid('GLB 不能引用外部 URI。');
      if (value !== null && typeof value === 'object') pending.push(value);
    }
  }
  const nodes = json.nodes;
  const meshes = json.meshes;
  if (!Array.isArray(nodes) || !Array.isArray(meshes)) invalid('GLB 缺少网格或节点。');
  const targets = new Map(input.targets.map((target) => [target.targetId, target]));
  const seen = new Set<string>();
  for (const rawNode of nodes) {
    cancelled(signal);
    const node = record(rawNode);
    if (!node) invalid('GLB 节点格式无效。');
    const targetId = record(node.extras)?.twinBakeTarget;
    if (node.mesh === undefined && targetId === undefined) continue;
    if (typeof targetId !== 'string' || !targets.has(targetId) || seen.has(targetId) ||
        !Number.isSafeInteger(node.mesh) || (node.mesh as number) < 0 || (node.mesh as number) >= meshes.length) {
      invalid('GLB 网格与烘焙目标不一致。');
    }
    const mesh = record(meshes[node.mesh as number]);
    const primitives = mesh?.primitives;
    if (!Array.isArray(primitives) || primitives.length === 0) invalid('烘焙目标没有三角网格。');
    const channel = targets.get(targetId)!.geometry.uvChannel;
    let corners = 0;
    for (const rawPrimitive of primitives) {
      const primitive = record(rawPrimitive);
      const attributes = record(primitive?.attributes);
      const positionIndex = attributes?.POSITION;
      const markerIndex = attributes?.[`TEXCOORD_${channel}`];
      if (!primitive || (primitive.mode !== undefined && primitive.mode !== 4) || primitive.targets !== undefined || !attributes ||
          !Number.isSafeInteger(positionIndex) || (positionIndex as number) < 0 || (positionIndex as number) >= accessors.length ||
          !Number.isSafeInteger(markerIndex) || (markerIndex as number) < 0 || (markerIndex as number) >= accessors.length) {
        invalid('烘焙目标缺少位置或角点标记。');
      }
      const position = record(accessors[positionIndex as number]);
      const marker = record(accessors[markerIndex as number]);
      if (!position || position.type !== 'VEC3' || !Number.isSafeInteger(position.count) || (position.count as number) <= 0 ||
          !marker || marker.type !== 'VEC2' || marker.componentType !== 5126 || marker.count !== position.count) {
        invalid('烘焙目标的顶点或角点标记无效。');
      }
      if (primitive.indices === undefined) corners += position.count as number;
      else {
        if (!Number.isSafeInteger(primitive.indices) || (primitive.indices as number) < 0 || (primitive.indices as number) >= accessors.length) {
          invalid('烘焙目标的索引无效。');
        }
        const indices = record(accessors[primitive.indices as number]);
        if (!indices || indices.type !== 'SCALAR' || ![5121, 5123, 5125].includes(indices.componentType as number) ||
            !Number.isSafeInteger(indices.count) || (indices.count as number) <= 0) invalid('烘焙目标的索引访问器无效。');
        corners += indices.count as number;
      }
    }
    if (!Number.isSafeInteger(corners) || corners !== targets.get(targetId)!.geometry.cornerCount) invalid('烘焙目标角点数量与清单不一致。');
    seen.add(targetId);
  }
  if (seen.size !== targets.size) invalid('GLB 缺少烘焙目标。');
  const after = await handle.stat();
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
    throw new ApplicationError('BAKE_INPUT_CHANGED', '校验期间烘焙输入发生变化。');
  }
}
