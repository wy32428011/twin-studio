import type { BakeRequest, BakeUpload } from './bake';
import type { DashboardDocument, DashboardSummary } from './dashboard';
import type {
  DesktopConnectionProfile,
  DesktopConnectionSaveInput,
  DesktopConnectionTestResult,
  DesktopProjectBinding,
  PlatformAssetSyncPreview,
  PlatformAssetSyncRequest,
  PlatformAssetSyncResult,
  PublishCancelResult,
  PublishPreflightReport,
  PublishPreflightRequest,
  PublishProgress,
  PublishReceipt,
  PublishStartRequest,
  RemoteProjectCreateInput,
  RemoteProjectSummary
} from './publish';
export type { DashboardSummary } from './dashboard';
import type {
  BatchImportOptions,
  ImportableAssetKind,
  AssetFileStatus,
  AssetReferenceReport,
  BakeCandidateResult,
  BakeCancelResult,
  BakeProgress,
  BakeSystemCapacity,
  BlenderDeviceReport,
  BlenderInstallation,
  DeviceObservation,
  ExportOptions,
  HistoryArchiveSummary,
  HistoryAuditCursor,
  HistoryAuditPage,
  HistoryCapabilities,
  HistoryChange,
  HistoryExportOptions,
  HistoryExportResult,
  HistoryPage,
  HistoryPurgeResult,
  HistoryQuery,
  HistorySettings,
  HistoryStorageStatus,
  Id,
  MqttCredentialEntry,
  MqttMessage,
  MqttSettings,
  MqttStatus,
  OperationProgress,
  Preferences,
  ProjectAsset,
  ProjectDocument,
  ProjectOpenResult,
  ProjectSession,
  RecentProject,
  Result,
  SceneDocument,
  SceneDraftBackupResult,
  SceneLoadEstimate,
  SceneListItem,
  SimulationRuntimeStatus,
  SimulationScenario,
  SimulationStepResult,
  ViewerExportResult
} from './types';

export interface SimulationBridge {
  start(projectId: Id, sceneId: Id, scenario: SimulationScenario): Promise<Result<SimulationRuntimeStatus>>;
  pause(projectId: Id, sceneId: Id): Promise<Result<SimulationRuntimeStatus>>;
  resume(projectId: Id, sceneId: Id): Promise<Result<SimulationRuntimeStatus>>;
  step(projectId: Id, sceneId: Id, deltaSimMs?: number): Promise<Result<SimulationStepResult>>;
  reset(projectId: Id, sceneId: Id): Promise<Result<SimulationRuntimeStatus>>;
  setSpeed(projectId: Id, sceneId: Id, speed: number): Promise<Result<SimulationRuntimeStatus>>;
  triggerFault(projectId: Id, sceneId: Id, faultId: Id, active: boolean): Promise<Result<SimulationRuntimeStatus>>;
  updateScenario(projectId: Id, sceneId: Id, scenario: SimulationScenario): Promise<Result<SimulationRuntimeStatus>>;
  getState(projectId: Id, sceneId: Id): Promise<Result<SimulationRuntimeStatus>>;
  onStatus(callback: (status: SimulationRuntimeStatus) => void): () => void;
}

export interface TwinBridge {
  app: {
    getPreferences(): Promise<Result<Preferences>>;
    setPreferences(preferences: Preferences): Promise<Result<Preferences>>;
    minimize(): Promise<Result<void>>;
    toggleMaximize(): Promise<Result<void>>;
    requestClose(): Promise<Result<void>>;
    confirmClose(): Promise<Result<void>>;
    setDirty(dirty: boolean): Promise<Result<void>>;
    setDashboardDirty(dirty: boolean): Promise<Result<void>>;
    setActiveScene(projectId: Id, sceneId: Id | null): Promise<Result<void>>;
    onCloseRequested(callback: () => void): () => void;
  };
  projects: {
    listRecent(): Promise<Result<RecentProject[]>>;
    create(name: string): Promise<Result<ProjectOpenResult | null>>;
    open(): Promise<Result<ProjectOpenResult | null>>;
    openRecent(projectId: Id): Promise<Result<ProjectOpenResult>>;
    current(): Promise<Result<ProjectSession | null>>;
    close(projectId: Id): Promise<Result<void>>;
    setDefaultScene(projectId: Id, sceneId: Id | null, expectedRevision: number): Promise<Result<ProjectDocument>>;
    removeRecent(projectId: Id): Promise<Result<void>>;
    onStateChanged(callback: (session: ProjectSession) => void): () => void;
  };
  dashboards: {
    list(projectId: Id): Promise<Result<DashboardSummary[]>>;
    load(projectId: Id, dashboardId: Id): Promise<Result<DashboardDocument>>;
    create(projectId: Id, name: string): Promise<Result<DashboardDocument>>;
    save(projectId: Id, document: DashboardDocument, expectedRevision: number): Promise<Result<DashboardDocument>>;
  };
  scenes: {
    list(projectId: Id): Promise<Result<SceneListItem[]>>;
    create(projectId: Id, name: string, setAsDefault: boolean): Promise<Result<SceneDocument>>;
    load(projectId: Id, sceneId: Id): Promise<Result<SceneDocument>>;
    estimateLoad(projectId: Id, scene: SceneDocument, assets: ProjectAsset[]): Promise<Result<SceneLoadEstimate>>;
    save(projectId: Id, document: SceneDocument, expectedRevision: number): Promise<Result<SceneDocument>>;
    saveAs(projectId: Id, document: SceneDocument, name: string): Promise<Result<SceneDocument>>;
    backupDraft(projectId: Id, document: SceneDocument, assets: ProjectAsset[]): Promise<Result<SceneDraftBackupResult | null>>;
    restoreDraft(projectId: Id): Promise<Result<SceneDocument | null>>;
    rename(projectId: Id, sceneId: Id, name: string, expectedRevision: number): Promise<Result<ProjectDocument>>;
    duplicate(projectId: Id, sceneId: Id, name: string, setAsDefault: boolean): Promise<Result<SceneDocument>>;
    remove(projectId: Id, sceneId: Id, expectedRevision: number): Promise<Result<ProjectDocument>>;
    import(projectId: Id, name: string | null): Promise<Result<SceneDocument | null>>;
    reorder(projectId: Id, sceneIds: Id[], expectedRevision: number): Promise<Result<ProjectDocument>>;
  };
  assets: {
    list(projectId: Id): Promise<Result<ProjectAsset[]>>;
    import(projectId: Id, kind: ImportableAssetKind, options?: BatchImportOptions): Promise<Result<ProjectAsset[] | null>>;
    importBatch?(projectId: Id, kind: ImportableAssetKind, options?: BatchImportOptions): Promise<Result<ProjectAsset[] | null>>;
    importBuiltin(projectId: Id, modelKey: string): Promise<Result<ProjectAsset>>;
    reimportModel(projectId: Id, assetId: Id): Promise<Result<ProjectAsset | null>>;
    inspect(projectId: Id, assetId: Id): Promise<Result<AssetFileStatus[]>>;
    repairFile(projectId: Id, assetId: Id, file: string): Promise<Result<boolean>>;
    importCubemap(projectId: Id): Promise<Result<ProjectAsset | null>>;
    references(projectId: Id, assetId: Id): Promise<Result<AssetReferenceReport>>;
    remove(projectId: Id, assetId: Id): Promise<Result<void>>;
  };
  lighting: {
    getBlender(): Promise<Result<BlenderInstallation | null>>;
    chooseBlender(): Promise<Result<BlenderInstallation | null>>;
    checkBlender(): Promise<Result<BlenderInstallation>>;
    detectDevices(): Promise<Result<BlenderDeviceReport>>;
    getBakeCapacity(projectId: Id): Promise<Result<BakeSystemCapacity>>;
    beginBake(request: BakeRequest): Promise<Result<void>>;
    prepareBakeUpload(projectId: Id, jobId: Id, upload: BakeUpload): Promise<Result<void>>;
    appendBakeChunk(projectId: Id, jobId: Id, offset: number, bytes: Uint8Array): Promise<Result<void>>;
    finishBake(projectId: Id, jobId: Id): Promise<Result<BakeCandidateResult>>;
    cancelBake(projectId: Id, jobId: Id): Promise<Result<BakeCancelResult>>;
    acknowledgeBake(projectId: Id, jobId: Id): Promise<Result<void>>;
    onBakeProgress(callback: (progress: BakeProgress) => void): () => void;
    clearBlender(): Promise<Result<void>>;
  };
  mqtt: {
    connect(projectId: Id, sceneId: Id, settings: MqttSettings, password?: string): Promise<Result<MqttStatus>>;
    listCredentials(projectId: Id, sceneId: Id): Promise<Result<Id[]>>;
    listProjectCredentials(projectId: Id): Promise<Result<MqttCredentialEntry[]>>;
    saveCredential(projectId: Id, sceneId: Id, url: string, username: string, password: string): Promise<Result<Id>>;
    removeCredential(projectId: Id, sceneId: Id, credentialRef: Id): Promise<Result<void>>;
    disconnect(projectId: Id, sceneId: Id): Promise<Result<void>>;
    startSimulator(projectId: Id, sceneId: Id, settings: MqttSettings): Promise<Result<{ sessionId: Id }>>;
    stopSimulator(projectId: Id, sceneId: Id): Promise<Result<void>>;
    onMessage(callback: (message: MqttMessage) => void): () => void;
    onObservation(callback: (observation: DeviceObservation) => void): () => void;
    onStatus(callback: (status: MqttStatus) => void): () => void;
  };
  simulation?: SimulationBridge;
  history: {
    getSettings(projectId: Id): Promise<Result<HistorySettings>>;
    getCapabilities(projectId: Id, sceneId: Id): Promise<Result<HistoryCapabilities>>;
    getStorageStatus(projectId: Id): Promise<Result<HistoryStorageStatus>>;
    setSettings(projectId: Id, settings: HistorySettings): Promise<Result<HistorySettings>>;
    startRecording(projectId: Id, scene: SceneDocument, runtimeAssets: ProjectAsset[]): Promise<Result<void>>;
    stopRecording(projectId: Id, sceneId: Id): Promise<Result<void>>;
    startQuery(query: HistoryQuery): Promise<Result<{ queryId: Id }>>;
    readPage(queryId: Id, cursor?: string): Promise<Result<HistoryPage>>;
    dataVersion(projectId: Id): Promise<Result<number | null>>;
    cancel(queryId: Id): Promise<Result<void>>;
    onChanged(callback: (change: HistoryChange) => void): () => void;
    listArchives(projectId: Id): Promise<Result<HistoryArchiveSummary[]>>;
    listAudit(projectId: Id, sceneId: Id, cursor?: HistoryAuditCursor): Promise<Result<HistoryAuditPage>>;
    removeRange(query: HistoryQuery): Promise<Result<boolean>>;
    purgeScene(projectId: Id, sceneId: Id): Promise<Result<HistoryPurgeResult | null>>;
    exportOffline(options: HistoryExportOptions, operationId: Id): Promise<Result<HistoryExportResult | null>>;
    cancelExport(projectId: Id, operationId: Id): Promise<Result<'requested' | 'target-dialog' | 'committing' | 'not-found'>>;
    acknowledgeExport(projectId: Id, operationId: Id): Promise<Result<void>>;
  };
  exports: {
    viewer(options: ExportOptions, operationId: Id): Promise<Result<ViewerExportResult | null>>;
    cancelViewer(projectId: Id, operationId: Id): Promise<Result<'requested' | 'target-dialog' | 'committing' | 'not-found'>>;
    acknowledgeViewer(projectId: Id, operationId: Id): Promise<Result<void>>;
    onProgress(callback: (progress: OperationProgress) => void): () => void;
  };
  publish: {
    listConnections(): Promise<Result<DesktopConnectionProfile[]>>;
    saveConnection(input: DesktopConnectionSaveInput): Promise<Result<DesktopConnectionProfile>>;
    removeConnection(profileId: Id): Promise<Result<void>>;
    testConnection(target: { profileId: Id } | { baseUrl: string }): Promise<Result<DesktopConnectionTestResult>>;
    listRemoteProjects(profileId: Id, query?: string): Promise<Result<RemoteProjectSummary[]>>;
    createRemoteProject(profileId: Id, input: RemoteProjectCreateInput): Promise<Result<RemoteProjectSummary>>;
    getProjectBinding(projectId: Id, profileId: Id): Promise<Result<DesktopProjectBinding | null>>;
    preflight(request: PublishPreflightRequest): Promise<Result<PublishPreflightReport>>;
    start(request: PublishStartRequest): Promise<Result<PublishReceipt>>;
    cancel(projectId: Id, operationId: Id): Promise<Result<PublishCancelResult>>;
    acknowledge(projectId: Id, operationId: Id): Promise<Result<void>>;
    discardResume(projectId: Id, profileId: Id): Promise<Result<void>>;
    openReleaseUrl(profileId: Id, webPreviewPath: string): Promise<Result<void>>;
    previewAssetSync(projectId: Id, profileId: Id, remoteProjectId: Id): Promise<Result<PlatformAssetSyncPreview>>;
    syncAssets(request: PlatformAssetSyncRequest): Promise<Result<PlatformAssetSyncResult>>;
    onProgress(callback: (progress: PublishProgress) => void): () => void;
  };
}

declare global {
  interface Window {
    twinStudio: TwinBridge;
  }
}

export function assetUrl(projectId: Id, asset: ProjectAsset, file = asset.entry): string {
  const relative = assetRelativePath(asset, file);
  return `twin-asset://${projectId}/${asset.assetId}/${relative.split('/').map(encodeURIComponent).join('/')}`;
}

export function historyAssetUrl(projectId: Id, sceneVersionId: Id, asset: ProjectAsset, file = asset.entry): string {
  const relative = assetRelativePath(asset, file);
  return `twin-history://${projectId}/${sceneVersionId}/${asset.assetId}/${relative.split('/').map(encodeURIComponent).join('/')}`;
}

function assetRelativePath(asset: ProjectAsset, file: string): string {
  const prefix = `assets/packages/${asset.assetId}/`;
  if (!file.startsWith(prefix) || file.includes('\\') || file.includes('\0')) {
    throw new Error('资源文件不属于所选资源');
  }
  const relative = file.slice(prefix.length);
  if (!relative || relative.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('资源路径无效');
  }
  return relative;
}
