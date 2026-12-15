import { createHash } from 'node:crypto';
import { constants as fsConstants, type BigIntStats } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { BAKE_MANIFEST_LIMIT, BakeOutputManifestSchema, type BakeInputManifest, type BakeOutputManifest } from '../../../shared/bake';
import { ApplicationError } from '../../../shared/errors';

const CHUNK_BYTES = 256 * 1024;
const FLOAT_TOLERANCE = 0.00001;

type OutputFileKind = 'manifest' | 'uv' | 'rgba';
type FileSnapshot = { name: string; stat: BigIntStats };
type ValidatedFile = { name: string; size: number; sha256: string };

function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new ApplicationError('BAKE_CANCELLED', '烘焙已取消。');
}

function sameIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameSnapshot(left: BigIntStats, right: BigIntStats): boolean {
  return sameIdentity(left, right) && left.size === right.size &&
    left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

function requireIdentity(stat: BigIntStats, name: string): void {
  if (stat.ino === 0n) {
    throw new ApplicationError('BAKE_OUTPUT_IDENTITY_UNAVAILABLE', '无法确定烘焙输出的文件身份。', name);
  }
}

function requireDirectory(stat: BigIntStats, name: string): void {
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出目录不是安全的普通目录。', name);
  }
  requireIdentity(stat, name);
}

function requireFile(stat: BigIntStats, name: string): void {
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出不是安全的普通文件。', name);
  }
  requireIdentity(stat, name);
}

function outputChanged(name: string): ApplicationError {
  return new ApplicationError('BAKE_OUTPUT_CHANGED', '校验期间烘焙输出发生变化。', name, true);
}

export async function validateBakeOutput(
  stage: string,
  input: BakeInputManifest,
  signal: AbortSignal,
  maxTotalBytes: number
): Promise<{ manifest: BakeOutputManifest; files: Array<{ name: string; size: number; sha256: string }> }> {
  checkCancelled(signal);
  if (!Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 0) {
    throw new ApplicationError('BAKE_INVALID_LIMIT', '烘焙输出大小限制无效。');
  }

  const windows = process.platform === 'win32';
  if (!windows && (typeof fsConstants.O_NOFOLLOW !== 'number' || !fsConstants.O_NOFOLLOW ||
      typeof fsConstants.O_NONBLOCK !== 'number' || !fsConstants.O_NONBLOCK ||
      typeof fsConstants.O_DIRECTORY !== 'number' || !fsConstants.O_DIRECTORY)) {
    throw new ApplicationError('BAKE_SAFE_OPEN_UNAVAILABLE', '当前平台不支持安全打开烘焙输出。');
  }
  // Windows 没有 O_NOFOLLOW，使用打开前后的路径和文件句柄身份核对；同权限竞争替换不能完全排除。
  const openFlags = fsConstants.O_RDONLY | (windows ? 0 : fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  const directoryFlags = openFlags | (windows ? 0 : fsConstants.O_DIRECTORY);
  const stagePath = path.resolve(stage);
  const outputPath = path.join(stagePath, 'output');
  const scratch = Buffer.allocUnsafe(CHUNK_BYTES + 3);
  const files: ValidatedFile[] = [];
  const snapshots: FileSnapshot[] = [];
  const identities = new Map<string, string>();
  let stageHandle: fs.FileHandle | undefined;
  let outputHandle: fs.FileHandle | undefined;
  let primaryError: ApplicationError | undefined;

  try {
    const stageStat = await fs.lstat(stagePath, { bigint: true });
    requireDirectory(stageStat, 'stage');
    const descriptorRoot = process.platform === 'linux' ? '/proc/self/fd' : '/dev/fd';
    const requireAnchor = async (anchor: string, expected: BigIntStats): Promise<void> => {
      try {
        const stat = await fs.lstat(`${anchor}${path.sep}.`, { bigint: true });
        if (stat.isSymbolicLink() || !stat.isDirectory() || !sameIdentity(expected, stat)) {
          throw new Error('目录句柄与路径身份不一致');
        }
      } catch (error) {
        throw new ApplicationError('BAKE_SAFE_OPEN_UNAVAILABLE', '无法通过目录句柄安全访问烘焙输出。', error instanceof Error ? error.message : String(error));
      }
    };
    let stageAnchor = stagePath;
    if (!windows) {
      stageHandle = await fs.open(stagePath, directoryFlags);
      const opened = await stageHandle.stat({ bigint: true });
      requireDirectory(opened, 'stage');
      if (!sameSnapshot(stageStat, opened)) throw outputChanged('stage');
      stageAnchor = path.join(descriptorRoot, String(stageHandle.fd));
      await requireAnchor(stageAnchor, stageStat);
    }
    const outputStat = await fs.lstat(outputPath, { bigint: true });
    requireDirectory(outputStat, 'output');
    let outputAnchor = outputPath;
    if (!windows) {
      outputHandle = await fs.open(path.join(stageAnchor, 'output'), directoryFlags);
      const opened = await outputHandle.stat({ bigint: true });
      requireDirectory(opened, 'output');
      if (!sameSnapshot(outputStat, opened)) throw outputChanged('output');
      outputAnchor = path.join(descriptorRoot, String(outputHandle.fd));
      await requireAnchor(outputAnchor, outputStat);
    }

    const checkDirectories = async (): Promise<void> => {
      checkCancelled(signal);
      const currentStage = await fs.lstat(stagePath, { bigint: true });
      const currentOutput = await fs.lstat(outputPath, { bigint: true });
      const currentStageHandle = stageHandle ? await stageHandle.stat({ bigint: true }) : null;
      const currentOutputHandle = outputHandle ? await outputHandle.stat({ bigint: true }) : null;
      if (currentStage.isSymbolicLink() || !currentStage.isDirectory() || !sameSnapshot(stageStat, currentStage) ||
          (currentStageHandle !== null && (!currentStageHandle.isDirectory() || !sameSnapshot(stageStat, currentStageHandle))) ||
          currentOutput.isSymbolicLink() || !currentOutput.isDirectory() || !sameSnapshot(outputStat, currentOutput) ||
          (currentOutputHandle !== null && (!currentOutputHandle.isDirectory() || !sameSnapshot(outputStat, currentOutputHandle)))) {
        throw outputChanged('output');
      }
    };
    await checkDirectories();

    const readFile = async (
      name: string,
      kind: OutputFileKind,
      sizeLimit: number,
      expectedSize?: number
    ): Promise<{ file: ValidatedFile; bytes?: Buffer }> => {
      checkCancelled(signal);
      await checkDirectories();
      const filePath = path.join(outputPath, name);
      const pathBefore = await fs.lstat(filePath, { bigint: true });
      requireFile(pathBefore, name);
      const handle = await fs.open(path.join(outputAnchor, name), openFlags);
      try {
        const before = await handle.stat({ bigint: true });
        const pathAtOpen = await fs.lstat(filePath, { bigint: true });
        requireFile(before, name);
        requireFile(pathAtOpen, name);
        if (!sameSnapshot(before, pathBefore) || !sameSnapshot(before, pathAtOpen)) throw outputChanged(name);
        await checkDirectories();

        if (before.size < 0n || before.size > BigInt(Number.MAX_SAFE_INTEGER)) {
          throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出文件大小无效。', name);
        }
        const size = Number(before.size);
        if (expectedSize !== undefined && size !== expectedSize) {
          throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出文件大小与清单不一致。', `${name}：应为 ${expectedSize} 字节，实际为 ${size} 字节`);
        }
        if (size > sizeLimit) {
          throw new ApplicationError('BAKE_OUTPUT_TOO_LARGE', '烘焙输出超过允许的大小。', name);
        }
        const identity = `${before.dev}:${before.ino}`;
        const duplicate = identities.get(identity);
        if (duplicate !== undefined) {
          throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出包含重复文件。', `${duplicate}、${name}`);
        }

        const hash = createHash('sha256');
        const bytes = kind === 'manifest' ? Buffer.allocUnsafe(size) : undefined;
        let position = 0;
        let carry = 0;
        let valueIndex = 0;
        while (position < size) {
          checkCancelled(signal);
          const length = Math.min(CHUNK_BYTES, size - position);
          const { bytesRead } = await handle.read(scratch, carry, length, position);
          checkCancelled(signal);
          if (bytesRead === 0) throw outputChanged(name);
          const chunk = scratch.subarray(carry, carry + bytesRead);
          hash.update(chunk);
          if (bytes) {
            chunk.copy(bytes, position);
          } else {
            // read() 允许短读且不保证四字节对齐，保留尾部供下一个块继续解析。
            const available = carry + bytesRead;
            const aligned = available - available % 4;
            for (let offset = 0; offset < aligned; offset += 4) {
              const value = scratch.readFloatLE(offset);
              const alpha = kind === 'rgba' && valueIndex % 4 === 3;
              if (!Number.isFinite(value) || value < -FLOAT_TOLERANCE ||
                  ((kind === 'uv' || alpha) && value > 1 + FLOAT_TOLERANCE)) {
                throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出包含无效的浮点数。', `${name}：第 ${valueIndex + 1} 个值为 ${value}`);
              }
              valueIndex += 1;
            }
            carry = available - aligned;
            if (carry) scratch.copy(scratch, 0, aligned, available);
          }
          position += bytesRead;
        }
        if (carry !== 0) throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出的浮点数据未对齐。', name);
        checkCancelled(signal);
        const after = await handle.stat({ bigint: true });
        const pathAfter = await fs.lstat(filePath, { bigint: true });
        requireFile(after, name);
        requireFile(pathAfter, name);
        if (!sameSnapshot(before, after) || !sameSnapshot(before, pathAfter)) throw outputChanged(name);
        await checkDirectories();
        identities.set(identity, name);
        snapshots.push({ name, stat: before });
        return { file: { name, size, sha256: hash.digest('hex') }, bytes };
      } finally {
        await handle.close();
      }
    };

    const manifestFile = await readFile('output.json', 'manifest', Math.min(BAKE_MANIFEST_LIMIT, maxTotalBytes));
    files.push(manifestFile.file);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestFile.bytes));
    } catch (error) {
      throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出清单不是有效的 UTF-8 JSON。', error instanceof Error ? error.message : String(error));
    }
    checkCancelled(signal);
    const result = BakeOutputManifestSchema.safeParse(parsed);
    if (!result.success) {
      const detail = result.error.issues.slice(0, 3).map((issue) => `${issue.path.map(String).join('.') || 'output.json'}：${issue.message}`).join('；');
      throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出清单格式无效。', detail);
    }
    const manifest = result.data;
    if (manifest.jobId !== input.jobId) {
      throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出任务 ID 与输入不一致。');
    }
    const inputTargets = new Map(input.targets.map((target) => [target.targetId, target]));
    if (inputTargets.size !== input.targets.length || manifest.targets.length !== inputTargets.size) {
      throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出目标集合与输入不一致。');
    }
    const lightMapSize = input.resolution * input.resolution * 16;
    if (!Number.isSafeInteger(lightMapSize) || lightMapSize <= 0) {
      throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输入的分辨率无效。');
    }

    const expected = new Map<string, { kind: 'uv' | 'rgba'; size: number }>();
    const expectedNames = new Set<string>(['output.json']);
    let totalSize = manifestFile.file.size;
    for (const target of manifest.targets) {
      checkCancelled(signal);
      const source = inputTargets.get(target.targetId);
      if (!source || target.cornerCount !== source.geometry.cornerCount ||
          target.width !== input.resolution || target.height !== input.resolution) {
        throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出目标、角点数或尺寸与输入不一致。', target.targetId);
      }
      const uvSize = target.cornerCount * 8;
      if (!Number.isSafeInteger(uvSize) || uvSize <= 0) {
        throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出的角点数量无效。', target.targetId);
      }
      for (const [name, kind, size] of [
        [target.uvFile, 'uv', uvSize],
        [target.lightMapFile, 'rgba', lightMapSize]
      ] as const) {
        if (expectedNames.has(name)) throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出包含重复文件名。', name);
        if (size > maxTotalBytes - totalSize) throw new ApplicationError('BAKE_OUTPUT_TOO_LARGE', '烘焙输出总大小超过允许的限制。');
        totalSize += size;
        expectedNames.add(name);
        expected.set(name, { kind, size });
      }
    }

    const checkEntries = async (): Promise<void> => {
      await checkDirectories();
      const seen = new Set<string>();
      // POSIX 使用已打开的目录句柄；Windows 依赖目录前后的身份核对。
      const directory = await fs.opendir(`${outputAnchor}${path.sep}.`);
      for await (const entry of directory) {
        checkCancelled(signal);
        if (!expectedNames.has(entry.name)) {
          throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出包含额外文件或目录。', JSON.stringify(entry.name));
        }
        if (seen.has(entry.name)) throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出包含重复文件名。', entry.name);
        seen.add(entry.name);
      }
      for (const name of expectedNames) {
        if (!seen.has(name)) throw new ApplicationError('BAKE_INVALID_OUTPUT', '烘焙输出缺少文件。', name);
      }
      await checkDirectories();
    };

    await checkEntries();
    for (const [name, specification] of expected) {
      const validated = await readFile(name, specification.kind, specification.size, specification.size);
      files.push(validated.file);
    }
    await checkEntries();
    for (const snapshot of snapshots) {
      checkCancelled(signal);
      const current = await fs.lstat(path.join(outputPath, snapshot.name), { bigint: true });
      if (current.isSymbolicLink() || !current.isFile() || !sameSnapshot(snapshot.stat, current)) throw outputChanged(snapshot.name);
    }
    await checkDirectories();
    checkCancelled(signal);
    return { manifest, files };
  } catch (error) {
    primaryError = signal.aborted ? new ApplicationError('BAKE_CANCELLED', '烘焙已取消。') :
      error instanceof ApplicationError ? error :
        new ApplicationError('BAKE_OUTPUT_READ_FAILED', '无法读取或校验烘焙输出。', error instanceof Error ? error.message : String(error));
    throw primaryError;
  } finally {
    const closeErrors: string[] = [];
    try { await outputHandle?.close(); }
    catch (error) { closeErrors.push(`output：${error instanceof Error ? error.message : String(error)}`); }
    try { await stageHandle?.close(); }
    catch (error) { closeErrors.push(`stage：${error instanceof Error ? error.message : String(error)}`); }
    if (closeErrors.length) {
      const cause = primaryError ?? (signal.aborted ? new ApplicationError('BAKE_CANCELLED', '烘焙已取消。') :
        new ApplicationError('BAKE_OUTPUT_READ_FAILED', '无法关闭烘焙输出目录。'));
      throw new ApplicationError(cause.code, cause.message, [cause.detail, `关闭目录失败：${closeErrors.join('；')}`].filter(Boolean).join('；'), cause.retryable);
    }
    if (!primaryError) checkCancelled(signal);
  }
}
