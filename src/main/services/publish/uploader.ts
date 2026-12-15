import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { ApplicationError } from '../../../shared/errors';
import {
  DEFAULT_PUBLISH_CHUNK_BYTES,
  PUBLISH_ERROR_CODES,
  type DesktopBlobUploadProgress,
  type DesktopPublishCommitResponse,
  type DesktopPublishSessionInitResponse,
  type PublishOptions,
  type PublishPhase,
  type PublishProgress,
  type PublishReceipt
} from '../../../shared/publish';
import { PlatformDesktopClient, PlatformHttpError } from './client';
import type { ConnectionStore } from './connections';
import type { FrozenDocumentPayload, FrozenFileIdentity, FrozenPublishSnapshot } from './preflight';
import type { PublishResumeCheckpoint, ResumeStore } from './resume-store';

const MAX_CONCURRENT_CHUNKS = 3;

export interface UploadExecutionInput {
  operationId: string;
  projectId: string;
  profileId: string;
  baseUrl: string;
  expectedProjectRevision: number;
  versionName: string;
  remark: string;
  options: PublishOptions;
  resumeSessionId?: string;
  snapshot: FrozenPublishSnapshot;
  client: PlatformDesktopClient;
  connections: ConnectionStore;
  resumeStore: ResumeStore;
  signal: AbortSignal;
  onPhaseChange(phase: 'running' | 'committing'): void;
  onProgress(progress: PublishProgress): void;
}

function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_CANCELLED, '发布已取消。');
  }
}

function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

async function verifyFileIdentity(handle: fs.FileHandle, file: FrozenFileIdentity): Promise<void> {
  const [fdStat, pathStat] = await Promise.all([
    handle.stat({ bigint: true }),
    fs.lstat(file.sourcePath, { bigint: true })
  ]);
  if (
    !fdStat.isFile() ||
    pathStat.isSymbolicLink() ||
    fdStat.dev !== file.dev ||
    fdStat.ino !== file.ino ||
    pathStat.dev !== file.dev ||
    pathStat.ino !== file.ino ||
    Number(fdStat.size) !== file.size ||
    Number(fdStat.mtimeMs) !== file.mtimeMs ||
    Number(fdStat.ctimeMs) !== file.ctimeMs
  ) {
    throw new ApplicationError(
      PUBLISH_ERROR_CODES.PUBLISH_SOURCE_CHANGED,
      '本地资源文件在上传过程中发生变化，已中止发布以避免提交不一致快照。',
      file.relativePath
    );
  }
}

async function readChunkFromFile(
  handle: fs.FileHandle,
  file: FrozenFileIdentity,
  offset: number,
  length: number
): Promise<Buffer> {
  await verifyFileIdentity(handle, file);
  const buffer = Buffer.allocUnsafe(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled);
    if (!bytesRead) {
      throw new ApplicationError(
        PUBLISH_ERROR_CODES.PUBLISH_SOURCE_CHANGED,
        '读取资源分块时文件提前结束，文件可能已被修改。',
        file.relativePath
      );
    }
    filled += bytesRead;
  }
  await verifyFileIdentity(handle, file);
  return buffer;
}

async function runPool<T>(items: readonly T[], concurrency: number, signal: AbortSignal, worker: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  let failure: unknown = null;
  const slots = Math.min(Math.max(1, concurrency), items.length);
  const runners = Array.from({ length: slots }, async () => {
    while (cursor < items.length) {
      if (failure || signal.aborted) return;
      const index = cursor;
      cursor += 1;
      try {
        await worker(items[index]);
      } catch (error) {
        if (!failure) failure = error;
        return;
      }
    }
  });
  await Promise.all(runners);
  if (failure) throw failure;
  checkCancelled(signal);
}

export async function executePublishUpload(input: UploadExecutionInput): Promise<PublishReceipt> {
  const {
    operationId,
    projectId,
    profileId,
    baseUrl,
    expectedProjectRevision,
    versionName,
    remark,
    options,
    resumeSessionId,
    snapshot,
    client,
    connections,
    resumeStore,
    signal,
    onPhaseChange,
    onProgress
  } = input;

  if (!snapshot.manifest || !snapshot.report.canPublish) {
    const firstBlocking = snapshot.report.findings.find((item) => item.severity === 'blocking');
    throw new ApplicationError(
      firstBlocking?.code ?? 'PUBLISH_PREFLIGHT_BLOCKED',
      firstBlocking?.message ?? '本地预检存在阻断项，无法发起发布。',
      firstBlocking?.remediation
    );
  }

  const startedAt = Date.now();
  const manifest = snapshot.manifest;
  const remoteProjectId = snapshot.remoteProject.id;
  const totalBytes = snapshot.report.totalBytes;

  let completedBytes = 0;
  let skippedBytes = 0;
  let completedChunks = 0;
  let totalChunks = 0;

  const emitProgress = (phase: PublishPhase, message: string, currentFile?: string, cancellable = true) => {
    onProgress({
      operationId,
      projectId,
      phase,
      completedBytes: Math.min(completedBytes, totalBytes),
      totalBytes,
      skippedBytes: Math.min(skippedBytes, totalBytes),
      completedChunks,
      totalChunks,
      ...(currentFile ? { currentFile } : {}),
      cancellable,
      message
    });
  };

  checkCancelled(signal);
  emitProgress('initializing', '正在与中台初始化发布会话并核对 SHA-256 秒传清单…');

  // 检查是否可复用断点续传检查点
  const existingCheckpoint = await resumeStore.load(projectId, profileId);
  const canReuseCheckpoint = Boolean(
    existingCheckpoint &&
    existingCheckpoint.remoteProjectId.toLowerCase() === remoteProjectId.toLowerCase() &&
    existingCheckpoint.snapshotDigest === snapshot.snapshotDigest &&
    (!resumeSessionId || existingCheckpoint.sessionId.toLowerCase() === resumeSessionId.toLowerCase())
  );

  let idempotencyKey = canReuseCheckpoint ? existingCheckpoint!.idempotencyKey : randomUUID();
  let commitIdempotencyKey = canReuseCheckpoint ? existingCheckpoint!.commitIdempotencyKey : randomUUID();
  let initResponse: DesktopPublishSessionInitResponse;

  try {
    initResponse = await client.initSession(
      baseUrl,
      remoteProjectId,
      {
        idempotencyKey,
        expectedProjectRevision,
        options,
        manifest,
        requiredBlobs: snapshot.requiredBlobs
      },
      signal
    );
    if (['cancelled', 'failed', 'expired'].includes(initResponse.status)) {
      // 旧断点会话已失效，自动分配新幂等键重建会话
      idempotencyKey = randomUUID();
      commitIdempotencyKey = randomUUID();
      initResponse = await client.initSession(
        baseUrl,
        remoteProjectId,
        {
          idempotencyKey,
          expectedProjectRevision,
          options,
          manifest,
          requiredBlobs: snapshot.requiredBlobs
        },
        signal
      );
    }
  } catch (error) {
    if (error instanceof PlatformHttpError && error.code === PUBLISH_ERROR_CODES.IDEMPOTENCY_KEY_CONFLICT && canReuseCheckpoint) {
      idempotencyKey = randomUUID();
      commitIdempotencyKey = randomUUID();
      initResponse = await client.initSession(
        baseUrl,
        remoteProjectId,
        {
          idempotencyKey,
          expectedProjectRevision,
          options,
          manifest,
          requiredBlobs: snapshot.requiredBlobs
        },
        signal
      );
    } else {
      throw error;
    }
  }

  const sessionId = initResponse.sessionId;
  const chunkSize = initResponse.capabilities.chunkSizeBytes || DEFAULT_PUBLISH_CHUNK_BYTES;

  // 若断点命中已完成提交的会话，直接查询状态回读回执
  if (initResponse.status === 'committed') {
    const status = await client.getSessionStatus(baseUrl, remoteProjectId, sessionId, signal);
    if (status.release && status.projectRevision !== undefined) {
      await resumeStore.clear(projectId, profileId);
      const receipt: PublishReceipt = {
        operationId,
        projectId,
        profileId,
        remoteProjectId,
        release: status.release,
        projectRevision: status.projectRevision,
        webPreviewPath: status.release.webPreviewPath,
        uploadedBytes: 0,
        reusedBytes: totalBytes,
        durationMs: Math.max(0, Date.now() - startedAt)
      };
      emitProgress('completed', `版本 v${status.release.version} 已发布完成。`, undefined, false);
      return receipt;
    }
  }

  // 构建待传 Blob 索引（资产文件 + >32 MiB 分块文档）
  const chunkedDocsBySha = new Map<string, FrozenDocumentPayload>();
  for (const doc of snapshot.documents) {
    if (doc.uploadMode === 'blob_chunked') {
      chunkedDocsBySha.set(doc.sha256, doc);
    }
  }

  const existingSet = new Set(initResponse.existingBlobs.map((h) => h.toLowerCase()));
  for (const blob of snapshot.requiredBlobs) {
    if (existingSet.has(blob.sha256.toLowerCase())) {
      skippedBytes += blob.byteSize;
      completedBytes += blob.byteSize;
    }
  }

  const missingBlobs: DesktopBlobUploadProgress[] = initResponse.missingBlobs.filter(
    (blob) => blob.status !== 'verified'
  );

  // 计算总分块数和已收到分块数（来自服务端真实位图）
  const receivedChunksByBlob: Record<string, number[]> = {};
  const completedBlobsSet = new Set<string>(initResponse.existingBlobs);
  const uploadedDocsSet = new Set<string>();

  for (const blob of missingBlobs) {
    const received = [...new Set(blob.receivedChunks)].sort((a, b) => a - b);
    receivedChunksByBlob[blob.sha256] = received;
    totalChunks += blob.totalChunks;
    completedChunks += received.length;
    for (const chunkIdx of received) {
      const start = chunkIdx * blob.chunkSize;
      const len = Math.min(blob.chunkSize, Math.max(0, blob.byteSize - start));
      completedBytes += len;
      skippedBytes += len;
    }
  }

  const saveCheckpoint = async () => {
    const now = new Date().toISOString();
    const checkpoint: PublishResumeCheckpoint = {
      format: 'twin-studio/publish-resume',
      schemaVersion: 1,
      localProjectId: projectId,
      profileId,
      remoteProjectId,
      sessionId,
      idempotencyKey,
      commitIdempotencyKey,
      snapshotDigest: snapshot.snapshotDigest,
      expectedProjectRevision,
      createdAt: existingCheckpoint?.createdAt ?? now,
      updatedAt: now,
      completedChunks,
      totalChunks,
      receivedChunksByBlob,
      completedBlobs: [...completedBlobsSet],
      uploadedDocuments: [...uploadedDocsSet]
    };
    await resumeStore.save(checkpoint);
  };

  let uploadedBytes = 0;
  let committed = false;

  try {
    await saveCheckpoint();
    emitProgress(
      'uploading',
      missingBlobs.length > 0
        ? `已命中秒传 ${(skippedBytes / 1048576).toFixed(1)} MiB，正在流式上传 ${missingBlobs.length} 个新增资源对象…`
        : '全部二进制资产命中 SHA-256 秒传，正在提交场景与大屏文档…'
    );

    // 1. 逐个缺失 Blob 流式 4 MiB 分块上传（受控并发 <= 3，O(1) 内存 + TOCTOU 文件句柄校验）
    for (const blob of missingBlobs) {
      checkCancelled(signal);
      const effectiveChunkSize = blob.chunkSize || chunkSize;
      const receivedSet = new Set(receivedChunksByBlob[blob.sha256] ?? []);
      const pendingChunkIndices: number[] = [];
      for (let i = 0; i < blob.totalChunks; i += 1) {
        if (!receivedSet.has(i)) pendingChunkIndices.push(i);
      }

      const fileSource = snapshot.filesBySha256.get(blob.sha256);
      const docSource = chunkedDocsBySha.get(blob.sha256);
      if (!fileSource && !docSource) {
        throw new ApplicationError(
          PUBLISH_ERROR_CODES.PUBLISH_SOURCE_CHANGED,
          '发布会话请求的资源对象不在本地冻结快照中。',
          blob.sha256
        );
      }

      const label = fileSource ? fileSource.relativePath : `${docSource!.name} (${docSource!.docKind}.json)`;

      if (pendingChunkIndices.length > 0) {
        if (fileSource) {
          const handle = await fs.open(fileSource.sourcePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
          try {
            await verifyFileIdentity(handle, fileSource);
            let chunksSincePersist = 0;
            await runPool(pendingChunkIndices, MAX_CONCURRENT_CHUNKS, signal, async (chunkIndex) => {
              const offset = chunkIndex * effectiveChunkSize;
              const length = Math.min(effectiveChunkSize, fileSource.size - offset);
              const bytes = await readChunkFromFile(handle, fileSource, offset, length);
              const chunkDigest = sha256Hex(bytes);
              await client.uploadBlobChunk(
                baseUrl,
                remoteProjectId,
                sessionId,
                blob.sha256,
                chunkIndex,
                bytes,
                chunkDigest,
                signal
              );
              receivedSet.add(chunkIndex);
              receivedChunksByBlob[blob.sha256] = [...receivedSet].sort((a, b) => a - b);
              completedChunks += 1;
              completedBytes += length;
              uploadedBytes += length;
              chunksSincePersist += 1;
              emitProgress('uploading', `正在上传 ${label}（块 ${completedChunks}/${totalChunks}）`, label);
              if (chunksSincePersist >= 4) {
                chunksSincePersist = 0;
                await saveCheckpoint();
              }
            });
            await verifyFileIdentity(handle, fileSource);
          } finally {
            await handle.close();
          }
        } else if (docSource) {
          let chunksSincePersist = 0;
          await runPool(pendingChunkIndices, MAX_CONCURRENT_CHUNKS, signal, async (chunkIndex) => {
            const offset = chunkIndex * effectiveChunkSize;
            const length = Math.min(effectiveChunkSize, docSource.byteSize - offset);
            const slice = docSource.bytes.subarray(offset, offset + length);
            const chunkDigest = sha256Hex(slice);
            await client.uploadBlobChunk(
              baseUrl,
              remoteProjectId,
              sessionId,
              blob.sha256,
              chunkIndex,
              slice,
              chunkDigest,
              signal
            );
            receivedSet.add(chunkIndex);
            receivedChunksByBlob[blob.sha256] = [...receivedSet].sort((a, b) => a - b);
            completedChunks += 1;
            completedBytes += length;
            uploadedBytes += length;
            chunksSincePersist += 1;
            emitProgress('uploading', `正在分块上传大文档 ${label}（块 ${completedChunks}/${totalChunks}）`, label);
            if (chunksSincePersist >= 4) {
              chunksSincePersist = 0;
              await saveCheckpoint();
            }
          });
        }
      }

      emitProgress('uploading', `正在完成服务端校验与原子落盘：${label}`, label);
      await client.completeBlob(baseUrl, remoteProjectId, sessionId, blob.sha256, signal);
      completedBlobsSet.add(blob.sha256);
      await saveCheckpoint();
    }

    // 2. 上传或绑定所有缺失的场景与大屏文档（<=32 MiB 直传，>32 MiB 绑定已上传的 Blob 引用）
    const missingDocKeys = new Set(
      initResponse.missingDocuments.map((item) => `${item.docKind}:${item.docId.toLowerCase()}`)
    );
    for (const doc of snapshot.documents) {
      checkCancelled(signal);
      const key = `${doc.docKind}:${doc.remoteId.toLowerCase()}`;
      if (!missingDocKeys.has(key)) {
        if (doc.uploadMode === 'inline') {
          skippedBytes += doc.byteSize;
          completedBytes += doc.byteSize;
        }
        uploadedDocsSet.add(`${key}:${doc.sha256}`);
        continue;
      }

      const label = `${doc.docKind === 'scene' ? '场景' : '大屏'}「${doc.name}」`;
      emitProgress('uploading', `正在上传并校验${label}…`, label);

      if (doc.uploadMode === 'blob_chunked') {
        await client.bindChunkedDocument(
          baseUrl,
          remoteProjectId,
          sessionId,
          doc.docKind,
          doc.remoteId,
          {
            blobSha256: doc.sha256,
            byteSize: doc.byteSize,
            mediaKind: doc.mediaKind
          },
          signal
        );
      } else {
        await client.uploadInlineDocument(
          baseUrl,
          remoteProjectId,
          sessionId,
          doc.docKind,
          doc.remoteId,
          doc.bytes,
          doc.sha256,
          signal
        );
        completedBytes += doc.byteSize;
        uploadedBytes += doc.byteSize;
      }
      uploadedDocsSet.add(`${key}:${doc.sha256}`);
      await saveCheckpoint();
    }

    // 3. 锁外跨文档闭包、烘焙指纹与资产引用校验
    checkCancelled(signal);
    emitProgress('validating', '正在执行中台跨文档引用闭包与安全校验…');
    await client.validateSession(baseUrl, remoteProjectId, sessionId, signal);

    // 4. 进入不可取消的原子提交阶段（短事务 FOR UPDATE 落库）
    checkCancelled(signal);
    onPhaseChange('committing');
    emitProgress('committing', '正在原子提交发布版本（已进入提交阶段，不可取消）…', undefined, false);

    // 提交阶段不绑定用户取消 signal，避免中台已落库而客户端提前中止导致状态不明
    const commitResponse: DesktopPublishCommitResponse = await client.commitSession(
      baseUrl,
      remoteProjectId,
      sessionId,
      {
        commitIdempotencyKey,
        expectedProjectRevision,
        versionName: versionName.trim(),
        remark: remark.trim(),
        activateOnCommit: options.activateOnCommit,
        accessScope: options.accessScope
      }
    );
    committed = true;

    await resumeStore.clear(projectId, profileId);
    await connections.saveBinding({
      localProjectId: projectId,
      profileId,
      remoteProjectId,
      remoteProjectName: snapshot.remoteProject.name,
      remoteProjectCode: snapshot.remoteProject.code,
      lastReleaseVersion: commitResponse.release.version,
      lastPublishedAt: commitResponse.release.publishedAt,
      lastContentDigest: manifest.contentDigest,
      sceneIdMap: snapshot.sceneIdMap,
      dashboardIdMap: snapshot.dashboardIdMap
    });

    completedBytes = totalBytes;
    const receipt: PublishReceipt = {
      operationId,
      projectId,
      profileId,
      remoteProjectId,
      release: commitResponse.release,
      projectRevision: commitResponse.projectRevision,
      webPreviewPath: commitResponse.webPreviewPath,
      uploadedBytes,
      reusedBytes: Math.max(0, totalBytes - uploadedBytes),
      durationMs: Math.max(0, Date.now() - startedAt)
    };
    emitProgress('completed', `已成功发布版本 v${commitResponse.release.version}。`, undefined, false);
    return receipt;
  } catch (error) {
    const cancelled = error instanceof ApplicationError && error.code === PUBLISH_ERROR_CODES.PUBLISH_CANCELLED;
    if (cancelled && !committed) {
      await client.cancelSession(baseUrl, remoteProjectId, sessionId).catch(() => undefined);
      await resumeStore.clear(projectId, profileId).catch(() => undefined);
      emitProgress('cancelled', '已取消发布并清理中台暂存会话。', undefined, false);
    } else if (!committed) {
      // 源文件篡改时清理断点（快照已失效）；网络/磁盘错误保留断点以便一键续传
      if (error instanceof ApplicationError && error.code === PUBLISH_ERROR_CODES.PUBLISH_SOURCE_CHANGED) {
        await client.cancelSession(baseUrl, remoteProjectId, sessionId).catch(() => undefined);
        await resumeStore.clear(projectId, profileId).catch(() => undefined);
      }
      emitProgress('error', error instanceof Error ? error.message : '发布失败', undefined, false);
    }
    throw error;
  }
}
