import { nativeImage } from 'electron';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { ApplicationError } from '../../shared/errors';

const MAX_IMAGE_BYTES = 128 * 1024 * 1024;
const MAX_PIXELS = 33_554_432;

function checkDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 16384 || height > 16384 || width * height > MAX_PIXELS) {
    throw new ApplicationError('IMAGE_TOO_LARGE', '图片尺寸无效或超过安全限制。');
  }
}

// 先核对头部声明的尺寸，防止解码器按恶意尺寸分配内存；实际解码交给 Three 官方加载器。
function exrDimensions(bytes: Buffer): { width: number; height: number } {
  if (bytes.length < 12 || bytes.readUInt32LE(0) !== 20000630 || (bytes.readUInt32LE(4) & 0x1800) !== 0) throw new ApplicationError('INVALID_IMAGE', 'EXR 文件头无效或是暂不支持的深度/多部分格式。');
  let offset = 8;
  const readString = (): string => {
    const end = bytes.indexOf(0, offset);
    if (end < offset || end - offset > 255) throw new ApplicationError('INVALID_IMAGE', 'EXR 文件头不完整。');
    const value = bytes.toString('ascii', offset, end);
    offset = end + 1;
    return value;
  };
  while (offset < Math.min(bytes.length, 1024 * 1024)) {
    const name = readString();
    if (!name) break;
    const type = readString();
    if (offset + 4 > bytes.length) break;
    const size = bytes.readUInt32LE(offset);
    offset += 4;
    if (size > bytes.length - offset) throw new ApplicationError('INVALID_IMAGE', 'EXR 文件头不完整。');
    if (name === 'dataWindow' && type === 'box2i' && size === 16) {
      const width = bytes.readInt32LE(offset + 8) - bytes.readInt32LE(offset) + 1;
      const height = bytes.readInt32LE(offset + 12) - bytes.readInt32LE(offset + 4) + 1;
      checkDimensions(width, height);
      return { width, height };
    }
    offset += size;
  }
  throw new ApplicationError('INVALID_IMAGE', 'EXR 缺少有效的数据窗口。');
}

export async function imageDimensions(file: string): Promise<{ width: number; height: number }> {
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) throw new ApplicationError('FILE_TOO_LARGE', '图片文件过大或不可读取。');
  const bytes = await fs.readFile(file);
  const extension = path.extname(file).toLowerCase();
  try {
    if (extension === '.hdr') {
      const match = bytes.subarray(0, 16384).toString('ascii').match(/-Y\s+(\d+)\s+\+X\s+(\d+)/);
      if (!match) throw new ApplicationError('INVALID_IMAGE', 'HDR 文件缺少有效尺寸。');
      checkDimensions(Number(match[2]), Number(match[1]));
      const { HDRLoader } = await import('three/addons/loaders/HDRLoader.js');
      const result = new HDRLoader().parse(new Uint8Array(bytes).buffer);
      if (typeof result.width !== 'number' || typeof result.height !== 'number') throw new ApplicationError('INVALID_IMAGE', 'HDR 缺少有效尺寸。');
      checkDimensions(result.width, result.height);
      return { width: result.width, height: result.height };
    }
    if (extension === '.exr') {
      exrDimensions(bytes);
      const { EXRLoader } = await import('three/addons/loaders/EXRLoader.js');
      const result = new EXRLoader().parse(new Uint8Array(bytes).buffer);
      if (typeof result.width !== 'number' || typeof result.height !== 'number') throw new ApplicationError('INVALID_IMAGE', 'EXR 缺少有效尺寸。');
      const chromaticities = (result as typeof result & { header?: { chromaticities?: Record<string, number> } }).header?.chromaticities;
      if (chromaticities) {
        const srgb: Record<string, number> = { redX: 0.64, redY: 0.33, greenX: 0.3, greenY: 0.6, blueX: 0.15, blueY: 0.06, whiteX: 0.3127, whiteY: 0.329 };
        if (Object.entries(srgb).some(([key, expected]) => typeof chromaticities[key] !== 'number' || Math.abs(chromaticities[key] - expected) > 0.001)) {
          throw new ApplicationError('UNSUPPORTED_EXR_COLORSPACE', 'EXR 使用非 sRGB 原色，请先转换为线性 sRGB。');
        }
      }
      checkDimensions(result.width, result.height);
      return { width: result.width, height: result.height };
    }
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) throw new ApplicationError('INVALID_IMAGE', '图片无法解码。');
    const size = image.getSize();
    checkDimensions(size.width, size.height);
    return size;
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError('INVALID_IMAGE', '图片解码失败。', error instanceof Error ? error.message : undefined);
  }
}
