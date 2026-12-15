/// <reference types="vite/client" />

import {
  Cache, CubeTextureLoader, DataTexture, EquirectangularReflectionMapping, FileLoader, Line, LoadingManager, Mesh, Points,
  SRGBColorSpace, TextureLoader, type CubeTexture, type Material, type Object3D, type Texture, type WebGLRenderer
} from 'three';
import { GLTFLoader, type GLTF, type GLTFParser } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';
import { HDRCubeTextureLoader } from 'three/addons/loaders/HDRCubeTextureLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import dracoJsUrl from 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url';
import dracoWasmUrl from 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url';
import basisJsUrl from 'three/examples/jsm/libs/basis/basis_transcoder.js?url';
import basisWasmUrl from 'three/examples/jsm/libs/basis/basis_transcoder.wasm?url';
import type { ProjectAsset } from '../shared/types';
import { GLTF_NODE_KEY, GLTF_PRIMITIVE_KEY, gltfMaterialVariants, gltfModelParameterPack, modelParameterPack, type GltfMaterialVariants } from './capabilities';
import { parseDxfBytes, type DxfData } from './DxfReference';

export interface Lease<T> {
  value: T;
  release(): void;
}

interface CacheEntry<T> {
  refs: number;
  promise: Promise<T>;
  value?: T;
}

/** 只在最后一个运行态引用释放后销毁共享 GPU 资源。 */
class ResourceCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private closed = false;

  constructor(private readonly destroy: (value: T) => void) {}

  async acquire(key: string, create: () => Promise<T>): Promise<Lease<T>> {
    if (this.closed) throw new Error('资源管理器已经关闭');
    let entry = this.entries.get(key);
    if (!entry) {
      const fresh: CacheEntry<T> = { refs: 0, promise: Promise.resolve().then(create) };
      fresh.promise = fresh.promise.then((value) => {
        fresh.value = value;
        if (fresh.refs === 0) this.destroy(value);
        return value;
      }, (error: unknown) => {
        if (this.entries.get(key) === fresh) this.entries.delete(key);
        throw error;
      });
      this.entries.set(key, fresh);
      entry = fresh;
    }
    const current = entry;
    current.refs++;
    let value: T;
    try {
      value = await current.promise;
    } catch (error) {
      current.refs--;
      throw error;
    }
    let released = false;
    return {
      value,
      release: () => {
        if (released) return;
        released = true;
        current.refs--;
        if (current.refs === 0) {
          if (this.entries.get(key) === current) this.entries.delete(key);
          this.destroy(value);
        }
      }
    };
  }

  close(): void {
    this.closed = true;
  }
}

function materialTextures(material: Material): Texture[] {
  const textures = new Set<Texture>();
  for (const value of Object.values(material)) {
    if (value && typeof value === 'object' && 'isTexture' in value && value.isTexture === true) {
      textures.add(value as Texture);
    }
  }
  return [...textures];
}

const parsedTextures = new WeakMap<GLTF, Set<Texture>>();

interface PreparedModelVariants {
  names: string[];
  materials: Set<Material>;
  primitives: Map<Object3D, Map<number, Material>>;
}

const parsedVariants = new WeakMap<GLTF, PreparedModelVariants>();

async function tagModelPrimitives(parser: GLTFParser): Promise<void> {
  const json = parser.json as {
    nodes?: Array<{ mesh?: number; children?: number[] }>;
    scenes?: Array<{ nodes?: number[] }>;
    meshes?: Array<{ primitives?: unknown[] }>;
  };
  const pending = (json.scenes ?? []).flatMap((scene) => scene.nodes ?? []);
  const visited = new Set<number>();
  const reachableMeshes = new Set<number>();
  while (pending.length) {
    const index = pending.pop()!;
    if (!Number.isInteger(index) || index < 0 || visited.has(index)) continue;
    visited.add(index);
    const node = json.nodes?.[index];
    if (!node) continue;
    if (Number.isInteger(node.mesh) && node.mesh! >= 0) reachableMeshes.add(node.mesh!);
    if (Array.isArray(node.children)) for (const child of node.children) pending.push(child);
  }
  const outcomes = await Promise.allSettled([...reachableMeshes].map(async (meshIndex) => {
    const root: unknown = await parser.getDependency('mesh', meshIndex);
    if (!root || typeof root !== 'object' || !('isObject3D' in root) || root.isObject3D !== true) {
      throw new Error('glTF 模型网格无效');
    }
    const tagged = new Set<number>();
    (root as Object3D).traverse((object) => {
      const mapping = parser.associations.get(object);
      if (mapping?.meshes !== meshIndex || mapping.primitives === undefined) return;
      object.userData[GLTF_PRIMITIVE_KEY] = `${meshIndex}/${mapping.primitives}`;
      tagged.add(mapping.primitives);
    });
    const count = json.meshes?.[meshIndex]?.primitives?.length ?? 0;
    for (let index = 0; index < count; index++) {
      if (!tagged.has(index)) throw new Error('glTF 模型网格无法关联其原始部件');
    }
  }));
  const failure = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
  if (failure) throw failure.reason;
}

async function prepareModelVariants(gltf: GLTF, spec: GltfMaterialVariants): Promise<void> {
  const prepared: PreparedModelVariants = { names: spec.names, materials: new Set(), primitives: new Map() };
  parsedVariants.set(gltf, prepared);
  if (!spec.primitives.size) return;
  const objects = new Map<Mesh | Line | Points, Map<number, number>>();
  const visited = new Set<Object3D>();
  for (const root of gltf.scenes) root.traverse((object) => {
    if (visited.has(object)) return;
    visited.add(object);
    if (!(object instanceof Mesh) && !(object instanceof Line) && !(object instanceof Points)) return;
    const key: unknown = object.userData[GLTF_PRIMITIVE_KEY];
    if (key === undefined) return;
    if (typeof key !== 'string' || !/^\d+\/\d+$/.test(key)) throw new Error('glTF 模型部件的材质变体标识无效');
    const mappings = spec.primitives.get(key.replace('/', ':'));
    if (mappings) objects.set(object, mappings);
  });
  const indices = new Set<number>();
  for (const mappings of objects.values()) for (const index of mappings.values()) indices.add(index);
  const materials = new Map<number, Material>();
  const outcomes = await Promise.allSettled([...indices].map(async (index) => {
    const value: unknown = await gltf.parser.getDependency('material', index);
    if (!value || typeof value !== 'object' || !('isMaterial' in value) || value.isMaterial !== true) {
      throw new Error('glTF 材质变体引用的材质无效');
    }
    const material = value as Material;
    materials.set(index, material);
    prepared.materials.add(material);
  }));
  const failure = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
  if (failure) throw failure.reason;
  for (const [object, mappings] of objects) {
    const values = new Map<number, Material>();
    for (const [variant, index] of mappings) {
      const material = materials.get(index)!;
      const target = object instanceof Points ? new Points(object.geometry, material)
        : object instanceof Line ? new Line(object.geometry, material) : new Mesh(object.geometry, material);
      // 使用当前锁定版 GLTFLoader 的材质适配，避免变体丢失顶点色、法线或线点材质语义。
      gltf.parser.assignFinalMaterial(target as Mesh);
      const finalMaterial = target.material;
      if (Array.isArray(finalMaterial)) throw new Error('glTF 材质变体包含无法处理的材质组');
      prepared.materials.add(finalMaterial);
      values.set(variant, finalMaterial);
    }
    prepared.primitives.set(object, values);
  }
}

export function modelVariantNames(gltf: GLTF): string[] {
  return [...(parsedVariants.get(gltf)?.names ?? [])];
}

function disposeTrackedResources(roots: Iterable<Object3D>, initialMaterials: Iterable<Material>, initialTextures: Iterable<Texture>): void {
  const geometries = new Set<{ dispose(): void }>();
  const skeletons = new Set<{ dispose(): void }>();
  const materials = new Set(initialMaterials);
  const textures = new Set(initialTextures);
  const images = new Set<ImageBitmap>();
  const visited = new Set<Object3D>();
  for (const root of roots) {
    root.traverse((object) => {
      if (visited.has(object)) return;
      visited.add(object);
      const item = object as Object3D & {
        geometry?: { dispose(): void };
        material?: Material | Material[];
        skeleton?: { dispose(): void };
        isInstancedMesh?: boolean;
        isLight?: boolean;
        dispose?: () => void;
      };
      if (item.geometry) geometries.add(item.geometry);
      if (item.material) {
        for (const material of Array.isArray(item.material) ? item.material : [item.material]) materials.add(material);
      }
      if (item.skeleton) skeletons.add(item.skeleton);
      if (item.isInstancedMesh || item.isLight) item.dispose?.();
    });
  }
  for (const material of materials) {
    for (const texture of materialTextures(material)) textures.add(texture);
    material.dispose();
  }
  for (const texture of textures) {
    const image: unknown = texture.source.data;
    if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) images.add(image);
    texture.dispose();
  }
  for (const skeleton of skeletons) skeleton.dispose();
  for (const geometry of geometries) geometry.dispose();
  // 如果启用了 Three 全局缓存，ImageBitmap 可能仍被其他 loader 或场景共享。
  if (!Cache.enabled) for (const image of images) image.close();
}

/** 一个 glTF 内的 mesh 可以共享几何体、材质、贴图和 ImageBitmap。 */
function disposeGltf(gltf: GLTF): void {
  const tracked = associatedResources(gltf.parser);
  disposeTrackedResources(
    [...gltf.scenes, ...tracked.roots],
    [...tracked.materials, ...(parsedVariants.get(gltf)?.materials ?? [])],
    [...tracked.textures, ...(parsedTextures.get(gltf) ?? [])]
  );
  parsedTextures.delete(gltf);
  parsedVariants.delete(gltf);
}

function associatedResources(parser: GLTFParser): { roots: Set<Object3D>; materials: Set<Material>; textures: Set<Texture> } {
  const roots = new Set<Object3D>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  for (const item of parser.associations.keys()) {
    if ('isObject3D' in item && item.isObject3D) roots.add(item as Object3D);
    else if ('isMaterial' in item && item.isMaterial) materials.add(item as Material);
    else if ('isTexture' in item && item.isTexture) textures.add(item as Texture);
  }
  return { roots, materials, textures };
}

function disposePartialGltf(parser: GLTFParser): void {
  const tracked = associatedResources(parser);
  disposeTrackedResources(tracked.roots, tracked.materials, tracked.textures);
}

export function disposeModelClone(root: Object3D): void {
  const skeletons = new Set<{ dispose(): void }>();
  root.traverse((object) => {
    const item = object as Object3D & { skeleton?: { dispose(): void }; isInstancedMesh?: boolean; isLight?: boolean; dispose?: () => void };
    if (item.skeleton) skeletons.add(item.skeleton);
    if (item.isInstancedMesh || item.isLight) item.dispose?.();
  });
  for (const skeleton of skeletons) skeleton.dispose();
}

export function cloneModel(gltf: GLTF, variant: string | null = null): Object3D {
  const clone = cloneSkeleton(gltf.scene);
  try {
    if (variant === null) return clone;
    const prepared = parsedVariants.get(gltf);
    const index = prepared?.names.indexOf(variant) ?? -1;
    if (!prepared || index < 0) throw new Error(`模型不包含材质变体：${variant}`);
    const originals: Object3D[] = [];
    const copies: Object3D[] = [];
    gltf.scene.traverse((object) => originals.push(object));
    clone.traverse((object) => copies.push(object));
    if (originals.length !== copies.length) throw new Error('无法安全对应模型变体的实例部件');
    for (let position = 0; position < originals.length; position++) {
      const material = prepared.primitives.get(originals[position])?.get(index);
      if (!material) continue;
      const target = copies[position];
      if (!(target instanceof Mesh) && !(target instanceof Line) && !(target instanceof Points)) {
        throw new Error('无法安全应用模型部件的材质变体');
      }
      target.material = material;
    }
    return clone;
  } catch (error) {
    disposeModelClone(clone);
    throw error;
  }
}

function extension(path: string): string {
  return path.slice(path.lastIndexOf('.') + 1).toLowerCase();
}

function checkedFiles(asset: ProjectAsset): Set<string> {
  const prefix = `assets/packages/${asset.assetId}/`;
  const files = new Set<string>();
  for (const file of asset.files) {
    const path = file.path;
    if (!path.startsWith(prefix) || path.includes('\\') || path.includes('\0') ||
        path.split('/').some((part) => !part || part === '.' || part === '..') || files.has(path)) {
      throw new Error(`资源 ${asset.name} 的文件清单无效`);
    }
    files.add(path);
  }
  if (!files.has(asset.entry)) throw new Error(`资源 ${asset.name} 的入口不在文件清单中`);
  return files;
}

function cacheKey(asset: ProjectAsset, kind: string): string {
  return JSON.stringify([kind, asset.assetId, asset.entry, asset.files.map((f) => [f.path, f.sha256]), asset.metadata]);
}

const virtualOrigin = 'https://twin-studio-asset.invalid/';
const basisPrefix = `${virtualOrigin}__three_basis__/`;
const supportedRequiredExtensions = new Set([
  'KHR_draco_mesh_compression', 'KHR_lights_punctual', 'KHR_materials_clearcoat',
  'KHR_materials_dispersion', 'KHR_materials_ior', 'KHR_materials_sheen',
  'KHR_materials_specular', 'KHR_materials_transmission', 'KHR_materials_iridescence',
  'KHR_materials_anisotropy', 'KHR_materials_unlit', 'KHR_materials_variants', 'KHR_materials_volume',
  'KHR_texture_basisu', 'KHR_texture_transform', 'KHR_mesh_quantization',
  'KHR_materials_emissive_strength', 'EXT_materials_bump', 'EXT_texture_webp',
  'EXT_texture_avif', 'EXT_meshopt_compression', 'KHR_meshopt_compression', 'EXT_mesh_gpu_instancing'
]);

function virtualFile(path: string): string {
  return virtualOrigin + path.split('/').map(encodeURIComponent).join('/');
}

function facePaths(asset: ProjectAsset, files: Set<string>): string[] {
  const faces = asset.metadata.faces;
  if (!faces || Array.isArray(faces) || typeof faces !== 'object') {
    throw new Error(`立方天空 ${asset.name} 缺少六面路径`);
  }
  const paths = ['px', 'nx', 'py', 'ny', 'pz', 'nz'].map((face) => faces[face]);
  if (!paths.every((path): path is string => typeof path === 'string' && files.has(path)) || new Set(paths).size !== 6) {
    throw new Error(`立方天空 ${asset.name} 的六面文件不完整或不属于该资源`);
  }
  return paths;
}

function dimensions(image: unknown): [number, number] {
  const candidate = image instanceof DataTexture ? image.image : image;
  if (!candidate || typeof candidate !== 'object' || !('width' in candidate) || !('height' in candidate)) {
    throw new Error('立方天空图片尺寸无效');
  }
  const { width, height } = candidate as { width: number; height: number };
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('立方天空图片尺寸无效');
  }
  return [width, height];
}

function validateExrHeader(data: unknown): void {
  const header = (data as { header?: Record<string, unknown> } | undefined)?.header;
  if (!header) return;
  if (header.acesImageContainerFlag) throw new Error('EXR 使用 ACES 色域，需先转换为线性 sRGB');
  const chromaticities = header.chromaticities as Record<string, number> | undefined;
  if (chromaticities) {
    const srgb: Record<string, number> = {
      redX: 0.64, redY: 0.33, greenX: 0.3, greenY: 0.6,
      blueX: 0.15, blueY: 0.06, whiteX: 0.3127, whiteY: 0.329
    };
    if (Object.entries(srgb).some(([name, value]) =>
      typeof chromaticities[name] !== 'number' || Math.abs(chromaticities[name] - value) > 0.001)) {
      throw new Error('EXR 使用非 sRGB 原色，需先转换为线性 sRGB');
    }
  }
}

export class AssetResources {
  private readonly models = new ResourceCache<GLTF>(disposeGltf);
  private readonly dxfs = new ResourceCache<DxfData>(() => {});
  private readonly dxfAbort = new AbortController();
  private readonly textures = new ResourceCache<Texture>((texture) => {
    if ('isCubeTexture' in texture && texture.isCubeTexture) {
      const images: unknown[] = (texture as CubeTexture).images;
      for (const image of images) if (image instanceof DataTexture) image.dispose();
    }
    texture.dispose();
  });

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly resolve: (asset: ProjectAsset, file?: string) => string
  ) {}

  acquireDxf(asset: ProjectAsset): Promise<Lease<DxfData>> {
    const files = checkedFiles(asset);
    if (asset.kind !== 'dxf' || extension(asset.entry) !== 'dxf' || !files.has(asset.entry)) throw new Error(`资源 ${asset.name} 不是 DXF 文件`);
    const entry = asset.files.find((file) => file.path === asset.entry)!;
    if (entry.size > 16 * 1024 * 1024) throw new Error(`DXF ${asset.name} 超过 16 MiB 解析上限`);
    return this.dxfs.acquire(cacheKey(asset, 'dxf'), async () => {
      const response = await fetch(this.resolve(asset), { signal: this.dxfAbort.signal, redirect: 'error' });
      if (!response.ok || !response.body) throw new Error(`无法读取 DXF ${asset.name}（HTTP ${response.status}）`);
      const declared = response.headers.get('content-length');
      if (declared !== null && Number(declared) !== entry.size) throw new Error(`DXF ${asset.name} 的大小与资源清单不一致`);
      const bytes = new Uint8Array(entry.size);
      const reader = response.body.getReader();
      let offset = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          if (offset + part.value.byteLength > bytes.byteLength) throw new Error(`DXF ${asset.name} 的大小与资源清单不一致`);
          bytes.set(part.value, offset);
          offset += part.value.byteLength;
        }
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
      } finally { reader.releaseLock(); }
      if (offset !== bytes.byteLength) throw new Error(`DXF ${asset.name} 的内容不完整`);
      return parseDxfBytes(bytes.buffer, this.dxfAbort.signal);
    });
  }

  acquireModel(asset: ProjectAsset): Promise<Lease<GLTF>> {
    const files = checkedFiles(asset);
    if (!['model', 'environment'].includes(asset.kind) || !['glb', 'gltf'].includes(extension(asset.entry))) {
      throw new Error(`资源 ${asset.name} 不是受支持的 GLB/glTF 模型`);
    }
    return this.models.acquire(cacheKey(asset, 'model'), () => this.loadModel(asset, files));
  }

  private async loadModel(asset: ProjectAsset, files: Set<string>): Promise<GLTF> {
    const manager = new LoadingManager();
    const embeddedUrls = new Set<string>();
    const entry = virtualFile(asset.entry);
    const decodePath = (url: string): string => {
      const parsed = new URL(url, entry);
      if (parsed.origin !== new URL(virtualOrigin).origin || parsed.search || parsed.hash) {
        throw new Error(`模型 ${asset.name} 引用了外部地址`);
      }
      let path: string;
      try {
        path = parsed.pathname.slice(1).split('/').map(decodeURIComponent).join('/');
      } catch {
        throw new Error(`模型 ${asset.name} 的资源路径编码无效`);
      }
      if (!files.has(path)) throw new Error(`模型 ${asset.name} 引用了清单之外的文件：${path}`);
      return path;
    };
    manager.setURLModifier((url) => {
      if (url === `${basisPrefix}basis_transcoder.js`) return basisJsUrl;
      if (url === `${basisPrefix}basis_transcoder.wasm`) return basisWasmUrl;
      // blob 仅来自 GLTFLoader 为内嵌 bufferView 建立的临时 URL；原始 URI 在插件中先行校验。
      if (/^blob:/i.test(url)) {
        embeddedUrls.add(url);
        return url;
      }
      if (/^data:/i.test(url)) return url;
      return this.resolve(asset, decodePath(url));
    });
    const draco = new DRACOLoader().setDecoderPath({ js: dracoJsUrl, wasm: dracoWasmUrl });
    const ktx = new KTX2Loader(manager).setTranscoderPath(basisPrefix);
    try {
      ktx.detectSupport(this.renderer);
    } catch (error) {
      draco.dispose();
      throw error;
    }
    const loader = new GLTFLoader(manager).setDRACOLoader(draco).setKTX2Loader(ktx).setMeshoptDecoder(MeshoptDecoder);
    let activeParser: GLTFParser | undefined;
    let rootDisposed = false;
    loader.register((parser) => {
      activeParser = parser;
      const json = parser.json as {
        images?: Array<{ uri?: unknown }>;
        buffers?: Array<{ uri?: unknown }>;
        extensionsRequired?: string[];
      };
      for (const name of json.extensionsRequired ?? []) {
        if (!supportedRequiredExtensions.has(name)) throw new Error(`模型 ${asset.name} 需要不受支持的 glTF 扩展：${name}`);
      }
      for (const resource of [...(json.images ?? []), ...(json.buffers ?? [])]) {
        const uri = resource.uri;
        if (uri === undefined) continue;
        if (typeof uri !== 'string' || !uri || uri.includes('\\') || uri.includes('\0')) {
          throw new Error(`模型 ${asset.name} 的资源 URI 无效`);
        }
        if (/^data:/i.test(uri)) continue;
        if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(uri)) throw new Error(`模型 ${asset.name} 不允许引用外部资源`);
        decodePath(new URL(uri, entry).href);
      }
      let variants: GltfMaterialVariants;
      return {
        name: 'KHR_materials_variants',
        beforeRoot: async () => {
          variants = gltfMaterialVariants(parser.json);
          if (asset.kind === 'model' && asset.metadata.modelParameterPack !== undefined &&
              JSON.stringify(gltfModelParameterPack(parser.json)) !== JSON.stringify(modelParameterPack(asset))) {
            throw new Error(`模型 ${asset.name} 的参数声明与资源清单不一致`);
          }
          await tagModelPrimitives(parser);
        },
        loadNode: async (index) => {
          const node = await parser.loadNode(index);
          node.userData[GLTF_NODE_KEY] = index;
          return node;
        },
        // three 运行时传入 glTF 结果，当前 @types 的插件声明遗漏了该参数。
        afterRoot: (async (gltf: GLTF) => {
          // GLTFLoader 会把贴图解码失败转为 null；必须把它恢复为真实加载错误。
          try {
            const textures = await parser.getDependencies('texture');
            parsedTextures.set(gltf, new Set(textures.filter((texture): texture is Texture => !!texture)));
            if (textures.some((texture: unknown) => !texture)) {
              throw new Error(`模型 ${asset.name} 的贴图加载或解码失败`);
            }
            await prepareModelVariants(gltf, variants);
          } catch (error) {
            disposeGltf(gltf);
            rootDisposed = true;
            throw error;
          }
        }) as unknown as () => Promise<void>
      };
    });
    try {
      return await loader.loadAsync(entry);
    } catch (error) {
      // 提前失败时回收解析器已经登记的资源；未登记的并行中间对象无法由公开接口穷举。
      if (activeParser && !rootDisposed) disposePartialGltf(activeParser);
      throw error;
    } finally {
      // loader 请求可能不可中止，因此等待当前加载结束后才释放其解码 worker。
      for (const url of embeddedUrls) URL.revokeObjectURL(url);
      draco.dispose();
      // r186 的 dispose 会递减全局活动计数；未 init 的实例没有 worker，也不能递减该计数。
      if (ktx.transcoderPending) ktx.dispose();
    }
  }

  acquireModelImage(asset: ProjectAsset): Promise<Lease<Texture>> {
    checkedFiles(asset);
    if (asset.kind !== 'image' || !['jpg', 'jpeg', 'png', 'webp'].includes(extension(asset.entry))) {
      throw new Error(`资源 ${asset.name} 不是受支持的项目图片`);
    }
    return this.textures.acquire(cacheKey(asset, 'model-image'), async () => {
      const texture = await new Promise<Texture>((resolve, reject) => {
        let pending: Texture | undefined;
        pending = new TextureLoader().load(this.resolve(asset, asset.entry), resolve, undefined, (error) => {
          pending?.dispose();
          reject(error instanceof Error ? error : new Error(`模型图片 ${asset.name} 加载失败`));
        });
      });
      texture.colorSpace = SRGBColorSpace;
      texture.flipY = false;
      return texture;
    });
  }

  acquireTexture(asset: ProjectAsset, layout: 'equirectangular' | 'cubemap'): Promise<Lease<Texture>> {
    const files = checkedFiles(asset);
    if (!['environment', 'skybox', 'image'].includes(asset.kind)) {
      throw new Error(`资源 ${asset.name} 不是天空贴图`);
    }
    if (layout === 'equirectangular' && (asset.metadata.projection === 'cubemap' || asset.metadata.faces)) {
      throw new Error(`立方天空 ${asset.name} 不能用作等距柱状全景图`);
    }
    return this.textures.acquire(cacheKey(asset, layout), () => this.loadTexture(asset, files, layout));
  }

  private async loadTexture(asset: ProjectAsset, files: Set<string>, layout: 'equirectangular' | 'cubemap'): Promise<Texture> {
    if (layout === 'cubemap') {
      const paths = facePaths(asset, files);
      const formats = paths.map(extension);
      const hdr = formats.every((format) => format === 'hdr');
      const ldr = formats.every((format) => ['jpg', 'jpeg', 'png', 'webp'].includes(format));
      if (!hdr && !ldr) throw new Error(`立方天空 ${asset.name} 的六面格式不兼容，仅支持普通图片或六张 HDR`);
      let urls = paths.map((path) => this.resolve(asset, path));
      const temporaryUrls: string[] = [];
      try {
        if (hdr) {
          // HDRCubeTextureLoader 在单面解析抛错时可能不调用 onError；先用官方 HDRLoader
          // 校验固定字节，再交给官方立方加载器，确保坏文件不会让 Promise 永远挂起。
          const buffers = await Promise.all(urls.map((url) => new FileLoader<ArrayBuffer>()
            .setResponseType('arraybuffer').loadAsync(url)));
          const validator = new HDRLoader();
          const sizes = buffers.map((buffer) => {
            const data = validator.parse(buffer);
            if (!data.width || !data.height) throw new Error(`立方天空 ${asset.name} 的 HDR 尺寸无效`);
            return [data.width, data.height];
          });
          if (sizes.some(([width, height]) => width !== height || width !== sizes[0][0] || height !== sizes[0][1])) {
            throw new Error(`立方天空 ${asset.name} 的六面必须为相同尺寸的正方形`);
          }
          for (const buffer of buffers) temporaryUrls.push(URL.createObjectURL(new Blob([buffer])));
          urls = temporaryUrls;
        }
        const manager = new LoadingManager();
        const loader = hdr ? new HDRCubeTextureLoader(manager) : new CubeTextureLoader(manager);
        const texture = await new Promise<Texture>((resolve, reject) => {
          let pending: Texture | undefined;
          const fail = (error: unknown) => {
            pending?.dispose();
            reject(error instanceof Error ? error : new Error(`立方天空 ${asset.name} 加载失败`));
          };
          manager.onError = () => fail(new Error(`立方天空 ${asset.name} 加载或解码失败`));
          pending = loader.load(urls, resolve, undefined, fail);
        });
        try {
          const images = (texture as Texture & { images: unknown[] }).images;
          const [width, height] = dimensions(images[0]);
          if (width !== height || images.length !== 6 || images.some((image) => {
            const [w, h] = dimensions(image);
            return w !== width || h !== height;
          })) throw new Error(`立方天空 ${asset.name} 的六面必须为相同尺寸的正方形`);
          return texture;
        } catch (error) {
          for (const image of (texture as Texture & { images: unknown[] }).images) if (image instanceof DataTexture) image.dispose();
          texture.dispose();
          throw error;
        }
      } finally {
        for (const url of temporaryUrls) URL.revokeObjectURL(url);
      }
    }
    const format = extension(asset.entry);
    const url = this.resolve(asset, asset.entry);
    let texture: Texture;
    if (format === 'hdr') {
      texture = await new HDRLoader().loadAsync(url);
    } else if (format === 'exr') {
      const declaredSpace = asset.metadata.colorSpace;
      const declaredTransfer = asset.metadata.transferFunction;
      if ((declaredSpace !== undefined && (typeof declaredSpace !== 'string' ||
          !['linear-srgb', 'srgb-linear', 'linear srgb'].includes(declaredSpace.toLowerCase()))) ||
          (declaredTransfer !== undefined && (typeof declaredTransfer !== 'string' || declaredTransfer.toLowerCase() !== 'linear'))) {
        throw new Error(`EXR ${asset.name} 未声明为线性 sRGB，请先转换色彩空间`);
      }
      const loader = new EXRLoader();
      texture = await new Promise<Texture>((resolve, reject) => {
        loader.load(url, (loaded, data) => {
          try {
            validateExrHeader(data);
            resolve(loaded);
          } catch (error) {
            loaded.dispose();
            reject(error);
          }
        }, undefined, reject);
      });
    } else if (['jpg', 'jpeg', 'png', 'webp'].includes(format)) {
      texture = await new TextureLoader().loadAsync(url);
      texture.colorSpace = SRGBColorSpace;
    } else {
      throw new Error(`天空资源 ${asset.name} 的格式不受支持：${format}`);
    }
    texture.mapping = EquirectangularReflectionMapping;
    return texture;
  }

  close(): void {
    this.dxfAbort.abort();
    this.dxfs.close();
    this.models.close();
    this.textures.close();
  }
}
