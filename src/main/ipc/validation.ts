import { z } from 'zod';
import { BAKE_CHUNK_LIMIT, BakeRequestSchema, BakeUploadSchema } from '../../shared/bake';
import { IPC } from '../../shared/channels';
import { DashboardDocumentSchema } from '../../shared/dashboard';
import { findBuiltinModel } from '../../shared/builtin-models';
import { ApplicationError } from '../../shared/errors';
import {
  DesktopConnectionSaveInputSchema,
  PlatformAssetSyncRequestSchema,
  PlatformBaseUrlSchema,
  PublishPreflightRequestSchema,
  PublishStartRequestSchema,
  RemoteProjectCreateInputSchema,
  SafePreviewPathSchema
} from '../../shared/publish';
import { HistoryAuditCursorSchema, HistoryQuerySchema, HistorySettingsSchema, MqttSettingsSchema, ProjectAssetSchema, SceneDocumentSchema } from '../../shared/schema';
import { SimulationScenarioSchema } from '../../shared/simulation';
import { rejectEmbeddedMqttCredentials, requireExplicitBindingTtl } from '../util/scene-validation';

const id = z.string().uuid();
const revision = z.number().int().nonnegative().safe();
const importableAssetKind = z.enum(['model', 'environment', 'skybox', 'image', 'dxf', 'script']);
const batchImportOptions = z.object({
  defaultUnit: z.enum(['m', 'cm', 'mm']).optional(),
  applyUnitToAll: z.boolean().optional()
}).strict();
const simulationSpeed = z.number().finite().min(0.1).max(100);
const simulationStepDeltaMs = z.number().finite().positive().max(3_600_000).optional();
const name = z.string().min(1).max(200).refine((value) => value.trim().length > 0, '名称不能为空白字符');
const secureMqttUrl = z.string().min(1).max(2000).refine((value) => {
  try {
    const parsed = new URL(value);
    return ['mqtts:', 'wss:'].includes(parsed.protocol) && Boolean(parsed.hostname) &&
      !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
  } catch {
    return false;
  }
}, '凭据保存仅支持不含账号、口令或参数的 mqtts / wss 地址');
const preferences = z.object({ theme: z.enum(['light', 'dark']) }).strict();
const exportOptions = z.object({
  projectId: id,
  sceneIds: z.array(id).min(1).max(10_000),
  entrySceneId: id,
  format: z.enum(['directory', 'zip']),
  includeMqttBindings: z.boolean(),
  dashboardIds: z.array(id).max(500).optional(),
  primaryDashboardId: id.nullable().optional()
}).strict();
const historyExportOptions = z.object({
  projectId: id,
  sceneId: id,
  startUtcMs: z.number().int().safe(),
  endUtcMsExclusive: z.number().int().safe(),
  deviceIds: z.array(z.string().min(1).max(300)).max(10_000).optional(),
  includeSceneVersions: z.boolean()
}).strict().refine((value) => value.startUtcMs < value.endUtcMsExclusive);
const publishTestTarget = z.union([
  z.object({ profileId: id }).strict(),
  z.object({ baseUrl: PlatformBaseUrlSchema }).strict()
]);
const publishQuery = z.string().max(100).refine((value) => !value.includes('\0'), '搜索关键词不能包含空字符').optional();

const schemas: Record<string, z.ZodType> = {
  [IPC.preferencesGet]: z.tuple([]),
  [IPC.preferencesSet]: z.tuple([preferences]),
  [IPC.windowMinimize]: z.tuple([]),
  [IPC.windowToggleMaximize]: z.tuple([]),
  [IPC.windowRequestClose]: z.tuple([]),
  [IPC.windowConfirmClose]: z.tuple([]),
  [IPC.windowSetDirty]: z.tuple([z.boolean()]),
  [IPC.appSetDashboardDirty]: z.tuple([z.boolean()]),
  [IPC.windowSetActiveScene]: z.tuple([id, id.nullable()]),
  [IPC.projectsListRecent]: z.tuple([]),
  [IPC.projectsCreate]: z.tuple([name]),
  [IPC.projectsOpen]: z.tuple([]),
  [IPC.projectsOpenRecent]: z.tuple([id]),
  [IPC.projectsCurrent]: z.tuple([]),
  [IPC.projectsClose]: z.tuple([id]),
  [IPC.projectsSetDefaultScene]: z.tuple([id, id.nullable(), revision]),
  [IPC.projectsRemoveRecent]: z.tuple([id]),
  [IPC.dashboardsList]: z.tuple([id]),
  [IPC.dashboardsLoad]: z.tuple([id, id]),
  [IPC.dashboardsCreate]: z.tuple([id, name]),
  [IPC.dashboardsSave]: z.tuple([id, DashboardDocumentSchema, revision]),
  [IPC.scenesList]: z.tuple([id]),
  [IPC.scenesCreate]: z.tuple([id, name, z.boolean()]),
  [IPC.scenesLoad]: z.tuple([id, id]),
  [IPC.scenesEstimateLoad]: z.tuple([id, SceneDocumentSchema, z.array(ProjectAssetSchema).max(50_000)]),
  [IPC.scenesSave]: z.tuple([id, SceneDocumentSchema, revision]),
  [IPC.scenesSaveAs]: z.tuple([id, SceneDocumentSchema, name]),
  [IPC.scenesBackupDraft]: z.tuple([id, SceneDocumentSchema, z.array(ProjectAssetSchema).max(50_000)]),
  [IPC.scenesRestoreDraft]: z.tuple([id]),
  [IPC.scenesRename]: z.tuple([id, id, name, revision]),
  [IPC.scenesDuplicate]: z.tuple([id, id, name, z.boolean()]),
  [IPC.scenesRemove]: z.tuple([id, id, revision]),
  [IPC.scenesImport]: z.tuple([id, name.nullable()]),
  [IPC.scenesReorder]: z.tuple([id, z.array(id).max(10_000), revision]),
  [IPC.assetsList]: z.tuple([id]),
  [IPC.assetsImport]: z.tuple([id, importableAssetKind, batchImportOptions.optional()]),
  [IPC.assetsImportBatch]: z.tuple([id, importableAssetKind, batchImportOptions.optional()]),
  [IPC.assetsImportBuiltin]: z.tuple([id, z.string().min(1).max(80).refine((key) => Boolean(findBuiltinModel(key)))]),
  [IPC.assetsReimportModel]: z.tuple([id, id]),
  [IPC.assetsInspect]: z.tuple([id, id]),
  [IPC.assetsRepairFile]: z.tuple([id, id, z.string().min(1).max(2048)]),
  [IPC.assetsImportCubemap]: z.tuple([id]),
  [IPC.assetsReferences]: z.tuple([id, id]),
  [IPC.assetsRemove]: z.tuple([id, id]),
  [IPC.lightingGetBlender]: z.tuple([]),
  [IPC.lightingChooseBlender]: z.tuple([]),
  [IPC.lightingCheckBlender]: z.tuple([]),
  [IPC.lightingDetectDevices]: z.tuple([]),
  [IPC.lightingGetBakeCapacity]: z.tuple([id]),
  [IPC.lightingClearBlender]: z.tuple([]),
  [IPC.lightingBeginBake]: z.tuple([BakeRequestSchema]),
  [IPC.lightingPrepareBakeUpload]: z.tuple([id, id, BakeUploadSchema]),
  [IPC.lightingAppendBakeChunk]: z.tuple([id, id, revision, z.instanceof(Uint8Array).refine((bytes) => bytes.byteLength > 0 && bytes.byteLength <= BAKE_CHUNK_LIMIT)]),
  [IPC.lightingFinishBake]: z.tuple([id, id]),
  [IPC.lightingCancelBake]: z.tuple([id, id]),
  [IPC.lightingAcknowledgeBake]: z.tuple([id, id]),
  [IPC.mqttConnect]: z.tuple([id, id, MqttSettingsSchema, z.string().max(10_000).optional()]),
  [IPC.mqttCredentialsList]: z.tuple([id, id]),
  [IPC.mqttCredentialsListProject]: z.tuple([id]),
  [IPC.mqttCredentialsSave]: z.tuple([id, id, secureMqttUrl, z.string().max(500), z.string().max(10_000)]),
  [IPC.mqttCredentialsRemove]: z.tuple([id, id, id]),
  [IPC.mqttDisconnect]: z.tuple([id, id]),
  [IPC.mqttStartSimulator]: z.tuple([id, id, MqttSettingsSchema]),
  [IPC.mqttStopSimulator]: z.tuple([id, id]),
  [IPC.simulationStart]: z.tuple([id, id, SimulationScenarioSchema]),
  [IPC.simulationPause]: z.tuple([id, id]),
  [IPC.simulationResume]: z.tuple([id, id]),
  [IPC.simulationStep]: z.tuple([id, id, simulationStepDeltaMs]),
  [IPC.simulationReset]: z.tuple([id, id]),
  [IPC.simulationSetSpeed]: z.tuple([id, id, simulationSpeed]),
  [IPC.simulationTriggerFault]: z.tuple([id, id, id, z.boolean()]),
  [IPC.simulationUpdateScenario]: z.tuple([id, id, SimulationScenarioSchema]),
  [IPC.simulationGetState]: z.tuple([id, id]),
  [IPC.historyGetSettings]: z.tuple([id]),
  [IPC.historyGetCapabilities]: z.tuple([id, id]),
  [IPC.historyGetStorageStatus]: z.tuple([id]),
  [IPC.historySetSettings]: z.tuple([id, HistorySettingsSchema]),
  [IPC.historyStartRecording]: z.tuple([id, SceneDocumentSchema, z.array(ProjectAssetSchema).max(50_000)]),
  [IPC.historyStopRecording]: z.tuple([id, id]),
  [IPC.historyStartQuery]: z.tuple([HistoryQuerySchema]),
  [IPC.historyReadPage]: z.tuple([id, z.string().max(4000).optional()]),
  [IPC.historyDataVersion]: z.tuple([id]),
  [IPC.historyCancel]: z.tuple([id]),
  [IPC.historyListArchives]: z.tuple([id]),
  [IPC.historyListAudit]: z.tuple([id, id, HistoryAuditCursorSchema.optional()]),
  [IPC.historyRemoveRange]: z.tuple([HistoryQuerySchema]),
  [IPC.historyPurgeScene]: z.tuple([id, id]),
  [IPC.historyExportOffline]: z.tuple([historyExportOptions, id]),
  [IPC.historyCancelExport]: z.tuple([id, id]),
  [IPC.historyAcknowledgeExport]: z.tuple([id, id]),
  [IPC.exportViewer]: z.tuple([exportOptions, id]),
  [IPC.exportCancelViewer]: z.tuple([id, id]),
  [IPC.exportAcknowledgeViewer]: z.tuple([id, id]),
  [IPC.publishListConnections]: z.tuple([]),
  [IPC.publishSaveConnection]: z.tuple([DesktopConnectionSaveInputSchema]),
  [IPC.publishRemoveConnection]: z.tuple([id]),
  [IPC.publishTestConnection]: z.tuple([publishTestTarget]),
  [IPC.publishListRemoteProjects]: z.tuple([id, publishQuery]),
  [IPC.publishCreateRemoteProject]: z.tuple([id, RemoteProjectCreateInputSchema]),
  [IPC.publishGetProjectBinding]: z.tuple([id, id]),
  [IPC.publishPreflight]: z.tuple([PublishPreflightRequestSchema]),
  [IPC.publishStart]: z.tuple([PublishStartRequestSchema]),
  [IPC.publishCancel]: z.tuple([id, id]),
  [IPC.publishAcknowledge]: z.tuple([id, id]),
  [IPC.publishDiscardResume]: z.tuple([id, id]),
  [IPC.publishOpenReleaseUrl]: z.tuple([id, SafePreviewPathSchema]),
  [IPC.publishPreviewAssetSync]: z.tuple([id, id, id]),
  [IPC.publishSyncAssets]: z.tuple([PlatformAssetSyncRequestSchema])
};

export function validateArguments(channel: string, args: unknown[]): unknown[] {
  const schema = schemas[channel];
  if (!schema) throw new ApplicationError('IPC_NOT_ALLOWED', '不允许调用此接口。');
  if (channel === IPC.scenesSave || channel === IPC.scenesSaveAs || channel === IPC.scenesBackupDraft || channel === IPC.historyStartRecording) {
    rejectEmbeddedMqttCredentials(args[1]);
    requireExplicitBindingTtl(args[1]);
  }
  const result = schema.safeParse(args);
  if (!result.success) throw new ApplicationError('INVALID_ARGUMENT', '接口参数无效。', result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '));
  return result.data as unknown[];
}

export const allowedEventChannels = new Set<string>([
  IPC.windowCloseRequested, IPC.projectsStateChanged, IPC.mqttMessage, IPC.mqttStatus, IPC.mqttObservation, IPC.simulationStatus, IPC.historyChanged, IPC.exportProgress, IPC.lightingBakeProgress, IPC.publishProgress
]);
