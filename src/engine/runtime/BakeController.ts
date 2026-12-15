import { sha256 } from '@noble/hashes/sha2';
import {
  AmbientLight, DataTexture, DirectionalLight, FloatType, HemisphereLight, LinearFilter, Matrix4,
  Mesh, MeshStandardMaterial, NearestFilter, NoColorSpace, Object3D, PointLight, Quaternion,
  RectAreaLight, RGBAFormat, Scene, SpotLight, Texture, UnsignedByteType, Vector3, type WebGLRenderer
} from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import {
  BAKE_RUNTIME_LIMIT, BakeResultSchema, bakeSourceFingerprint, type BakeResult
} from '../../shared/bake';
import type {
  BakeInputTarget, BakeRuntimeStatus, BakeSceneInput, BakeSceneInventory, LightingPartInfo
} from '../../shared/engine';
import type { ProjectAsset, Vec3 } from '../../shared/types';
import { bakedGeometryBytes, prepareBakeGeometry, prepareBakedMesh } from '../BakeGeometry';
import { compileLighting, type LightingSubject } from '../capabilities';
import {
  bakeDocument, environmentSubject, SupersededError, updateSunLight,
  type PreparedBakeApplication, type SceneSession
} from './types';

export interface BakeMeshRecord {
  mesh: Mesh;
  subject: LightingSubject;
  part?: LightingPartInfo;
  animated: boolean;
  category: 'static' | 'dynamic' | 'excluded';
}

const MAX_BAKE_RUNTIME_BYTES = BAKE_RUNTIME_LIMIT;
const NATIVE_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
type BakeFloatKind = 'uv' | 'rgba';

export function collectBakeMeshes(session: SceneSession): BakeMeshRecord[] {
  const resolve = compileLighting(session.lighting);
  const result: BakeMeshRecord[] = [];
  const add = (mesh: Mesh, subject: LightingSubject, part?: LightingPartInfo, animated = false): void => {
    let parent: Object3D | null = mesh;
    while (parent && parent !== session.root && parent.visible) parent = parent.parent;
    if (parent !== session.root || !session.root.visible) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (!materials.some((material) => material?.visible)) return;
    result.push({ mesh, subject, part, animated, category: resolve(subject, part).category });
  };
  const environment = environmentSubject(session.environmentSettings, session.assets);
  for (const part of session.environment.lightingMeshes) add(part.mesh, environment, part.info, session.environment.hasModelAnimations);
  for (const record of session.entities.values()) {
    const subject = { entityId: record.entity.entityId, name: record.entity.name, kind: record.entity.kind };
    if (record.entity.kind === 'model') {
      for (const part of record.object.lightingMeshes ?? []) add(part.mesh, subject, part.info, Boolean(record.object.animations?.length));
    } else if (['box', 'sphere', 'plane', 'cylinder'].includes(record.entity.kind)) {
      record.object.root.traverse((object) => { if (object instanceof Mesh) add(object, subject); });
    }
  }
  return result;
}

async function readBakeFloats(
  asset: ProjectAsset,
  filePath: string,
  count: number,
  kind: BakeFloatKind,
  resolve: (asset: ProjectAsset, file?: string) => string,
  signal: AbortSignal,
  checkCurrent: () => void
): Promise<Float32Array> {
  const file = asset.files.find((item) => item.path === filePath);
  const size = count * 4;
  if (!file || !Number.isSafeInteger(size) || size <= 0 || file.size !== size) {
    throw new Error('烘焙文件未列入资源清单或大小不匹配。');
  }
  const response = await fetch(resolve(asset, filePath), { signal });
  checkCurrent();
  if (!response.ok || !response.body) throw new Error('无法读取烘焙资源。');
  const bytes = new Uint8Array(size);
  const hash = sha256.create();
  const reader = response.body.getReader();
  let offset = 0;
  let complete = false;
  try {
    for (;;) {
      const chunk = await reader.read();
      checkCurrent();
      if (chunk.done) { complete = true; break; }
      if (chunk.value.byteLength > size - offset) throw new Error('烘焙资源超过清单中的大小。');
      bytes.set(chunk.value, offset);
      hash.update(chunk.value);
      offset += chunk.value.byteLength;
    }
  } finally {
    try { if (!complete) await reader.cancel(); }
    finally { reader.releaseLock(); }
  }
  const digest = [...hash.digest()].map((value) => value.toString(16).padStart(2, '0')).join('');
  if (offset !== size || digest !== file.sha256) throw new Error('烘焙资源内容与清单不一致。');
  const view = new DataView(bytes.buffer);
  const values = NATIVE_LITTLE_ENDIAN ? new Float32Array(bytes.buffer) : new Float32Array(count);
  for (let index = 0; index < count; index++) {
    const value = NATIVE_LITTLE_ENDIAN ? values[index] : view.getFloat32(index * 4, true);
    if (!Number.isFinite(value) || value < -0.00001 ||
        ((kind === 'uv' || (kind === 'rgba' && index % 4 === 3)) && value > 1.00001)) {
      throw new Error('烘焙资源包含无效的浮点数。');
    }
    if (!NATIVE_LITTLE_ENDIAN) values[index] = value;
  }
  return values;
}

function bakeSubjectKey(entityId: string | null, partPath: string | null): string {
  return `${entityId ?? 'environment'}:${partPath ?? 'root'}`;
}

export async function prepareBakeApplication(
  session: SceneSession,
  result: BakeResult,
  maxTextureSize: number,
  floatLinear: boolean,
  signal: AbortSignal,
  checkCurrent: () => void,
  withoutTransientVisuals?: <T>(fn: () => T) => T
): Promise<PreparedBakeApplication> {
  const asset = session.assets.find((item) => item.assetId === result.assetId);
  if (!asset || (asset.kind as string) !== 'bake') throw new Error('烘焙结果没有对应的烘焙资源。');
  if (result.resolution > maxTextureSize) throw new Error('烘焙贴图超出当前显卡的最大纹理尺寸。');
  const candidates = new Map<string, BakeMeshRecord>();
  for (const item of collectBakeMeshes(session)) {
    if (item.category !== 'static') continue;
    const key = bakeSubjectKey(item.subject.entityId, item.part?.path ?? null);
    if (candidates.has(key)) throw new Error('场景包含无法唯一定位的烘焙网格。');
    candidates.set(key, item);
  }
  if (candidates.size !== result.targets.length) throw new Error('烘焙网格集合与当前场景不一致。');
  let total = 0;
  const lightMapSize = result.resolution * result.resolution * 16;
  for (const target of result.targets) {
    const item = candidates.get(bakeSubjectKey(target.entityId, target.partPath));
    if (!item || item.animated || (item.part?.assetVersion ?? null) !== target.assetVersion) {
      throw new Error('烘焙对象、模型部件或资源版本与当前场景不一致。');
    }
    const uvSize = target.geometry.cornerCount * 8;
    const uvFile = asset.files.find((file) => file.path === target.uvFile);
    const lightFile = asset.files.find((file) => file.path === target.lightMapFile);
    if (uvFile?.size !== uvSize || lightFile?.size !== lightMapSize) throw new Error('烘焙资源文件尺寸不正确。');
    total += lightMapSize + uvSize + bakedGeometryBytes(item.mesh, MAX_BAKE_RUNTIME_BYTES);
    if (!Number.isSafeInteger(total) || total > MAX_BAKE_RUNTIME_BYTES) throw new Error('烘焙资源超过当前运行时 1 GiB 的内存上限。');
  }
  const bindings: Array<ReturnType<typeof prepareBakedMesh>> = [];
  const textures: DataTexture[] = [];
  const originalMeshes = new Map<Mesh, Mesh>();
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const binding of bindings) binding.dispose();
    for (const texture of textures) texture.dispose();
    originalMeshes.clear();
  };
  try {
    const loaded: Array<{ target: BakeResult['targets'][number]; item: BakeMeshRecord; uv: Float32Array; texture: DataTexture }> = [];
    for (const target of result.targets) {
      checkCurrent();
      const item = candidates.get(bakeSubjectKey(target.entityId, target.partPath))!;
      const uv = await readBakeFloats(asset, target.uvFile, target.geometry.cornerCount * 2, 'uv', session.resolveAssetUrl, signal, checkCurrent);
      const pixels = await readBakeFloats(asset, target.lightMapFile, result.resolution * result.resolution * 4, 'rgba', session.resolveAssetUrl, signal, checkCurrent);
      const texture = new DataTexture(pixels, result.resolution, result.resolution, RGBAFormat, FloatType);
      texture.flipY = false;
      texture.colorSpace = NoColorSpace;
      texture.generateMipmaps = false;
      texture.magFilter = floatLinear ? LinearFilter : NearestFilter;
      texture.minFilter = floatLinear ? LinearFilter : NearestFilter;
      texture.needsUpdate = true;
      textures.push(texture);
      loaded.push({ target, item, uv, texture });
    }
    checkCurrent();
    const prepareAll = (): void => {
      for (const { target, item, uv, texture } of loaded) {
        checkCurrent();
        const binding = prepareBakedMesh(item.mesh, target.geometry, uv, texture, result.lightMapIntensity, MAX_BAKE_RUNTIME_BYTES);
        bindings.push(binding);
        originalMeshes.set(item.mesh, binding.original);
      }
    };
    if (withoutTransientVisuals) withoutTransientVisuals(prepareAll);
    else prepareAll();
    return {
      originalMeshes,
      warning: floatLinear ? null : '当前显卡不支持浮点纹理线性过滤，烘焙贴图使用最近邻过滤。',
      apply() {
        if (disposed) throw new Error('烘焙资源已释放。');
        try { for (const binding of bindings) binding.apply(); }
        catch (error) { dispose(); throw error; }
      },
      dispose
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

/** 严格只采集 session.ambient、session.environment 与 session.entities 内的灯光，完全隔离运行态补光灯与回退 IBL。 */
export function collectBakeLights(session: SceneSession, output: Scene): Vec3 {
  if (session.environmentSettings.illumination.kind !== 'off' && session.environment.environmentIntensity !== 0) {
    throw new Error('当前烘焙输入尚不支持天空或贴图环境照明，请先关闭环境照明。');
  }
  const resolve = compileLighting(session.lighting);
  const world: Vec3 = [0, 0, 0];
  const addAmbient = (light: AmbientLight): void => {
    const values = [light.color.r, light.color.g, light.color.b];
    if (!Number.isFinite(light.intensity) || light.intensity < 0 || values.some((value) => !Number.isFinite(value) || value < 0)) {
      throw new Error('环境光包含无效的颜色或强度。');
    }
    for (let index = 0; index < 3; index++) world[index] += values[index] * light.intensity / Math.PI;
    if (world.some((value) => !Number.isFinite(value))) throw new Error('环境光强度超出烘焙输入范围。');
  };
  if (session.ambient.visible && session.root.visible) addAmbient(session.ambient);
  const add = (root: Object3D, subject: LightingSubject, animated: boolean): void => {
    if (resolve(subject).category !== 'static') return;
    root.traverse((object) => {
      if (!(object instanceof AmbientLight || object instanceof DirectionalLight || object instanceof PointLight ||
          object instanceof SpotLight || object instanceof HemisphereLight || object instanceof RectAreaLight)) return;
      let parent: Object3D | null = object;
      while (parent && parent !== session.root && parent.visible) parent = parent.parent;
      if (parent !== session.root || !session.root.visible) return;
      if (!Number.isFinite(object.intensity) || object.intensity < 0) throw new Error(`静态灯光 ${subject.name} 的强度无效。`);
      if (object.intensity === 0) return;
      if (animated) throw new Error(`静态对象 ${subject.name} 包含模型动画，不能安全冻结灯光姿态。`);
      if (object instanceof AmbientLight) { addAmbient(object); return; }
      if (object instanceof HemisphereLight || object instanceof RectAreaLight) {
        throw new Error(`静态灯光 ${subject.name} 的类型尚不能安全转换为烘焙输入。`);
      }
      if (!(object instanceof DirectionalLight || object instanceof PointLight || object instanceof SpotLight)) {
        throw new Error(`静态对象 ${subject.name} 包含不支持的灯光类型。`);
      }
      const values = [object.color.r, object.color.g, object.color.b];
      if (values.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) {
        throw new Error(`静态灯光 ${subject.name} 的颜色超出 glTF 范围。`);
      }
      if ((object instanceof PointLight || object instanceof SpotLight) &&
          (object.decay !== 2 || !Number.isFinite(object.distance) || object.distance < 0)) {
        throw new Error(`静态灯光 ${subject.name} 的距离或衰减不能转换为 glTF。`);
      }
      if (object instanceof SpotLight && (!Number.isFinite(object.angle) || object.angle <= 0 || object.angle > Math.PI / 2 ||
          !Number.isFinite(object.penumbra) || object.penumbra < 0 || object.penumbra > 1)) {
        throw new Error(`静态聚光灯 ${subject.name} 的角度或半影无效。`);
      }
      const light = object instanceof DirectionalLight ? new DirectionalLight(object.color, object.intensity) :
        object instanceof SpotLight ? new SpotLight(object.color, object.intensity, object.distance, object.angle, object.penumbra, object.decay) :
          new PointLight(object.color, object.intensity, object.distance, object.decay);
      object.getWorldPosition(light.position);
      if (!light.position.toArray().every(Number.isFinite)) throw new Error(`静态灯光 ${subject.name} 的位置无效。`);
      if ((object instanceof DirectionalLight || object instanceof SpotLight) &&
          (light instanceof DirectionalLight || light instanceof SpotLight)) {
        const direction = object.target.getWorldPosition(new Vector3()).sub(light.position);
        if (!direction.toArray().every(Number.isFinite) || direction.lengthSq() < 1e-24) {
          throw new Error(`静态灯光 ${subject.name} 的照射方向无效。`);
        }
        light.quaternion.setFromUnitVectors(new Vector3(0, 0, -1), direction.normalize());
        light.add(light.target);
        light.target.position.set(0, 0, -1);
      }
      output.add(light);
    });
  };
  add(session.environment.root, environmentSubject(session.environmentSettings, session.assets), session.environment.hasModelAnimations);
  for (const record of session.entities.values()) {
    add(record.root, { entityId: record.entity.entityId, name: record.entity.name, kind: record.entity.kind }, Boolean(record.object.animations?.length));
  }
  return world;
}

export interface BakeControllerHost {
  renderer: WebGLRenderer;
  getSession(): SceneSession | null;
  isDisposed(): boolean;
  isContextReady(): boolean;
  isEditorMode(): boolean;
  isViewerOrEditorMode(): boolean;
  getPresentationVersion(): number;
  onBakeStatus(status: BakeRuntimeStatus): void;
  onBakeAppliedChanged(): void;
  withoutTransientVisuals<T>(fn: () => T): T;
}

export class BakeController {
  constructor(private readonly host: BakeControllerHost) {}

  getBakeStatus(): BakeRuntimeStatus {
    const session = this.host.getSession();
    return session?.bake ? { ...session.bake.status } : { state: 'none', message: null };
  }

  notifyBakeStatus(session: SceneSession): void {
    if (this.host.getSession() !== session || this.host.isDisposed()) return;
    this.host.onBakeStatus(this.getBakeStatus());
  }

  releaseBakeApplication(session: SceneSession): void {
    session.bakeVersion++;
    session.bakeAbort?.abort();
    session.bakeAbort = null;
    if (session.bake?.application) {
      session.bake.application.dispose();
      session.bake.application = null;
      this.host.onBakeAppliedChanged();
    }
  }

  refreshBake(session: SceneSession, force = false): void {
    if (this.host.isDisposed() || this.host.getSession() !== session || !this.host.isContextReady()) return;
    const raw = session.lighting.bake;
    if (!Object.keys(raw).length) {
      if (session.bake) {
        this.releaseBakeApplication(session);
        session.bake = null;
        this.notifyBakeStatus(session);
      }
      return;
    }
    const result = BakeResultSchema.parse(raw);
    const asset = session.assets.find((item) => item.assetId === result.assetId);
    const signature = JSON.stringify([result, asset?.kind, asset?.files]);
    let bake = session.bake;
    if (!bake || bake.signature !== signature) {
      this.releaseBakeApplication(session);
      bake = { result, signature, status: { state: 'loading', message: null }, application: null };
      session.bake = bake;
      force = true;
    }
    let transient = false;
    for (const record of session.entities.values()) {
      if (record.baseObject) { transient = true; break; }
    }
    if (transient) {
      if (bake.status.state !== 'stale' || bake.application || session.bakeAbort) {
        this.releaseBakeApplication(session);
        bake.status = { state: 'stale', message: '场景或运行态已变化，烘焙结果未应用。' };
        this.notifyBakeStatus(session);
      }
      return;
    }
    let sourceHash: string;
    try { sourceHash = bakeSourceFingerprint(bakeDocument(session), session.assets); }
    catch (error) {
      this.releaseBakeApplication(session);
      bake.status = { state: 'error', message: error instanceof Error ? error.message : '无法核对烘焙来源。' };
      this.notifyBakeStatus(session);
      return;
    }
    if (sourceHash !== result.sourceHash) {
      if (bake.status.state !== 'stale' || bake.application || session.bakeAbort) {
        this.releaseBakeApplication(session);
        bake.status = { state: 'stale', message: '场景或运行态已变化，烘焙结果未应用。' };
        this.notifyBakeStatus(session);
      }
      return;
    }
    if (!force && (bake.application || bake.status.state === 'loading')) return;
    this.releaseBakeApplication(session);
    const version = session.bakeVersion;
    const controller = new AbortController();
    session.bakeAbort = controller;
    bake.status = { state: 'loading', message: '正在准备烘焙贴图。' };
    this.notifyBakeStatus(session);
    const current = (): void => {
      if (controller.signal.aborted || this.host.isDisposed() || this.host.getSession() !== session ||
          session.bake !== bake || session.bakeVersion !== version) throw new SupersededError();
    };
    void prepareBakeApplication(
      session,
      result,
      this.host.renderer.capabilities.maxTextureSize,
      this.host.renderer.extensions.has('OES_texture_float_linear'),
      controller.signal,
      current,
      (fn) => this.host.withoutTransientVisuals(fn)
    ).then((application) => {
      try {
        current();
        this.host.withoutTransientVisuals(() => {
          application.apply();
          bake.application = application;
        });
        bake.status = { state: 'ready', message: application.warning };
        session.bakeAbort = null;
        this.host.onBakeAppliedChanged();
        this.notifyBakeStatus(session);
      } catch (error) {
        application.dispose();
        throw error;
      }
    }).catch((error: unknown) => {
      if (controller.signal.aborted || this.host.isDisposed() || this.host.getSession() !== session ||
          session.bake !== bake || session.bakeVersion !== version) return;
      session.bakeAbort = null;
      bake.status = { state: 'error', message: error instanceof Error ? error.message : '烘焙资源加载失败。' };
      this.notifyBakeStatus(session);
    });
  }

  getBakeSceneInventory(sceneId: string): BakeSceneInventory {
    const session = this.host.getSession();
    if (!session || session.sceneId !== sceneId || !this.host.isViewerOrEditorMode() || session.environmentPending) {
      throw new Error('场景尚未准备好，不能进行烘焙预检。');
    }
    const inventory: BakeSceneInventory = { staticMeshes: 0, staticTriangles: 0, unestimatedStaticMeshes: 0, animatedStaticMeshes: 0, dynamicMeshes: 0, excludedMeshes: 0 };
    for (const { mesh, category, animated } of collectBakeMeshes(session)) {
      if (category === 'dynamic') { inventory.dynamicMeshes++; continue; }
      if (category === 'excluded') { inventory.excludedMeshes++; continue; }
      inventory.staticMeshes++;
      const flags = mesh as Mesh & { isInstancedMesh?: boolean; isSkinnedMesh?: boolean };
      const morphs = Object.values(mesh.geometry.morphAttributes).some((attributes) => attributes.length > 0);
      if (animated || flags.isSkinnedMesh || morphs) inventory.animatedStaticMeshes++;
      const count = mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position')?.count;
      if (flags.isInstancedMesh || count === undefined || !Number.isSafeInteger(count) || count < 0) {
        inventory.unestimatedStaticMeshes++;
        continue;
      }
      inventory.staticTriangles += Math.floor(count / 3);
      if (!Number.isSafeInteger(inventory.staticTriangles)) throw new Error('场景几何数量过大，无法安全估算。');
    }
    return inventory;
  }

  async prepareBakeSceneInput(sceneId: string, maxExpandedBytes: number, signal?: AbortSignal): Promise<BakeSceneInput> {
    const session = this.host.getSession();
    if (!session || session.sceneId !== sceneId || !this.host.isEditorMode() || session.environmentPending) {
      throw new Error('场景尚未准备好，不能生成烘焙输入。');
    }
    if (!Number.isSafeInteger(maxExpandedBytes) || maxExpandedBytes <= 0) throw new Error('烘焙输入内存预算无效。');
    const modeVersion = this.host.getPresentationVersion();
    const checkCurrent = (): void => {
      if (signal?.aborted) { const error = new Error('烘焙输入准备已取消。'); error.name = 'AbortError'; throw error; }
      if (this.host.isDisposed() || this.host.getSession() !== session || this.host.getPresentationVersion() !== modeVersion || !this.host.isEditorMode()) {
        throw new SupersededError();
      }
    };
    const input = new Scene();
    const geometries: Array<{ dispose(): void }> = [];
    const materials: Array<{ dispose(): void }> = [];
    const targets: BakeInputTarget[] = [];
    try {
      checkCurrent();
      const sourceHash = bakeSourceFingerprint(bakeDocument(session), session.assets);
      if ([...session.entities.values()].some((record) => Boolean(record.baseObject))) throw new Error('场景含有临时模型参数，不能作为烘焙输入。');
      session.root.updateWorldMatrix(true, true);
      updateSunLight(session);
      const worldColor = collectBakeLights(session, input);
      let remaining = maxExpandedBytes;
      this.host.withoutTransientVisuals(() => {
        const candidates = collectBakeMeshes(session).filter((item) => item.category === 'static');
        if (!candidates.length) throw new Error('没有可用于烘焙的静态网格。');
        let texturePixels = 0;
        const images = new Set<object>();
        for (const item of candidates) {
          checkCurrent();
          if (item.animated) throw new Error(`静态对象 ${item.subject.name} 包含模型动画，不能安全冻结烘焙姿态。`);
          const source = session.bake?.application?.originalMeshes.get(item.mesh) ?? item.mesh;
          const sourceMaterials = Array.isArray(source.material) ? source.material : [source.material];
          if (sourceMaterials.some((material) => !(material instanceof MeshStandardMaterial) || material.lightMap ||
              (material.envMap && material.envMapIntensity !== 0) || material.transparent || material.alphaTest > 0 ||
              material.opacity !== 1 || material.wireframe || material.displacementMap)) {
            throw new Error(`静态对象 ${item.subject.name} 包含暂不支持的材质、独立环境贴图或已有光照贴图。`);
          }
          for (const material of sourceMaterials) for (const [key, value] of Object.entries(material)) {
            if (!(value instanceof Texture) || key === 'envMap') continue;
            const image = value.image as { width?: unknown; height?: unknown } | undefined;
            if (value.type !== UnsignedByteType || !image || !Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height) ||
                (image.width as number) <= 0 || (image.height as number) <= 0 || (image.width as number) > 16384 ||
                (image.height as number) > 16384 || (image.width as number) * (image.height as number) > 33_554_432) {
              throw new Error(`静态对象 ${item.subject.name} 的贴图类型或尺寸不适合烘焙。`);
            }
            if (!images.has(image)) {
              images.add(image);
              texturePixels += (image.width as number) * (image.height as number);
              if (texturePixels > 134_217_728) throw new Error('烘焙输入的贴图总尺寸超过限制。');
            }
          }
          const matrix = item.mesh.matrixWorld.clone();
          if (!matrix.elements.every(Number.isFinite) || matrix.determinant() <= 1e-12) throw new Error(`静态对象 ${item.subject.name} 的变换不可逆或包含镜像。`);
          const position = new Vector3();
          const rotation = new Quaternion();
          const scale = new Vector3();
          matrix.decompose(position, rotation, scale);
          const recomposed = new Matrix4().compose(position, rotation, scale);
          if (matrix.elements.some((value, index) => Math.abs(value - recomposed.elements[index]) > 1e-6 * Math.max(1, Math.abs(value)))) {
            throw new Error(`静态对象 ${item.subject.name} 的世界变换包含暂不支持的剪切。`);
          }
          const prepared = prepareBakeGeometry(source, remaining);
          geometries.push(prepared.geometry);
          remaining -= prepared.expandedBytes;
          const copies = sourceMaterials.map((material) => material.clone());
          materials.push(...copies);
          const mesh = new Mesh(prepared.geometry, Array.isArray(source.material) ? copies : copies[0]);
          const targetId = crypto.randomUUID();
          mesh.name = `TwinBake_${targetId.replaceAll('-', '')}`;
          mesh.userData = { twinBakeTarget: targetId };
          mesh.matrixAutoUpdate = false;
          mesh.matrix.copy(matrix);
          input.add(mesh);
          targets.push({ targetId, entityId: item.subject.entityId, partPath: item.part?.path ?? null,
            assetVersion: item.part?.assetVersion ?? null, geometry: prepared.descriptor });
        }
      });
      checkCurrent();
      const glb = await new GLTFExporter().parseAsync(input, { binary: true, onlyVisible: true });
      checkCurrent();
      if (bakeSourceFingerprint(bakeDocument(session), session.assets) !== sourceHash) throw new SupersededError();
      if (!(glb instanceof ArrayBuffer) || glb.byteLength > maxExpandedBytes) throw new Error('烘焙输入超过本次内存预算或格式无效。');
      return { glb, targets, worldColor, sourceHash, geometryBytes: maxExpandedBytes - remaining, maxTextureSize: this.host.renderer.capabilities.maxTextureSize };
    } finally {
      input.clear();
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
    }
  }
}
