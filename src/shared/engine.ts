import type { Object3D } from 'three';
import type { ReplayVisualStatus } from './replay';
import type { ModelParameterValue } from './schema';
import type {
  AppError,
  Id,
  ProjectAsset,
  SceneCameraSettings,
  SceneDocument,
  SceneEntity,
  SceneEnvironmentSettings,
  SceneFolder,
  SceneLightingSettings,
  SceneRegionCamera,
  TransformData,
  TwinHighlightLevel,
  TwinPatrolCommand,
  TwinProjectedMarker,
  Vec3
} from './types';
import type { WarehouseProfile } from './warehouse';

export type AssetResolver = (asset: ProjectAsset, file?: string) => string;
export interface SceneLoadOptions {
  resolveAssetUrl?: AssetResolver;
}

export type TransformTool = 'select' | 'translate' | 'rotate' | 'scale';
export type TransformSpace = 'world' | 'local';
export type CameraViewPreset = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'isometric';

export interface SceneViewState {
  projection: SceneCameraSettings['projection'];
  preset: CameraViewPreset | 'free';
}

export type PresentationMode = 'editor' | 'preview' | 'history' | 'viewer';
export type WebGLContextState = 'ready' | 'lost' | 'restoring' | 'failed';

export interface GeneratedModel {
  id: string;
  transform: TransformData;
}

export interface TransformChange {
  entityId: Id;
  before: TransformData;
  after: TransformData;
}

export const ARRAY_MAX_COUNT = 200;
export type ArrayAxis = 0 | 1 | 2;

export interface ArrayDragOptions {
  enabled: boolean;
  gap: number;
}

export interface ArrayDragPreview {
  entityId: Id;
  axis: ArrayAxis | null;
  direction: 1 | -1;
  count: number;
  gap: number;
  step: number | null;
  limited: boolean;
  message: string | null;
}

export interface ArrayDragCommit {
  sceneId: Id;
  source: SceneEntity;
  offsets: Vec3[];
}

export interface BakeRuntimeStatus {
  state: 'none' | 'loading' | 'ready' | 'stale' | 'error';
  message: string | null;
}

export interface SceneRuntimeCallbacks {
  onSelectionChange(entityIds: Id[]): void;
  onTransformPreview(changes: TransformChange[]): void;
  onTransformCommit(changes: TransformChange[]): void;
  onTransformActive?(active: boolean): void;
  onArrayPreview?(preview: ArrayDragPreview | null): void;
  onArrayCommit?(change: ArrayDragCommit): void;
  onInteractionHint?(message: string): void;
  onPatrolChanged?(entityId: Id | null): void;
  onBakeStatus?(status: BakeRuntimeStatus): void;
  onContextStateChange?(state: WebGLContextState): void;
  onViewChange?(view: SceneViewState): void;
  /** 指针或滚轮实际改变轨道相机时触发。 */
  onOrbitChange?(): void;
  onError(error: AppError): void;
}

export interface SceneRuntimeOptions extends SceneRuntimeCallbacks {
  projectId: Id;
  presentationMode?: PresentationMode;
  showViewHelper?: boolean;
  resolveAssetUrl?: (asset: ProjectAsset, file?: string) => string;
}

export interface LightingPartInfo {
  path: string;
  name: string;
  assetVersion: string;
}

export interface BakeGeometryDescriptor {
  cornerCount: number;
  uvChannel: 1 | 2 | 3;
  geometryHash: string;
}

export interface BakeInputTarget {
  targetId: Id;
  entityId: Id | null;
  partPath: string | null;
  assetVersion: string | null;
  geometry: BakeGeometryDescriptor;
}

export interface BakeSceneInput {
  glb: ArrayBuffer;
  targets: BakeInputTarget[];
  worldColor: Vec3;
  sourceHash: string;
  geometryBytes: number;
  maxTextureSize: number;
}

export interface BakeSceneInventory {
  staticMeshes: number;
  staticTriangles: number;
  unestimatedStaticMeshes: number;
  animatedStaticMeshes: number;
  dynamicMeshes: number;
  excludedMeshes: number;
}

export interface ModelAnimationInfo {
  index: number;
  name: string;
  duration: number;
}

export interface DxfInfo {
  layers: Array<{ name: string; visible: boolean; defaultVisible: boolean }>;
  warnings: string[];
}

export interface SceneModelResourceStatistics {
  assetId: Id;
  role: 'model' | 'environment';
  instances: number;
  triangles: number | null;
}

export interface SceneModelStatistics {
  resources: SceneModelResourceStatistics[];
  triangles: number | null;
}

export interface SceneRuntimeApi {
  load(scene: SceneDocument, assets: ProjectAsset[], options?: SceneLoadOptions): Promise<void>;
  getLoadedSceneId(): Id | null;
  cancelPendingLoad(): boolean;
  retryContextRestore(): boolean;
  isRenderStopped(): boolean;
  retryRendering(): boolean;
  getModelAnimations(entityId: Id): ModelAnimationInfo[];
  getModelParameterWarnings(entityId: Id): string[];
  getModelVariants(asset: ProjectAsset): Promise<string[]>;
  getLightingParts(entityId: Id | null): LightingPartInfo[];
  getSceneModelStatistics(scene: SceneDocument): SceneModelStatistics;
  getBakeSceneInventory(sceneId: Id): BakeSceneInventory;
  getBakeStatus(): BakeRuntimeStatus;
  prepareBakeSceneInput(sceneId: Id, maxExpandedBytes: number, signal?: AbortSignal): Promise<BakeSceneInput>;
  getDxfInfo(entityId: Id): DxfInfo | null;
  getBounds(entityIds: Id[]): { min: Vec3; max: Vec3 } | null;
  getPlacementPoint(clientX?: number, clientY?: number): Vec3 | null;
  prepareModelPlacement(asset: ProjectAsset, assets: ProjectAsset[], point: Vec3): Promise<{ position: Vec3; release(): void }>;
  getObject3D(entityId: Id): Object3D | null;
  setPresentationMode(mode: PresentationMode): void;
  setSelection(entityIds: Id[]): void;
  setTool(tool: TransformTool): void;
  setSpace(space: TransformSpace): void;
  setArrayOptions(options: ArrayDragOptions): void;
  cancelInteraction(): boolean;
  setFolders(folders: SceneFolder[]): void;
  setFolderVisibility(folderId: Id, visible: boolean): boolean;
  upsertEntity(entity: SceneEntity, assets: ProjectAsset[]): Promise<void>;
  removeEntity(entityId: Id): void;
  getEntityMaterialVariants(entityId: Id): string[];
  setModelVariant(entityId: Id, variant: string | null): Promise<void>;
  applyWarehouseVisuals(entityId: Id, profile?: WarehouseProfile | null): void;
  setEntityHighlight(entityId: Id | null, level?: TwinHighlightLevel, reason?: string): void;
  highlightEntity(entityId: Id | null, level?: TwinHighlightLevel): void;
  applyReplayVisualState(entityId: Id, status: ReplayVisualStatus | null): void;
  scrubAnimations(seconds: number | null, entityIds?: Id[]): void;
  setAnimationsPlaying(playing: boolean): void;
  setGeneratedModels(entityId: Id, models: GeneratedModel[]): Promise<void>;
  setTransientModelParameters(entityId: Id, values: Record<string, ModelParameterValue>): Promise<void>;
  clearTransientModelParameters(entityId: Id): void;
  setLighting(settings: SceneLightingSettings): void;
  setEnvironment(settings: SceneEnvironmentSettings, assets: ProjectAsset[]): Promise<void>;
  setEntityTransforms(changes: Array<{ entityId: Id; transform: TransformData }>): void;
  setTransientTransform(entityId: Id, transform: TransformData): void;
  captureCamera(): SceneCameraSettings;
  /** 恢复区域取景，沿用当前场景的近、远裁剪面。 */
  restoreRegionCamera(pose: SceneRegionCamera): void;
  setCameraProjection(projection: SceneCameraSettings['projection']): void;
  setViewPreset(preset: CameraViewPreset): boolean;
  handleViewHelperClick(event: MouseEvent): void;
  focusSelection(): void;
  focusAll(): void;
  focusEntity(entityId: Id, durationMs?: number): void;
  projectEntitiesToViewport(entityIds?: Id[]): TwinProjectedMarker[];
  startPatrol(entityId: Id): void;
  stopPatrol(): void;
  controlPatrol(command: TwinPatrolCommand, routeIdOrOptions?: Id | { routeId?: Id; progress?: number }): void;
  dispose(): void;
}
