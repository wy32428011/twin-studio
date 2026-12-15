import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { gltfModelParameterPack, modelParameterPack, resolveModelParameters } from '../../../engine/capabilities';
import { ApplicationError } from '../../../shared/errors';
import {
  MAX_SCRIPTS_PER_SCENE,
  type PlatformAssetSyncPreview,
  type PlatformAssetSyncPreviewItem,
  type PlatformAssetSyncRequest,
  type PlatformAssetSyncResult,
  type PlatformAssetSyncSceneUpgradeSummary,
  type RemoteProjectAssetItem,
  type RemoteProjectAssetKind
} from '../../../shared/publish';
import { ProjectAssetSchema, SceneDocumentSchema, normalizeName } from '../../../shared/schema';
import type { AssetManifest, ImportableAssetKind, JsonValue, ProjectAsset, SceneDocument } from '../../../shared/types';
import { containsAssetId } from '../../util/asset-references';
import { AssetStreamRegistry } from '../../util/asset-stream';
import {
  atomicWrite,
  cleanName,
  copyFileExclusive,
  digest,
  digestFile,
  ensureProjectDirectory,
  isMissing,
  jsonBytes,
  projectPath
} from '../../util/files';
import { imageDimensions } from '../../util/images';
import { rejectEmbeddedMqttCredentials, requireExplicitBindingTtl } from '../../util/scene-validation';
import { ProjectManager, type OpenProject } from '../projects';
import { readScene, validateAssets } from '../scenes';
import { PlatformDesktopClient } from './client';

const MAX_GLB_JSON_BYTES = 32 * 1024 * 1024;
const MAX_SCRIPT_BYTES = 64 * 1024;
const SCRIPT_HEADER_LINE = '// twin-studio:model-parameters-v1';

function mapRemoteKindToLocal(kind: RemoteProjectAssetKind): ImportableAssetKind {
  if (kind === 'combo') return 'model';
  return kind;
}

function isSupersededAsset(asset: ProjectAsset): boolean {
  return typeof asset.metadata.supersededByAssetId === 'string' && asset.metadata.supersededByAssetId.length > 0;
}

function findMatchingLocalAsset(assets: readonly ProjectAsset[], remote: RemoteProjectAssetItem): ProjectAsset | null {
  const localKind = mapRemoteKindToLocal(remote.kind);
  const remoteIdLower = remote.id.toLowerCase();

  const byRemoteMeta = assets.find(
    (asset) =>
      asset.kind === localKind &&
      !isSupersededAsset(asset) &&
      typeof asset.metadata.remoteAssetId === 'string' &&
      asset.metadata.remoteAssetId.toLowerCase() === remoteIdLower
  );
  if (byRemoteMeta) return byRemoteMeta;

  const byDirectId = assets.find(
    (asset) => asset.kind === localKind && !isSupersededAsset(asset) && asset.assetId.toLowerCase() === remoteIdLower
  );
  if (byDirectId) return byDirectId;

  const targetName = normalizeName(remote.name);
  const bySameName = assets.find(
    (asset) => asset.kind === localKind && !isSupersededAsset(asset) && normalizeName(asset.name) === targetName
  );
  return bySameName ?? null;
}

function primaryEntryFile(asset: ProjectAsset): ProjectAsset['files'][number] | undefined {
  return asset.files.find((f) => f.path === asset.entry) ?? asset.files[0];
}

function classifyRemoteAsset(
  local: ProjectAsset | null,
  remote: RemoteProjectAssetItem
): { action: 'create' | 'update' | 'unchanged'; bytesChanged: boolean; reason: string } {
  if (!local) {
    return { action: 'create', bytesChanged: true, reason: `本地未导入（中台 v${remote.revision}）` };
  }
  const entry = primaryEntryFile(local);
  const bytesChanged = !entry || entry.sha256 !== remote.sha256 || entry.size !== remote.byteSize;
  if (bytesChanged) {
    return { action: 'update', bytesChanged: true, reason: `文件内容已更新至 v${remote.revision}` };
  }
  const reasons: string[] = [];
  if (normalizeName(local.name) !== normalizeName(remote.name)) {
    reasons.push('资源名称已变更');
  }
  if ((remote.kind === 'model' || remote.kind === 'combo' || remote.kind === 'environment') && remote.sourceUnit && local.sourceUnit !== remote.sourceUnit) {
    reasons.push(`源单位变更为 ${remote.sourceUnit}`);
  }
  if (remote.kind === 'model') {
    const prevRemoteBound = typeof local.metadata.remoteBoundScriptAssetId === 'string'
      ? local.metadata.remoteBoundScriptAssetId.toLowerCase()
      : '';
    const nextRemoteBound = (remote.boundScriptAssetId ?? '').toLowerCase();
    if (prevRemoteBound !== nextRemoteBound) {
      reasons.push(nextRemoteBound ? '已新增或变更关联参数脚本' : '已解除关联参数脚本');
    }
  }
  if (reasons.length > 0) {
    return { action: 'update', bytesChanged: false, reason: reasons.join('；') };
  }
  return { action: 'unchanged', bytesChanged: false, reason: `已是最新（v${remote.revision}）` };
}

function sanitizeRemoteFileName(fileName: string, format: RemoteProjectAssetItem['format']): string {
  const base = path.posix.basename(fileName.replace(/\\/g, '/')).trim();
  const safeBase = base.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').replace(/^\.+/, '');
  const expectedExts = format === 'jpeg' ? ['.jpg', '.jpeg'] : [`.${format}`];
  const lower = safeBase.toLowerCase();
  if (safeBase.length > 0 && safeBase.length <= 128 && expectedExts.some((ext) => lower.endsWith(ext))) {
    return safeBase;
  }
  const stem = safeBase.replace(/\.[^.]+$/, '').slice(0, 80) || 'asset';
  return `${stem}.${format === 'jpeg' ? 'jpg' : format}`;
}

function checkNoExternalGltfUri(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) checkNoExternalGltfUri(item);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'uri') {
      if (typeof child !== 'string' || !/^data:/i.test(child)) {
        throw new ApplicationError('UNSAFE_GLTF_URI', '中台同步的 GLB 包含非内嵌外部 URI，已拒绝入库。');
      }
    } else {
      checkNoExternalGltfUri(child);
    }
  }
}

function inspectGlbBuffer(buffer: Buffer, extractParameterPack: boolean): ReturnType<typeof gltfModelParameterPack> {
  if (
    buffer.byteLength < 20 ||
    buffer.readUInt32LE(0) !== 0x46546c67 ||
    buffer.readUInt32LE(4) !== 2 ||
    buffer.readUInt32LE(8) !== buffer.byteLength
  ) {
    throw new ApplicationError('INVALID_GLB', '同步下载的 GLB 文件头或长度无效。');
  }
  const jsonLen = buffer.readUInt32LE(12);
  if (buffer.readUInt32LE(16) !== 0x4e4f534a || jsonLen <= 0 || jsonLen > MAX_GLB_JSON_BYTES || 20 + jsonLen > buffer.byteLength) {
    throw new ApplicationError('INVALID_GLB', '同步下载的 GLB JSON 数据块无效或过大。');
  }
  let doc: unknown;
  try {
    doc = JSON.parse(buffer.subarray(20, 20 + jsonLen).toString('utf8').replace(/[\u0000\s]+$/, ''));
  } catch (error) {
    throw new ApplicationError('INVALID_GLB', 'GLB JSON 数据块解析失败。', error instanceof Error ? error.message : undefined);
  }
  const version = (doc as { asset?: { version?: unknown } } | null)?.asset?.version;
  if (typeof version !== 'string' || !/^2(?:\.|$)/.test(version)) {
    throw new ApplicationError('UNSUPPORTED_GLTF', '仅支持 GLB 2.0 模型资源。');
  }
  checkNoExternalGltfUri(doc);
  if (!extractParameterPack) return null;
  try {
    return gltfModelParameterPack(doc);
  } catch (error) {
    throw new ApplicationError('INVALID_MODEL_PARAMETERS', '模型参数声明契约无效。', error instanceof Error ? error.message : undefined);
  }
}

function validateScriptBuffer(buffer: Buffer, assetName: string): void {
  if (buffer.byteLength < 1 || buffer.byteLength > MAX_SCRIPT_BYTES) {
    throw new ApplicationError('INVALID_MODEL_SCRIPT', `参数脚本「${assetName}」超出 64 KiB 大小上限。`);
  }
  if (buffer.includes(0)) {
    throw new ApplicationError('INVALID_MODEL_SCRIPT', `参数脚本「${assetName}」包含非法空字节。`);
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new ApplicationError('INVALID_MODEL_SCRIPT', `参数脚本「${assetName}」不是有效的 UTF-8 文本。`);
  }
  const normalized = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const nl = normalized.indexOf('\n');
  const firstLine = (nl >= 0 ? normalized.slice(0, nl) : normalized).replace(/\r$/, '');
  if (firstLine !== SCRIPT_HEADER_LINE) {
    throw new ApplicationError('INVALID_MODEL_SCRIPT', `参数脚本「${assetName}」首行必须声明 ${SCRIPT_HEADER_LINE}。`);
  }
}

function chooseUniqueAssetName(
  desiredRaw: string,
  kind: ProjectAsset['kind'],
  takenNames: Set<string>
): string {
  const base = cleanName(desiredRaw);
  if (!takenNames.has(`${kind}:${normalizeName(base)}`)) {
    takenNames.add(`${kind}:${normalizeName(base)}`);
    return base;
  }
  let suffix = 2;
  while (takenNames.has(`${kind}:${normalizeName(`${base} (${suffix})`)}`)) {
    suffix += 1;
  }
  const candidate = `${base} (${suffix})`;
  takenNames.add(`${kind}:${normalizeName(candidate)}`);
  return candidate;
}

export async function previewPlatformAssetSync(options: {
  manager: ProjectManager;
  client: PlatformDesktopClient;
  projectId: string;
  profileId: string;
  baseUrl: string;
  remoteProjectId: string;
  signal?: AbortSignal;
}): Promise<PlatformAssetSyncPreview> {
  const localAssets = await options.manager.run(async () => {
    const project = options.manager.getOpenProject(options.projectId);
    await options.manager.readProject(project);
    const manifest = await options.manager.readManifest(project);
    return manifest.assets;
  });

  const remoteData = await options.client.listProjectAssets(
    options.baseUrl,
    options.remoteProjectId,
    undefined,
    options.signal
  );

  const remoteById = new Map<string, RemoteProjectAssetItem>();
  for (const item of remoteData.items) {
    remoteById.set(item.id.toLowerCase(), item);
  }

  const previewItems: PlatformAssetSyncPreviewItem[] = remoteData.items.map((remote) => {
    const local = findMatchingLocalAsset(localAssets, remote);
    const status = classifyRemoteAsset(local, remote);
    const entry = local ? primaryEntryFile(local) : undefined;
    const boundRemote = remote.boundScriptAssetId ? remoteById.get(remote.boundScriptAssetId.toLowerCase()) : undefined;
    return {
      remote,
      action: status.action,
      localAssetId: local?.assetId ?? null,
      localName: local?.name ?? null,
      localSha256: entry?.sha256 ?? null,
      remoteBoundScriptName: boundRemote?.name ?? null,
      reason: status.reason
    };
  });

  return {
    projectId: options.projectId,
    profileId: options.profileId,
    remoteProjectId: options.remoteProjectId,
    remoteProjectRevision: remoteData.projectRevision,
    items: previewItems
  };
}

interface StagedRemoteDownload {
  remote: RemoteProjectAssetItem;
  localKind: ImportableAssetKind;
  safeFileName: string;
  stagedFilePath: string;
  sha256: string;
  byteSize: number;
  parameterPack: ReturnType<typeof gltfModelParameterPack>;
  dimensions: { width: number; height: number } | null;
}

export async function executePlatformAssetSync(options: {
  manager: ProjectManager;
  streams: AssetStreamRegistry;
  hasHistoricalAssetReferences?: (projectId: string, assetId: string) => Promise<boolean>;
  client: PlatformDesktopClient;
  baseUrl: string;
  request: PlatformAssetSyncRequest;
  signal?: AbortSignal;
}): Promise<PlatformAssetSyncResult> {
  const { manager, streams, hasHistoricalAssetReferences, client, baseUrl, request, signal } = options;

  // 1. 预检本地可写性与未保存草稿状态，并读取当前资产快照决定需下载集合
  const precheck = await manager.run(async () => {
    const project = manager.getOpenProject(request.projectId);
    manager.requireWritable(project);
    manager.assertNotDirty();
    await manager.readProject(project);
    const manifest = await manager.readManifest(project);
    return { rootPath: project.session.rootPath, assets: manifest.assets };
  });

  const remoteData = await client.listProjectAssets(baseUrl, request.remoteProjectId, undefined, signal);
  const remoteById = new Map<string, RemoteProjectAssetItem>();
  for (const item of remoteData.items) {
    remoteById.set(item.id.toLowerCase(), item);
  }

  // 计算目标远端资源集合
  const targetRemoteIds = new Set<string>();
  if (request.assetIds && request.assetIds.length > 0) {
    for (const rawId of request.assetIds) {
      const key = rawId.toLowerCase();
      const item = remoteById.get(key);
      if (item) {
        targetRemoteIds.add(key);
        if (request.includeBoundScripts && item.boundScriptAssetId) {
          const boundKey = item.boundScriptAssetId.toLowerCase();
          if (remoteById.has(boundKey)) targetRemoteIds.add(boundKey);
        }
      }
    }
  } else {
    // 默认同步全部模型与参数脚本（以及其它已有变更项）
    for (const item of remoteData.items) {
      const key = item.id.toLowerCase();
      targetRemoteIds.add(key);
      if (request.includeBoundScripts && item.boundScriptAssetId) {
        const boundKey = item.boundScriptAssetId.toLowerCase();
        if (remoteById.has(boundKey)) targetRemoteIds.add(boundKey);
      }
    }
  }

  // 脚本排在最前，确保模型绑定关系能一次性解析到最新的本地脚本 ID
  const selectedRemotes = [...targetRemoteIds]
    .map((id) => remoteById.get(id)!)
    .filter(Boolean)
    .sort((a, b) => (a.kind === 'script' ? 0 : 1) - (b.kind === 'script' ? 0 : 1));

  // 2. 在项目锁外将需要新字节的资源全部下载到 .twin/recovery/sync-staging/<opId> 并做严格深度校验
  const stageOpId = randomUUID();
  const stageRootRel = `.twin/recovery/sync-staging/${stageOpId}`;
  await ensureProjectDirectory(precheck.rootPath, '.twin/recovery/sync-staging');
  const stageRootAbs = await projectPath(precheck.rootPath, stageRootRel, true);
  await fs.mkdir(stageRootAbs, { recursive: true });

  const stagedDownloads = new Map<string, StagedRemoteDownload>();
  try {
    for (const remote of selectedRemotes) {
      const localMatch = findMatchingLocalAsset(precheck.assets, remote);
      const status = classifyRemoteAsset(localMatch, remote);
      if (!status.bytesChanged) continue;

      const localKind = mapRemoteKindToLocal(remote.kind);
      const safeFileName = sanitizeRemoteFileName(remote.fileName, remote.format);
      const itemStageDir = path.join(stageRootAbs, remote.id.toLowerCase());
      await fs.mkdir(itemStageDir, { recursive: true });
      const stagedFilePath = path.join(itemStageDir, safeFileName);

      const bytes = await client.downloadProjectAsset(
        baseUrl,
        request.remoteProjectId,
        remote.id,
        remote.revision,
        remote.sha256,
        remote.byteSize,
        signal
      );

      let parameterPack: ReturnType<typeof gltfModelParameterPack> = null;
      if (localKind === 'model' || localKind === 'environment') {
        parameterPack = inspectGlbBuffer(bytes, localKind === 'model');
      } else if (localKind === 'script') {
        validateScriptBuffer(bytes, remote.name);
      }

      await fs.writeFile(stagedFilePath, bytes, { flag: 'wx' });
      const verified = await digestFile(stagedFilePath);
      if (verified.sha256 !== remote.sha256 || verified.size !== remote.byteSize) {
        throw new ApplicationError('CHECKSUM_MISMATCH', `资源「${remote.name}」落盘校验和与中台不一致。`);
      }

      let dimensions: { width: number; height: number } | null = null;
      if (localKind === 'skybox' || localKind === 'image') {
        dimensions = await imageDimensions(stagedFilePath);
      }

      stagedDownloads.set(remote.id.toLowerCase(), {
        remote,
        localKind,
        safeFileName,
        stagedFilePath,
        sha256: verified.sha256,
        byteSize: verified.size,
        parameterPack,
        dimensions
      });
    }

    // 3. 进入项目独占队列，在单事务内原子入库新资产、升级全场景模型与脚本、归档被取代的旧资产包
    return await manager.run(async () => {
      const project = manager.getOpenProject(request.projectId);
      manager.requireWritable(project);
      manager.assertNotDirty();
      const projectDoc = await manager.readProject(project);
      const manifest = await manager.readManifest(project);

      let createdCount = 0;
      let updatedCount = 0;
      let unchangedCount = 0;

      // 建立当前资产可变工作表
      const workingAssets = new Map<string, ProjectAsset>(
        manifest.assets.map((asset) => [asset.assetId, structuredClone(asset)])
      );
      const usedAssetIdsLower = new Set<string>(manifest.assets.map((a) => a.assetId.toLowerCase()));

      // 记录远端 assetId -> 同步后最新本地 ProjectAsset
      const remoteToLatestLocal = new Map<string, ProjectAsset>();
      for (const remote of remoteData.items) {
        const matched = findMatchingLocalAsset([...workingAssets.values()], remote);
        if (matched) remoteToLatestLocal.set(remote.id.toLowerCase(), matched);
      }

      // 记录 oldLocalAssetId -> 替换后的新 ProjectAsset（仅当文件字节更新生成新包 ID 时产生）
      const assetReplacement = new Map<string, ProjectAsset>();
      // 记录模型最新关联脚本：modelLocalAssetId -> { scriptAssetId, previousBoundIds }
      const modelDesiredScripts = new Map<string, { scriptAssetId: string; previousBoundIds: Set<string> }>();

      const newPackagesToCreate: Array<{
        asset: ProjectAsset;
        stagedFilePath: string;
        destinationRelative: string;
      }> = [];

      // 先计算将要被取代的旧资产 ID 集合，以便名称去重时允许新版本沿用旧版本的干净名称
      const pendingSupersededOldIds = new Set<string>();
      for (const remote of selectedRemotes) {
        const matched = findMatchingLocalAsset([...workingAssets.values()], remote);
        const status = classifyRemoteAsset(matched, remote);
        if (matched && status.action === 'update' && status.bytesChanged) {
          pendingSupersededOldIds.add(matched.assetId);
        }
      }

      const takenNames = new Set<string>();
      for (const asset of workingAssets.values()) {
        if (!pendingSupersededOldIds.has(asset.assetId)) {
          takenNames.add(`${asset.kind}:${normalizeName(asset.name)}`);
        }
      }

      const nowIso = new Date().toISOString();

      for (const remote of selectedRemotes) {
        const remoteKey = remote.id.toLowerCase();
        const localKind = mapRemoteKindToLocal(remote.kind);
        const matched = findMatchingLocalAsset([...workingAssets.values()], remote);
        const status = classifyRemoteAsset(matched, remote);

        const resolvedBoundLocalScript =
          localKind === 'model' && remote.boundScriptAssetId
            ? remoteToLatestLocal.get(remote.boundScriptAssetId.toLowerCase()) ?? null
            : null;
        const resolvedBoundLocalScriptId =
          resolvedBoundLocalScript && resolvedBoundLocalScript.kind === 'script'
            ? resolvedBoundLocalScript.assetId
            : null;

        const prevBoundIds = new Set<string>();
        if (matched) {
          if (typeof matched.metadata.boundScriptAssetId === 'string' && matched.metadata.boundScriptAssetId) {
            prevBoundIds.add(matched.metadata.boundScriptAssetId);
          }
          for (const [oldScriptId, newScript] of assetReplacement.entries()) {
            if (newScript.kind === 'script' && prevBoundIds.has(oldScriptId)) {
              prevBoundIds.add(newScript.assetId);
            }
            if (resolvedBoundLocalScriptId && newScript.assetId === resolvedBoundLocalScriptId) {
              prevBoundIds.add(oldScriptId);
            }
          }
        }

        if (status.action === 'unchanged' && matched) {
          unchangedCount += 1;
          // 如果模型自身没变，但它关联的脚本刚刚升级成了新 assetId，同步刷新模型 metadata.boundScriptAssetId
          if (
            localKind === 'model' &&
            resolvedBoundLocalScriptId &&
            matched.metadata.boundScriptAssetId !== resolvedBoundLocalScriptId
          ) {
            const refreshed: ProjectAsset = {
              ...matched,
              metadata: {
                ...matched.metadata,
                boundScriptAssetId: resolvedBoundLocalScriptId
              }
            };
            workingAssets.set(matched.assetId, refreshed);
            remoteToLatestLocal.set(remoteKey, refreshed);
          } else {
            remoteToLatestLocal.set(remoteKey, matched);
          }
          if (localKind === 'model' && resolvedBoundLocalScriptId) {
            modelDesiredScripts.set(matched.assetId, {
              scriptAssetId: resolvedBoundLocalScriptId,
              previousBoundIds: prevBoundIds
            });
          }
          continue;
        }

        if (status.action === 'update' && !status.bytesChanged && matched) {
          // 仅元数据/名称/单位/绑定脚本更新，文件字节未变，原地更新 manifest 条目
          if (normalizeName(matched.name) !== normalizeName(remote.name)) {
            takenNames.delete(`${matched.kind}:${normalizeName(matched.name)}`);
          } else {
            takenNames.delete(`${matched.kind}:${normalizeName(matched.name)}`);
          }
          const finalName = chooseUniqueAssetName(remote.name, localKind, takenNames);
          const nextMeta: Record<string, JsonValue> = {
            ...matched.metadata,
            remoteProfileId: request.profileId,
            remoteProjectId: request.remoteProjectId,
            remoteAssetId: remote.id,
            remoteRevision: remote.revision
          };
          if (remote.boundScriptAssetId) {
            nextMeta.remoteBoundScriptAssetId = remote.boundScriptAssetId;
          } else {
            delete nextMeta.remoteBoundScriptAssetId;
          }
          if (resolvedBoundLocalScriptId) {
            nextMeta.boundScriptAssetId = resolvedBoundLocalScriptId;
          } else {
            delete nextMeta.boundScriptAssetId;
          }

          const updatedAsset = ProjectAssetSchema.parse({
            ...matched,
            name: finalName,
            sourceUnit:
              localKind === 'model' || localKind === 'environment'
                ? (remote.sourceUnit || matched.sourceUnit)
                : matched.sourceUnit,
            metadata: nextMeta
          });
          workingAssets.set(updatedAsset.assetId, updatedAsset);
          remoteToLatestLocal.set(remoteKey, updatedAsset);
          updatedCount += 1;

          if (localKind === 'model' && resolvedBoundLocalScriptId) {
            modelDesiredScripts.set(updatedAsset.assetId, {
              scriptAssetId: resolvedBoundLocalScriptId,
              previousBoundIds: prevBoundIds
            });
          }
          continue;
        }

        // 需要落盘新资产包（create 或 文件字节已更新的 update）
        const staged = stagedDownloads.get(remoteKey);
        if (!staged) {
          throw new ApplicationError('SYNC_STAGING_MISSING', `资源「${remote.name}」暂存文件缺失，同步未提交。`);
        }

        let newAssetId: string;
        if (!matched && !usedAssetIdsLower.has(remoteKey)) {
          newAssetId = remote.id.toLowerCase();
        } else {
          newAssetId = randomUUID();
        }
        usedAssetIdsLower.add(newAssetId.toLowerCase());

        const finalName = chooseUniqueAssetName(remote.name, localKind, takenNames);
        const prefix = `assets/packages/${newAssetId}`;
        const entryRelative = `${prefix}/${staged.safeFileName}`;
        const nextMeta: Record<string, JsonValue> = {
          sourceName: staged.safeFileName,
          remoteProfileId: request.profileId,
          remoteProjectId: request.remoteProjectId,
          remoteAssetId: remote.id,
          remoteRevision: remote.revision
        };
        if (localKind === 'model' || localKind === 'environment') {
          nextMeta.unitSpecifiedByUser = true;
        }
        if (staged.parameterPack) {
          nextMeta.modelParameterPack = staged.parameterPack;
        }
        if (staged.dimensions) {
          nextMeta.width = staged.dimensions.width;
          nextMeta.height = staged.dimensions.height;
          if (localKind === 'skybox') nextMeta.projection = 'equirectangular';
        }
        if (remote.boundScriptAssetId) {
          nextMeta.remoteBoundScriptAssetId = remote.boundScriptAssetId;
        }
        if (resolvedBoundLocalScriptId) {
          nextMeta.boundScriptAssetId = resolvedBoundLocalScriptId;
        }

        const nextAsset = ProjectAssetSchema.parse({
          assetId: newAssetId,
          name: finalName,
          kind: localKind,
          entry: entryRelative,
          files: [{ path: entryRelative, size: staged.byteSize, sha256: staged.sha256 }],
          createdAt: nowIso,
          sourceUnit:
            localKind === 'model' || localKind === 'environment'
              ? ((remote.sourceUnit || 'm') as ProjectAsset['sourceUnit'])
              : 'm',
          metadata: nextMeta
        });

        newPackagesToCreate.push({
          asset: nextAsset,
          stagedFilePath: staged.stagedFilePath,
          destinationRelative: entryRelative
        });
        workingAssets.set(nextAsset.assetId, nextAsset);
        remoteToLatestLocal.set(remoteKey, nextAsset);

        if (matched) {
          assetReplacement.set(matched.assetId, nextAsset);
          updatedCount += 1;
        } else {
          createdCount += 1;
        }

        if (localKind === 'model' && resolvedBoundLocalScriptId) {
          modelDesiredScripts.set(nextAsset.assetId, {
            scriptAssetId: resolvedBoundLocalScriptId,
            previousBoundIds: prevBoundIds
          });
        }
      }

      // 准备场景自动升级（先在内存中计算并校验全部变更场景，确保 100% 合法后再开启落盘事务）
      const sceneUpgrades: PlatformAssetSyncSceneUpgradeSummary[] = [];
      const preparedScenes: Array<{
        sceneId: string;
        scenePath: string;
        expectedHash: string;
        document: SceneDocument;
      }> = [];
      let totalUpgradedEntities = 0;
      let totalUpgradedScripts = 0;

      if (request.upgradeScenesToLatest && (assetReplacement.size > 0 || modelDesiredScripts.size > 0)) {
        const candidateAssetList = [...workingAssets.values()];

        for (const summary of projectDoc.scenes) {
          const originalScene = await readScene(project, summary.sceneId, true);
          const expectedHash = project.sceneHashes.get(summary.sceneId) ?? null;
          if (!expectedHash) {
            throw new ApplicationError('FILE_CONFLICT', `无法确认场景「${summary.name}」基线摘要。`);
          }

          const draft = structuredClone(originalScene);
          let upgradedModelEntities = 0;
          let upgradedScriptBindings = 0;
          let upgradedEnvironmentModel = false;

          // 1) 环境模型与天空盒/环境贴图升级
          if (draft.environment.modelAssetId && assetReplacement.has(draft.environment.modelAssetId)) {
            const replacement = assetReplacement.get(draft.environment.modelAssetId)!;
            if (replacement.kind === 'model' || replacement.kind === 'environment') {
              draft.environment.modelAssetId = replacement.assetId;
              upgradedEnvironmentModel = true;
            }
          }
          if (
            (draft.environment.background.kind === 'equirectangular' || draft.environment.background.kind === 'cubemap') &&
            assetReplacement.has(draft.environment.background.assetId)
          ) {
            draft.environment.background.assetId = assetReplacement.get(draft.environment.background.assetId)!.assetId;
          }
          if (draft.environment.illumination.kind === 'asset' && assetReplacement.has(draft.environment.illumination.assetId)) {
            draft.environment.illumination.assetId = assetReplacement.get(draft.environment.illumination.assetId)!.assetId;
          }

          // 先统计当前场景中已绑定脚本的模型实体数（遵守单场景最多 8 个脚本实体的运行与发布边界）
          let activeScriptEntities = draft.entities.filter(
            (e) => e.kind === 'model' && typeof e.parameters.scriptAssetId === 'string' && e.parameters.scriptAssetId.length > 0
          ).length;

          // 2) 遍历场景实体：升级旧模型 assetId（保留兼容静态变形参数）与旧脚本 scriptAssetId，并应用模型最新关联脚本
          for (const entity of draft.entities) {
            if (entity.assetId && assetReplacement.has(entity.assetId)) {
              const nextAsset = assetReplacement.get(entity.assetId)!;
              entity.assetId = nextAsset.assetId;
              upgradedModelEntities += 1;

              if (entity.kind === 'model') {
                const resolved = resolveModelParameters(nextAsset, entity.parameters.modelParameters, candidateAssetList);
                if (Object.keys(resolved.compatible).length > 0) {
                  entity.parameters.modelParameters = resolved.compatible;
                } else {
                  delete entity.parameters.modelParameters;
                }
              }
            }

            if (entity.kind === 'model') {
              const currentModel = entity.assetId ? workingAssets.get(entity.assetId) : undefined;
              const supportsParameters = Boolean(currentModel && modelParameterPack(currentModel));
              const currentScriptId = typeof entity.parameters.scriptAssetId === 'string' ? entity.parameters.scriptAssetId : '';

              if (currentScriptId && assetReplacement.has(currentScriptId)) {
                const nextScript = assetReplacement.get(currentScriptId)!;
                if (nextScript.kind === 'script' && supportsParameters) {
                  entity.parameters.scriptAssetId = nextScript.assetId;
                  upgradedScriptBindings += 1;
                } else if (!supportsParameters) {
                  delete entity.parameters.scriptAssetId;
                  activeScriptEntities = Math.max(0, activeScriptEntities - 1);
                }
              }

              // 若模型在中台关联了默认参数脚本，且该模型具备参数声明包：为未绑定或绑了旧关联脚本的实例自动挂载最新脚本
              if (supportsParameters && entity.assetId && modelDesiredScripts.has(entity.assetId)) {
                const desired = modelDesiredScripts.get(entity.assetId)!;
                const afterReplaceScriptId =
                  typeof entity.parameters.scriptAssetId === 'string' ? entity.parameters.scriptAssetId : '';
                if (!afterReplaceScriptId) {
                  if (activeScriptEntities < MAX_SCRIPTS_PER_SCENE) {
                    entity.parameters.scriptAssetId = desired.scriptAssetId;
                    activeScriptEntities += 1;
                    upgradedScriptBindings += 1;
                  }
                } else if (
                  afterReplaceScriptId !== desired.scriptAssetId &&
                  desired.previousBoundIds.has(afterReplaceScriptId)
                ) {
                  entity.parameters.scriptAssetId = desired.scriptAssetId;
                  upgradedScriptBindings += 1;
                }
              }
            }
          }

          if (upgradedModelEntities > 0 || upgradedScriptBindings > 0 || upgradedEnvironmentModel) {
            draft.revision = originalScene.revision + 1;
            draft.modifiedAt = nowIso;
            rejectEmbeddedMqttCredentials(draft);
            requireExplicitBindingTtl(draft);
            const validated = SceneDocumentSchema.parse(draft);

            preparedScenes.push({
              sceneId: summary.sceneId,
              scenePath: summary.path,
              expectedHash,
              document: validated
            });
            sceneUpgrades.push({
              sceneId: summary.sceneId,
              sceneName: summary.name,
              upgradedModelEntities,
              upgradedScriptBindings,
              upgradedEnvironmentModel
            });
            totalUpgradedEntities += upgradedModelEntities;
            totalUpgradedScripts += upgradedScriptBindings;
          }
        }
      }

      if (newPackagesToCreate.length === 0 && updatedCount === 0 && preparedScenes.length === 0) {
        return {
          projectId: request.projectId,
          remoteProjectId: request.remoteProjectId,
          createdCount: 0,
          updatedCount: 0,
          unchangedCount,
          upgradedSceneCount: 0,
          upgradedEntityCount: 0,
          upgradedScriptCount: 0,
          sceneUpgrades: []
        };
      }

      // 检查所有未修改的场景和升级后的场景是否仍引用了被取代的旧资产
      const preparedBySceneId = new Map(preparedScenes.map((s) => [s.sceneId, s.document]));
      const allLatestScenes: SceneDocument[] = [];
      for (const summary of projectDoc.scenes) {
        const doc = preparedBySceneId.get(summary.sceneId) ?? (await readScene(project, summary.sceneId, true));
        allLatestScenes.push(doc);
      }

      const removableOldIds: string[] = [];
      for (const [oldId, newAsset] of assetReplacement.entries()) {
        const oldAsset = workingAssets.get(oldId);
        if (!oldAsset) continue;

        const usedInAnyScene = allLatestScenes.some((sc) => containsAssetId(sc, oldId));
        const usedInOtherAsset = [...workingAssets.values()].some(
          (a) => a.assetId !== oldId && containsAssetId(a.metadata, oldId)
        );
        const usedInHistory = hasHistoricalAssetReferences
          ? await hasHistoricalAssetReferences(request.projectId, oldId)
          : true;
        const streamBusy = streams.hasActive(request.projectId, oldId);

        if (!usedInAnyScene && !usedInOtherAsset && !usedInHistory && !streamBusy) {
          workingAssets.delete(oldId);
          removableOldIds.push(oldId);
        } else {
          // 仍有历史版本或未升级场景引用，保留旧包并改名为不冲突的历史归档名称
          const archiveName = chooseUniqueAssetName(
            `${oldAsset.name}（历史版本 ${oldId.slice(0, 6)}）`,
            oldAsset.kind,
            takenNames
          );
          workingAssets.set(
            oldId,
            ProjectAssetSchema.parse({
              ...oldAsset,
              name: archiveName,
              metadata: {
                ...oldAsset.metadata,
                supersededByAssetId: newAsset.assetId
              }
            })
          );
        }
      }

      const finalAssets = [...workingAssets.values()];
      const nextManifestCandidate: AssetManifest = {
        ...manifest,
        assets: finalAssets
      };

      // 开启正式文件事务，按“写新包 -> 更新 manifest -> 校验并原子更新各场景 -> 归档无引用旧包 -> 结束事务”执行
      const tx = await manager.beginTransaction(project, 'sync-platform-assets', {
        remoteProjectId: request.remoteProjectId,
        newAssetIds: newPackagesToCreate.map((item) => item.asset.assetId),
        upgradedSceneIds: preparedScenes.map((item) => item.sceneId),
        removableOldIds,
        baseManifestRevision: manifest.revision
      });

      await ensureProjectDirectory(project.session.rootPath, 'assets/packages');
      for (const pkg of newPackagesToCreate) {
        const pkgDir = await projectPath(project.session.rootPath, `assets/packages/${pkg.asset.assetId}`, true);
        await fs.mkdir(pkgDir, { recursive: true });
        const destAbs = await projectPath(project.session.rootPath, pkg.destinationRelative, true);
        await copyFileExclusive(pkg.stagedFilePath, destAbs);
        const verifyCopied = await digestFile(destAbs);
        if (verifyCopied.sha256 !== pkg.asset.files[0].sha256 || verifyCopied.size !== pkg.asset.files[0].size) {
          throw new ApplicationError('CHECKSUM_MISMATCH', `写入资产包「${pkg.asset.name}」后摘要校验失败。`);
        }
      }

      const savedManifest = await manager.updateManifest(project, nextManifestCandidate);

      for (const prepared of preparedScenes) {
        await validateAssets(project, savedManifest, prepared.document, true);
        const bytes = jsonBytes(prepared.document);
        const nextHash = await atomicWrite(project.session.rootPath, prepared.scenePath, bytes, prepared.expectedHash);
        project.sceneHashes.set(prepared.sceneId, nextHash);
        project.sceneMetadata.set(prepared.sceneId, {
          hash: nextHash,
          modifiedAt: prepared.document.modifiedAt
        });
      }

      if (removableOldIds.length > 0) {
        await ensureProjectDirectory(project.session.rootPath, '.twin/recovery/superseded-assets');
        for (const oldId of removableOldIds) {
          try {
            const oldDir = await projectPath(project.session.rootPath, `assets/packages/${oldId}`);
            const archiveDir = await projectPath(
              project.session.rootPath,
              `.twin/recovery/superseded-assets/${oldId}-${randomUUID()}`,
              true
            );
            await fs.rename(oldDir, archiveDir);
          } catch (error) {
            if (!isMissing(error)) {
              // 若此刻视口刚打开旧文件流句柄导致 Windows rename EPERM，保留磁盘目录即可（manifest 已更新为新包）
            }
          }
        }
      }

      await manager.finishTransaction(project, tx);

      return {
        projectId: request.projectId,
        remoteProjectId: request.remoteProjectId,
        createdCount,
        updatedCount,
        unchangedCount,
        upgradedSceneCount: sceneUpgrades.length,
        upgradedEntityCount: totalUpgradedEntities,
        upgradedScriptCount: totalUpgradedScripts,
        sceneUpgrades
      };
    });
  } finally {
    await fs.rm(stageRootAbs, { recursive: true, force: true }).catch(() => undefined);
  }
}
