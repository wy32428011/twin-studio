import {
  AmbientLight, AnimationMixer, BoxGeometry, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DirectionalLight, DirectionalLightHelper,
  DoubleSide, EdgesGeometry, Euler, Group, HemisphereLight, HemisphereLightHelper, Line, LineBasicMaterial, LineSegments, MathUtils, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  Object3D, PlaneGeometry, PointLight, PointLightHelper, Quaternion, RectAreaLight, SphereGeometry, SpotLight, SRGBColorSpace,
  SpotLightHelper, Vector3, type Material, type Texture
} from 'three';
import { RectAreaLightHelper } from 'three/addons/helpers/RectAreaLightHelper.js';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import type { DxfInfo, LightingPartInfo, ModelAnimationInfo } from '../shared/engine';
import { ModelGeneratorParametersSchema, PatrolRouteParametersSchema } from '../shared/schema';
import { pathSegments } from '../shared/mqtt-fields';
import type { ProjectAsset, SceneEntity, TransformData } from '../shared/types';
import { AssetResources, cloneModel, disposeModelClone, modelVariantNames, type Lease } from './AssetResources';
import { GLTF_NODE_KEY, GLTF_PRIMITIVE_KEY, modelAssetVersion, resolveModelParameters, type ResolvedModelParameters } from './capabilities';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';

export interface RuntimeObject {
  root: Group;
  helper?: Object3D;
  animations?: ModelAnimationInfo[];
  materialVariants?: string[];
  dxfInfo?: DxfInfo;
  lightingParts?: LightingPartInfo[];
  lightingMeshes?: Array<{ mesh: Mesh; info: LightingPartInfo }>;
  parameterWarnings?: string[];
  setHelperVisible(visible: boolean): void;
  update(deltaSeconds: number, playAnimations: boolean, paused?: boolean): void;
  scrubTime?(seconds: number | null): void;
  isOwnedMaterial?(material: Material): boolean;
  registerOwnedMaterial?(material: Material): void;
  applyTransientModelParameters?(
    parameters: ResolvedModelParameters,
    imageMap: Map<string, Texture>,
    imageLeases: Array<Lease<Texture>>
  ): Set<Material>;
  resetToBaselineParameters?(): Set<Material>;
  setShadows(enabled: boolean, partEnabled?: (part: LightingPartInfo) => boolean): void;
  dispose(): void;
}

export function setTransform(object: Object3D, transform: TransformData): void {
  object.position.fromArray(transform.position);
  object.quaternion.fromArray(transform.rotationQuaternion).normalize();
  object.scale.fromArray(transform.scale);
  object.updateMatrixWorld(true);
}

export function getTransform(object: Object3D): TransformData {
  return {
    position: [object.position.x, object.position.y, object.position.z],
    rotationQuaternion: [object.quaternion.x, object.quaternion.y, object.quaternion.z, object.quaternion.w],
    scale: [object.scale.x, object.scale.y, object.scale.z]
  };
}

function numberParam(entity: SceneEntity, name: string, fallback: number, min = 0): number {
  const value = entity.parameters[name];
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
    throw new Error(`对象 ${entity.name} 的 ${name} 参数无效`);
  }
  return value;
}

function colorParam(entity: SceneEntity, name: string, fallback: string): Color {
  const value = entity.parameters[name] ?? fallback;
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) {
    throw new Error(`对象 ${entity.name} 的 ${name} 颜色无效`);
  }
  return new Color(value);
}

function assetById(assets: ProjectAsset[], id: string): ProjectAsset {
  const asset = assets.find((item) => item.assetId === id);
  if (!asset) throw new Error(`场景引用的资源不存在：${id}`);
  return asset;
}

export async function createModelObject(
  resources: AssetResources,
  asset: ProjectAsset,
  transform: TransformData,
  opacity = 1,
  selectedAnimation?: unknown,
  materialVariant: string | null = null,
  modelValues?: unknown,
  assets: ProjectAsset[] = []
): Promise<RuntimeObject> {
  const lease: Lease<GLTF> = await resources.acquireModel(asset);
  let clone: Object3D | undefined;
  const ownedMaterials = new Set<Material>();
  const ownedTextures = new Set<Texture>();
  const baselineImageLeases: Array<Lease<Texture>> = [];
  let transientTextures = new Set<Texture>();
  let transientImageLeases: Array<Lease<Texture>> = [];
  try {
    clone = cloneModel(lease.value, materialVariant);
    const root = new Group();
    const units = new Group();
    const scale = { m: 1, cm: 0.01, mm: 0.001 }[asset.sourceUnit];
    if (scale === undefined) throw new Error(`模型 ${asset.name} 的源单位无效`);
    units.scale.setScalar(scale);
    units.add(clone);
    root.add(units);
    setTransform(root, transform);

    // 实例透明度不得修改同一资源的其他模型实例所共享的原始材质。
    if (opacity < 1) {
      const clones = new Map<Material, Material>();
      clone.traverse((object) => {
        const mesh = object as Object3D & { material?: Material | Material[] };
        if (!mesh.material) return;
        const makeMaterial = (original: Material): Material => {
          let material = clones.get(original);
          if (!material) {
            material = original.clone();
            material.opacity = original.opacity * opacity;
            material.transparent = true;
            material.depthWrite = false;
            material.needsUpdate = true;
            clones.set(original, material);
            ownedMaterials.add(material);
          }
          return material;
        };
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(makeMaterial) : makeMaterial(mesh.material);
      });
    }
    const instance = clone;
    const assetVersion = modelAssetVersion(asset);
    const parts: Array<{ mesh: Mesh; info: LightingPartInfo }> = [];
    const paths = new Set<string>();
    const pending: Array<{ object: Object3D; node: number | null }> = [{ object: instance, node: null }];
    while (pending.length) {
      const current = pending.pop()!;
      const marker: unknown = current.object.userData[GLTF_NODE_KEY];
      const node = Number.isInteger(marker) && (marker as number) >= 0 ? marker as number : current.node;
      if (current.object instanceof Mesh) {
        const primitive: unknown = current.object.userData[GLTF_PRIMITIVE_KEY];
        if (node === null || typeof primitive !== 'string' || !/^\d+\/\d+$/.test(primitive)) {
          throw new Error(`模型 ${asset.name} 的部件无法关联 glTF 数据`);
        }
        const path = `${node}/${primitive}`;
        if (paths.has(path)) throw new Error(`模型 ${asset.name} 包含重复的部件引用`);
        paths.add(path);
        parts.push({ mesh: current.object, info: { path, name: current.object.name || `部件 ${path}`, assetVersion } });
      }
      for (let index = current.object.children.length - 1; index >= 0; index--) {
        pending.push({ object: current.object.children[index], node });
      }
    }
    const parameters = asset.kind === 'model' ? resolveModelParameters(asset, modelValues, assets) : null;
    const nodes = new Map<number, Object3D>();
    if (parameters?.pack) instance.traverse((object) => {
      const node: unknown = object.userData[GLTF_NODE_KEY];
      if (typeof node !== 'number') return;
      if (nodes.has(node)) throw new Error(`模型 ${asset.name} 包含重复的参数节点`);
      nodes.set(node, object);
    });
    const parameterDefs = parameters?.pack?.parameters ?? [];
    const initialNodeTransforms = new Map<number, { position: Vector3; quaternion: Quaternion; scale: Vector3 }>();
    for (const [nodeIndex, node] of nodes) {
      initialNodeTransforms.set(nodeIndex, {
        position: node.position.clone(),
        quaternion: node.quaternion.clone(),
        scale: node.scale.clone()
      });
    }
    const ownedFor = (mesh: Mesh): Material[] => {
      const originals = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const materials = originals.map((original) => {
        if (ownedMaterials.has(original)) return original;
        const copy = original.clone();
        ownedMaterials.add(copy);
        return copy;
      });
      mesh.material = Array.isArray(mesh.material) ? materials : materials[0];
      return materials;
    };
    const initialPartMaterials = new Map<string, Array<{ material: Material & { color: Color; map: Texture | null }; color: Color; map: Texture | null }>>();
    for (const definition of parameterDefs) {
      if (definition.kind === 'number') continue;
      const partPath = definition.target.partPath;
      if (initialPartMaterials.has(partPath)) continue;
      const part = parts.find((item) => item.info.path === partPath);
      if (!part) throw new Error(`模型参数 ${definition.label} 的部件不可用`);
      const snapshots: Array<{ material: Material & { color: Color; map: Texture | null }; color: Color; map: Texture | null }> = [];
      for (const material of ownedFor(part.mesh)) {
        const target = material as Material & { color?: Color; map?: Texture | null };
        if (!(target.color instanceof Color) || !('map' in target)) {
          throw new Error(`模型参数 ${definition.label} 的材质不支持颜色或贴图`);
        }
        snapshots.push({
          material: target as Material & { color: Color; map: Texture | null },
          color: target.color.clone(),
          map: target.map ?? null
        });
      }
      initialPartMaterials.set(partPath, snapshots);
    }

    const pendingImages = new Map<string, ProjectAsset>();
    for (const definition of parameterDefs) {
      if (definition.kind !== 'image') continue;
      const value = parameters!.values.get(definition.key);
      if (value === null) continue;
      const assetId = value as string;
      if (pendingImages.has(assetId)) continue;
      const image = assets.find((candidate) => candidate.assetId === assetId && candidate.kind === 'image');
      if (!image) throw new Error(`模型参数 ${definition.label} 的图片不可用`);
      pendingImages.set(assetId, image);
    }
    const baselineImageMap = new Map<string, Texture>();
    if (pendingImages.size > 0) {
      const acquired = await Promise.all([...pendingImages.entries()].map(async ([assetId, image]) => {
        const imageLease = await resources.acquireModelImage(image);
        baselineImageLeases.push(imageLease);
        return [assetId, imageLease.value] as const;
      }));
      for (const [assetId, texture] of acquired) baselineImageMap.set(assetId, texture);
    }

    const clearTransientTexturePool = (): void => {
      for (const tex of transientTextures) tex.dispose();
      transientTextures = new Set<Texture>();
      for (const imgLease of transientImageLeases) imgLease.release();
      transientImageLeases = [];
    };

    const tempEuler = new Euler(0, 0, 0, 'XYZ');
    const tempDeltaQuat = new Quaternion();

    const applyParameterSet = (
      resolved: ResolvedModelParameters,
      imageMap: Map<string, Texture>,
      texturePool: Set<Texture>
    ): Set<Material> => {
      const touchedMaterials = new Set<Material>();
      const touchedNodes = new Set<Object3D>();
      const rotationAngles = new Map<number, { x: number; y: number; z: number }>();

      for (const [nodeIndex, init] of initialNodeTransforms) {
        const node = nodes.get(nodeIndex);
        if (!node) continue;
        node.position.copy(init.position);
        node.quaternion.copy(init.quaternion);
        node.scale.copy(init.scale);
        touchedNodes.add(node);
      }

      for (const snapshots of initialPartMaterials.values()) {
        for (const snap of snapshots) {
          const colorChanged = !snap.material.color.equals(snap.color);
          const mapChanged = snap.material.map !== snap.map;
          if (colorChanged) snap.material.color.copy(snap.color);
          if (mapChanged) {
            snap.material.map = snap.map;
            snap.material.needsUpdate = true;
          }
          if (colorChanged || mapChanged) touchedMaterials.add(snap.material);
        }
      }

      for (const definition of parameterDefs) {
        const value = resolved.values.get(definition.key);
        if (definition.kind === 'number') {
          const node = nodes.get(definition.target.nodeIndex);
          if (!node) throw new Error(`模型参数 ${definition.label} 的节点不可用`);
          if (definition.target.kind === 'node-rotation') {
            const angles = rotationAngles.get(definition.target.nodeIndex) ?? { x: 0, y: 0, z: 0 };
            angles[definition.target.axis] = value as number;
            rotationAngles.set(definition.target.nodeIndex, angles);
          } else {
            const vector = definition.target.kind === 'node-scale' ? node.scale : node.position;
            vector[definition.target.axis] = value as number;
          }
          touchedNodes.add(node);
        } else {
          const part = parts.find((item) => item.info.path === definition.target.partPath);
          const snapshots = initialPartMaterials.get(definition.target.partPath);
          if (!part || !snapshots) throw new Error(`模型参数 ${definition.label} 的部件不可用`);
          if (definition.kind === 'image' && value === null) continue;
          const texture = definition.kind === 'image' ? imageMap.get(value as string) : undefined;
          if (definition.kind === 'image' && !texture) throw new Error(`模型参数 ${definition.label} 的图片不可用`);
          for (const snap of snapshots) {
            const target = snap.material;
            if (definition.kind === 'color') {
              target.color.set(value as string);
            } else {
              const map = snap.map?.clone() ?? texture!.clone();
              map.source = texture!.source;
              map.colorSpace = SRGBColorSpace;
              map.flipY = false;
              texturePool.add(map);
              const uv = map.channel === 0 ? 'uv' : `uv${map.channel}`;
              if (!part.mesh.geometry.getAttribute(uv)) throw new Error(`模型参数 ${definition.label} 的部件缺少 ${uv} 纹理坐标`);
              map.needsUpdate = true;
              target.map = map;
            }
            target.needsUpdate = true;
            touchedMaterials.add(target);
          }
        }
      }

      for (const [nodeIndex, angles] of rotationAngles) {
        const node = nodes.get(nodeIndex);
        const init = initialNodeTransforms.get(nodeIndex);
        if (!node || !init) continue;
        tempEuler.set(
          MathUtils.degToRad(angles.x),
          MathUtils.degToRad(angles.y),
          MathUtils.degToRad(angles.z),
          'XYZ'
        );
        tempDeltaQuat.setFromEuler(tempEuler);
        node.quaternion.copy(init.quaternion).premultiply(tempDeltaQuat).normalize();
        touchedNodes.add(node);
      }

      for (const node of touchedNodes) node.updateMatrix();
      if (touchedNodes.size > 0) instance.updateMatrixWorld(true);
      return touchedMaterials;
    };

    if (parameters?.pack) {
      applyParameterSet(parameters, baselineImageMap, ownedTextures);
    }
    const clips = lease.value.animations;
    const animationIndex = selectedAnimation === undefined ? (clips.length ? 0 : -1) : selectedAnimation;
    if (typeof animationIndex !== 'number' || !Number.isInteger(animationIndex) || animationIndex < -1 || animationIndex >= clips.length) {
      throw new Error(`模型 ${asset.name} 的动画选择无效`);
    }
    const animations = clips.map((clip, index) => ({ index, name: clip.name || `动画 ${index + 1}`, duration: clip.duration }));
    if (animations.some((clip) => !Number.isFinite(clip.duration) || clip.duration < 0)) throw new Error(`模型 ${asset.name} 的动画时长无效`);
    const mixer = animationIndex >= 0 ? new AnimationMixer(instance) : null;
    const action = mixer && animationIndex >= 0 ? mixer.clipAction(clips[animationIndex]) : null;
    const materialVariants = modelVariantNames(lease.value);
    let animMode: 'idle' | 'play' | 'scrub' = 'idle';
    let disposed = false;
    return {
      root,
      animations,
      materialVariants,
      lightingParts: parts.map((part) => part.info),
      lightingMeshes: parts,
      parameterWarnings: parameters?.incompatible ?? [],
      setHelperVisible: () => {},
      update: (deltaSeconds, playAnimations, paused = false) => {
        if (!mixer || !action) return;
        if (playAnimations) {
          if (paused) {
            if (animMode === 'play') action.paused = true;
            return;
          }
          if (animMode !== 'play') {
            if (animMode === 'idle') action.reset();
            action.enabled = true;
            action.paused = false;
            action.play();
            animMode = 'play';
          } else if (action.paused) {
            action.paused = false;
          }
          mixer.update(deltaSeconds);
        } else if (animMode === 'play') {
          action.stop();
          mixer.update(0);
          animMode = 'idle';
        }
      },
      scrubTime: (seconds) => {
        if (!mixer || !action) return;
        if (seconds === null) {
          action.stop();
          mixer.update(0);
          animMode = 'idle';
          return;
        }
        const duration = action.getClip().duration;
        const targetTime = Number.isFinite(seconds) && seconds >= 0
          ? (duration > 0 ? seconds % duration : 0)
          : 0;
        action.enabled = true;
        action.paused = false;
        action.play();
        mixer.setTime(targetTime);
        animMode = 'scrub';
      },
      isOwnedMaterial: (material) => ownedMaterials.has(material),
      registerOwnedMaterial: (material) => {
        ownedMaterials.add(material);
      },
      applyTransientModelParameters: parameters?.pack
        ? (nextParameters, nextImageMap, nextImageLeases) => {
            const nextPool = new Set<Texture>();
            try {
              const touched = applyParameterSet(nextParameters, nextImageMap, nextPool);
              clearTransientTexturePool();
              transientTextures = nextPool;
              transientImageLeases = nextImageLeases;
              return touched;
            } catch (error) {
              for (const tex of nextPool) tex.dispose();
              for (const leaseItem of nextImageLeases) leaseItem.release();
              throw error;
            }
          }
        : undefined,
      resetToBaselineParameters: parameters?.pack
        ? () => {
            const touched = applyParameterSet(parameters, baselineImageMap, ownedTextures);
            clearTransientTexturePool();
            return touched;
          }
        : undefined,
      setShadows: (enabled, partEnabled) => {
        for (const part of parts) {
          const active = partEnabled ? partEnabled(part.info) : enabled;
          part.mesh.castShadow = active;
          part.mesh.receiveShadow = active;
        }
        instance.traverse((object) => {
          if ('isLight' in object && object.isLight && 'shadow' in object) object.castShadow = enabled;
        });
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        mixer?.stopAllAction();
        mixer?.uncacheRoot(instance);
        disposeModelClone(instance);
        clearTransientTexturePool();
        for (const material of ownedMaterials) material.dispose();
        for (const texture of ownedTextures) texture.dispose();
        for (const image of baselineImageLeases) image.release();
        lease.release();
        root.clear();
      }
    };
  } catch (error) {
    if (clone) disposeModelClone(clone);
    for (const tex of transientTextures) tex.dispose();
    for (const imgLease of transientImageLeases) imgLease.release();
    for (const material of ownedMaterials) material.dispose();
    for (const texture of ownedTextures) texture.dispose();
    for (const image of baselineImageLeases) image.release();
    lease.release();
    throw error;
  }
}

function createPoiObject(entity: SceneEntity): RuntimeObject {
  const text = entity.parameters.label ?? entity.name;
  if (typeof text !== 'string' || !text.trim() || text.length > 200) throw new Error(`标记 ${entity.name} 的文本无效`);
  const color = colorParam(entity, 'color', '#5eaff0');
  const root = new Group();
  root.name = entity.name;
  setTransform(root, entity.transform);
  const geometry = new SphereGeometry(0.12, 16, 8);
  const material = new MeshBasicMaterial({ color });
  root.add(new Mesh(geometry, material));
  const element = document.createElement('div');
  element.className = 'twin-poi-label';
  element.textContent = text;
  element.setAttribute('aria-label', `场景标记：${text}`);
  element.style.setProperty('--poi-accent', `#${color.getHexString()}`);
  const label = new CSS2DObject(element);
  label.position.y = 0.28;
  root.add(label);
  let disposed = false;
  return {
    root, setHelperVisible: () => {}, update: () => {}, setShadows: () => {},
    dispose: () => {
      if (disposed) return;
      disposed = true;
      label.removeFromParent();
      element.remove();
      geometry.dispose();
      material.dispose();
      root.clear();
    }
  };
}

async function createModelGeneratorObject(entity: SceneEntity, asset: ProjectAsset, resources: AssetResources): Promise<RuntimeObject> {
  if (asset.kind !== 'model') throw new Error(`模型生成器 ${entity.name} 需要模型资源`);
  const parameters = ModelGeneratorParametersSchema.parse(entity.parameters);
  for (const path of [parameters.idPath, parameters.positionPath, parameters.rotationPath, parameters.scalePath]) if (path) pathSegments(path);
  const lease = await resources.acquireModel(asset);
  let marker: RuntimeObject | undefined;
  try {
    marker = createPoiObject(entity);
    const prepared = marker;
    prepared.root.position.set(0, 0, 0);
    prepared.root.quaternion.identity();
    prepared.root.scale.set(1, 1, 1);
    const root = new Group();
    root.name = entity.name;
    setTransform(root, entity.transform);
    root.add(prepared.root);
    let disposed = false;
    return {
      root,
      setHelperVisible: (visible) => { prepared.root.visible = visible; },
      update: () => {},
      setShadows: () => {},
      dispose: () => {
        if (disposed) return;
        disposed = true;
        prepared.dispose();
        lease.release();
        root.clear();
      }
    };
  } catch (error) {
    marker?.dispose();
    lease.release();
    throw error;
  }
}

function createLocationMarkerObject(entity: SceneEntity): RuntimeObject {
  const text = entity.parameters.label ?? entity.name;
  if (typeof text !== 'string' || !text.trim() || text.length > 200) throw new Error(`定位线框 ${entity.name} 的文本无效`);
  const width = numberParam(entity, 'width', 1, 0.000001);
  const height = numberParam(entity, 'height', 1, 0.000001);
  const depth = numberParam(entity, 'depth', 1, 0.000001);
  const opacity = numberParam(entity, 'opacity', 0.9);
  if (opacity > 1) throw new Error(`定位线框 ${entity.name} 的透明度必须在 0 到 1 之间`);
  const color = colorParam(entity, 'color', '#5eaff0');
  const root = new Group();
  root.name = entity.name;
  setTransform(root, entity.transform);
  const box = new BoxGeometry(width, height, depth);
  const geometry = new EdgesGeometry(box);
  box.dispose();
  const material = new LineBasicMaterial({ color, opacity, transparent: opacity < 1 });
  root.add(new LineSegments(geometry, material));
  const element = document.createElement('div');
  element.className = 'twin-poi-label';
  element.textContent = text;
  element.setAttribute('aria-label', `定位线框：${text}`);
  element.style.setProperty('--poi-accent', `#${color.getHexString()}`);
  const label = new CSS2DObject(element);
  label.position.y = height / 2 + 0.2;
  root.add(label);
  let disposed = false;
  return {
    root, setHelperVisible: () => {}, update: () => {}, setShadows: () => {},
    dispose: () => {
      if (disposed) return;
      disposed = true;
      label.removeFromParent();
      element.remove();
      geometry.dispose();
      material.dispose();
      root.clear();
    }
  };
}

function createPatrolRouteObject(entity: SceneEntity): RuntimeObject {
  const route = PatrolRouteParametersSchema.parse(entity.parameters);
  const root = new Group();
  const helper = new Group();
  root.name = entity.name;
  setTransform(root, entity.transform);
  const markerGeometry = new SphereGeometry(0.12, 12, 8);
  const markerMaterial = new MeshBasicMaterial({ color: '#4b9ee7' });
  helper.add(new Mesh(markerGeometry, markerMaterial));
  const points = route.waypoints.map((point) => new Vector3(...point.position));
  for (const point of points) {
    const marker = new Mesh(markerGeometry, markerMaterial);
    marker.position.copy(point);
    helper.add(marker);
  }
  const linePoints = route.loop && points.length > 1 ? [...points, points[0]] : points;
  const lineGeometry = new BufferGeometry().setFromPoints(linePoints);
  const lineMaterial = new LineBasicMaterial({ color: '#4b9ee7' });
  if (linePoints.length > 1) helper.add(new Line(lineGeometry, lineMaterial));
  root.add(helper);
  let disposed = false;
  return {
    root,
    setHelperVisible: (visible) => { helper.visible = visible; },
    update: () => {},
    setShadows: () => {},
    dispose: () => {
      if (disposed) return;
      disposed = true;
      markerGeometry.dispose();
      markerMaterial.dispose();
      lineGeometry.dispose();
      lineMaterial.dispose();
      root.clear();
    }
  };
}

async function createDxfObject(entity: SceneEntity, asset: ProjectAsset, resources: AssetResources): Promise<RuntimeObject> {
  const lease = await resources.acquireDxf(asset);
  const geometries: BufferGeometry[] = [];
  let material: LineBasicMaterial | null = null;
  try {
    const requestedUnit = entity.parameters.unit ?? asset.sourceUnit;
    if (requestedUnit !== 'm' && requestedUnit !== 'cm' && requestedUnit !== 'mm') throw new Error(`DXF ${entity.name} 的单位无效`);
    const rawVisibility = entity.parameters.layerVisibility;
    if (rawVisibility !== undefined && (!rawVisibility || typeof rawVisibility !== 'object' || Array.isArray(rawVisibility) || Object.values(rawVisibility).some((value) => typeof value !== 'boolean'))) {
      throw new Error(`DXF ${entity.name} 的图层配置无效`);
    }
    const visibility = (rawVisibility ?? {}) as Record<string, boolean>;
    const opacity = numberParam(entity, 'opacity', 0.65);
    if (opacity > 1) throw new Error(`DXF ${entity.name} 的透明度必须在 0 到 1 之间`);
    material = new LineBasicMaterial({ color: colorParam(entity, 'color', '#8fb4cb'), opacity, transparent: opacity < 1, depthWrite: opacity >= 1 });
    const root = new Group();
    root.name = entity.name;
    setTransform(root, entity.transform);
    const units = new Group();
    units.scale.setScalar({ m: 1, cm: 0.01, mm: 0.001 }[requestedUnit]);
    root.add(units);
    const info: DxfInfo = { layers: [], warnings: [...lease.value.warnings] };
    for (const layer of lease.value.layers) {
      const visible = Object.hasOwn(visibility, layer.name) ? visibility[layer.name] : layer.defaultVisible;
      info.layers.push({ name: layer.name, visible, defaultVisible: layer.defaultVisible });
      if (!layer.positions.length) continue;
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(layer.positions, 3));
      geometries.push(geometry);
      const lines = new LineSegments(geometry, material);
      lines.name = layer.name;
      lines.visible = visible;
      units.add(lines);
    }
    let disposed = false;
    return {
      root, dxfInfo: info, setHelperVisible: () => {}, update: () => {}, setShadows: () => {},
      dispose: () => {
        if (disposed) return;
        disposed = true;
        for (const geometry of geometries) geometry.dispose();
        material?.dispose();
        lease.release();
        root.clear();
      }
    };
  } catch (error) {
    for (const geometry of geometries) geometry.dispose();
    material?.dispose();
    lease.release();
    throw error;
  }
}

export async function createEntityObject(
  entity: SceneEntity,
  assets: ProjectAsset[],
  resources: AssetResources
): Promise<RuntimeObject> {
  if (entity.kind === 'poi') return createPoiObject(entity);
  if (entity.kind === 'location-marker') return createLocationMarkerObject(entity);
  if (entity.kind === 'patrol-route') return createPatrolRouteObject(entity);
  if (entity.kind === 'model-generator') {
    if (!entity.assetId) throw new Error(`模型生成器 ${entity.name} 缺少资源 ID`);
    return createModelGeneratorObject(entity, assetById(assets, entity.assetId), resources);
  }
  if (entity.kind === 'dxf') {
    if (!entity.assetId) throw new Error(`DXF 对象 ${entity.name} 缺少资源 ID`);
    return createDxfObject(entity, assetById(assets, entity.assetId), resources);
  }
  if (entity.kind === 'model') {
    if (!entity.assetId) throw new Error(`模型对象 ${entity.name} 缺少资源 ID`);
    const rawVariant = entity.parameters.materialVariant;
    const materialVariant = typeof rawVariant === 'string' && rawVariant.trim() ? rawVariant : null;
    const result = await createModelObject(resources, assetById(assets, entity.assetId), entity.transform, 1, entity.parameters.animationIndex, materialVariant, entity.parameters.modelParameters, assets);
    result.root.name = entity.name;
    return result;
  }

  const root = new Group();
  root.name = entity.name;
  const cleanup: Array<() => void> = [];
  const ownedMaterials = new Set<Material>();
  let visualHelper: Object3D | undefined;
  let nestedHelper: Object3D | undefined;
  let update = () => {};
  let setShadows = (_enabled: boolean) => {};
  try {
    const material = () => {
      const value = new MeshStandardMaterial({
        color: colorParam(entity, 'color', '#b8c5cf'),
        roughness: numberParam(entity, 'roughness', 0.8),
        metalness: numberParam(entity, 'metalness', 0),
        side: entity.kind === 'plane' ? DoubleSide : undefined
      });
      if (value.roughness > 1 || value.metalness > 1) {
        value.dispose();
        throw new Error(`对象 ${entity.name} 的材质参数必须在 0 到 1 之间`);
      }
      ownedMaterials.add(value);
      cleanup.push(() => value.dispose());
      return value;
    };
    if (['box', 'sphere', 'plane', 'cylinder'].includes(entity.kind)) {
      let geometry;
      switch (entity.kind) {
        case 'box':
          geometry = new BoxGeometry(numberParam(entity, 'width', 1, 0.000001), numberParam(entity, 'height', 1, 0.000001), numberParam(entity, 'depth', 1, 0.000001));
          break;
        case 'sphere':
          geometry = new SphereGeometry(numberParam(entity, 'radius', 0.5, 0.000001), 32, 16);
          break;
        case 'plane':
          geometry = new PlaneGeometry(numberParam(entity, 'width', 1, 0.000001), numberParam(entity, 'height', 1, 0.000001));
          geometry.rotateX(-Math.PI / 2);
          break;
        default:
          geometry = new CylinderGeometry(numberParam(entity, 'radiusTop', 0.5), numberParam(entity, 'radiusBottom', 0.5), numberParam(entity, 'height', 1, 0.000001), 32);
      }
      cleanup.push(() => geometry.dispose());
      const mesh = new Mesh(geometry, material());
      root.add(mesh);
      setShadows = (enabled) => { mesh.castShadow = enabled; mesh.receiveShadow = enabled; };
    } else {
      const color = colorParam(entity, 'color', '#ffffff');
      const intensity = numberParam(entity, 'intensity', 1);
      const shadowSetting = entity.parameters.castShadow;
      if (['directional-light', 'point-light', 'spot-light'].includes(entity.kind) && shadowSetting !== undefined && typeof shadowSetting !== 'boolean') {
        throw new Error(`灯光 ${entity.name} 的实时阴影设置无效`);
      }
      const castsShadow = shadowSetting !== false;
      switch (entity.kind) {
        case 'ambient-light':
          root.add(new AmbientLight(color, intensity));
          break;
        case 'directional-light': {
          const light = new DirectionalLight(color, intensity);
          light.position.set(0, 0, 0);
          light.target.position.set(0, 0, -1);
          cleanup.push(() => light.dispose());
          root.add(light, light.target);
          const helper = new DirectionalLightHelper(light, 0.7);
          visualHelper = helper;
          cleanup.push(() => helper.dispose());
          update = () => helper.update();
          setShadows = (enabled) => { light.castShadow = enabled && castsShadow; };
          break;
        }
        case 'point-light': {
          const light = new PointLight(color, intensity, numberParam(entity, 'distance', 0), numberParam(entity, 'decay', 2));
          cleanup.push(() => light.dispose());
          const helper = new PointLightHelper(light, 0.2);
          root.add(light);
          visualHelper = helper;
          cleanup.push(() => helper.dispose());
          update = () => helper.update();
          setShadows = (enabled) => { light.castShadow = enabled && castsShadow; };
          break;
        }
        case 'spot-light': {
          const angle = numberParam(entity, 'angle', 45, 0.001);
          const penumbra = numberParam(entity, 'penumbra', 0);
          if (angle >= 90 || penumbra > 1) throw new Error(`对象 ${entity.name} 的聚光角度或半影无效`);
          const light = new SpotLight(color, intensity, numberParam(entity, 'distance', 0), MathUtils.degToRad(angle), penumbra, numberParam(entity, 'decay', 2));
          light.position.set(0, 0, 0);
          light.target.position.set(0, 0, -1);
          cleanup.push(() => light.dispose());
          const helper = new SpotLightHelper(light);
          root.add(light, light.target);
          visualHelper = helper;
          cleanup.push(() => helper.dispose());
          update = () => helper.update();
          setShadows = (enabled) => { light.castShadow = enabled && castsShadow; };
          break;
        }
        case 'hemisphere-light': {
          const light = new HemisphereLight(color, colorParam(entity, 'groundColor', '#444444'), intensity);
          const helper = new HemisphereLightHelper(light, 0.4);
          root.add(light);
          visualHelper = helper;
          cleanup.push(() => helper.dispose());
          update = () => helper.update();
          break;
        }
        case 'rect-area-light': {
          const light = new RectAreaLight(color, intensity, numberParam(entity, 'width', 1, 0.000001), numberParam(entity, 'height', 1, 0.000001));
          const helper = new RectAreaLightHelper(light);
          nestedHelper = helper;
          light.add(helper);
          root.add(light);
          cleanup.push(() => helper.dispose());
          break;
        }
        default:
          throw new Error(`不支持的对象类型：${entity.kind}`);
      }
    }
    setTransform(root, entity.transform);
    root.updateMatrixWorld(true);
    update();
    let disposed = false;
    return {
      root, helper: visualHelper, update, setShadows,
      isOwnedMaterial: (item) => ownedMaterials.has(item),
      registerOwnedMaterial: (item) => {
        if (ownedMaterials.has(item)) return;
        ownedMaterials.add(item);
        cleanup.push(() => item.dispose());
      },
      setHelperVisible: (visible) => {
        if (visualHelper) visualHelper.visible = visible;
        if (nestedHelper) nestedHelper.visible = visible;
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        for (const release of cleanup) release();
        root.clear();
      }
    };
  } catch (error) {
    for (const release of cleanup) release();
    throw error;
  }
}

export { assetById };
