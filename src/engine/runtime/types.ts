import {
  AmbientLight, Box3, DirectionalLight, Group, Light, MathUtils, Object3D, Quaternion, Vector2, Vector3
} from 'three';
import type { BakeResult } from '../../shared/bake';
import type {
  ArrayAxis, ArrayDragPreview, BakeRuntimeStatus, CameraViewPreset, LightingPartInfo
} from '../../shared/engine';
import { LightingSchema, ProjectAssetSchema, SceneFolderSchema } from '../../shared/schema';
import type {
  ProjectAsset, SceneDocument, SceneEntity, SceneEnvironmentSettings, SceneFolder,
  SceneLightingSettings, TransformData, Vec3
} from '../../shared/types';
import type { ArrayDragPlane, ArrayViewport } from '../ArrayDragMath';
import type { ArrayPreview } from '../ArrayPreview';
import type { AssetResources } from '../AssetResources';
import { assertLightingSupported, compileLighting, type LightingSubject } from '../capabilities';
import type { PreparedEnvironment } from '../Environment';
import { getTransform, setTransform, type RuntimeObject } from '../SceneObjects';

export interface EntityRecord {
  entity: SceneEntity;
  root: Group;
  object: RuntimeObject;
  baseObject?: RuntimeObject;
  transientParametersActive?: boolean;
}

export interface GeneratedState {
  root: Group;
  models: Map<string, RuntimeObject>;
  assetVersion: string;
  version: number;
  key: string | null;
  pendingKey: string | null;
  pending: Promise<void> | null;
}

export interface PreparedBakeApplication {
  originalMeshes: Map<import('three').Mesh, import('three').Mesh>;
  warning: string | null;
  apply(): void;
  dispose(): void;
}

export interface RuntimeBake {
  result: BakeResult;
  signature: string;
  status: BakeRuntimeStatus;
  application: PreparedBakeApplication | null;
}

export interface LinkedSunLight {
  light: DirectionalLight;
  originalTarget: Object3D;
  target: Object3D;
  direction: Vector3;
  position: Vector3;
}

export interface SceneSession {
  root: Group;
  sceneId: string;
  document: SceneDocument;
  resolveAssetUrl: (asset: ProjectAsset, file?: string) => string;
  bake: RuntimeBake | null;
  bakeVersion: number;
  bakeAbort: AbortController | null;
  folders: Map<string, SceneFolder>;
  entities: Map<string, EntityRecord>;
  generators: Map<string, GeneratedState>;
  ambient: AmbientLight;
  environment: PreparedEnvironment;
  sunLight: LinkedSunLight | null;
  resources: AssetResources;
  environmentSettings: SceneEnvironmentSettings;
  lighting: SceneLightingSettings;
  assets: ProjectAsset[];
  perspectiveFov: number;
  environmentVersion: number;
  environmentPending: boolean;
  restoreEnvironment: boolean;
  hasLabels: boolean;
  entityVersions: Map<string, number>;
}

export interface PatrolState {
  entityId: string;
  points: Array<{ position: Vector3; target: Vector3; rotation: Quaternion; distance: number; durationSeconds: number }>;
  loop: boolean;
  index: number;
  elapsed: number;
  paused: boolean;
  orbitEnabled: boolean;
}

export interface DragState {
  items: Array<{ entityId: string; before: TransformData }>;
  pivot: { position: Vec3; rotationQuaternion: TransformData['rotationQuaternion'] } | null;
}

export interface ArrayGesture {
  session: SceneSession;
  record: EntityRecord;
  source: SceneEntity;
  pointerId: number;
  start: Vector2;
  current: Vector2;
  initialMovement: Vector2 | null;
  viewport: ArrayViewport;
  anchor: Vector3;
  bounds: Box3;
  size: Vector3;
  axis: ArrayAxis | null;
  plane: ArrayDragPlane | null;
  gap: number;
  blocked: string | null;
  started: boolean;
  dirty: boolean;
  orbitEnabled: boolean;
  transformEnabled: boolean;
  preview: ArrayPreview | null;
  value: ArrayDragPreview | null;
}

export interface PointerDownState {
  x: number;
  y: number;
  pointerId: number;
  gizmo: boolean;
  moved: boolean;
  additive: boolean;
}

export const ORTHOGRAPHIC_HEIGHT = 10;

export const CAMERA_VIEWS: Array<{ preset: CameraViewPreset; direction: Vector3 }> = [
  { preset: 'front', direction: new Vector3(0, 0, 1) },
  { preset: 'back', direction: new Vector3(0, 0, -1) },
  { preset: 'left', direction: new Vector3(-1, 0, 0) },
  { preset: 'right', direction: new Vector3(1, 0, 0) },
  { preset: 'top', direction: new Vector3(0, 1, 0) },
  { preset: 'bottom', direction: new Vector3(0, -1, 0) },
  { preset: 'isometric', direction: new Vector3(1, 1, 1).normalize() }
];

export class SupersededError extends Error {
  constructor() {
    super('场景操作已被更新的请求取代');
    this.name = 'AbortError';
  }
}

export function copyTransform(value: TransformData): TransformData {
  return {
    position: [...value.position],
    rotationQuaternion: [...value.rotationQuaternion],
    scale: [...value.scale]
  };
}

export function transformChanged(a: TransformData, b: TransformData): boolean {
  return [...a.position, ...a.rotationQuaternion, ...a.scale].some((value, index) =>
    Math.abs(value - [...b.position, ...b.rotationQuaternion, ...b.scale][index]) > 1e-8
  );
}

export function validateLighting(settings: SceneLightingSettings): SceneLightingSettings {
  const result = LightingSchema.parse(settings);
  assertLightingSupported(result);
  return result;
}

const originalLightVisibility = new WeakMap<Light, boolean>();

export function setObjectLights(root: Object3D, enabled: boolean): void {
  root.traverse((object) => {
    if (!(object instanceof Light)) return;
    if (!originalLightVisibility.has(object)) originalLightVisibility.set(object, object.visible);
    object.visible = enabled && originalLightVisibility.get(object)!;
  });
}

export function applyObjectLighting(
  object: RuntimeObject | PreparedEnvironment,
  subject: LightingSubject,
  settings: SceneLightingSettings,
  resolve: ReturnType<typeof compileLighting>
): void {
  const enabled = settings.shadows && resolve(subject).category !== 'excluded';
  setObjectLights(object.root, settings.sceneLightsEnabled !== false);
  object.setShadows(enabled, (part) => settings.shadows && resolve(subject, part).category !== 'excluded');
}

export function environmentSubject(settings: SceneEnvironmentSettings, assets: ProjectAsset[]): LightingSubject {
  return { entityId: null, name: assets.find((asset) => asset.assetId === settings.modelAssetId)?.name ?? '环境模型', kind: 'environment' };
}

export function folderMap(folders: SceneFolder[]): Map<string, SceneFolder> {
  const map = new Map<string, SceneFolder>();
  for (const raw of folders) {
    const folder = SceneFolderSchema.parse(raw);
    if (map.has(folder.folderId)) throw new Error('场景包含重复的文件夹 ID');
    map.set(folder.folderId, folder);
  }
  for (const folder of map.values()) {
    const seen = new Set([folder.folderId]);
    let parent = folder.parentFolderId;
    while (parent) {
      const item = map.get(parent);
      if (!item || seen.has(parent)) throw new Error(`文件夹 ${folder.name} 的父级不存在或形成循环`);
      seen.add(parent);
      parent = item.parentFolderId;
    }
  }
  return map;
}

export function folderState(entity: SceneEntity, folders: Map<string, SceneFolder>): { visible: boolean; locked: boolean } {
  let visible = entity.visible;
  let locked = entity.locked;
  let folderId = entity.folderId;
  while (folderId) {
    const folder = folders.get(folderId);
    // 文件夹更新可能先于对象更新；引用缺失时保守地隐藏并锁定。
    if (!folder) return { visible: false, locked: true };
    visible = visible && folder.visible;
    locked = locked || folder.locked;
    folderId = folder.parentFolderId;
  }
  return { visible, locked };
}

export function validateAssets(assets: ProjectAsset[]): ProjectAsset[] {
  const ids = new Set<string>();
  return assets.map((asset) => {
    const parsed = ProjectAssetSchema.parse(asset);
    if (ids.has(parsed.assetId)) throw new Error(`资源 ID 重复：${parsed.assetId}`);
    ids.add(parsed.assetId);
    return parsed;
  });
}

export function attachEntityContent(root: Group, entity: SceneEntity, object: RuntimeObject): void {
  root.name = entity.name;
  setTransform(root, entity.transform);
  object.root.position.set(0, 0, 0);
  object.root.quaternion.identity();
  object.root.scale.set(1, 1, 1);
  object.root.updateMatrix();
  root.add(object.root);
}

export function releaseSunLight(session: SceneSession): void {
  if (!session.sunLight) return;
  session.sunLight.light.target = session.sunLight.originalTarget;
  session.sunLight.target.removeFromParent();
  session.sunLight = null;
}

export function updateSunLight(session: SceneSession): void {
  const linked = session.sunLight;
  if (!linked) return;
  linked.light.getWorldPosition(linked.position);
  const distance = Math.max(1, Math.max(Math.abs(linked.position.x), Math.abs(linked.position.y), Math.abs(linked.position.z)) * 1e-9);
  linked.position.addScaledVector(linked.direction, -distance);
  if (!linked.position.toArray().every(Number.isFinite)) throw new Error('太阳灯的位置过大，无法计算照射方向。');
  session.root.worldToLocal(linked.position);
  linked.target.position.copy(linked.position);
  linked.target.updateWorldMatrix(true, false);
}

export function syncSunLight(session: SceneSession, background: SceneEnvironmentSettings['background']): void {
  const id = background.kind === 'procedural' ? background.sunLightEntityId : undefined;
  const record = id ? session.entities.get(id) : undefined;
  const light = record?.entity.kind === 'directional-light'
    ? record.object.root.children.find((object): object is DirectionalLight => object instanceof DirectionalLight)
    : undefined;
  if (id && !light) throw new Error('程序化天空关联的方向光不存在或尚未准备好。');
  if (session.sunLight && session.sunLight.light !== light) releaseSunLight(session);
  if (!light || background.kind !== 'procedural') return;
  if (!session.sunLight) {
    const target = new Object3D();
    session.root.add(target);
    session.sunLight = { light, originalTarget: light.target, target, direction: new Vector3(), position: new Vector3() };
    light.target = target;
  }
  session.sunLight.direction.setFromSphericalCoords(1, MathUtils.degToRad(90 - background.sunElevationDegrees), MathUtils.degToRad(background.sunAzimuthDegrees));
  updateSunLight(session);
}

export function disposeGenerated(state: GeneratedState): void {
  state.version++;
  for (const model of state.models.values()) model.dispose();
  state.models.clear();
  state.root.removeFromParent();
  state.root.clear();
}

export function restoreTransientModel(record: EntityRecord): Set<import('three').Material> | null {
  if (record.baseObject) {
    record.object.root.removeFromParent();
    record.object.dispose();
    record.object = record.baseObject;
    record.baseObject = undefined;
    record.transientParametersActive = false;
    record.root.add(record.object.root);
    return null;
  }
  if (record.transientParametersActive && record.object.resetToBaselineParameters) {
    record.transientParametersActive = false;
    return record.object.resetToBaselineParameters();
  }
  record.transientParametersActive = false;
  return null;
}

export function clearGenerated(session: SceneSession, entityId: string): void {
  const state = session.generators.get(entityId);
  if (!state) return;
  session.generators.delete(entityId);
  disposeGenerated(state);
}

export function bakeDocument(session: SceneSession): SceneDocument {
  const entities = session.document.entities.flatMap((entity) => {
    const record = session.entities.get(entity.entityId);
    if (!record) return [];
    const current = getTransform(record.root);
    const original = record.entity.transform;
    const rotation = new Quaternion(...original.rotationQuaternion).normalize();
    const normalized = { ...original, rotationQuaternion: rotation.toArray() as TransformData['rotationQuaternion'] };
    return [{ ...record.entity, transform: transformChanged(normalized, current) ? current : original }];
  });
  return {
    ...session.document,
    entities,
    folders: [...session.folders.values()],
    lighting: session.lighting,
    environment: session.environmentSettings
  };
}

export function disposeSession(session: SceneSession): void {
  session.bakeVersion++;
  session.bakeAbort?.abort();
  session.bakeAbort = null;
  session.bake?.application?.dispose();
  if (session.bake) session.bake.application = null;
  releaseSunLight(session);
  session.root.removeFromParent();
  for (const state of session.generators.values()) disposeGenerated(state);
  session.generators.clear();
  for (const record of session.entities.values()) {
    record.object.dispose();
    record.baseObject?.dispose();
  }
  session.entities.clear();
  session.environment.dispose();
  session.resources.close();
  session.root.clear();
}

export function objectBox(record: EntityRecord, box: Box3): Box3 {
  box.setFromObject(record.root);
  if (box.isEmpty()) {
    const position = record.root.getWorldPosition(new Vector3());
    box.setFromCenterAndSize(position, new Vector3(0.5, 0.5, 0.5));
  }
  return box;
}
