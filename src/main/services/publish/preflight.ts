import { app } from 'electron';
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { assertSceneSupported } from '../../../engine/capabilities';
import { BakeResultSchema, bakeSourceFingerprint } from '../../../shared/bake';
import { DashboardDocumentSchema, type DashboardDocument } from '../../../shared/dashboard';
import {
  FORBIDDEN_CONTROL_DASHBOARD_TYPES,
  SAFE_STATIC_DASHBOARD_TYPES,
  SCENE_LINKED_EXTRA_DASHBOARD_TYPES,
  SCENE_LINKED_RULE_ACTIONS,
  dashboardWidgetKey,
  hasDashboardPageOrDocSceneBinding,
  hasSwitchDashboardAction
} from '../../../shared/dashboard-policy';
import { ApplicationError } from '../../../shared/errors';
import {
  DEFAULT_PUBLISH_CHUNK_BYTES,
  INLINE_DOCUMENT_MAX_BYTES,
  MAX_RELEASE_FILES,
  PUBLISH_ERROR_CODES,
  PUBLISH_PROTOCOL_VERSION,
  TWIN_RELEASE_RUNTIME_VERSION,
  TwinReleaseManifestSchema,
  computeAssetPackageDigest,
  computeCanonicalSha256,
  computeReleaseContentDigest,
  type DesktopCapabilitiesResponse,
  type DesktopRequiredBlob,
  type PublishAssetDescriptor,
  type PublishAssetKind,
  type PublishBlobMediaKind,
  type PublishCapabilities,
  type PublishDashboardEntry,
  type PublishFinding,
  type PublishOptions,
  type PublishPreflightReport,
  type PublishSceneEntry,
  type ReleaseCapability,
  type RemoteProjectSummary,
  type TwinReleaseManifest
} from '../../../shared/publish';
import { AssetManifestSchema, ProjectDocumentSchema, SceneDocumentSchema } from '../../../shared/schema';
import type { ProjectAsset, SceneDocument } from '../../../shared/types';
import type { MainServicesContext } from '../../context';
import { digest, isMissing, parseJson, readProjectFile } from '../../util/files';
import { rejectEmbeddedMqttCredentials, requireExplicitBindingTtl } from '../../util/scene-validation';
import {
  editorCadEntityIds,
  exportedAsset,
  exportedScene,
  publishedResources,
  validateAssetDependencies,
  withoutEditorCad
} from '../export/dependencies';
import { projectFile } from '../export/files';
import type { StoredProjectBinding } from './connections';

const MAX_PROJECT_JSON_BYTES = 64 * 1024 * 1024;
const MAX_SCENE_OR_DASHBOARD_BYTES = 512 * 1024 * 1024;

const DashboardIndexSchema = z.object({
  format: z.literal('twin-studio/dashboards'),
  schemaVersion: z.literal(1),
  projectId: z.string().uuid(),
  dashboards: z.array(z.string().uuid()).max(10_000)
}).strict();

export interface FrozenFileIdentity {
  relativePath: string;
  sourcePath: string;
  sha256: string;
  size: number;
  mediaKind: PublishBlobMediaKind;
  dev: bigint;
  ino: bigint;
  mtimeMs: number;
  ctimeMs: number;
}

export interface FrozenDocumentPayload {
  docKind: 'scene' | 'dashboard';
  localId: string;
  remoteId: string;
  name: string;
  sha256: string;
  byteSize: number;
  uploadMode: 'inline' | 'blob_chunked';
  mediaKind: 'scene_json' | 'dashboard_json';
  bytes: Buffer;
}

export interface FrozenPublishSnapshot {
  report: PublishPreflightReport;
  manifest: TwinReleaseManifest | null;
  snapshotDigest: string;
  requiredBlobs: DesktopRequiredBlob[];
  filesBySha256: Map<string, FrozenFileIdentity>;
  documents: FrozenDocumentPayload[];
  sceneIdMap: Record<string, string>;
  dashboardIdMap: Record<string, string>;
  remoteProject: RemoteProjectSummary;
  capabilities: PublishCapabilities;
}

export interface PreflightPreparationInput {
  context: MainServicesContext;
  projectId: string;
  remoteProject: RemoteProjectSummary;
  remoteCapabilities: DesktopCapabilitiesResponse;
  binding: StoredProjectBinding | null;
  remoteLinkSceneMap?: Record<string, string>;
  remoteLinkDashboardMap?: Record<string, string>;
  remoteLastContentDigest?: string | null;
  sceneIds: string[];
  entrySceneId: string;
  dashboardIds: string[];
  primaryDashboardId?: string;
  versionName: string;
  remark: string;
  options: PublishOptions;
  hasActiveBake: boolean;
  signal: AbortSignal;
}

function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_CANCELLED, '发布已取消。');
  }
}

function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function desktopAppVersion(): string {
  try {
    return app.getVersion() || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function inferMediaKind(assetKind: PublishAssetKind, filePath: string): PublishBlobMediaKind {
  const ext = path.posix.extname(filePath).toLowerCase();
  if (ext === '.glb') return 'glb';
  if (ext === '.gltf') return 'gltf';
  if (ext === '.hdr') return 'hdr';
  if (ext === '.exr') return 'exr';
  if (['.png', '.jpg', '.jpeg', '.webp', '.ktx2'].includes(ext)) return 'image';
  if (assetKind === 'bake') {
    if (ext === '.uv') return 'bake_uv';
    if (ext === '.rgba32f') return 'bake_rgba32f';
    if (ext === '.json') return 'bake_manifest';
  }
  if (ext === '.dxf' || assetKind === 'dxf') return 'dxf';
  if (assetKind === 'script' || ext === '.js' || ext === '.mjs') return 'script';
  return 'binary';
}

function stripModelScriptsFromScene(scene: SceneDocument): { scene: SceneDocument; strippedCount: number } {
  let strippedCount = 0;
  const entities = scene.entities.map((entity) => {
    if (entity.kind !== 'model' || !Object.hasOwn(entity.parameters, 'scriptAssetId')) {
      return entity;
    }
    const raw = entity.parameters.scriptAssetId;
    if (raw === null || raw === undefined || raw === '') return entity;
    strippedCount += 1;
    const nextParams = { ...entity.parameters };
    delete nextParams.scriptAssetId;
    return { ...entity, parameters: nextParams };
  });
  return strippedCount > 0 ? { scene: { ...scene, entities }, strippedCount } : { scene, strippedCount: 0 };
}

function collectSceneScriptRefs(scene: SceneDocument, assets: ProjectAsset[]) {
  const byId = new Map(assets.map((asset) => [asset.assetId.toLowerCase(), asset]));
  const refs: PublishSceneEntry['scriptRefs'] = [];
  for (const entity of scene.entities) {
    if (entity.kind !== 'model') continue;
    const scriptId = entity.parameters.scriptAssetId;
    if (typeof scriptId !== 'string' || !scriptId) continue;
    const asset = byId.get(scriptId.toLowerCase());
    const entry = asset?.files.find((file) => file.path === asset.entry);
    if (asset && entry && entry.size <= 64 * 1024) {
      refs.push({
        entityId: entity.entityId,
        scriptAssetId: asset.assetId,
        sha256: entry.sha256,
        size: entry.size
      });
    }
  }
  return refs;
}

function collectReferencedAssetIds(scene: SceneDocument, assets: ProjectAsset[]): string[] {
  const assetIds = new Set(assets.map((asset) => asset.assetId));
  const ids = new Set<string>();
  const visit = (value: unknown, key = ''): void => {
    if (/assetids?$/i.test(key)) {
      const list = Array.isArray(value) ? value : [value];
      for (const item of list) {
        if (typeof item === 'string' && assetIds.has(item)) ids.add(item);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else if (value && typeof value === 'object') {
      for (const [k, child] of Object.entries(value)) {
        visit(child, key === 'modelParameters' ? '' : k);
      }
    }
  };
  const { mqtt: _mqtt, ...renderData } = scene;
  visit(renderData);
  // Expand transitive metadata asset dependencies
  const byId = new Map(assets.map((asset) => [asset.assetId, asset]));
  const queue = [...ids];
  for (let i = 0; i < queue.length; i += 1) {
    const asset = byId.get(queue[i]);
    if (!asset) continue;
    const before = ids.size;
    visit(asset.metadata);
    if (ids.size > before) {
      for (const id of ids) if (!queue.includes(id)) queue.push(id);
    }
  }
  return [...ids].sort();
}

async function hasPendingTransactions(root: string): Promise<boolean> {
  const dir = path.join(root, '.twin', 'transactions');
  try {
    const stat = await fs.lstat(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return true;
    const entries = await fs.readdir(dir);
    return entries.length > 0;
  } catch (error) {
    if (isMissing(error)) return false;
    return true;
  }
}

async function captureAndHashAssetFile(
  root: string,
  relativePath: string,
  expectedSha256: string,
  expectedSize: number,
  mediaKind: PublishBlobMediaKind,
  signal: AbortSignal
): Promise<FrozenFileIdentity> {
  checkCancelled(signal);
  const sourcePath = await projectFile(root, relativePath);
  const handle = await fs.open(sourcePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat({ bigint: true });
    const pathStat = await fs.lstat(sourcePath, { bigint: true });
    const sizeNum = Number(before.size);
    if (
      !before.isFile() ||
      pathStat.isSymbolicLink() ||
      before.dev !== pathStat.dev ||
      before.ino !== pathStat.ino ||
      !Number.isSafeInteger(sizeNum)
    ) {
      throw new ApplicationError('PUBLISH_UNSAFE_ASSET', '资源文件不是可安全读取的普通文件或包含符号链接。', relativePath);
    }
    const hash = createHash('sha256');
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let total = 0;
    while (total < sizeNum) {
      checkCancelled(signal);
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, sizeNum - total), total);
      if (!bytesRead) break;
      hash.update(chunk.subarray(0, bytesRead));
      total += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const afterPath = await fs.lstat(sourcePath, { bigint: true });
    if (
      total !== sizeNum ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs ||
      afterPath.isSymbolicLink() ||
      afterPath.dev !== before.dev ||
      afterPath.ino !== before.ino
    ) {
      throw new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_SOURCE_CHANGED, '读取资源期间文件发生外部变更，请重试。', relativePath);
    }
    const actualSha256 = hash.digest('hex');
    if (total !== expectedSize || actualSha256 !== expectedSha256) {
      throw new ApplicationError('PUBLISH_ASSET_MISMATCH', '资源文件内容与资源清单摘要不一致，请在资源诊断中核对修复。', relativePath);
    }
    return {
      relativePath,
      sourcePath,
      sha256: actualSha256,
      size: total,
      mediaKind,
      dev: before.dev,
      ino: before.ino,
      mtimeMs: Number(before.mtimeMs),
      ctimeMs: Number(before.ctimeMs)
    };
  } finally {
    await handle.close();
  }
}

async function checkAvifExtensionInModel(sourcePath: string, relativePath: string, size: number, signal: AbortSignal): Promise<boolean> {
  checkCancelled(signal);
  const handle = await fs.open(sourcePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    let jsonBuf: Buffer;
    if (relativePath.toLowerCase().endsWith('.glb')) {
      const header = Buffer.alloc(20);
      const { bytesRead } = await handle.read(header, 0, 20, 0);
      if (bytesRead < 20) return false;
      const jsonLen = header.readUInt32LE(12);
      if (jsonLen > 64 * 1024 * 1024 || jsonLen > size - 20) return false;
      jsonBuf = Buffer.alloc(jsonLen);
      let off = 0;
      while (off < jsonLen) {
        const res = await handle.read(jsonBuf, off, jsonLen - off, 20 + off);
        if (!res.bytesRead) break;
        off += res.bytesRead;
      }
    } else {
      if (size > 64 * 1024 * 1024) return false;
      jsonBuf = Buffer.alloc(size);
      let off = 0;
      while (off < size) {
        const res = await handle.read(jsonBuf, off, size - off, off);
        if (!res.bytesRead) break;
        off += res.bytesRead;
      }
    }
    const parsed = JSON.parse(new TextDecoder('utf-8').decode(jsonBuf).replace(/\0+$/, '')) as {
      extensionsUsed?: unknown;
      extensionsRequired?: unknown;
    };
    const used = Array.isArray(parsed.extensionsUsed) ? parsed.extensionsUsed : [];
    const req = Array.isArray(parsed.extensionsRequired) ? parsed.extensionsRequired : [];
    return used.includes('EXT_texture_avif') || req.includes('EXT_texture_avif');
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

interface DashboardPreflightInspection {
  issues: string[];
  compatibilityMode: PublishDashboardEntry['compatibilityMode'];
  boundSceneIds: string[];
  remappedQueries: DashboardDocument['queries'];
  remappedRules: DashboardDocument['rules'];
  remappedSceneBinding: DashboardDocument['sceneBinding'];
}

function inspectAndPrepareDashboard(
  doc: DashboardDocument,
  allowSceneLink: boolean,
  selectedLocalSceneIds: ReadonlySet<string>,
  selectedLocalDashboardIds: ReadonlySet<string>,
  resolveSceneRemoteId: (localSceneId: string) => string,
  resolveDashboardRemoteId: (localDashboardId: string) => string
): DashboardPreflightInspection {
  const issues: string[] = [];
  let usesSceneLink = false;
  const boundSceneIds = new Set<string>();
  let remappedSceneBinding = doc.sceneBinding;

  if (hasDashboardPageOrDocSceneBinding(doc)) {
    if (!allowSceneLink) {
      issues.push('大屏包含页面或文档级三维视角/图层绑定，但目标中台当前仅支持 strict-static 模式');
    } else {
      usesSceneLink = true;
    }
  }
  if (doc.sceneBinding?.sceneId !== undefined) {
    const localSceneId = doc.sceneBinding.sceneId;
    if (!selectedLocalSceneIds.has(localSceneId.toLowerCase())) {
      issues.push(`大屏绑定的三维场景（${localSceneId}）未包含在本次发布场景列表中`);
    } else {
      const remoteSceneId = resolveSceneRemoteId(localSceneId);
      boundSceneIds.add(remoteSceneId);
      if (remoteSceneId !== localSceneId) {
        remappedSceneBinding = { ...doc.sceneBinding, sceneId: remoteSceneId };
      }
    }
  }

  for (const source of doc.sources) {
    if (source.kind !== 'static' || source.referenceId !== undefined) {
      const hint = source.kind === 'desktop-mqtt' || source.kind === 'desktop-history'
        ? '桌面本地实时/历史数据源不能直接随冻结快照发布'
        : '中台发布仅支持无外部引用的 static 数据源';
      issues.push(`数据源「${source.name || source.id}」为 ${source.kind}（${hint}）`);
    }
  }

  const remappedQueries: DashboardDocument['queries'] = doc.queries.map((query) => {
    const allowStaticSceneRef = allowSceneLink && query.mode === 'static' && query.shape === 'sceneRef';
    if (query.mode !== 'static' || query.shape === 'mediaRef' || (query.shape === 'sceneRef' && !allowStaticSceneRef)) {
      issues.push(
        query.shape === 'sceneRef' && query.mode === 'static' && !allowSceneLink
          ? `查询「${query.name || query.id}」（shape=sceneRef）需要目标中台支持 scene-linked 模式`
          : `查询「${query.name || query.id}」（mode=${query.mode}, shape=${query.shape}）不受当前${allowSceneLink ? ' scene-linked ' : '纯静态'}发布白名单支持`
      );
      return query;
    }
    if (allowStaticSceneRef) {
      usesSceneLink = true;
    }

    let nextParams = query.params;
    if (query.params?.sceneId !== undefined) {
      const localRef = query.params.sceneId;
      if (!selectedLocalSceneIds.has(localRef.toLowerCase())) {
        issues.push(`查询「${query.name || query.id}」引用的场景（${localRef}）未包含在本次发布场景列表中`);
      } else {
        const remoteRef = resolveSceneRemoteId(localRef);
        boundSceneIds.add(remoteRef);
        usesSceneLink = true;
        if (remoteRef !== localRef) {
          nextParams = { ...query.params, sceneId: remoteRef };
        }
      }
    }

    let nextStaticValue = query.staticValue;
    if (query.shape === 'sceneRef' && query.staticValue !== undefined && query.staticValue !== null) {
      if (typeof query.staticValue === 'string' && query.staticValue.trim() !== '') {
        const trimmed = query.staticValue.trim();
        if (!selectedLocalSceneIds.has(trimmed.toLowerCase())) {
          issues.push(`场景引用查询「${query.name || query.id}」指向的场景（${trimmed}）未包含在本次发布场景列表中`);
        } else {
          const remoteRef = resolveSceneRemoteId(trimmed);
          boundSceneIds.add(remoteRef);
          usesSceneLink = true;
          nextStaticValue = remoteRef;
        }
      } else if (typeof query.staticValue === 'object' && !Array.isArray(query.staticValue)) {
        const record = query.staticValue as Record<string, unknown>;
        const rawSceneId = record.sceneId;
        if (typeof rawSceneId === 'string' && rawSceneId.trim() !== '') {
          const trimmed = rawSceneId.trim();
          if (!selectedLocalSceneIds.has(trimmed.toLowerCase())) {
            issues.push(`场景引用查询「${query.name || query.id}」指向的场景（${trimmed}）未包含在本次发布场景列表中`);
          } else {
            const remoteRef = resolveSceneRemoteId(trimmed);
            boundSceneIds.add(remoteRef);
            usesSceneLink = true;
            if (remoteRef !== rawSceneId) {
              nextStaticValue = { ...record, sceneId: remoteRef } as DashboardDocument['queries'][number]['staticValue'];
            }
          }
        }
      }
    }

    if (nextParams !== query.params || nextStaticValue !== query.staticValue) {
      return {
        ...query,
        ...(nextParams !== undefined ? { params: nextParams } : {}),
        ...(nextStaticValue !== undefined ? { staticValue: nextStaticValue } : {})
      };
    }
    return query;
  });

  for (const widget of doc.widgets) {
    const typeKey = dashboardWidgetKey(widget.type, widget.variant);
    if (FORBIDDEN_CONTROL_DASHBOARD_TYPES.has(typeKey)) {
      issues.push(`组件「${widget.name || typeKey}」（${typeKey}）属于设备回控组件，只读发布态永久禁止发布`);
    } else if (SAFE_STATIC_DASHBOARD_TYPES.has(typeKey)) {
      continue;
    } else if (allowSceneLink && SCENE_LINKED_EXTRA_DASHBOARD_TYPES.has(typeKey)) {
      usesSceneLink = true;
    } else if (!allowSceneLink && SCENE_LINKED_EXTRA_DASHBOARD_TYPES.has(typeKey)) {
      issues.push(`组件「${widget.name || typeKey}」（${typeKey}）属于三维联动组件，但目标中台当前仅支持 strict-static 模式`);
    } else {
      issues.push(`组件「${widget.name || typeKey}」（${typeKey}）不在中台${allowSceneLink ? ' scene-linked 只读' : ' 48 项纯静态'}白名单内`);
    }
  }

  if (!allowSceneLink && hasSwitchDashboardAction(doc)) {
    issues.push('大屏包含跨屏切换动作 switchDashboard，但目标中台当前仅支持 strict-static 模式');
  }

  let rulesChanged = false;
  const remappedRules: DashboardDocument['rules'] = doc.rules.map((rule) => {
    let actionsChanged = false;
    const nextActions = rule.actions.map((action) => {
      if (SCENE_LINKED_RULE_ACTIONS.has(action.type)) {
        usesSceneLink = true;
      }
      if (action.type === 'switchDashboard' && typeof action.dashboardId === 'string') {
        const localTarget = action.dashboardId;
        if (!selectedLocalDashboardIds.has(localTarget.toLowerCase())) {
          issues.push(`联动切换大屏动作引用的目标大屏（${localTarget}）未包含在本次发布大屏列表中`);
          return action;
        }
        const remoteTarget = resolveDashboardRemoteId(localTarget);
        if (remoteTarget !== localTarget) {
          actionsChanged = true;
          return { ...action, dashboardId: remoteTarget };
        }
      }
      return action;
    });
    if (actionsChanged) {
      rulesChanged = true;
      return { ...rule, actions: nextActions };
    }
    return rule;
  });

  return {
    issues,
    compatibilityMode: allowSceneLink && usesSceneLink ? 'scene-linked' : 'strict-static',
    boundSceneIds: [...boundSceneIds].sort(),
    remappedQueries,
    remappedRules: rulesChanged ? remappedRules : doc.rules,
    remappedSceneBinding
  };
}

function buildEmptyBlockedReport(
  findings: PublishFinding[],
  remoteProject: RemoteProjectSummary,
  capabilities: PublishCapabilities
): FrozenPublishSnapshot {
  const digestHex = computeCanonicalSha256({ blocked: true, findings: findings.map((f) => `${f.code}:${f.targetId ?? ''}`) });
  return {
    report: {
      canPublish: false,
      planDigest: digestHex,
      manifest: null,
      findings,
      totalScenes: 0,
      totalDashboards: 0,
      totalAssets: 0,
      totalBytes: 0,
      reusedBytes: 0,
      uploadBytes: 0,
      missingBlobCount: 0,
      chunkCount: 0,
      diskAvailableBytes: capabilities.diskAvailableBytes,
      diskMinReserveBytes: capabilities.diskMinReserveBytes,
      estimatedDiskSufficient: capabilities.diskAvailableBytes >= capabilities.diskMinReserveBytes,
      remoteProjectRevision: remoteProject.revision,
      remoteCurrentReleaseVersion: remoteProject.activeReleaseVersion ?? null,
      noChangesDetected: false
    },
    manifest: null,
    snapshotDigest: digestHex,
    requiredBlobs: [],
    filesBySha256: new Map(),
    documents: [],
    sceneIdMap: {},
    dashboardIdMap: {},
    remoteProject,
    capabilities
  };
}

export async function preparePublishSnapshot(input: PreflightPreparationInput): Promise<FrozenPublishSnapshot> {
  const {
    context,
    projectId,
    remoteProject,
    remoteCapabilities,
    binding,
    remoteLinkSceneMap,
    remoteLinkDashboardMap,
    remoteLastContentDigest,
    sceneIds,
    entrySceneId,
    dashboardIds,
    versionName,
    remark,
    options,
    hasActiveBake,
    signal
  } = input;

  const caps = remoteCapabilities.capabilities;
  const findings: PublishFinding[] = [];

  if (!remoteCapabilities.ready) {
    findings.push({
      severity: 'blocking',
      code: 'PLATFORM_NOT_READY',
      targetType: 'connection',
      message: '目标中台服务尚未就绪（数据库或校验器不可用）。',
      remediation: '请检查中台服务 /readyz 状态及数据库迁移后再试。'
    });
  }
  if (caps.runtimeVersion < TWIN_RELEASE_RUNTIME_VERSION) {
    findings.push({
      severity: 'blocking',
      code: 'RUNTIME_VERSION_MISMATCH',
      targetType: 'connection',
      message: `目标中台运行时版本（v${caps.runtimeVersion}）低于桌面端要求（v${TWIN_RELEASE_RUNTIME_VERSION}）。`,
      remediation: '请升级 Go 数据中台服务至兼容版本后再发布。'
    });
  }
  if (remoteProject.status === 'archived') {
    findings.push({
      severity: 'blocking',
      code: PUBLISH_ERROR_CODES.PROJECT_ARCHIVED,
      targetType: 'project',
      targetId: remoteProject.id,
      targetName: remoteProject.name,
      message: `目标中台项目「${remoteProject.name}」已归档，禁止发布新版本。`,
      remediation: '请在中台恢复该项目，或选择其他活跃/草稿中台项目。'
    });
  }
  if (hasActiveBake) {
    findings.push({
      severity: 'blocking',
      code: PUBLISH_ERROR_CODES.PUBLISH_IN_PROGRESS,
      targetType: 'project',
      targetId: projectId,
      message: '当前存在正在进行的光照烘焙任务，为避免资产变更冲突已暂停发布。',
      remediation: '请等待光照烘焙完成并确认结果后再发布。'
    });
  }
  if (context.isDirty()) {
    findings.push({
      severity: 'blocking',
      code: PUBLISH_ERROR_CODES.PUBLISH_UNSAVED_CHANGES,
      targetType: 'project',
      targetId: projectId,
      message: '当前三维场景存在未保存的修改；发布仅读取磁盘已保存版本。',
      remediation: '请先在编辑器中保存场景（Ctrl+S）后再发起发布。'
    });
  }
  if (context.isDashboardDirty()) {
    findings.push({
      severity: 'blocking',
      code: PUBLISH_ERROR_CODES.PUBLISH_UNSAVED_CHANGES,
      targetType: 'dashboard',
      targetId: projectId,
      message: '当前大屏工作区存在未保存的草稿修改；发布仅读取磁盘已保存版本。',
      remediation: '请先在大屏编辑抽屉中保存大屏草稿（或放弃草稿）后再发起发布。'
    });
  }
  if (options.includeEditorDxf && !caps.supportedAssetKinds.includes('dxf')) {
    findings.push({
      severity: 'blocking',
      code: PUBLISH_ERROR_CODES.UNSUPPORTED_SCENE,
      targetType: 'project',
      message: '目标中台当前未开放编辑期 DXF 图纸发布（Phase 1 默认剥离）。',
      remediation: '请在步骤②保持关闭「包含编辑期 DXF 图纸」选项。'
    });
  }
  if (options.includeModelScripts && !caps.supportedAssetKinds.includes('script')) {
    findings.push({
      severity: 'blocking',
      code: PUBLISH_ERROR_CODES.UNSUPPORTED_SCENE,
      targetType: 'project',
      message: '目标中台当前未开放模型参数脚本发布（Phase 1 默认剥离）。',
      remediation: '请在步骤②保持关闭「包含模型参数脚本」选项。'
    });
  }

  const uniqueSceneIds = [...new Set(sceneIds)];
  const uniqueDashboardIds = [...new Set(dashboardIds)];
  if (!uniqueSceneIds.length || !uniqueSceneIds.some((id) => sameId(id, entrySceneId))) {
    findings.push({
      severity: 'blocking',
      code: 'INVALID_SCENE_SELECTION',
      targetType: 'scene',
      message: '必须至少选择一个场景，且入口场景必须在所选场景列表中。',
      remediation: '请返回步骤②勾选场景并指定入口场景。'
    });
  }

  // 短持锁读取本地项目、校验迁移门禁、收集依赖与计算文件身份/SHA-256，随后立即释放锁。
  return await context.withProjectLock(projectId, async () => {
    checkCancelled(signal);
    const session = await context.requireProject(projectId);
    const root = await fs.realpath(session.rootPath);

    if (session.recoveryRequired || await hasPendingTransactions(root)) {
      findings.push({
        severity: 'blocking',
        code: PUBLISH_ERROR_CODES.PUBLISH_RECOVERY_REQUIRED,
        targetType: 'project',
        targetId: projectId,
        targetName: session.project.name,
        message: '本地项目存在未完成事务记录（.twin/transactions），已阻止发布以保护数据一致性。',
        remediation: '请先备份本地项目并检查 .twin/transactions，不要直接删除事务文件。'
      });
      return buildEmptyBlockedReport(findings, remoteProject, caps);
    }

    if (session.readOnly) {
      findings.push({
        severity: 'info',
        code: 'LOCAL_PROJECT_READ_ONLY',
        targetType: 'project',
        targetId: projectId,
        targetName: session.project.name,
        message: '当前本地项目以只读模式打开，发布过程仅执行只读采集，绝不修改本地目录。'
      });
    }

    const projectBytes = await readProjectFile(root, 'project.json', MAX_PROJECT_JSON_BYTES);
    const parsedProject = ProjectDocumentSchema.safeParse(parseJson(projectBytes, 'project.json'));
    if (!parsedProject.success) {
      findings.push({
        severity: 'blocking',
        code: 'INVALID_PROJECT',
        targetType: 'project',
        message: `项目清单校验失败：${parsedProject.error.issues.slice(0, 3).map((i) => i.message).join('；')}`
      });
      return buildEmptyBlockedReport(findings, remoteProject, caps);
    }
    const project = parsedProject.data;
    if (!sameId(project.projectId, projectId) || project.revision !== session.project.revision) {
      findings.push({
        severity: 'blocking',
        code: PUBLISH_ERROR_CODES.PUBLISH_SOURCE_CHANGED,
        targetType: 'project',
        message: '磁盘中的 project.json 版本与当前打开会话不一致，请重新加载项目后再发布。'
      });
      return buildEmptyBlockedReport(findings, remoteProject, caps);
    }

    const manifestBytes = await readProjectFile(root, project.assetManifest, MAX_PROJECT_JSON_BYTES);
    const parsedAssetManifest = AssetManifestSchema.safeParse(parseJson(manifestBytes, project.assetManifest));
    if (!parsedAssetManifest.success || !sameId(parsedAssetManifest.data.projectId, project.projectId)) {
      findings.push({
        severity: 'blocking',
        code: 'INVALID_ASSET_MANIFEST',
        targetType: 'asset',
        message: '项目资源清单损坏或不属于当前项目，无法发布。'
      });
      return buildEmptyBlockedReport(findings, remoteProject, caps);
    }
    const assetManifest = parsedAssetManifest.data;

    const selectedSummaries = project.scenes
      .filter((item) => uniqueSceneIds.some((id) => sameId(id, item.sceneId)))
      .sort((a, b) => a.order - b.order);
    if (selectedSummaries.length !== uniqueSceneIds.length) {
      findings.push({
        severity: 'blocking',
        code: 'INVALID_SCENE_SELECTION',
        targetType: 'scene',
        message: '部分所选场景在本地项目中不存在或已被删除，请刷新场景列表后重试。'
      });
      return buildEmptyBlockedReport(findings, remoteProject, caps);
    }

    // 复用历史绑定映射（本地绑定优先，其次远端 publish-links，首次发布默认沿用本地 UUID）
    const existingSceneMap: Record<string, string> = {
      ...(remoteLinkSceneMap ?? {}),
      ...(binding?.sceneIdMap ?? {})
    };
    const existingDashboardMap: Record<string, string> = {
      ...(remoteLinkDashboardMap ?? {}),
      ...(binding?.dashboardIdMap ?? {})
    };
    const nextSceneIdMap: Record<string, string> = { ...existingSceneMap };
    const nextDashboardIdMap: Record<string, string> = { ...existingDashboardMap };

    const resolveRemoteId = (localId: string, map: Record<string, string>): string => {
      const hit = Object.entries(map).find(([k]) => sameId(k, localId))?.[1];
      if (hit) return hit;
      map[localId] = localId;
      return localId;
    };

    const sanitizedScenesForDeps: SceneDocument[] = [];
    const publicAssetsById = new Map<string, ProjectAsset>();
    const sceneEntries: PublishSceneEntry[] = [];
    const frozenDocuments: FrozenDocumentPayload[] = [];
    const requiredCapabilities = new Set<ReleaseCapability>();
    const inlineMax = Math.min(caps.inlineDocumentMaxBytes || INLINE_DOCUMENT_MAX_BYTES, INLINE_DOCUMENT_MAX_BYTES);

    for (const [index, summary] of selectedSummaries.entries()) {
      checkCancelled(signal);
      let rawSceneBytes: Buffer;
      try {
        rawSceneBytes = await readProjectFile(root, summary.path, MAX_SCENE_OR_DASHBOARD_BYTES);
      } catch (error) {
        findings.push({
          severity: 'blocking',
          code: 'SCENE_READ_FAILED',
          targetType: 'scene',
          targetId: summary.sceneId,
          targetName: summary.name,
          message: `无法读取场景「${summary.name}」：${error instanceof Error ? error.message : String(error)}`
        });
        continue;
      }

      let rawSceneJson: unknown;
      try {
        rawSceneJson = parseJson(rawSceneBytes, summary.path);
        rejectEmbeddedMqttCredentials(rawSceneJson);
        requireExplicitBindingTtl(rawSceneJson);
      } catch (error) {
        findings.push({
          severity: 'blocking',
          code: error instanceof ApplicationError ? error.code : PUBLISH_ERROR_CODES.INVALID_SCENE,
          targetType: 'scene',
          targetId: summary.sceneId,
          targetName: summary.name,
          message: `场景「${summary.name}」未通过安全/迁移门禁：${error instanceof Error ? error.message : String(error)}`,
          remediation: '请在桌面编辑器中打开并显式迁移该场景的 MQTT 凭据或 ttlMs 字段后再保存发布。'
        });
        continue;
      }

      const parsedScene = SceneDocumentSchema.safeParse(rawSceneJson);
      if (!parsedScene.success || !sameId(parsedScene.data.projectId, project.projectId) || !sameId(parsedScene.data.sceneId, summary.sceneId)) {
        findings.push({
          severity: 'blocking',
          code: PUBLISH_ERROR_CODES.INVALID_SCENE,
          targetType: 'scene',
          targetId: summary.sceneId,
          targetName: summary.name,
          message: `场景「${summary.name}」格式校验失败或身份不匹配。`
        });
        continue;
      }

      const originalScene = parsedScene.data;
      const cadIds = editorCadEntityIds(originalScene);
      const cadStripped = !options.includeEditorDxf && cadIds.size > 0;
      let workingScene: SceneDocument = options.includeEditorDxf ? originalScene : withoutEditorCad(originalScene, cadIds);

      if (cadStripped) {
        findings.push({
          severity: 'info',
          code: 'CAD_STRIPPED',
          targetType: 'scene',
          targetId: summary.sceneId,
          targetName: summary.name,
          message: `场景「${summary.name}」已自动剥离 ${cadIds.size} 个编辑期 DXF 图纸对象（不修改本地原文件）。`
        });
      }

      if (!options.includeModelScripts) {
        const stripped = stripModelScriptsFromScene(workingScene);
        workingScene = stripped.scene;
        if (stripped.strippedCount > 0) {
          findings.push({
            severity: 'info',
            code: 'MODEL_SCRIPTS_STRIPPED',
            targetType: 'scene',
            targetId: summary.sceneId,
            targetName: summary.name,
            message: `场景「${summary.name}」已按 Phase 1 安全策略剥离 ${stripped.strippedCount} 个模型参数脚本引用。`
          });
        }
      }

      let hasBake = false;
      let bakeAssetId: string | null = null;
      let bakeSourceHash: string | null = null;
      if (Object.keys(workingScene.lighting.bake).length > 0) {
        if (!options.includeBake) {
          workingScene = { ...workingScene, lighting: { ...workingScene.lighting, bake: {} } };
          findings.push({
            severity: 'info',
            code: 'BAKE_STRIPPED_BY_OPTION',
            targetType: 'scene',
            targetId: summary.sceneId,
            targetName: summary.name,
            message: `已按发布选项剥离场景「${summary.name}」的静态光照烘焙结果。`
          });
        } else {
          const parsedBake = BakeResultSchema.safeParse(workingScene.lighting.bake);
          if (!parsedBake.success) {
            findings.push({
              severity: 'blocking',
              code: 'PUBLISH_INVALID_BAKE',
              targetType: 'scene',
              targetId: summary.sceneId,
              targetName: summary.name,
              message: `场景「${summary.name}」的光照烘焙元数据无效。`,
              remediation: '请重新烘焙，或在步骤②取消勾选「包含静态光照烘焙」。'
            });
            continue;
          }
          let validFingerprint = false;
          try {
            validFingerprint = bakeSourceFingerprint(originalScene, assetManifest.assets) === parsedBake.data.sourceHash;
          } catch {
            validFingerprint = false;
          }
          if (!validFingerprint) {
            findings.push({
              severity: 'blocking',
              code: 'PUBLISH_BAKE_STALE',
              targetType: 'scene',
              targetId: summary.sceneId,
              targetName: summary.name,
              message: `场景「${summary.name}」的光照烘焙结果已过期（与当前场景模型/灯光指纹不一致）。`,
              remediation: '请先在编辑器重新执行光照烘焙，或在步骤②关闭「包含静态光照烘焙」以剥离过期烘焙后发布。'
            });
            continue;
          }
          hasBake = true;
          bakeAssetId = parsedBake.data.assetId;
          bakeSourceHash = parsedBake.data.sourceHash;
          requiredCapabilities.add('bake');
        }
      }

      try {
        assertSceneSupported(workingScene);
      } catch (error) {
        findings.push({
          severity: 'blocking',
          code: PUBLISH_ERROR_CODES.UNSUPPORTED_SCENE,
          targetType: 'scene',
          targetId: summary.sceneId,
          targetName: summary.name,
          message: `场景「${summary.name}」包含运行态不支持的能力：${error instanceof Error ? error.message : String(error)}`
        });
        continue;
      }

      let sanitizedScene: SceneDocument;
      let sceneAssets: ProjectAsset[];
      try {
        const sanitized = exportedScene(workingScene, options.includeMqttBindings);
        const projected = publishedResources(
          originalScene,
          sanitized,
          assetManifest,
          exportedAsset,
          options.includeEditorDxf ? new Set() : cadIds
        );
        const rechecked = SceneDocumentSchema.safeParse(projected.scene);
        if (!rechecked.success) {
          throw new ApplicationError(PUBLISH_ERROR_CODES.INVALID_SCENE, '脱敏后的场景未能通过 Schema 校验。', rechecked.error.message);
        }
        sanitizedScene = rechecked.data;
        sceneAssets = projected.assets;
      } catch (error) {
        findings.push({
          severity: 'blocking',
          code: error instanceof ApplicationError ? error.code : PUBLISH_ERROR_CODES.INVALID_SCENE,
          targetType: 'scene',
          targetId: summary.sceneId,
          targetName: summary.name,
          message: `场景「${summary.name}」依赖采集或脱敏失败：${error instanceof Error ? error.message : String(error)}`,
          remediation: '请检查该场景引用的资源文件与绑定配置是否完整且不含敏感凭据。'
        });
        continue;
      }

      if (originalScene.mqtt.enabled || originalScene.mqtt.url || originalScene.mqtt.credentialRef) {
        findings.push({
          severity: 'info',
          code: 'MQTT_CREDENTIALS_STRIPPED',
          targetType: 'scene',
          targetId: summary.sceneId,
          targetName: summary.name,
          message: `已为场景「${summary.name}」自动剥离本机 MQTT 连接地址与凭据引用（${options.includeMqttBindings ? '已保留脱敏设备绑定模板' : '已剥离设备绑定映射'}）。`
        });
      }

      sanitizedScenesForDeps.push(sanitizedScene);
      for (const asset of sceneAssets) publicAssetsById.set(asset.assetId, asset);

      const remoteSceneId = resolveRemoteId(summary.sceneId, nextSceneIdMap);
      // 写入目标中台项目 ID 与远端场景 ID，保证中台 scene-validator 身份校验 100% 匹配（不影响 bakeSourceFingerprint）
      const publishableDoc: SceneDocument = {
        ...sanitizedScene,
        projectId: remoteProject.id,
        sceneId: remoteSceneId
      };
      const docBytes = Buffer.from(JSON.stringify(publishableDoc), 'utf8');
      const docSha256 = digest(docBytes);
      const uploadMode = docBytes.byteLength > inlineMax ? 'blob_chunked' : 'inline';
      const refAssetIds = collectReferencedAssetIds(sanitizedScene, sceneAssets);
      const scriptRefs = collectSceneScriptRefs(sanitizedScene, sceneAssets);
      const hasSimulation = Boolean(sanitizedScene.simulation?.enabled);
      if (options.includeMqttBindings && sanitizedScene.mqtt.bindings.length > 0) {
        requiredCapabilities.add('mqtt-bindings');
      }
      if (hasSimulation) requiredCapabilities.add('simulation');
      if (scriptRefs.length > 0) requiredCapabilities.add('model-scripts');

      if (hasBake && Object.keys(sanitizedScene.lighting.bake).length > 0) {
        const parsedBake = BakeResultSchema.safeParse(sanitizedScene.lighting.bake);
        if (parsedBake.success) {
          bakeAssetId = parsedBake.data.assetId;
          bakeSourceHash = parsedBake.data.sourceHash;
        }
      }

      const deviceBindingRefs = options.includeMqttBindings
        ? sanitizedScene.mqtt.bindings.map((bindingItem) => ({
            bindingId: bindingItem.bindingId,
            entityId: bindingItem.entityId,
            localDeviceId: bindingItem.deviceId,
            platformDeviceId: null,
            mappingMode: 'unbound' as const
          }))
        : undefined;

      sceneEntries.push({
        localSceneId: summary.sceneId,
        remoteSceneId,
        name: summary.name,
        order: index,
        sourceRevision: originalScene.revision,
        documentSha256: docSha256,
        documentBytes: docBytes.byteLength,
        uploadMode,
        referencedAssetIds: refAssetIds,
        hasBake,
        bakeAssetId,
        bakeSourceHash,
        scriptRefs,
        cadStripped,
        mqttBindingsIncluded: options.includeMqttBindings && sanitizedScene.mqtt.bindings.length > 0,
        hasSimulation,
        ...(deviceBindingRefs && deviceBindingRefs.length > 0 ? { deviceBindingRefs } : {})
      });

      frozenDocuments.push({
        docKind: 'scene',
        localId: summary.sceneId,
        remoteId: remoteSceneId,
        name: summary.name,
        sha256: docSha256,
        byteSize: docBytes.byteLength,
        uploadMode,
        mediaKind: 'scene_json',
        bytes: docBytes
      });
    }

    // 校验所有可达资源依赖（含模型 URI/材质变体/光照部件/天空盒六面）
    const collectedAssets = [...publicAssetsById.values()];
    const totalFileCount = collectedAssets.reduce((sum, asset) => sum + asset.files.length, 0);
    if (totalFileCount > MAX_RELEASE_FILES) {
      findings.push({
        severity: 'blocking',
        code: 'TOO_MANY_FILES',
        targetType: 'asset',
        message: `所选场景引用的资源文件总数（${totalFileCount}）超过单次发布上限（${MAX_RELEASE_FILES}）。`
      });
    }

    if (collectedAssets.length > 0 && !findings.some((f) => f.severity === 'blocking')) {
      try {
        await validateAssetDependencies(root, collectedAssets, signal, sanitizedScenesForDeps);
      } catch (error) {
        findings.push({
          severity: 'blocking',
          code: error instanceof ApplicationError ? error.code : 'ASSET_DEPENDENCY_INVALID',
          targetType: 'asset',
          message: error instanceof Error ? error.message : '场景资源依赖校验失败。',
          remediation: '请检查项目资源完整性、模型材质变体或光照部件设置后重试。'
        });
      }
    }

    // 流式读取校验每个资源文件的 SHA-256 与文件句柄身份（O(1) 内存，无单文件体积阻断）
    const assetDescriptors: PublishAssetDescriptor[] = [];
    const blobMap: TwinReleaseManifest['blobMap'] = {};
    const filesBySha256 = new Map<string, FrozenFileIdentity>();

    for (const asset of collectedAssets) {
      checkCancelled(signal);
      const assetKind = asset.kind as PublishAssetKind;
      const descriptorFiles: PublishAssetDescriptor['files'] = [];
      const assetBlobMap: Record<string, { sha256: string; size: number }> = {};

      for (const file of asset.files) {
        const mediaKind = inferMediaKind(assetKind, file.path);
        try {
          const identity = await captureAndHashAssetFile(root, file.path, file.sha256, file.size, mediaKind, signal);
          if (/\.(?:gltf|glb)$/i.test(file.path) && await checkAvifExtensionInModel(identity.sourcePath, file.path, file.size, signal)) {
            findings.push({
              severity: 'blocking',
              code: 'UNSUPPORTED_AVIF_TEXTURE',
              targetType: 'asset',
              targetId: asset.assetId,
              targetName: asset.name,
              message: `模型「${asset.name}」使用了 EXT_texture_avif 纹理扩展，Phase 1 中台暂不支持。`,
              remediation: '请将模型内纹理转换为 WebP / PNG / KTX2 后重新导入。'
            });
          }
          if (!filesBySha256.has(identity.sha256)) {
            filesBySha256.set(identity.sha256, identity);
          }
          descriptorFiles.push({
            path: file.path,
            sha256: identity.sha256,
            size: identity.size,
            mediaKind
          });
          assetBlobMap[file.path] = { sha256: identity.sha256, size: identity.size };
        } catch (error) {
          findings.push({
            severity: 'blocking',
            code: error instanceof ApplicationError ? error.code : 'PUBLISH_ASSET_MISMATCH',
            targetType: 'asset',
            targetId: asset.assetId,
            targetName: asset.name,
            message: `资源「${asset.name}」文件核验失败（${file.path}）：${error instanceof Error ? error.message : String(error)}`,
            remediation: '请在「项目场景 → 诊断与恢复」中核对并修复缺失或变更的资源文件。'
          });
        }
      }

      if (descriptorFiles.length === asset.files.length) {
        const packageDigest = computeAssetPackageDigest({
          localAssetId: asset.assetId,
          kind: assetKind,
          entry: asset.entry,
          sourceUnit: asset.sourceUnit,
          files: descriptorFiles
        });
        assetDescriptors.push({
          localAssetId: asset.assetId,
          packageDigest,
          name: asset.name,
          kind: assetKind,
          entry: asset.entry,
          sourceUnit: asset.sourceUnit,
          files: descriptorFiles,
          metadata: asset.metadata
        });
        blobMap[asset.assetId] = assetBlobMap;
      }
    }

    // 加载并校验所选本地大屏（目标中台支持 scene-linked 时放行 48+12 项只读三维联动大屏，仍永久阻断设备回控与桌面实时/历史数据源）
    const targetSupportsSceneLink = caps.supportedDashboardModes.includes('scene-linked');
    const selectedLocalSceneIds = new Set(selectedSummaries.map((item) => item.sceneId.toLowerCase()));
    const selectedLocalDashboardIds = new Set(uniqueDashboardIds.map((item) => item.toLowerCase()));
    let resolvedLocalPrimaryDashId: string | undefined;
    if (input.primaryDashboardId !== undefined) {
      const matchedPrimary = uniqueDashboardIds.find((item) => sameId(item, input.primaryDashboardId!));
      if (!matchedPrimary) {
        findings.push({
          severity: 'blocking',
          code: 'INVALID_DASHBOARD_SELECTION',
          targetType: 'dashboard',
          targetId: input.primaryDashboardId,
          message: `指定的主大屏（${input.primaryDashboardId}）不在本次发布的大屏列表中。`
        });
      } else {
        resolvedLocalPrimaryDashId = matchedPrimary;
      }
    } else if (uniqueDashboardIds.length > 0) {
      resolvedLocalPrimaryDashId = uniqueDashboardIds[0];
    }
    const dashboardEntries: PublishDashboardEntry[] = [];
    if (uniqueDashboardIds.length > 0) {
      let indexedDashboards = new Set<string>();
      try {
        const idxBytes = await readProjectFile(root, 'dashboards/index.json', 2 * 1024 * 1024);
        const parsedIdx = DashboardIndexSchema.safeParse(parseJson(idxBytes, 'dashboards/index.json'));
        if (parsedIdx.success && sameId(parsedIdx.data.projectId, project.projectId)) {
          indexedDashboards = new Set(parsedIdx.data.dashboards.map((id) => id.toLowerCase()));
        }
      } catch (error) {
        if (!isMissing(error)) {
          findings.push({
            severity: 'blocking',
            code: 'INVALID_DASHBOARD_INDEX',
            targetType: 'dashboard',
            message: `无法读取项目大屏索引：${error instanceof Error ? error.message : String(error)}`
          });
        }
      }

      for (const localDashId of uniqueDashboardIds) {
        checkCancelled(signal);
        if (!indexedDashboards.has(localDashId.toLowerCase())) {
          findings.push({
            severity: 'blocking',
            code: 'DASHBOARD_NOT_FOUND',
            targetType: 'dashboard',
            targetId: localDashId,
            message: `所选大屏（${localDashId}）不存在于本地项目索引中。`
          });
          continue;
        }
        try {
          const dashPath = `dashboards/${localDashId}.json`;
          const dashBytes = await readProjectFile(root, dashPath, MAX_SCENE_OR_DASHBOARD_BYTES);
          const parsedDash = DashboardDocumentSchema.safeParse(parseJson(dashBytes, dashPath));
          if (!parsedDash.success || !sameId(parsedDash.data.projectId, project.projectId) || !sameId(parsedDash.data.dashboardId, localDashId)) {
            findings.push({
              severity: 'blocking',
              code: PUBLISH_ERROR_CODES.INVALID_DASHBOARD,
              targetType: 'dashboard',
              targetId: localDashId,
              message: `大屏文档（${localDashId}）格式校验失败或不属于当前项目。`
            });
            continue;
          }
          const dashDoc = parsedDash.data;
          const inspected = inspectAndPrepareDashboard(
            dashDoc,
            targetSupportsSceneLink,
            selectedLocalSceneIds,
            selectedLocalDashboardIds,
            (localSceneId) => resolveRemoteId(localSceneId, nextSceneIdMap),
            (localTargetDashId) => resolveRemoteId(localTargetDashId, nextDashboardIdMap)
          );
          if (inspected.issues.length > 0) {
            findings.push({
              severity: 'blocking',
              code: PUBLISH_ERROR_CODES.UNSUPPORTED_DASHBOARD,
              targetType: 'dashboard',
              targetId: dashDoc.dashboardId,
              targetName: dashDoc.name,
              message: `大屏「${dashDoc.name}」包含不受支持的发布内容：${inspected.issues.slice(0, 3).join('；')}${inspected.issues.length > 3 ? ` 等 ${inspected.issues.length} 项` : ''}。`,
              remediation: targetSupportsSceneLink
                ? '目标中台支持 48 项纯静态组件与 12 项三维联动只读组件（static / sceneRef），仍禁止设备回控组件与桌面实时/历史数据源；请调整大屏或取消勾选后重试。'
                : '当前目标中台仅支持 48 项纯静态大屏组件与 static 数据源；请升级中台以启用 scene-linked，或在步骤②取消勾选此大屏后重试。'
            });
            continue;
          }

          const remoteDashId = resolveRemoteId(dashDoc.dashboardId, nextDashboardIdMap);
          const publishableDash: DashboardDocument = {
            ...dashDoc,
            projectId: remoteProject.id,
            dashboardId: remoteDashId,
            queries: inspected.remappedQueries,
            rules: inspected.remappedRules,
            ...(inspected.remappedSceneBinding !== undefined ? { sceneBinding: inspected.remappedSceneBinding } : {})
          };
          const outBytes = Buffer.from(JSON.stringify(publishableDash), 'utf8');
          const outSha256 = digest(outBytes);
          const uploadMode = outBytes.byteLength > inlineMax ? 'blob_chunked' : 'inline';
          if (inspected.compatibilityMode === 'scene-linked') {
            requiredCapabilities.add('dashboard-scene-link');
          } else {
            requiredCapabilities.add('dashboard-static');
          }

          const isPrimary = resolvedLocalPrimaryDashId !== undefined && sameId(dashDoc.dashboardId, resolvedLocalPrimaryDashId);
          dashboardEntries.push({
            localDashboardId: dashDoc.dashboardId,
            remoteDashboardId: remoteDashId,
            name: dashDoc.name,
            sourceRevision: dashDoc.revision,
            themeId: dashDoc.appearance.themeId,
            documentSha256: outSha256,
            documentBytes: outBytes.byteLength,
            uploadMode,
            compatibilityMode: inspected.compatibilityMode,
            boundSceneIds: inspected.boundSceneIds,
            strippedSourceCount: 0,
            role: isPrimary ? 'primary' : 'panel',
            ...(inspected.remappedSceneBinding?.sceneId ? { sceneId: inspected.remappedSceneBinding.sceneId } : {}),
            ...(dashDoc.sceneBinding?.groupName ? { groupName: dashDoc.sceneBinding.groupName } : {}),
            ...(dashDoc.sceneBinding?.displayOrder !== undefined ? { displayOrder: dashDoc.sceneBinding.displayOrder } : {})
          });
          frozenDocuments.push({
            docKind: 'dashboard',
            localId: dashDoc.dashboardId,
            remoteId: remoteDashId,
            name: dashDoc.name,
            sha256: outSha256,
            byteSize: outBytes.byteLength,
            uploadMode,
            mediaKind: 'dashboard_json',
            bytes: outBytes
          });
        } catch (error) {
          findings.push({
            severity: 'blocking',
            code: PUBLISH_ERROR_CODES.INVALID_DASHBOARD,
            targetType: 'dashboard',
            targetId: localDashId,
            message: `读取大屏（${localDashId}）失败：${error instanceof Error ? error.message : String(error)}`
          });
        }
      }
    }

    // 确认快照期间本地未保存状态与项目版本未变化
    const postSession = await context.requireProject(projectId);
    if (context.isDirty() || context.isDashboardDirty() || postSession.project.revision !== project.revision) {
      findings.push({
        severity: 'blocking',
        code: PUBLISH_ERROR_CODES.PUBLISH_SOURCE_CHANGED,
        targetType: 'project',
        message: '本地快照采集期间检测到场景、大屏或项目版本发生变化，请重新执行预检。'
      });
    }

    // 汇总物理 Blob 清单（含去重资产文件 + 超过 32 MiB 走分块 Blob 通道的超大 JSON 文档）
    const requiredBlobsMap = new Map<string, DesktopRequiredBlob>();
    for (const fileIdentity of filesBySha256.values()) {
      requiredBlobsMap.set(fileIdentity.sha256, {
        sha256: fileIdentity.sha256,
        byteSize: fileIdentity.size,
        mediaKind: fileIdentity.mediaKind
      });
    }
    for (const doc of frozenDocuments) {
      if (doc.uploadMode === 'blob_chunked' && !requiredBlobsMap.has(doc.sha256)) {
        requiredBlobsMap.set(doc.sha256, {
          sha256: doc.sha256,
          byteSize: doc.byteSize,
          mediaKind: doc.mediaKind
        });
      }
    }
    const requiredBlobs = [...requiredBlobsMap.values()];

    const totalAssetBytes = [...filesBySha256.values()].reduce((sum, f) => sum + f.size, 0);
    const totalDocBytes = frozenDocuments.reduce((sum, d) => sum + d.byteSize, 0);
    const totalBytes = totalAssetBytes + totalDocBytes;
    const chunkSize = caps.chunkSizeBytes || DEFAULT_PUBLISH_CHUNK_BYTES;

    let manifest: TwinReleaseManifest | null = null;
    let noChangesDetected = false;
    const hasBlockingBeforeManifest = findings.some((f) => f.severity === 'blocking');

    if (!hasBlockingBeforeManifest && sceneEntries.length > 0) {
      const remoteEntrySceneId = resolveRemoteId(entrySceneId, nextSceneIdMap);
      const remotePrimaryDashboardId = resolvedLocalPrimaryDashId && dashboardEntries.length > 0
        ? resolveRemoteId(resolvedLocalPrimaryDashId, nextDashboardIdMap)
        : undefined;
      const capabilitiesList = [...requiredCapabilities].sort();
      const contentDigest = computeReleaseContentDigest({
        targetProjectId: remoteProject.id,
        entrySceneId: remoteEntrySceneId,
        minRuntimeVersion: TWIN_RELEASE_RUNTIME_VERSION,
        requiredCapabilities: capabilitiesList,
        scenes: sceneEntries,
        dashboards: dashboardEntries,
        assets: assetDescriptors
      });

      const candidateManifest: TwinReleaseManifest = {
        format: 'twin-studio/release',
        schemaVersion: 1,
        protocolVersion: PUBLISH_PROTOCOL_VERSION,
        targetProjectId: remoteProject.id,
        minRuntimeVersion: TWIN_RELEASE_RUNTIME_VERSION,
        requiredCapabilities: capabilitiesList,
        versionName: versionName.trim(),
        remark: remark.trim(),
        entrySceneId: remoteEntrySceneId,
        ...(remotePrimaryDashboardId ? { primaryDashboardId: remotePrimaryDashboardId } : {}),
        scenes: sceneEntries,
        dashboards: dashboardEntries,
        assets: assetDescriptors,
        blobMap,
        contentDigest,
        source: {
          sourceProjectId: project.projectId,
          sourceProjectName: project.name,
          sourceProjectRevision: project.revision,
          sourceManifestRevision: assetManifest.revision,
          desktopAppVersion: desktopAppVersion(),
          exportedAt: new Date().toISOString()
        }
      };

      const parsedManifest = TwinReleaseManifestSchema.safeParse(candidateManifest);
      if (!parsedManifest.success) {
        findings.push({
          severity: 'blocking',
          code: 'INVALID_MANIFEST',
          targetType: 'project',
          message: `发布清单自检未通过：${parsedManifest.error.issues.slice(0, 3).map((i) => i.message).join('；')}`
        });
      } else {
        manifest = parsedManifest.data;
        const previousDigest = binding?.lastContentDigest ?? remoteLastContentDigest ?? null;
        if (previousDigest && previousDigest === manifest.contentDigest) {
          noChangesDetected = true;
          findings.push({
            severity: 'info',
            code: 'NO_CHANGES_DETECTED',
            targetType: 'project',
            message: '检测到本次发布内容与上次发布版本完全一致（SHA-256 全部命中秒传），仍可继续发布新版本或直接返回。'
          });
        }
      }
    }

    const reusedBytes = noChangesDetected ? totalBytes : 0;
    const uploadBytes = Math.max(0, totalBytes - reusedBytes);
    const missingBlobCount = noChangesDetected ? 0 : requiredBlobs.length;
    const chunkCount = noChangesDetected
      ? 0
      : requiredBlobs.reduce((sum, blob) => sum + Math.max(1, Math.ceil(blob.byteSize / chunkSize)), 0);

    const estimatedDiskSufficient = caps.diskAvailableBytes >= uploadBytes + caps.diskMinReserveBytes;
    if (!estimatedDiskSufficient) {
      findings.push({
        severity: 'blocking',
        code: PUBLISH_ERROR_CODES.INSUFFICIENT_STORAGE,
        targetType: 'disk',
        message: `目标中台宿主物理磁盘可用空间不足（需增量 ${(uploadBytes / 1048576).toFixed(1)} MiB + 保护余量 ${(caps.diskMinReserveBytes / 1048576).toFixed(0)} MiB，当前可用 ${(caps.diskAvailableBytes / 1048576).toFixed(1)} MiB）。`,
        remediation: '请在中台服务器释放磁盘空间或扩容 TWIN_BLOB_STORAGE_DIR 所在磁盘后重试。'
      });
    }

    const canPublish = Boolean(manifest) && !findings.some((f) => f.severity === 'blocking');
    const snapshotDigest = manifest
      ? computeCanonicalSha256({
          contentDigest: manifest.contentDigest,
          options,
          versionName: manifest.versionName,
          remark: manifest.remark
        })
      : computeCanonicalSha256({ blocked: true, findings: findings.map((f) => `${f.code}:${f.targetId ?? ''}`) });

    const report: PublishPreflightReport = {
      canPublish,
      planDigest: snapshotDigest,
      manifest,
      findings,
      totalScenes: sceneEntries.length,
      totalDashboards: dashboardEntries.length,
      totalAssets: assetDescriptors.length,
      totalBytes,
      reusedBytes,
      uploadBytes,
      missingBlobCount,
      chunkCount,
      diskAvailableBytes: caps.diskAvailableBytes,
      diskMinReserveBytes: caps.diskMinReserveBytes,
      estimatedDiskSufficient,
      remoteProjectRevision: remoteProject.revision,
      remoteCurrentReleaseVersion: remoteProject.activeReleaseVersion ?? null,
      noChangesDetected
    };

    return {
      report,
      manifest,
      snapshotDigest,
      requiredBlobs,
      filesBySha256,
      documents: frozenDocuments,
      sceneIdMap: nextSceneIdMap,
      dashboardIdMap: nextDashboardIdMap,
      remoteProject,
      capabilities: caps
    };
  });
}
