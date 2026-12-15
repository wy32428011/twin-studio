import type { SimulationScenario } from './simulation';
export type {
  FacilityInfraProfile,
  FacilityInfraSubType,
  WarehouseCategory,
  WarehouseProfile
} from './warehouse';
export type {
  AgvPathRule,
  BatchImportOptions,
  ConveyorFlowRule,
  RackOccupancyRule,
  ScannerGateRule,
  ServerRackLoadRule,
  SimulationActiveFault,
  SimulationEntityDelta,
  SimulationFaultTrigger,
  SimulationPlaybackState,
  SimulationRule,
  SimulationRuntimeStatus,
  SimulationScenario,
  SimulationStepResult,
  TankLevelRule
} from './simulation';

export type Id = string;
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export interface AppError {
  code: string;
  message: string;
  detail?: string;
  retryable?: boolean;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: AppError };

export interface BlenderInstallation {
  executablePath: string;
  version: string;
  sha256: string;
  size: number;
}

export type BlenderComputeBackend = 'CUDA' | 'OPTIX' | 'HIP' | 'ONEAPI' | 'METAL';

export interface BlenderDeviceReport {
  cyclesAvailable: boolean;
  backends: Array<{ backend: BlenderComputeBackend; queried: boolean }>;
  devices: Array<{ backend: BlenderComputeBackend; name: string; type: string }>;
}

export interface BakeSystemCapacity {
  totalMemoryBytes: number;
  freeMemoryBytes: number;
  projectAvailableBytes: string | null;
  projectSpaceError: string | null;
}

export interface BakeProgress {
  projectId: Id;
  sceneId: Id;
  jobId: Id;
  phase: 'preparing' | 'uploading' | 'import' | 'unwrap' | 'bake' | 'validating' | 'committing';
  completed: number;
  total: number;
}

export interface BakeCancelResult {
  status: 'requested' | 'committing' | 'not-found';
  retainedStage: string | null;
}

export interface BakeCandidateResult {
  scene: SceneDocument;
  asset: ProjectAsset;
  retainedStage: string | null;
}

export interface SceneSummary {
  sceneId: Id;
  name: string;
  path: string;
  order: number;
}

export interface SceneListItem extends SceneSummary {
  modifiedAt: string | null;
}

export interface ProjectDocument {
  format: 'twin-studio/project';
  schemaVersion: 1;
  projectId: Id;
  name: string;
  revision: number;
  defaultSceneId: Id | null;
  assetManifest: string;
  scenes: SceneSummary[];
}

export interface ProjectSession {
  project: ProjectDocument;
  rootPath: string;
  readOnly: boolean;
  recoveryRequired: boolean;
}

export interface ProjectOpenResult {
  session: ProjectSession;
  recentWarning: string | null;
}

export interface RecentProject {
  projectId: Id;
  name: string;
  rootPath: string;
  lastOpenedAt: string;
}

export interface TransformData {
  position: Vec3;
  rotationQuaternion: Quat;
  scale: Vec3;
}

export interface SceneFolder {
  folderId: Id;
  name: string;
  parentFolderId: Id | null;
  visible: boolean;
  locked: boolean;
}

export interface SceneEntity {
  entityId: Id;
  name: string;
  kind: string;
  folderId: Id | null;
  visible: boolean;
  locked: boolean;
  assetId?: Id;
  transform: TransformData;
  parameters: Record<string, JsonValue>;
  components: Record<string, JsonValue>;
}

export interface ModelGeneratorParameters {
  idPath: string;
  positionPath: string;
  rotationPath: string;
  scalePath: string;
  maxInstances: number;
}

export interface PatrolWaypoint {
  waypointId: Id;
  position: Vec3;
  target: Vec3;
  durationSeconds: number;
}

export interface PatrolRouteParameters {
  waypoints: PatrolWaypoint[];
  loop: boolean;
}

export interface SceneCameraSettings {
  projection: 'perspective' | 'orthographic';
  position: Vec3;
  target: Vec3;
  fov: number;
  near: number;
  far: number;
  zoom: number;
}

export type SceneRegionCamera = Omit<SceneCameraSettings, 'near' | 'far'>;

export interface SceneRegionView {
  id: Id;
  name: string;
  camera: SceneRegionCamera;
}

export type SkyBackground =
  | { kind: 'none' }
  | { kind: 'color'; visible: boolean; color: string }
  | {
      kind: 'equirectangular' | 'cubemap';
      assetId: Id;
      visible: boolean;
      rotationYDegrees: number;
      intensity: number;
      blurriness: number;
    }
  | {
      kind: 'procedural';
      visible: boolean;
      turbidity: number;
      rayleigh: number;
      mieCoefficient: number;
      mieDirectionalG: number;
      sunElevationDegrees: number;
      sunAzimuthDegrees: number;
      sunLightEntityId?: Id;
    };

export type EnvironmentLighting =
  | { kind: 'off' }
  | { kind: 'background'; intensity: number; rotationYDegrees: number }
  | { kind: 'asset'; assetId: Id; intensity: number; rotationYDegrees: number };

export interface FogSettings {
  enabled: boolean;
  kind: 'linear' | 'exp2';
  color: string;
  near: number;
  far: number;
  density: number;
}

export interface SceneEnvironmentSettings {
  modelAssetId: Id | null;
  modelTransform: TransformData;
  modelVisible: boolean;
  modelOpacity: number;
  modelVariant: string | null;
  background: SkyBackground;
  illumination: EnvironmentLighting;
  fog?: FogSettings;
}

export type LightingCategory = 'static' | 'dynamic' | 'excluded';
export type LightingPreset =
  | 'default'
  | 'soft'
  | 'bright'
  | 'studio'
  | 'daylight'
  | 'warehouse-indoor'
  | 'cyber-night'
  | 'custom';
export type ToneMappingMode = 'aces' | 'agx' | 'neutral';
export type ShadowQuality = 'low' | 'medium' | 'high';
export type GroundStyle = 'none' | 'grid' | 'matte-shadow' | 'concrete';

export interface BloomSettings {
  enabled: boolean;
  strength: number;
  radius: number;
  threshold: number;
}

export interface LightingRule {
  ruleId: Id;
  name: string;
  enabled: boolean;
  field: 'name' | 'kind' | 'all';
  value: string;
  category: LightingCategory;
}

export interface LightingOverride {
  entityId: Id | null;
  partPath: string | null;
  assetVersion: string | null;
  category: LightingCategory;
}

export interface SceneLightingSettings {
  ambientIntensity: number;
  sceneLightsEnabled?: boolean;
  shadows: boolean;
  exposure: number;
  preset: LightingPreset;
  toneMapping?: ToneMappingMode;
  shadowQuality?: ShadowQuality;
  defaultIbl?: boolean;
  groundStyle?: GroundStyle;
  bloom?: BloomSettings;
  rules: LightingRule[];
  overrides: LightingOverride[];
  bake: Record<string, JsonValue>;
}

export interface DeviceBinding {
  bindingId: Id;
  deviceId: string;
  entityId: Id;
  topic: string;
  deviceIdPath: string;
  statePath: string;
  positionPath: string;
  rotationPath: string;
  coordinateSpace: 'scene-meters' | 'unknown';
  ttlMs: number | null;
  timestampPath: string;
  timestampFormat: 'unix-ms' | 'unix-s' | 'iso-utc';
  eventIdPath: string;
  sequencePath: string;
}

export interface MqttCredentialEntry {
  sceneId: Id;
  credentialRef: Id;
}

export interface MqttSettings {
  enabled: boolean;
  url: string;
  username: string;
  credentialRef: string | null;
  subscriptions: string[];
  bindings: DeviceBinding[];
  simulator: {
    enabled: boolean;
    deviceId: string;
    topic: string;
    intervalMs: number;
  };
}

export interface SceneDocument {
  format: 'twin-studio/scene';
  schemaVersion: 1;
  sceneId: Id;
  projectId: Id;
  revision: number;
  modifiedAt: string;
  coordinateSystem: 'right-handed-y-up-meters';
  folders: SceneFolder[];
  entities: SceneEntity[];
  camera: SceneCameraSettings;
  regionViews: SceneRegionView[];
  environment: SceneEnvironmentSettings;
  lighting: SceneLightingSettings;
  mqtt: MqttSettings;
  simulation?: SimulationScenario;
}

export type AssetKind = 'model' | 'environment' | 'skybox' | 'image' | 'dxf' | 'script' | 'bake';
export type ImportableAssetKind = Exclude<AssetKind, 'bake'>;
export interface SceneLoadEstimate {
  assetBytes: string;
  freeMemoryBytes: number | null;
  missingAssetIds: Id[];
}

export interface AssetFile {
  path: string;
  sha256: string;
  size: number;
}

export interface ProjectAsset {
  assetId: Id;
  name: string;
  kind: AssetKind;
  entry: string;
  files: AssetFile[];
  createdAt: string;
  sourceUnit: 'm' | 'cm' | 'mm';
  metadata: Record<string, JsonValue>;
}

export interface AssetSceneReference extends SceneSummary {
  entities: Array<{ entityId: Id; name: string }>;
  hasOtherMatches: boolean;
}

export interface AssetReferenceReport {
  scenes: AssetSceneReference[];
  dependentAssets: Array<Pick<ProjectAsset, 'assetId' | 'name' | 'kind'>>;
}

export interface SceneDraft {
  format: 'twin-studio/scene-draft';
  schemaVersion: 1;
  savedAt: string;
  sceneName: string;
  scene: SceneDocument;
  assets: ProjectAsset[];
  missingAssetIds: Id[];
}

export interface SceneDraftBackupResult {
  path: string;
  missingAssetIds: Id[];
  temporaryPath: string | null;
}

export interface AssetFileStatus {
  path: string;
  state: 'ok' | 'missing' | 'changed' | 'unavailable';
  detail?: string;
}

export interface AssetManifest {
  format: 'twin-studio/assets';
  schemaVersion: 1;
  projectId: Id;
  revision: number;
  assets: ProjectAsset[];
}

export interface Preferences {
  theme: 'light' | 'dark';
}

export interface MqttMessage {
  projectId: Id;
  sceneId: Id;
  sessionId: Id;
  sourceKind: 'device' | 'simulation' | 'unverified';
  topic: string;
  payload: JsonValue;
  receivedTimeUtcMs: number;
  eventTimeUtcMs: number | null;
}

export interface DeviceObservation {
  projectId: Id;
  sceneId: Id;
  sessionId: Id;
  bindingId: Id;
  deviceId: string;
  entityId: Id;
  sourceId: string;
  sourceKind: 'device' | 'simulation' | 'unverified';
  topic: string;
  receivedTimeUtcMs: number;
  eventTimeUtcMs: number | null;
  state?: JsonValue;
  position?: Vec3;
  rotationQuaternion?: Quat;
  coordinateSpace: 'scene-meters' | 'unknown';
}

export interface MqttStatus {
  projectId: Id;
  sceneId: Id;
  sessionId: Id;
  state: 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  message?: string;
}

export interface HistoryEvent {
  eventId: Id;
  projectId: Id;
  sceneId: Id;
  sceneVersionId: Id | null;
  sourceId: string;
  sourceKind: 'device' | 'simulation' | 'unverified';
  sourceEventId?: string;
  sourceSequence?: string;
  deviceId: string;
  entityId?: Id;
  eventTimeUtcMs: number;
  receivedTimeUtcMs: number;
  timeBasis?: 'source' | 'received';
  kind: 'state' | 'position' | 'rotation' | 'alarm' | 'spawn' | 'despawn' | 'quality';
  payload: JsonValue;
  quality: 'recorded' | 'unknown' | 'invalid';
}

export interface HistoryCapabilities {
  sourceId: 'local-sqlite';
  projectId: Id;
  sceneId: Id;
  state: 'ready' | 'empty' | 'unavailable';
  reason: string | null;
  schemaVersion: number | null;
  knownEventRange: { startUtcMs: number; endUtcMsExclusive: number } | null;
  recordedVersions: number | null;
  timestampResolutionMs: 1;
  sourceTimePrecision: 'unknown';
  timeBases: Array<'source' | 'received'>;
  baseline: 'partial';
  sceneVersions: true;
  bindingVersions: 'scene-version';
  coverage: 'unknown';
  stableSourceEventIds: 'simulation-only';
  sourceSequences: 'unverified';
  pagination: { kind: 'snapshot-cursor'; maxEventsPerPage: number; targetPageBytes: number; maxEventBytes: number };
  permissions: { canRead: boolean; canWriteProject: boolean; readAudit: 'required' | 'read-only' | 'no-database' | 'unavailable' };
}

export interface HistoryStorageStatus {
  readOnly: boolean;
  locationError: string | null;
  availableBytes: string | null;
  spaceError: string | null;
}

export interface HistorySettings {
  localEnabled: boolean;
  recordSimulation: boolean;
  recordSceneVersions: boolean;
  retentionDays: number | null;
}

export interface HistoryQuery {
  projectId: Id;
  sceneId: Id;
  startUtcMs: number;
  endUtcMsExclusive: number;
  deviceIds?: string[];
}

export interface HistoryChange {
  projectId: Id;
  sceneId: Id;
  fromUtcMs: number;
}

export interface SceneVersionRecord {
  sceneVersionId: Id;
  projectId: Id;
  sceneId: Id;
  effectiveFromUtcMs: number;
  effectiveToUtcMs: number | null;
  scene: SceneDocument;
  assets: ProjectAsset[];
}

export interface HistoryCheckpoint {
  checkpointId: Id;
  projectId: Id;
  sceneId: Id;
  sceneVersionId: Id | null;
  timeUtcMs: number;
  state: Record<string, JsonValue>;
  quality: 'complete' | 'partial';
  sourceWatermarks: Record<string, string>;
}

export interface HistoryArchiveSummary {
  sceneId: Id;
  sceneName: string;
  deleted: boolean;
  startUtcMs: number | null;
  endUtcMsExclusive: number | null;
  versionCount: number;
  pendingObjectCount: number;
}

export interface HistoryPurgeResult {
  events: number;
  checkpoints: number;
  versions: number;
  objectsRemoved: number;
  objectsPending: number;
  warning: string | null;
}

export interface HistoryAuditCursor {
  timeUtcMs: number;
  auditId: number;
}

export type HistoryAuditEntry = { cursor: HistoryAuditCursor } & ({
  action: 'read' | 'remove';
  startUtcMs: number;
  endUtcMsExclusive: number;
  deviceCount: number | null;
  affectedCount: number | null;
} | {
  action: 'purge';
  affectedCount: number;
  checkpointCount: number;
  versionCount: number;
});

export interface HistoryAuditPage {
  entries: HistoryAuditEntry[];
  nextCursor: HistoryAuditCursor | null;
}

export interface HistoryPage {
  queryId: Id;
  databaseVersion: number | null;
  auditRecorded: boolean | null;
  coverageStatus: 'verified' | 'partial' | 'unknown';
  events: HistoryEvent[];
  eventBytes: number;
  nextCursor: string | null;
  // 覆盖、缺口、版本和基准仅在查询的第一页返回。
  coverage: { startUtcMs: number; endUtcMsExclusive: number }[];
  gaps: { startUtcMs: number; endUtcMsExclusive: number }[];
  versions: SceneVersionRecord[];
  checkpoints: HistoryCheckpoint[];
}

export interface ExportOptions {
  projectId: Id;
  sceneIds: Id[];
  entrySceneId: Id;
  format: 'directory' | 'zip';
  includeMqttBindings: boolean;
  dashboardIds?: Id[];
  primaryDashboardId?: Id | null;
}

export interface ViewerExportResult {
  path: string;
  backupPath: string | null;
  temporaryPath: string | null;
}

export interface HistoryExportOptions extends HistoryQuery {
  includeSceneVersions: boolean;
}

export interface HistoryExportResult {
  path: string;
  backupPath: string | null;
  temporaryPath: string | null;
}

export interface OperationProgress {
  operationId: Id;
  phase: string;
  completed: number;
  total: number;
  message: string;
}

export type TwinHighlightLevel = 'none' | 'selected' | 'info' | 'warning' | 'alarm';
export type TwinPatrolCommand = 'start' | 'pause' | 'stop' | 'toggle' | 'seek';
export type TwinSimulationControlCommand =
  | 'start'
  | 'pause'
  | 'resume'
  | 'step'
  | 'reset'
  | 'setSpeed'
  | 'triggerFault';

export interface TwinProjectedMarker {
  entityId: Id;
  deviceId?: string;
  label: string;
  screenX: number;
  screenY: number;
  visible: boolean;
  status?: string;
  alarmLevel?: TwinHighlightLevel;
}

export interface TwinSceneHostAdapter {
  selectedEntityId: Id | null;
  activeRegionId: Id | null;
  currentTimeUtcMs: number | null;
  projectedMarkers: readonly TwinProjectedMarker[];
  layers: ReadonlyArray<{ id: Id; label: string; visible: boolean }>;
  selectEntity(entityId: Id | null): void;
  focusEntity(entityId: Id, durationMs?: number): void;
  highlightEntity(entityId: Id | null, level?: TwinHighlightLevel): void;
  switchRegionView(regionId: Id): void;
  setLayerVisibility(folderId: Id, visible: boolean): void;
  controlPatrol(command: TwinPatrolCommand, options?: { routeId?: Id; progress?: number }): void;
  seekTime(utcMs: number, play?: boolean): void;
  controlSimulation(command: TwinSimulationControlCommand, options?: { speed?: number; faultId?: string }): void;
}
