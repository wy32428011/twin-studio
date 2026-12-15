import { sha256 } from '@noble/hashes/sha2';
import { BakeResultSchema } from '../shared/bake';
import { ModelParameterPackSchema, ModelParameterValueSchema, type ModelParameterPack, type ModelParameterValue } from '../shared/schema';
import type { LightingPartInfo } from '../shared/engine';
import type { LightingCategory, ProjectAsset, SceneDocument, SceneEntity, SceneEnvironmentSettings, SceneLightingSettings } from '../shared/types';

const supportedEntityKinds = new Set([
  'model', 'model-generator', 'dxf', 'poi', 'location-marker', 'patrol-route', 'box', 'sphere', 'plane', 'cylinder',
  'ambient-light', 'directional-light', 'point-light', 'spot-light',
  'hemisphere-light', 'rect-area-light'
]);

export const GLTF_PRIMITIVE_KEY = '__twinStudioPrimitive';
export const GLTF_NODE_KEY = '__twinStudioNode';

export interface GltfMaterialVariants {
  names: string[];
  primitives: Map<string, Map<number, number>>;
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function gltfMaterialVariants(value: unknown): GltfMaterialVariants {
  const document = objectValue(value);
  if (!document) throw new Error('glTF 文档无效');
  const extensions = objectValue(document.extensions);
  const root = extensions && Object.hasOwn(extensions, 'KHR_materials_variants')
    ? objectValue(extensions.KHR_materials_variants) : null;
  const declared = Boolean(extensions && Object.hasOwn(extensions, 'KHR_materials_variants'));
  if (!declared && Array.isArray(document.extensionsRequired) && document.extensionsRequired.includes('KHR_materials_variants')) {
    throw new Error('glTF 要求材质变体但缺少变体声明');
  }
  if (declared && (!root || !Array.isArray(root.variants) || root.variants.length === 0 || root.variants.length > 10_000)) {
    throw new Error('glTF 材质变体声明无效');
  }
  const names = (root?.variants as unknown[] | undefined ?? []).map((item) => {
    const variant = objectValue(item);
    if (!variant || typeof variant.name !== 'string' || !variant.name.trim() || variant.name.length > 200) {
      throw new Error('glTF 材质变体名称无效');
    }
    return variant.name;
  });
  if (new Set(names).size !== names.length) throw new Error('glTF 材质变体名称重复，无法按名称选择');
  const materials = Array.isArray(document.materials) ? document.materials : [];
  const meshes = Array.isArray(document.meshes) ? document.meshes : [];
  const nodes = Array.isArray(document.nodes) ? document.nodes : [];
  if ([...meshes, ...nodes].some((item) => {
    const extras = objectValue(objectValue(item)?.extras);
    return extras && (Object.hasOwn(extras, GLTF_PRIMITIVE_KEY) || Object.hasOwn(extras, GLTF_NODE_KEY));
  })) throw new Error('glTF 资源包含与模型部件运行时冲突的保留字段');
  const primitives = new Map<string, Map<number, number>>();
  for (let meshIndex = 0; meshIndex < meshes.length; meshIndex++) {
    const mesh = objectValue(meshes[meshIndex]);
    if (!Array.isArray(mesh?.primitives)) continue;
    for (let primitiveIndex = 0; primitiveIndex < mesh.primitives.length; primitiveIndex++) {
      const primitive = objectValue(mesh.primitives[primitiveIndex]);
      const primitiveExtensions = objectValue(primitive?.extensions);
      if (!primitiveExtensions || !Object.hasOwn(primitiveExtensions, 'KHR_materials_variants')) continue;
      const extension = objectValue(primitiveExtensions.KHR_materials_variants);
      if (!declared || !extension || !Array.isArray(extension.mappings) || extension.mappings.length === 0) {
        throw new Error('glTF 材质变体映射无效');
      }
      const mapping = new Map<number, number>();
      for (const entry of extension.mappings) {
        const item = objectValue(entry);
        if (!item || !Number.isInteger(item.material) || (item.material as number) < 0 || (item.material as number) >= materials.length ||
            !Array.isArray(item.variants) || item.variants.length === 0) {
          throw new Error('glTF 材质变体的材质映射无效');
        }
        for (const index of item.variants) {
          if (!Number.isInteger(index) || index < 0 || index >= names.length || mapping.has(index)) {
            throw new Error('glTF 材质变体索引无效或重复');
          }
          mapping.set(index, item.material as number);
        }
      }
      primitives.set(`${meshIndex}:${primitiveIndex}`, mapping);
    }
  }
  return { names, primitives };
}

export function gltfLightingPartKeys(value: unknown): Set<string> {
  const document = objectValue(value);
  if (!document) throw new Error('glTF 文档无效');
  const scenes = Array.isArray(document.scenes) ? document.scenes : [];
  const nodes = Array.isArray(document.nodes) ? document.nodes : [];
  const meshes = Array.isArray(document.meshes) ? document.meshes : [];
  const sceneIndex = document.scene === undefined ? 0 : document.scene;
  if (!Number.isInteger(sceneIndex) || (sceneIndex as number) < 0 || (sceneIndex as number) >= scenes.length) throw new Error('glTF 默认场景无效');
  const scene = objectValue(scenes[sceneIndex as number]);
  if (!scene || (scene.nodes !== undefined && !Array.isArray(scene.nodes))) throw new Error('glTF 场景节点无效');
  const pending = [...(scene.nodes as unknown[] | undefined ?? [])];
  const visited = new Set<number>();
  const parts = new Set<string>();
  while (pending.length) {
    const index = pending.pop();
    if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= nodes.length || visited.has(index as number)) {
      throw new Error('glTF 场景节点无效或重复');
    }
    const nodeIndex = index as number;
    visited.add(nodeIndex);
    const node = objectValue(nodes[nodeIndex]);
    if (!node) throw new Error('glTF 场景节点无效');
    if (node.children !== undefined) {
      if (!Array.isArray(node.children)) throw new Error('glTF 子节点无效');
      for (const child of node.children) pending.push(child);
    }
    if (node.mesh === undefined) continue;
    if (!Number.isInteger(node.mesh) || (node.mesh as number) < 0 || (node.mesh as number) >= meshes.length) throw new Error('glTF 节点网格无效');
    const meshIndex = node.mesh as number;
    const mesh = objectValue(meshes[meshIndex]);
    if (!mesh || !Array.isArray(mesh.primitives)) throw new Error('glTF 网格部件无效');
    mesh.primitives.forEach((item, primitiveIndex) => {
      const primitive = objectValue(item);
      if (!primitive) throw new Error('glTF 网格部件无效');
      const mode = primitive.mode ?? 4;
      if (mode === 4 || mode === 5 || mode === 6) parts.add(`${nodeIndex}/${meshIndex}/${primitiveIndex}`);
    });
  }
  return parts;
}

export function gltfModelParameterPack(value: unknown): ModelParameterPack | null {
  const document = objectValue(value);
  if (!document) throw new Error('glTF 文档无效');
  const extras = objectValue(document.extras);
  if (!extras || !Object.hasOwn(extras, 'twinStudioParameters')) return null;
  const parsed = ModelParameterPackSchema.safeParse(extras.twinStudioParameters);
  if (!parsed.success) throw new Error(`模型参数声明无效：${parsed.error.issues[0]?.message ?? '数据错误'}`);
  const nodes = Array.isArray(document.nodes) ? document.nodes : [];
  const scenes = Array.isArray(document.scenes) ? document.scenes : [];
  const sceneIndex = document.scene === undefined ? 0 : document.scene;
  if (!Number.isInteger(sceneIndex) || (sceneIndex as number) < 0 || (sceneIndex as number) >= scenes.length) throw new Error('模型参数缺少有效的默认场景');
  const scene = objectValue(scenes[sceneIndex as number]);
  if (!scene || (scene.nodes !== undefined && !Array.isArray(scene.nodes))) throw new Error('模型参数的场景节点无效');
  const pending = [...(scene.nodes as unknown[] | undefined ?? [])];
  const reachable = new Set<number>();
  while (pending.length) {
    const index = pending.pop();
    if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= nodes.length || reachable.has(index as number)) {
      throw new Error('模型参数的节点引用无效或重复');
    }
    const nodeIndex = index as number;
    reachable.add(nodeIndex);
    const node = objectValue(nodes[nodeIndex]);
    if (!node || (node.children !== undefined && !Array.isArray(node.children))) throw new Error('模型参数的子节点无效');
    for (const child of node.children as unknown[] | undefined ?? []) pending.push(child);
  }
  const parts = gltfLightingPartKeys(value);
  const animated = new Set<string>();
  for (const animation of Array.isArray(document.animations) ? document.animations : []) {
    const channels = objectValue(animation)?.channels;
    if (!Array.isArray(channels)) continue;
    for (const channel of channels) {
      const target = objectValue(objectValue(channel)?.target);
      if (target && Number.isInteger(target.node) && (target.path === 'scale' || target.path === 'translation' || target.path === 'rotation')) {
        animated.add(`${target.node}:${target.path}`);
      }
    }
  }
  for (const parameter of parsed.data.parameters) {
    if (parameter.kind === 'number' ? !reachable.has(parameter.target.nodeIndex) : !parts.has(parameter.target.partPath)) {
      throw new Error(`模型参数 ${parameter.label} 引用了默认场景中不存在的目标`);
    }
    if (parameter.kind === 'number') {
      const animationPath = parameter.target.kind === 'node-scale'
        ? 'scale'
        : parameter.target.kind === 'node-rotation'
          ? 'rotation'
          : 'translation';
      if (animated.has(`${parameter.target.nodeIndex}:${animationPath}`)) {
        throw new Error(`模型参数 ${parameter.label} 与模型动画作用于同一节点属性，暂不支持同时使用`);
      }
    }
  }
  return parsed.data;
}

export function modelParameterPack(asset: ProjectAsset): ModelParameterPack | null {
  const raw = asset.metadata.modelParameterPack;
  return raw === undefined ? null : ModelParameterPackSchema.parse(raw);
}

export interface ResolvedModelParameters {
  pack: ModelParameterPack | null;
  values: Map<string, number | string | null>;
  compatible: Record<string, ModelParameterValue>;
  incompatible: string[];
}

export function resolveModelParameters(asset: ProjectAsset, raw: unknown, assets: ProjectAsset[]): ResolvedModelParameters {
  const pack = modelParameterPack(asset);
  const input = raw === undefined ? {} : objectValue(raw);
  if (!input) throw new Error('模型实例参数必须是对象');
  const definitions = new Map((pack?.parameters ?? []).map((definition) => [definition.key, definition]));
  const images = new Set(assets.filter((candidate) => candidate.kind === 'image').map((candidate) => candidate.assetId));
  const values = new Map<string, number | string | null>();
  const compatible: Record<string, ModelParameterValue> = {};
  const incompatible: string[] = [];
  for (const [key, value] of Object.entries(input)) {
    const definition = definitions.get(key);
    const parsed = ModelParameterValueSchema.safeParse(value);
    if (!definition || !parsed.success ||
        (definition.kind === 'number' && (!('value' in parsed.data) || typeof parsed.data.value !== 'number' || parsed.data.value < definition.min || parsed.data.value > definition.max)) ||
        (definition.kind === 'color' && (!('value' in parsed.data) || typeof parsed.data.value !== 'string')) ||
        (definition.kind === 'image' && (!('imageAssetId' in parsed.data) ||
          (parsed.data.imageAssetId !== null && !images.has(parsed.data.imageAssetId))))) {
      incompatible.push(key);
      continue;
    }
    compatible[key] = parsed.data;
    values.set(key, 'value' in parsed.data ? parsed.data.value : parsed.data.imageAssetId);
  }
  for (const definition of pack?.parameters ?? []) {
    if (!values.has(definition.key)) values.set(definition.key, definition.kind === 'image' ? null : definition.defaultValue);
  }
  return { pack, values, compatible, incompatible };
}

export function modelScriptValues(
  asset: ProjectAsset, raw: unknown, assets: ProjectAsset[], changes: Record<string, number | string | null>
): Record<string, ModelParameterValue> {
  const baseline = resolveModelParameters(asset, raw, assets);
  if (!baseline.pack || baseline.incompatible.length) throw new Error('模型参数声明不可用或包含不兼容值');
  const definitions = new Map(baseline.pack.parameters.map((definition) => [definition.key, definition]));
  const values = { ...baseline.compatible };
  for (const [key, value] of Object.entries(changes)) {
    const definition = definitions.get(key);
    if (!definition) throw new Error(`脚本返回了未声明的模型参数：${key}`);
    if (definition.kind === 'number' && typeof value === 'number') values[key] = { value };
    else if (definition.kind === 'color' && typeof value === 'string') values[key] = { value };
    else if (definition.kind === 'image' && (typeof value === 'string' || value === null)) values[key] = { imageAssetId: value };
    else throw new Error(`脚本返回的模型参数类型不匹配：${key}`);
  }
  const resolved = resolveModelParameters(asset, values, assets);
  if (resolved.incompatible.length) throw new Error(`脚本返回的参数超出约束或图片不可用：${resolved.incompatible.join('、')}`);
  return resolved.compatible;
}

export interface LightingSubject {
  entityId: string | null;
  name: string;
  kind: string;
}

export interface LightingResolution {
  category: LightingCategory;
  source: 'part' | 'object' | 'rule' | 'default';
  ruleName?: string;
}

export function modelAssetVersion(asset: ProjectAsset): string {
  const files = asset.files.map((file) => [file.path, file.sha256, file.size] as const)
    .sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0);
  const bytes = new TextEncoder().encode(JSON.stringify([asset.entry, files]));
  return [...sha256(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function compileLighting(settings: SceneLightingSettings): (subject: LightingSubject, part?: LightingPartInfo) => LightingResolution {
  const objects = new Map<string, LightingCategory>();
  const parts = new Map<string, LightingCategory>();
  for (const item of settings.overrides) {
    const subject = item.entityId ?? 'environment';
    if (item.partPath === null) objects.set(subject, item.category);
    else parts.set(`${subject}:${item.partPath}:${item.assetVersion}`, item.category);
  }
  const rules = settings.rules.filter((rule) => rule.enabled).map((rule) => ({
    ...rule, normalized: rule.value.trim().normalize('NFC').toLowerCase()
  }));
  return (subject, part) => {
    const key = subject.entityId ?? 'environment';
    const partCategory = part && parts.get(`${key}:${part.path}:${part.assetVersion}`);
    if (partCategory) return { category: partCategory, source: 'part' };
    const objectCategory = objects.get(key);
    if (objectCategory) return { category: objectCategory, source: 'object' };
    for (const rule of rules) {
      const values = rule.field === 'kind' ? [subject.kind] : [subject.name, ...(part ? [part.name] : [])];
      if (rule.field === 'all' || values.some((value) => value.normalize('NFC').toLowerCase().includes(rule.normalized))) {
        return { category: rule.category, source: 'rule', ruleName: rule.name };
      }
    }
    return { category: 'dynamic', source: 'default' };
  };
}

/** 静态能力边界供编辑器和导出服务共用；此模块不创建 Three 或 DOM 对象。 */
export function assertEntitySupported(entity: SceneEntity): void {
  if (!supportedEntityKinds.has(entity.kind)) throw new Error(`不支持的对象类型：${entity.kind}`);
  if (Object.keys(entity.components).length > 0) {
    throw new Error(`对象 ${entity.name} 含有当前运行时不支持的组件：${Object.keys(entity.components).join('、')}`);
  }
}

export function assertLightingSupported(settings: SceneLightingSettings): void {
  if (Object.keys(settings.bake).length > 0 && !BakeResultSchema.safeParse(settings.bake).success) {
    throw new Error('烘焙设置格式无效或不受支持');
  }
}

export function assertEnvironmentSupported(settings: SceneEnvironmentSettings): void {
  if (!['none', 'color', 'equirectangular', 'cubemap', 'procedural'].includes(settings.background.kind)) {
    throw new Error('不支持的天空背景类型');
  }
  if (!['off', 'background', 'asset'].includes(settings.illumination.kind)) {
    throw new Error('不支持的环境照明类型');
  }
}

export function assertSceneSupported(scene: SceneDocument): void {
  assertLightingSupported(scene.lighting);
  assertEnvironmentSupported(scene.environment);
  for (const entity of scene.entities) assertEntitySupported(entity);
}
