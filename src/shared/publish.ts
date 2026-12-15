import { sha256 } from '@noble/hashes/sha2';
import { z } from 'zod';
import { VIEWER_RUNTIME_VERSION } from '../viewer/manifest';
import { DASHBOARD_THEME_IDS } from './dashboard-themes';
import { JsonValueSchema } from './schema';

export const PUBLISH_PROTOCOL_VERSION = 1 as const;
export const TWIN_RELEASE_RUNTIME_VERSION = Number(VIEWER_RUNTIME_VERSION);
export const DEFAULT_PUBLISH_CHUNK_BYTES = 4 * 1024 * 1024;
export const INLINE_DOCUMENT_MAX_BYTES = 32 * 1024 * 1024;
export const MAX_RELEASE_MANIFEST_BYTES = 64 * 1024 * 1024;
export const DEFAULT_DISK_MIN_RESERVE_BYTES = 1024 * 1024 * 1024;
export const MAX_SAFE_REVISION = 9_007_199_254_740_991;
export const MAX_RELEASE_FILES = 50_000;
export const MAX_SCRIPTS_PER_SCENE = 8;

export const VALIDATOR_CLI_FLAGS = {
  modeFlag: '--mode',
  inputFileFlag: '--input-file',
  contextFileFlag: '--context-file',
  draftMode: 'draft',
  releaseMode: 'release',
} as const;

export const PUBLISH_ERROR_CODES = {
  DESKTOP_BROWSER_CONTEXT_REJECTED: 'DESKTOP_BROWSER_CONTEXT_REJECTED',
  PLATFORM_NOT_BOOTSTRAPPED: 'PLATFORM_NOT_BOOTSTRAPPED',
  BLOB_PROMOTING_RETRY: 'BLOB_PROMOTING_RETRY',
  INSUFFICIENT_STORAGE: 'INSUFFICIENT_STORAGE',
  RELEASE_WITHDRAWN: 'RELEASE_WITHDRAWN',
  RELEASE_BASE_CONFLICT: 'RELEASE_BASE_CONFLICT',
  PROJECT_REVISION_CHANGED: 'PROJECT_REVISION_CHANGED',
  SCENE_REVISION_CHANGED: 'SCENE_REVISION_CHANGED',
  DASHBOARD_REVISION_CHANGED: 'DASHBOARD_REVISION_CHANGED',
  VERSION_NAME_EXISTS: 'VERSION_NAME_EXISTS',
  PROJECT_ARCHIVED: 'PROJECT_ARCHIVED',
  IDEMPOTENCY_KEY_CONFLICT: 'IDEMPOTENCY_KEY_CONFLICT',
  INVALID_SCENE: 'INVALID_SCENE',
  UNSUPPORTED_SCENE: 'UNSUPPORTED_SCENE',
  INVALID_DASHBOARD: 'INVALID_DASHBOARD',
  UNSUPPORTED_DASHBOARD: 'UNSUPPORTED_DASHBOARD',
  VALIDATOR_UNAVAILABLE: 'VALIDATOR_UNAVAILABLE',
  VALIDATOR_BUSY: 'VALIDATOR_BUSY',
  PUBLISH_RECOVERY_REQUIRED: 'PUBLISH_RECOVERY_REQUIRED',
  PUBLISH_SOURCE_CHANGED: 'PUBLISH_SOURCE_CHANGED',
  PUBLISH_UNSAVED_CHANGES: 'PUBLISH_UNSAVED_CHANGES',
  PUBLISH_CANCELLED: 'PUBLISH_CANCELLED',
  PUBLISH_IN_PROGRESS: 'PUBLISH_IN_PROGRESS',
} as const;

export type PublishErrorCode = typeof PUBLISH_ERROR_CODES[keyof typeof PUBLISH_ERROR_CODES];

const Uuid = z.string().uuid();
const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, '必须是 64 位小写十六进制 SHA-256 摘要');
const SafeNonNegativeInt = z.number().int().nonnegative().max(MAX_SAFE_REVISION);
const SafePositiveInt = z.number().int().positive().max(MAX_SAFE_REVISION);
const IsoTimestamp = z.string().refine((value) => Number.isFinite(Date.parse(value)), '时间戳格式无效');
const NonEmptyName = z.string().min(1).max(200).refine((s) => s.trim().length > 0 && !s.includes('\0'), '名称不能为空且不能包含空字符');
const VersionName = z.string().max(128).refine((s) => !s.includes('\0') && s.trim() === s, '版本名称最多 128 字且不能含空字符或首尾空白');
const RemarkText = z.string().max(500).refine((s) => !s.includes('\0') && s.trim() === s, '备注最多 500 字且不能含空字符或首尾空白');

export function isSafeRelativeReleasePath(value: string): boolean {
  return value.length > 0 && value.length <= 2048 &&
    !value.startsWith('/') && !value.includes('\\') && !/^[a-z]:/i.test(value) &&
    !/[\u0000-\u001f\u007f]/.test(value) && !/^[a-z][a-z\d+.-]*:/i.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

export function normalizePlatformBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2000 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('中台服务地址为空、过长或包含非法字符');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('请输入有效的 http:// 或 https:// 中台服务地址');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error('中台服务地址仅支持 http:// 或 https:// 且必须包含主机名');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('中台服务地址不得包含账号、密码、查询参数或片段');
  }
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${pathname}`;
}

export function isValidPlatformBaseUrl(raw: string): boolean {
  try {
    normalizePlatformBaseUrl(raw);
    return true;
  } catch {
    return false;
  }
}

export function isSafePreviewPath(value: string): boolean {
  if (!value || value.length > 2048 || !value.startsWith('/') || value.startsWith('//')) return false;
  if (value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    const resolved = new URL(value, 'https://twin-preview.invalid');
    return resolved.origin === 'https://twin-preview.invalid';
  } catch {
    return false;
  }
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, item]) => [key, canonicalValue(item)])
    );
  }
  return value;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function computeCanonicalSha256(value: unknown): string {
  const encoded = new TextEncoder().encode(JSON.stringify(canonicalValue(value)));
  return bytesToHex(sha256(encoded));
}

const RelativeReleasePath = z.string().refine(isSafeRelativeReleasePath, '必须是安全的相对路径');
export const PlatformBaseUrlSchema = z.string().max(2000).refine(isValidPlatformBaseUrl, '中台服务地址必须是有效的 http:// 或 https:// 地址，且不得包含凭据、查询参数或片段');
export const SafePreviewPathSchema = z.string().refine(isSafePreviewPath, '预览路径必须是安全的站内相对路径');

export const PublishStorageBackendSchema = z.enum(['local_fs', 'seaweedfs']);
export const PublishAssetKindSchema = z.enum(['model', 'environment', 'skybox', 'image', 'bake', 'dxf', 'script']);
export const PublishBlobMediaKindSchema = z.enum([
  'binary', 'glb', 'gltf', 'hdr', 'exr', 'image',
  'bake_uv', 'bake_rgba32f', 'bake_manifest', 'dxf', 'script',
  'scene_json', 'dashboard_json',
]);
export const PublishDashboardModeSchema = z.enum(['strict-static', 'scene-linked']);
export const PublishDashboardPolicySchema = z.enum(['strict-static', 'strip-desktop-live']);
export const ReleaseCapabilitySchema = z.enum([
  'bake', 'model-scripts', 'dxf', 'mqtt-bindings', 'simulation',
  'dashboard-static', 'dashboard-scene-link',
]);
export const TwinReleaseSourceKindSchema = z.enum(['desktop_publish', 'platform_draft', 'rollback_republish']);
export const TwinReleaseStatusSchema = z.enum(['published', 'withdrawn', 'archived']);
export const TwinReleaseAccessScopeSchema = z.enum(['project_members', 'private']);
export const TwinReleaseActorTypeSchema = z.enum(['user', 'desktop_integrated']);
export const DocumentUploadModeSchema = z.enum(['inline', 'blob_chunked']);

export const PublishCapabilitiesSchema = z.object({
  protocolVersion: z.literal(PUBLISH_PROTOCOL_VERSION),
  runtimeVersion: z.number().int().positive(),
  authMode: z.literal('none'),
  storageBackend: PublishStorageBackendSchema,
  chunkSizeBytes: SafePositiveInt,
  inlineDocumentMaxBytes: SafePositiveInt,
  maxManifestBytes: SafePositiveInt,
  diskTotalBytes: SafeNonNegativeInt,
  diskAvailableBytes: SafeNonNegativeInt,
  diskMinReserveBytes: SafeNonNegativeInt,
  projectUsedBlobBytes: SafeNonNegativeInt,
  supportedAssetKinds: z.array(PublishAssetKindSchema),
  supportedDashboardModes: z.array(PublishDashboardModeSchema),
  activePublishSessions: z.number().int().nonnegative(),
  maxConcurrentSessions: z.number().int().positive(),
}).strict();

export const DesktopCapabilitiesResponseSchema = z.object({
  ready: z.boolean(),
  serviceVersion: z.string().min(1).max(64),
  capabilities: PublishCapabilitiesSchema,
}).strict();

export const PublishOptionsSchema = z.object({
  includeMqttBindings: z.boolean().default(false),
  includeBake: z.boolean().default(true),
  includeEditorDxf: z.boolean().default(false),
  includeModelScripts: z.boolean().default(false),
  dashboardPolicy: PublishDashboardPolicySchema.default('strict-static'),
  syncToDrafts: z.boolean().default(false),
  activateOnCommit: z.boolean().default(true),
  accessScope: TwinReleaseAccessScopeSchema.default('project_members'),
}).strict();

export const PublishAssetFileSchema = z.object({
  path: RelativeReleasePath,
  sha256: Sha256Hex,
  size: SafePositiveInt,
  mediaKind: PublishBlobMediaKindSchema,
}).strict();

export const PublishAssetDescriptorSchema = z.object({
  localAssetId: Uuid,
  packageDigest: Sha256Hex,
  name: NonEmptyName,
  kind: PublishAssetKindSchema,
  entry: RelativeReleasePath,
  sourceUnit: z.enum(['m', 'cm', 'mm']),
  files: z.array(PublishAssetFileSchema).min(1).max(MAX_RELEASE_FILES),
  metadata: z.record(z.string(), JsonValueSchema),
}).strict().superRefine((asset, ctx) => {
  const prefix = `assets/packages/${asset.localAssetId}/`;
  const seenFolded = new Set<string>();
  let hasEntry = false;
  for (const file of asset.files) {
    if (!file.path.startsWith(prefix)) {
      ctx.addIssue({ code: 'custom', message: `资源 ${asset.name} 文件路径超出包前缀` });
    }
    if (file.path === asset.entry) hasEntry = true;
    const folded = file.path.normalize('NFC').toLowerCase();
    if (seenFolded.has(folded)) {
      ctx.addIssue({ code: 'custom', message: `资源 ${asset.name} 包含重复或大小写冲突的文件路径` });
    }
    seenFolded.add(folded);
  }
  if (!hasEntry) {
    ctx.addIssue({ code: 'custom', message: `资源 ${asset.name} 的入口不在文件列表中` });
  }
});

export const PublishDeviceBindingRefSchema = z.object({
  bindingId: Uuid,
  entityId: Uuid,
  localDeviceId: z.string().min(1).max(300),
  platformDeviceId: Uuid.nullable(),
  mappingMode: z.enum(['unbound', 'matched-by-code', 'explicit']),
}).strict();

export const PublishScriptRefSchema = z.object({
  entityId: Uuid,
  scriptAssetId: Uuid,
  sha256: Sha256Hex,
  size: z.number().int().positive().max(64 * 1024),
}).strict();

export const PublishSceneEntrySchema = z.object({
  localSceneId: Uuid,
  remoteSceneId: Uuid,
  name: NonEmptyName,
  order: z.number().int().nonnegative(),
  sourceRevision: SafeNonNegativeInt,
  documentSha256: Sha256Hex,
  documentBytes: SafePositiveInt,
  uploadMode: DocumentUploadModeSchema,
  referencedAssetIds: z.array(Uuid).max(MAX_RELEASE_FILES),
  hasBake: z.boolean(),
  bakeAssetId: Uuid.nullable(),
  bakeSourceHash: Sha256Hex.nullable(),
  scriptRefs: z.array(PublishScriptRefSchema).max(MAX_SCRIPTS_PER_SCENE),
  cadStripped: z.boolean(),
  mqttBindingsIncluded: z.boolean(),
  hasSimulation: z.boolean(),
  deviceBindingRefs: z.array(PublishDeviceBindingRefSchema).max(10_000).optional(),
}).strict();

export const PublishDashboardEntrySchema = z.object({
  localDashboardId: Uuid,
  remoteDashboardId: Uuid,
  name: NonEmptyName,
  sourceRevision: SafeNonNegativeInt,
  themeId: z.enum(DASHBOARD_THEME_IDS),
  documentSha256: Sha256Hex,
  documentBytes: SafePositiveInt,
  uploadMode: DocumentUploadModeSchema,
  compatibilityMode: PublishDashboardModeSchema,
  boundSceneIds: z.array(Uuid).max(10_000),
  strippedSourceCount: z.number().int().nonnegative(),
  role: z.enum(['primary', 'panel']).optional(),
  sceneId: Uuid.optional(),
  groupName: z.string().trim().min(1).max(80).optional(),
  displayOrder: z.number().int().min(0).max(10_000).optional(),
}).strict();

export const PublishSourceMetadataSchema = z.object({
  sourceProjectId: Uuid,
  sourceProjectName: NonEmptyName,
  sourceProjectRevision: SafeNonNegativeInt,
  sourceManifestRevision: SafeNonNegativeInt,
  desktopAppVersion: z.string().min(1).max(64),
  exportedAt: IsoTimestamp,
}).strict();

export const PublishBlobRefSchema = z.object({
  sha256: Sha256Hex,
  size: SafePositiveInt,
}).strict();

export const TwinReleaseManifestSchema = z.object({
  format: z.literal('twin-studio/release'),
  schemaVersion: z.literal(1),
  protocolVersion: z.literal(PUBLISH_PROTOCOL_VERSION),
  targetProjectId: Uuid,
  minRuntimeVersion: z.number().int().positive(),
  requiredCapabilities: z.array(ReleaseCapabilitySchema).max(32),
  versionName: VersionName,
  remark: RemarkText,
  entrySceneId: Uuid,
  primaryDashboardId: Uuid.optional(),
  scenes: z.array(PublishSceneEntrySchema).min(1).max(10_000),
  dashboards: z.array(PublishDashboardEntrySchema).max(500),
  assets: z.array(PublishAssetDescriptorSchema).max(MAX_RELEASE_FILES),
  blobMap: z.record(z.string(), z.record(z.string(), PublishBlobRefSchema)),
  contentDigest: Sha256Hex,
  source: PublishSourceMetadataSchema,
}).strict().superRefine((manifest, ctx) => {
  const remoteSceneIds = new Set<string>();
  const localSceneIds = new Set<string>();
  for (const scene of manifest.scenes) {
    const remoteKey = scene.remoteSceneId.toLowerCase();
    const localKey = scene.localSceneId.toLowerCase();
    if (remoteSceneIds.has(remoteKey) || localSceneIds.has(localKey)) {
      ctx.addIssue({ code: 'custom', message: '发布清单包含重复场景 ID' });
    }
    remoteSceneIds.add(remoteKey);
    localSceneIds.add(localKey);
  }
  if (!remoteSceneIds.has(manifest.entrySceneId.toLowerCase())) {
    ctx.addIssue({ code: 'custom', path: ['entrySceneId'], message: '入口场景不在发布清单的场景列表中' });
  }

  const remoteDashIds = new Set<string>();
  const localDashIds = new Set<string>();
  for (const dash of manifest.dashboards) {
    const rk = dash.remoteDashboardId.toLowerCase();
    const lk = dash.localDashboardId.toLowerCase();
    if (remoteDashIds.has(rk) || localDashIds.has(lk)) {
      ctx.addIssue({ code: 'custom', message: '发布清单包含重复大屏 ID' });
    }
    remoteDashIds.add(rk);
    localDashIds.add(lk);
  }
  if (manifest.primaryDashboardId !== undefined && !remoteDashIds.has(manifest.primaryDashboardId.toLowerCase())) {
    ctx.addIssue({ code: 'custom', path: ['primaryDashboardId'], message: '默认主大屏不在发布清单的大屏列表中' });
  }

  const assetMap = new Map<string, typeof manifest.assets[number]>();
  let totalFiles = 0;
  for (const asset of manifest.assets) {
    const key = asset.localAssetId.toLowerCase();
    if (assetMap.has(key)) {
      ctx.addIssue({ code: 'custom', message: `发布清单包含重复资产 ID：${asset.localAssetId}` });
    }
    assetMap.set(key, asset);
    totalFiles += asset.files.length;
  }
  if (totalFiles > MAX_RELEASE_FILES) {
    ctx.addIssue({ code: 'custom', message: `发布清单包含的资源文件总数超过上限 ${MAX_RELEASE_FILES}` });
  }

  for (const scene of manifest.scenes) {
    for (const refId of scene.referencedAssetIds) {
      if (!assetMap.has(refId.toLowerCase())) {
        ctx.addIssue({ code: 'custom', message: `场景 ${scene.name} 引用的资产 ${refId} 不在发布清单中` });
      }
    }
  }

  if (Object.keys(manifest.blobMap).length !== assetMap.size) {
    ctx.addIssue({ code: 'custom', path: ['blobMap'], message: 'blobMap 资产数量与 assets 清单不一致' });
  }
  for (const [assetId, filesMap] of Object.entries(manifest.blobMap)) {
    const asset = assetMap.get(assetId.toLowerCase());
    if (!asset || Object.keys(filesMap).length !== asset.files.length) {
      ctx.addIssue({ code: 'custom', path: ['blobMap', assetId], message: `资产 ${assetId} 的 blobMap 映射不完整` });
      continue;
    }
    for (const file of asset.files) {
      const mapped = filesMap[file.path];
      if (!mapped || mapped.sha256 !== file.sha256 || mapped.size !== file.size) {
        ctx.addIssue({ code: 'custom', path: ['blobMap', assetId, file.path], message: `资产文件 ${file.path} 的摘要或大小与 blobMap 不一致` });
      }
    }
  }
});

export function computeAssetPackageDigest(asset: {
  localAssetId: string;
  kind: z.infer<typeof PublishAssetKindSchema>;
  entry: string;
  sourceUnit: 'm' | 'cm' | 'mm';
  files: ReadonlyArray<{ path: string; sha256: string; size: number }>;
}): string {
  const prefix = `assets/packages/${asset.localAssetId}/`;
  const rel = (p: string) => (p.startsWith(prefix) ? p.slice(prefix.length) : p);
  const sortedFiles = [...asset.files]
    .map((f) => [rel(f.path), f.sha256, f.size] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return computeCanonicalSha256({
    kind: asset.kind,
    entry: rel(asset.entry),
    sourceUnit: asset.sourceUnit,
    files: sortedFiles,
  });
}

export function computeReleaseContentDigest(input: {
  targetProjectId: string;
  entrySceneId: string;
  minRuntimeVersion: number;
  requiredCapabilities: readonly string[];
  scenes: ReadonlyArray<{ remoteSceneId: string; order: number; documentSha256: string }>;
  dashboards: ReadonlyArray<{ remoteDashboardId: string; documentSha256: string }>;
  assets: ReadonlyArray<{ localAssetId: string; packageDigest: string }>;
}): string {
  return computeCanonicalSha256({
    targetProjectId: input.targetProjectId.toLowerCase(),
    entrySceneId: input.entrySceneId.toLowerCase(),
    minRuntimeVersion: input.minRuntimeVersion,
    requiredCapabilities: [...input.requiredCapabilities].sort(),
    scenes: [...input.scenes]
      .map((s) => ({ id: s.remoteSceneId.toLowerCase(), order: s.order, sha256: s.documentSha256 }))
      .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1)),
    dashboards: [...input.dashboards]
      .map((d) => ({ id: d.remoteDashboardId.toLowerCase(), sha256: d.documentSha256 }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
    assets: [...input.assets]
      .map((a) => ({ id: a.localAssetId.toLowerCase(), digest: a.packageDigest }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
  });
}

/** 中台浏览器端直接发布请求（POST /api/v1/projects/:projectId/releases） */
export const PlatformDraftReleaseRequestSchema = z.object({
  sceneIds: z.array(Uuid).min(1).max(10_000),
  entrySceneId: Uuid,
  dashboardIds: z.array(Uuid).max(500).default([]),
  primaryDashboardId: Uuid.optional(),
  versionName: VersionName,
  remark: RemarkText,
  accessScope: TwinReleaseAccessScopeSchema.default('project_members'),
  activateOnCommit: z.boolean().default(true),
  expectedProjectRevision: SafeNonNegativeInt,
  expectedSceneRevisions: z.record(Uuid, SafeNonNegativeInt),
  expectedDashboardRevisions: z.record(Uuid, SafeNonNegativeInt).default({}),
  idempotencyKey: Uuid.optional(),
}).strict().superRefine((req, ctx) => {
  const sceneSet = new Set(req.sceneIds.map((id) => id.toLowerCase()));
  if (sceneSet.size !== req.sceneIds.length) {
    ctx.addIssue({ code: 'custom', path: ['sceneIds'], message: 'sceneIds 不能包含重复项' });
  }
  if (!sceneSet.has(req.entrySceneId.toLowerCase())) {
    ctx.addIssue({ code: 'custom', path: ['entrySceneId'], message: '入口场景必须属于 sceneIds' });
  }
  const sceneRevKeys = new Set(Object.keys(req.expectedSceneRevisions).map((id) => id.toLowerCase()));
  if (sceneRevKeys.size !== sceneSet.size || [...sceneSet].some((id) => !sceneRevKeys.has(id))) {
    ctx.addIssue({ code: 'custom', path: ['expectedSceneRevisions'], message: 'expectedSceneRevisions 必须与 sceneIds 精确一一对应' });
  }
  const dashSet = new Set(req.dashboardIds.map((id) => id.toLowerCase()));
  if (dashSet.size !== req.dashboardIds.length) {
    ctx.addIssue({ code: 'custom', path: ['dashboardIds'], message: 'dashboardIds 不能包含重复项' });
  }
  const dashRevKeys = new Set(Object.keys(req.expectedDashboardRevisions).map((id) => id.toLowerCase()));
  if (dashRevKeys.size !== dashSet.size || [...dashSet].some((id) => !dashRevKeys.has(id))) {
    ctx.addIssue({ code: 'custom', path: ['expectedDashboardRevisions'], message: 'expectedDashboardRevisions 必须与 dashboardIds 精确一一对应' });
  }
  if (req.primaryDashboardId !== undefined && !dashSet.has(req.primaryDashboardId.toLowerCase())) {
    ctx.addIssue({ code: 'custom', path: ['primaryDashboardId'], message: '默认主大屏必须属于 dashboardIds' });
  }
});

/** 桌面端发布会话协议（/api/v1/desktop/projects/:projectId/publish-sessions） */
export const DesktopRequiredBlobSchema = z.object({
  sha256: Sha256Hex,
  byteSize: SafePositiveInt,
  mediaKind: PublishBlobMediaKindSchema,
}).strict();

export const DesktopPublishSessionInitRequestSchema = z.object({
  idempotencyKey: Uuid,
  expectedProjectRevision: SafeNonNegativeInt,
  options: PublishOptionsSchema,
  manifest: TwinReleaseManifestSchema,
  requiredBlobs: z.array(DesktopRequiredBlobSchema).max(MAX_RELEASE_FILES + 10_500),
}).strict();

export const DesktopBlobUploadProgressSchema = z.object({
  sha256: Sha256Hex,
  byteSize: SafePositiveInt,
  chunkSize: SafePositiveInt,
  totalChunks: z.number().int().positive(),
  status: z.enum(['pending', 'uploading', 'promoting', 'verified']),
  receivedChunks: z.array(z.number().int().nonnegative()),
}).strict();

export const DesktopDocumentUploadProgressSchema = z.object({
  docKind: z.enum(['scene', 'dashboard']),
  docId: Uuid,
  sha256: Sha256Hex,
  byteSize: SafePositiveInt,
  validated: z.boolean(),
}).strict();

export const DesktopPublishSessionInitResponseSchema = z.object({
  sessionId: Uuid,
  projectId: Uuid,
  status: z.enum(['open', 'uploading', 'validated', 'committed', 'cancelled', 'failed', 'expired']),
  expiresAt: IsoTimestamp,
  capabilities: PublishCapabilitiesSchema,
  existingBlobs: z.array(Sha256Hex),
  missingBlobs: z.array(DesktopBlobUploadProgressSchema),
  missingDocuments: z.array(z.object({
    docKind: z.enum(['scene', 'dashboard']),
    docId: Uuid,
    sha256: Sha256Hex,
    byteSize: SafePositiveInt,
  }).strict()),
}).strict();

export const DesktopDocumentBindBlobRequestSchema = z.object({
  blobSha256: Sha256Hex,
  byteSize: SafePositiveInt,
  mediaKind: z.enum(['scene_json', 'dashboard_json']),
}).strict();

export const DesktopPublishCommitRequestSchema = z.object({
  commitIdempotencyKey: Uuid,
  expectedProjectRevision: SafeNonNegativeInt,
  versionName: VersionName.optional(),
  remark: RemarkText.optional(),
  activateOnCommit: z.boolean().optional(),
  accessScope: TwinReleaseAccessScopeSchema.optional(),
}).strict();

/** 发布版本摘要与详情（中台发布中心 + 桌面回执 + 在线预览共用） */
export const TwinReleaseSceneSummarySchema = z.object({
  sceneId: Uuid,
  localSceneId: Uuid.nullable().optional(),
  name: NonEmptyName,
  order: z.number().int().nonnegative(),
  sourceRevision: SafeNonNegativeInt,
  documentSha256: Sha256Hex,
  documentBytes: SafePositiveInt,
  hasBake: z.boolean(),
  cadStripped: z.boolean(),
  mqttBindingsIncluded: z.boolean(),
}).strict();

export const TwinReleaseDashboardSummarySchema = z.object({
  dashboardId: Uuid,
  localDashboardId: Uuid.nullable().optional(),
  name: NonEmptyName,
  sourceRevision: SafeNonNegativeInt,
  themeId: z.enum(DASHBOARD_THEME_IDS),
  documentSha256: Sha256Hex,
  documentBytes: SafePositiveInt,
  compatibilityMode: PublishDashboardModeSchema,
  role: z.enum(['primary', 'panel']).optional(),
  sceneId: Uuid.nullable().optional(),
  groupName: z.string().trim().min(1).max(80).nullable().optional(),
  displayOrder: z.number().int().min(0).max(10_000).nullable().optional(),
}).strict();

export const TwinReleaseAssetSummarySchema = z.object({
  assetId: Uuid,
  packageDigest: Sha256Hex,
  name: NonEmptyName,
  kind: PublishAssetKindSchema,
  entry: RelativeReleasePath,
  sourceUnit: z.enum(['m', 'cm', 'mm']),
  files: z.array(PublishAssetFileSchema).min(1),
  metadata: z.record(z.string(), JsonValueSchema),
}).strict();

export const TwinReleaseSummarySchema = z.object({
  releaseId: Uuid,
  projectId: Uuid,
  version: SafePositiveInt,
  versionName: z.string().max(128),
  remark: z.string().max(500),
  sourceKind: TwinReleaseSourceKindSchema,
  status: TwinReleaseStatusSchema,
  accessScope: TwinReleaseAccessScopeSchema,
  runtimeVersion: z.number().int().positive(),
  entrySceneId: Uuid,
  primaryDashboardId: Uuid.nullable().optional(),
  sceneCount: z.number().int().nonnegative(),
  dashboardCount: z.number().int().nonnegative(),
  assetCount: z.number().int().nonnegative(),
  totalBytes: SafeNonNegativeInt,
  dedupBlobBytes: SafeNonNegativeInt,
  contentDigest: Sha256Hex,
  isActive: z.boolean(),
  actorType: TwinReleaseActorTypeSchema,
  publishedBy: z.string().max(128),
  publishedAt: IsoTimestamp,
  webPreviewPath: SafePreviewPathSchema,
}).strict();

export const TwinReleaseDetailSchema = TwinReleaseSummarySchema.extend({
  scenes: z.array(TwinReleaseSceneSummarySchema),
  dashboards: z.array(TwinReleaseDashboardSummarySchema),
  assets: z.array(TwinReleaseAssetSummarySchema),
  sourceProjectId: Uuid.nullable().optional(),
  sourceProjectName: z.string().max(200).nullable().optional(),
}).strict();

export const TwinReleaseStorageStatsSchema = z.object({
  projectId: Uuid,
  storageBackend: PublishStorageBackendSchema,
  releaseCount: z.number().int().nonnegative(),
  blobCount: z.number().int().nonnegative(),
  logicalTotalBytes: SafeNonNegativeInt,
  physicalUsedBytes: SafeNonNegativeInt,
  diskTotalBytes: SafeNonNegativeInt,
  diskAvailableBytes: SafeNonNegativeInt,
  diskMinReserveBytes: SafeNonNegativeInt,
}).strict();

export const DesktopPublishSessionStatusSchema = z.object({
  sessionId: Uuid,
  projectId: Uuid,
  status: z.enum(['open', 'uploading', 'validated', 'committed', 'cancelled', 'failed', 'expired']),
  expiresAt: IsoTimestamp,
  blobs: z.array(DesktopBlobUploadProgressSchema),
  documents: z.array(DesktopDocumentUploadProgressSchema),
  release: TwinReleaseSummarySchema.optional(),
  projectRevision: SafeNonNegativeInt.optional(),
}).strict();

export const DesktopPublishCommitResponseSchema = z.object({
  release: TwinReleaseSummarySchema,
  projectRevision: SafeNonNegativeInt,
  webPreviewPath: SafePreviewPathSchema,
}).strict();

/** 桌面端连接档案、预检、进度与回执（IPC / Preload / Renderer 共用） */
export const DesktopConnectionProfileSchema = z.object({
  profileId: Uuid,
  name: NonEmptyName,
  baseUrl: PlatformBaseUrlSchema,
  lastVerifiedAt: IsoTimestamp.nullable(),
  createdAt: IsoTimestamp,
}).strict();

export const DesktopConnectionSaveInputSchema = z.object({
  profileId: Uuid.optional(),
  name: NonEmptyName,
  baseUrl: PlatformBaseUrlSchema,
}).strict();

export const DesktopConnectionTestResultSchema = z.object({
  ok: z.boolean(),
  baseUrl: PlatformBaseUrlSchema,
  isPlainHttp: z.boolean(),
  ready: z.boolean(),
  serviceVersion: z.string().max(64),
  capabilities: PublishCapabilitiesSchema.nullable(),
  latencyMs: z.number().int().nonnegative(),
  message: z.string().max(500).optional(),
}).strict();

export const RemoteProjectSummarySchema = z.object({
  id: Uuid,
  name: NonEmptyName,
  code: z.string().min(1).max(64),
  description: z.string().max(1000),
  category: z.enum(['factory', 'water', 'energy']),
  status: z.enum(['draft', 'active', 'archived']),
  revision: SafeNonNegativeInt,
  activeReleaseVersion: SafePositiveInt.nullable().optional(),
  updatedAt: IsoTimestamp,
}).strict();

export const RemoteProjectCreateInputSchema = z.object({
  name: z.string().trim().min(1).max(50),
  code: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{2,31}$/, '项目编码须为 3-32 位字母开头字母数字下划线或连字符'),
  description: z.string().max(250).default(''),
  category: z.enum(['factory', 'water', 'energy']).default('factory'),
}).strict();

export const DesktopProjectBindingSchema = z.object({
  localProjectId: Uuid,
  profileId: Uuid,
  remoteProjectId: Uuid,
  remoteProjectName: NonEmptyName,
  remoteProjectCode: z.string().min(1).max(64),
  lastReleaseVersion: SafePositiveInt.nullable(),
  lastPublishedAt: IsoTimestamp.nullable(),
  lastContentDigest: Sha256Hex.nullable(),
  sceneIdMap: z.record(Uuid, Uuid),
  dashboardIdMap: z.record(Uuid, Uuid),
  resumableSession: z.object({
    sessionId: Uuid,
    idempotencyKey: Uuid,
    snapshotDigest: Sha256Hex,
    createdAt: IsoTimestamp,
    completedChunks: z.number().int().nonnegative(),
    totalChunks: z.number().int().nonnegative(),
  }).strict().nullable(),
}).strict();

export const PublishFindingSchema = z.object({
  severity: z.enum(['blocking', 'warning', 'info']),
  code: z.string().min(1).max(80),
  targetType: z.enum(['project', 'scene', 'dashboard', 'asset', 'disk', 'connection']),
  targetId: z.string().max(128).optional(),
  targetName: z.string().max(200).optional(),
  message: z.string().min(1).max(1000),
  remediation: z.string().max(500).optional(),
}).strict();

export const PublishPreflightRequestSchema = z.object({
  projectId: Uuid,
  profileId: Uuid,
  remoteProjectId: Uuid,
  sceneIds: z.array(Uuid).min(1).max(10_000),
  entrySceneId: Uuid,
  dashboardIds: z.array(Uuid).max(500).default([]),
  primaryDashboardId: Uuid.optional(),
  versionName: VersionName.default(''),
  remark: RemarkText.default(''),
  options: PublishOptionsSchema,
}).strict();

export const PublishPreflightReportSchema = z.object({
  canPublish: z.boolean(),
  planDigest: Sha256Hex,
  manifest: TwinReleaseManifestSchema.nullable(),
  findings: z.array(PublishFindingSchema),
  totalScenes: z.number().int().nonnegative(),
  totalDashboards: z.number().int().nonnegative(),
  totalAssets: z.number().int().nonnegative(),
  totalBytes: SafeNonNegativeInt,
  reusedBytes: SafeNonNegativeInt,
  uploadBytes: SafeNonNegativeInt,
  missingBlobCount: z.number().int().nonnegative(),
  chunkCount: z.number().int().nonnegative(),
  diskAvailableBytes: SafeNonNegativeInt.nullable(),
  diskMinReserveBytes: SafeNonNegativeInt.nullable(),
  estimatedDiskSufficient: z.boolean(),
  remoteProjectRevision: SafeNonNegativeInt,
  remoteCurrentReleaseVersion: SafePositiveInt.nullable(),
  noChangesDetected: z.boolean(),
}).strict();

export const PublishStartRequestSchema = z.object({
  operationId: Uuid,
  projectId: Uuid,
  profileId: Uuid,
  remoteProjectId: Uuid,
  sceneIds: z.array(Uuid).min(1).max(10_000),
  entrySceneId: Uuid,
  dashboardIds: z.array(Uuid).max(500).default([]),
  primaryDashboardId: Uuid.optional(),
  versionName: VersionName.default(''),
  remark: RemarkText.default(''),
  options: PublishOptionsSchema,
  expectedProjectRevision: SafeNonNegativeInt,
  resumeSessionId: Uuid.optional(),
}).strict();

export const PublishPhaseSchema = z.enum([
  'preflighting', 'initializing', 'uploading', 'validating',
  'committing', 'completed', 'cancelled', 'error',
]);

export const PublishProgressSchema = z.object({
  operationId: Uuid,
  projectId: Uuid,
  phase: PublishPhaseSchema,
  completedBytes: SafeNonNegativeInt,
  totalBytes: SafeNonNegativeInt,
  skippedBytes: SafeNonNegativeInt,
  completedChunks: z.number().int().nonnegative(),
  totalChunks: z.number().int().nonnegative(),
  currentFile: z.string().max(500).optional(),
  cancellable: z.boolean(),
  message: z.string().max(1000),
}).strict();

export const PublishReceiptSchema = z.object({
  operationId: Uuid,
  projectId: Uuid,
  profileId: Uuid,
  remoteProjectId: Uuid,
  release: TwinReleaseSummarySchema,
  projectRevision: SafeNonNegativeInt,
  webPreviewPath: SafePreviewPathSchema,
  uploadedBytes: SafeNonNegativeInt,
  reusedBytes: SafeNonNegativeInt,
  durationMs: z.number().int().nonnegative(),
}).strict();

export const PublishCancelResultSchema = z.enum(['requested', 'committing', 'not-found']);

/** Node 校验器结构化输出契约 */
export const ValidatorIssueSchema = z.object({
  code: z.string().min(1).max(80),
  path: z.string().max(300).optional(),
  message: z.string().min(1).max(500),
}).strict();

export const ReleaseValidationResultSchema = z.object({
  ok: z.boolean(),
  code: z.string().max(80).optional(),
  documentSha256: Sha256Hex.optional(),
  summary: z.object({
    kind: z.enum(['scene', 'dashboard']),
    id: Uuid,
    projectId: Uuid,
    revision: SafeNonNegativeInt,
    referencedAssetIds: z.array(Uuid).optional(),
    entityCount: z.number().int().nonnegative().optional(),
    widgetCount: z.number().int().nonnegative().optional(),
    themeId: z.enum(DASHBOARD_THEME_IDS).optional(),
  }).strict().optional(),
  issues: z.array(ValidatorIssueSchema).max(200),
}).strict();

export type PublishStorageBackend = z.infer<typeof PublishStorageBackendSchema>;
export type PublishAssetKind = z.infer<typeof PublishAssetKindSchema>;
export type PublishBlobMediaKind = z.infer<typeof PublishBlobMediaKindSchema>;
export type PublishDashboardMode = z.infer<typeof PublishDashboardModeSchema>;
export type PublishDashboardPolicy = z.infer<typeof PublishDashboardPolicySchema>;
export type ReleaseCapability = z.infer<typeof ReleaseCapabilitySchema>;
export type TwinReleaseSourceKind = z.infer<typeof TwinReleaseSourceKindSchema>;
export type TwinReleaseStatus = z.infer<typeof TwinReleaseStatusSchema>;
export type TwinReleaseAccessScope = z.infer<typeof TwinReleaseAccessScopeSchema>;
export type TwinReleaseActorType = z.infer<typeof TwinReleaseActorTypeSchema>;
export type PublishCapabilities = z.infer<typeof PublishCapabilitiesSchema>;
export type DesktopCapabilitiesResponse = z.infer<typeof DesktopCapabilitiesResponseSchema>;
export type PublishOptions = z.infer<typeof PublishOptionsSchema>;
export type PublishAssetFile = z.infer<typeof PublishAssetFileSchema>;
export type PublishAssetDescriptor = z.infer<typeof PublishAssetDescriptorSchema>;
export type PublishDeviceBindingRef = z.infer<typeof PublishDeviceBindingRefSchema>;
export type PublishScriptRef = z.infer<typeof PublishScriptRefSchema>;
export type PublishSceneEntry = z.infer<typeof PublishSceneEntrySchema>;
export type PublishDashboardEntry = z.infer<typeof PublishDashboardEntrySchema>;
export type PublishSourceMetadata = z.infer<typeof PublishSourceMetadataSchema>;
export type TwinReleaseManifest = z.infer<typeof TwinReleaseManifestSchema>;
export type PlatformDraftReleaseRequest = z.infer<typeof PlatformDraftReleaseRequestSchema>;
export type DesktopRequiredBlob = z.infer<typeof DesktopRequiredBlobSchema>;
export type DesktopPublishSessionInitRequest = z.infer<typeof DesktopPublishSessionInitRequestSchema>;
export type DesktopBlobUploadProgress = z.infer<typeof DesktopBlobUploadProgressSchema>;
export type DesktopDocumentUploadProgress = z.infer<typeof DesktopDocumentUploadProgressSchema>;
export type DesktopPublishSessionInitResponse = z.infer<typeof DesktopPublishSessionInitResponseSchema>;
export type DesktopPublishSessionStatus = z.infer<typeof DesktopPublishSessionStatusSchema>;
export type DesktopDocumentBindBlobRequest = z.infer<typeof DesktopDocumentBindBlobRequestSchema>;
export type DesktopPublishCommitRequest = z.infer<typeof DesktopPublishCommitRequestSchema>;
export type DesktopPublishCommitResponse = z.infer<typeof DesktopPublishCommitResponseSchema>;
export type TwinReleaseSceneSummary = z.infer<typeof TwinReleaseSceneSummarySchema>;
export type TwinReleaseDashboardSummary = z.infer<typeof TwinReleaseDashboardSummarySchema>;
export type TwinReleaseAssetSummary = z.infer<typeof TwinReleaseAssetSummarySchema>;
export type TwinReleaseSummary = z.infer<typeof TwinReleaseSummarySchema>;
export type TwinReleaseDetail = z.infer<typeof TwinReleaseDetailSchema>;
export type TwinReleaseStorageStats = z.infer<typeof TwinReleaseStorageStatsSchema>;
export type DesktopConnectionProfile = z.infer<typeof DesktopConnectionProfileSchema>;
export type DesktopConnectionSaveInput = z.infer<typeof DesktopConnectionSaveInputSchema>;
export type DesktopConnectionTestResult = z.infer<typeof DesktopConnectionTestResultSchema>;
export type RemoteProjectSummary = z.infer<typeof RemoteProjectSummarySchema>;
export type RemoteProjectCreateInput = z.infer<typeof RemoteProjectCreateInputSchema>;
export type DesktopProjectBinding = z.infer<typeof DesktopProjectBindingSchema>;
export type PublishFinding = z.infer<typeof PublishFindingSchema>;
export type PublishPreflightRequest = z.infer<typeof PublishPreflightRequestSchema>;
export type PublishPreflightReport = z.infer<typeof PublishPreflightReportSchema>;
export type PublishStartRequest = z.infer<typeof PublishStartRequestSchema>;
export type PublishPhase = z.infer<typeof PublishPhaseSchema>;
export type PublishProgress = z.infer<typeof PublishProgressSchema>;
export type PublishReceipt = z.infer<typeof PublishReceiptSchema>;
export type PublishCancelResult = z.infer<typeof PublishCancelResultSchema>;
export type ValidatorIssue = z.infer<typeof ValidatorIssueSchema>;
export type ReleaseValidationResult = z.infer<typeof ReleaseValidationResultSchema>;

/** 桌面端从中台资源中心同步模型与参数脚本契约 */
export const RemoteProjectAssetKindSchema = z.enum(['model', 'environment', 'combo', 'skybox', 'image', 'script']);
export const RemoteProjectAssetFormatSchema = z.enum(['glb', 'png', 'jpeg', 'hdr', 'exr', 'js', 'mjs']);

export const RemoteProjectAssetItemSchema = z.object({
  projectId: Uuid,
  id: Uuid,
  revision: SafePositiveInt,
  fileRevision: SafePositiveInt,
  createdBy: Uuid,
  name: NonEmptyName,
  kind: RemoteProjectAssetKindSchema,
  modelPurpose: z.enum(['', 'SCENE', 'INSPECTION']),
  deviceType: z.string().max(100),
  sourceUnit: z.enum(['', 'm', 'cm', 'mm']),
  boundScriptAssetId: z.union([z.literal(''), Uuid]).optional().default(''),
  tags: z.array(z.string().min(1).max(64)).max(12),
  license: z.enum(['owned', 'CC0-1.0', 'CC-BY-4.0']),
  attribution: z.string().min(1).max(600),
  sourceUrl: z.string().max(600),
  fileName: z.string().min(1).max(200),
  format: RemoteProjectAssetFormatSchema,
  byteSize: SafePositiveInt,
  sha256: Sha256Hex,
  createdAt: IsoTimestamp,
}).strict();

export const PlatformAssetSyncActionSchema = z.enum(['create', 'update', 'unchanged']);

export const PlatformAssetSyncPreviewItemSchema = z.object({
  remote: RemoteProjectAssetItemSchema,
  action: PlatformAssetSyncActionSchema,
  localAssetId: Uuid.nullable(),
  localName: z.string().nullable(),
  localSha256: Sha256Hex.nullable(),
  remoteBoundScriptName: z.string().nullable(),
  reason: z.string().max(300),
}).strict();

export const PlatformAssetSyncPreviewSchema = z.object({
  projectId: Uuid,
  profileId: Uuid,
  remoteProjectId: Uuid,
  remoteProjectRevision: SafeNonNegativeInt,
  items: z.array(PlatformAssetSyncPreviewItemSchema).max(5000),
}).strict();

export const PlatformAssetSyncRequestSchema = z.object({
  projectId: Uuid,
  profileId: Uuid,
  remoteProjectId: Uuid,
  assetIds: z.array(Uuid).max(5000).optional(),
  includeBoundScripts: z.boolean().default(true),
  upgradeScenesToLatest: z.boolean().default(true),
}).strict();

export const PlatformAssetSyncSceneUpgradeSummarySchema = z.object({
  sceneId: Uuid,
  sceneName: NonEmptyName,
  upgradedModelEntities: z.number().int().nonnegative(),
  upgradedScriptBindings: z.number().int().nonnegative(),
  upgradedEnvironmentModel: z.boolean(),
}).strict();

export const PlatformAssetSyncResultSchema = z.object({
  projectId: Uuid,
  remoteProjectId: Uuid,
  createdCount: z.number().int().nonnegative(),
  updatedCount: z.number().int().nonnegative(),
  unchangedCount: z.number().int().nonnegative(),
  upgradedSceneCount: z.number().int().nonnegative(),
  upgradedEntityCount: z.number().int().nonnegative(),
  upgradedScriptCount: z.number().int().nonnegative(),
  sceneUpgrades: z.array(PlatformAssetSyncSceneUpgradeSummarySchema).max(10_000),
}).strict();

export type RemoteProjectAssetKind = z.infer<typeof RemoteProjectAssetKindSchema>;
export type RemoteProjectAssetFormat = z.infer<typeof RemoteProjectAssetFormatSchema>;
export type RemoteProjectAssetItem = z.infer<typeof RemoteProjectAssetItemSchema>;
export type PlatformAssetSyncAction = z.infer<typeof PlatformAssetSyncActionSchema>;
export type PlatformAssetSyncPreviewItem = z.infer<typeof PlatformAssetSyncPreviewItemSchema>;
export type PlatformAssetSyncPreview = z.infer<typeof PlatformAssetSyncPreviewSchema>;
export type PlatformAssetSyncRequest = z.infer<typeof PlatformAssetSyncRequestSchema>;
export type PlatformAssetSyncSceneUpgradeSummary = z.infer<typeof PlatformAssetSyncSceneUpgradeSummarySchema>;
export type PlatformAssetSyncResult = z.infer<typeof PlatformAssetSyncResultSchema>;
