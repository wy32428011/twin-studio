import { sha256 } from '@noble/hashes/sha2';
import { z } from 'zod';
import type { ProjectAsset, SceneDocument } from './types';

export const BAKE_INPUT_LIMIT = 512 * 1024 * 1024;
export const BAKE_RUNTIME_LIMIT = 1024 * 1024 * 1024;
export const BAKE_OUTPUT_LIMIT = BAKE_RUNTIME_LIMIT;
export const BAKE_CHUNK_LIMIT = 4 * 1024 * 1024;
export const BAKE_MANIFEST_LIMIT = 4 * 1024 * 1024;

const id = z.string().uuid();
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const partPath = z.string().regex(/^(?:0|[1-9]\d*)\/(?:0|[1-9]\d*)\/(?:0|[1-9]\d*)$/).max(1000);

const BakeTargetBaseSchema = z.object({
  targetId: id,
  entityId: id.nullable(),
  partPath: partPath.nullable(),
  assetVersion: hash.nullable(),
  geometry: z.object({
    cornerCount: z.number().int().positive().max(0xffffffff),
    uvChannel: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    geometryHash: hash
  }).strict()
}).strict();

export const BakeInputTargetSchema = BakeTargetBaseSchema.refine(
  (target) => (target.partPath === null) === (target.assetVersion === null), '模型部件与资源版本必须同时提供'
);

export const BakeTargetSchema = BakeTargetBaseSchema.extend({
  uvFile: z.string().min(1).max(2048),
  lightMapFile: z.string().min(1).max(2048)
}).strict().refine((target) => (target.partPath === null) === (target.assetVersion === null), '模型部件与资源版本必须同时提供');

export const BakeResultSchema = z.object({
  format: z.literal('twin-studio/bake'),
  schemaVersion: z.literal(1),
  assetId: id,
  sourceHash: hash,
  resolution: z.number().int().min(1).max(8192),
  samples: z.number().int().min(1).max(4096),
  lightMapIntensity: z.number().finite().min(0).max(1_000_000),
  targets: z.array(BakeTargetSchema).min(1).max(100_000)
}).strict().superRefine((result, context) => {
  const ids = new Set<string>();
  const subjects = new Set<string>();
  for (const target of result.targets) {
    const subject = `${target.entityId ?? 'environment'}:${target.partPath ?? 'root'}`;
    if (ids.has(target.targetId) || subjects.has(subject) || target.geometry.cornerCount % 3 !== 0) context.addIssue({ code: 'custom', message: '烘焙目标重复或角点数量无效' });
    ids.add(target.targetId);
    subjects.add(subject);
    if (target.entityId === null && target.partPath === null) context.addIssue({ code: 'custom', message: '环境烘焙目标必须指定模型部件' });
    const prefix = `assets/packages/${result.assetId}/${target.targetId}`;
    if (target.uvFile !== `${prefix}.uv` || target.lightMapFile !== `${prefix}.rgba32f`) {
      context.addIssue({ code: 'custom', message: '烘焙文件路径与目标不一致' });
    }
  }
});

export type BakeResult = z.infer<typeof BakeResultSchema>;

export const BakeRequestSchema = z.object({
  jobId: id,
  projectId: id,
  sceneId: id,
  sceneRevision: z.number().int().nonnegative().safe(),
  sourceHash: hash,
  resolution: z.number().int().min(1).max(8192),
  samples: z.number().int().min(1).max(4096),
  device: z.enum(['CPU', 'CUDA', 'OPTIX', 'HIP', 'ONEAPI', 'METAL'])
}).strict();

export type BakeRequest = z.infer<typeof BakeRequestSchema>;

export const BakeUploadSchema = z.object({
  worldColor: z.tuple([z.number().finite().min(0), z.number().finite().min(0), z.number().finite().min(0)]),
  targets: z.array(BakeInputTargetSchema).min(1).max(100_000),
  size: z.number().int().positive().safe(),
  geometryBytes: z.number().int().nonnegative().safe().max(BAKE_INPUT_LIMIT),
  maxTextureSize: z.number().int().positive().max(65536)
}).strict();

export type BakeUpload = z.infer<typeof BakeUploadSchema>;

export const BakeInputManifestSchema = z.object({
  format: z.literal('twin-studio/bake-input'),
  schemaVersion: z.literal(1),
  jobId: id,
  projectId: id,
  sceneId: id,
  sceneRevision: z.number().int().nonnegative().safe(),
  sourceHash: hash,
  resolution: z.number().int().min(1).max(8192),
  samples: z.number().int().min(1).max(4096),
  device: z.enum(['CPU', 'CUDA', 'OPTIX', 'HIP', 'ONEAPI', 'METAL']),
  worldColor: z.tuple([z.number().finite().min(0), z.number().finite().min(0), z.number().finite().min(0)]),
  targets: z.array(BakeInputTargetSchema).min(1).max(100_000)
}).strict().superRefine((input, context) => {
  const ids = new Set<string>();
  const subjects = new Set<string>();
  for (const target of input.targets) {
    const subject = `${target.entityId ?? 'environment'}:${target.partPath ?? 'root'}`;
    if (ids.has(target.targetId) || subjects.has(subject) || target.geometry.cornerCount % 3 !== 0) {
      context.addIssue({ code: 'custom', message: '烘焙输入目标重复或角点数量无效' });
    }
    if (target.entityId === null && target.partPath === null) context.addIssue({ code: 'custom', message: '环境烘焙目标必须指定模型部件' });
    ids.add(target.targetId);
    subjects.add(subject);
  }
});

export const BakeOutputManifestSchema = z.object({
  format: z.literal('twin-studio/bake-output'),
  schemaVersion: z.literal(1),
  jobId: id,
  targets: z.array(z.object({ targetId: id, cornerCount: z.number().int().positive().max(0xffffffff),
    uvFile: z.string(), lightMapFile: z.string(), width: z.number().int().positive(), height: z.number().int().positive() }).strict()).min(1).max(100_000)
}).strict().superRefine((output, context) => {
  const ids = new Set<string>();
  for (const target of output.targets) {
    if (ids.has(target.targetId) || target.uvFile !== `${target.targetId}.uv` || target.lightMapFile !== `${target.targetId}.rgba32f`) {
      context.addIssue({ code: 'custom', message: '烘焙输出目标重复或文件名无效' });
    }
    ids.add(target.targetId);
  }
});

export type BakeInputManifest = z.infer<typeof BakeInputManifestSchema>;
export type BakeOutputManifest = z.infer<typeof BakeOutputManifestSchema>;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

function assetIds(value: unknown): Set<string> {
  const result = new Set<string>();
  const visit = (item: unknown, key = ''): void => {
    if (/assetid$/i.test(key) && typeof item === 'string') result.add(item);
    if (/assetids$/i.test(key) && Array.isArray(item)) for (const entry of item) if (typeof entry === 'string') result.add(entry);
    if (Array.isArray(item)) item.forEach((entry) => visit(entry));
    else if (item && typeof item === 'object') {
      // modelParameters 的键是用户参数名，不应按资源字段后缀解释。
      for (const [child, entry] of Object.entries(item)) visit(entry, key === 'modelParameters' ? '' : child);
    }
  };
  visit(value);
  return result;
}

function lightingAssetMetadata(asset: ProjectAsset): Record<string, unknown> {
  const { modelParameterPack, projection, faces, colorSpace, transferFunction } = asset.metadata;
  return { modelParameterPack, projection, faces, colorSpace, transferFunction };
}

export function bakeSourceFingerprint(scene: SceneDocument, assets: ProjectAsset[]): string {
  const kinds = new Set(['model', 'box', 'sphere', 'plane', 'cylinder', 'ambient-light', 'directional-light', 'point-light', 'spot-light', 'hemisphere-light', 'rect-area-light']);
  const entities = scene.entities.filter((entity) => kinds.has(entity.kind));
  const entityIndex = new Map(entities.map((entity, index) => [entity.entityId, index]));
  const folderIndex = new Map(scene.folders.map((folder, index) => [folder.folderId, index]));
  const environment = scene.environment;
  const sky = environment.background;
  const background = environment.illumination.kind !== 'background' ? null :
    sky.kind === 'procedural' ? { kind: sky.kind, turbidity: sky.turbidity, rayleigh: sky.rayleigh,
      mieCoefficient: sky.mieCoefficient, mieDirectionalG: sky.mieDirectionalG,
      sunElevationDegrees: sky.sunElevationDegrees, sunAzimuthDegrees: sky.sunAzimuthDegrees } :
      sky.kind === 'cubemap' || sky.kind === 'equirectangular' ? { kind: sky.kind, assetId: sky.assetId } : null;
  // 实时阴影开关不参与 Blender 烘焙输入。
  const input = {
    folders: scene.folders.map((folder) => ({ visible: folder.visible, parent: folder.parentFolderId === null ? null : folderIndex.get(folder.parentFolderId) })),
    entities: entities.map((entity) => ({ name: entity.name, kind: entity.kind, visible: entity.visible,
      folder: entity.folderId === null ? null : folderIndex.get(entity.folderId), assetId: entity.assetId,
      transform: entity.transform, parameters: Object.fromEntries(Object.entries(entity.parameters).filter(([key]) => {
        if (key === 'warehouse') return false;
        if (entity.kind === 'model' && (key === 'scriptAssetId' || key === '__twinHistoryScript')) return false;
        if (['directional-light', 'point-light', 'spot-light'].includes(entity.kind) && key === 'castShadow') return false;
        return true;
      })), components: entity.components })),
    environment: { modelAssetId: environment.modelAssetId, modelTransform: environment.modelTransform,
      modelVisible: environment.modelVisible, modelOpacity: environment.modelOpacity, modelVariant: environment.modelVariant,
      illumination: environment.illumination, background,
      ...(sky.kind === 'procedural' && sky.sunLightEntityId ? {
        sunLight: { entity: entityIndex.get(sky.sunLightEntityId), elevation: sky.sunElevationDegrees, azimuth: sky.sunAzimuthDegrees }
      } : {}) },
    lighting: { ambientIntensity: scene.lighting.ambientIntensity,
      ...(scene.lighting.sceneLightsEnabled === false ? { sceneLightsEnabled: false } : {}),
      rules: scene.lighting.rules.map(({ enabled, field, value, category }) => ({ enabled, field, value, category })),
      overrides: scene.lighting.overrides.filter((item) => item.entityId === null || entityIndex.has(item.entityId))
        .map((item) => ({ entity: item.entityId === null ? null : entityIndex.get(item.entityId), partPath: item.partPath,
          assetVersion: item.assetVersion, category: item.category }))
        .sort((left, right) => {
          const a = JSON.stringify(left);
          const b = JSON.stringify(right);
          return a < b ? -1 : a > b ? 1 : 0;
        }) }
  };
  const ids = assetIds(input);
  const lookup = new Map(assets.map((asset) => [asset.assetId, asset]));
  const captured: ProjectAsset[] = [];
  const pending = [...ids];
  for (let index = 0; index < pending.length; index++) {
    const asset = lookup.get(pending[index]);
    if (!asset) throw new Error('烘焙输入引用了不存在的项目资源。');
    captured.push(asset);
    for (const dependency of assetIds(lightingAssetMetadata(asset))) if (!ids.has(dependency)) { ids.add(dependency); pending.push(dependency); }
  }
  const snapshot = { lightingUnits: 'three-irradiance', input, assets: captured.map((asset) => ({ assetId: asset.assetId, kind: asset.kind, entry: asset.entry,
    name: asset.assetId === environment.modelAssetId ? asset.name : undefined,
    sourceUnit: asset.sourceUnit, metadata: lightingAssetMetadata(asset),
    files: [...asset.files].sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0) }))
    .sort((left, right) => left.assetId < right.assetId ? -1 : left.assetId > right.assetId ? 1 : 0) };
  return [...sha256(new TextEncoder().encode(JSON.stringify(canonical(snapshot))))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
