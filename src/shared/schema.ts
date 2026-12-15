import { z } from 'zod';
import { BakeResultSchema } from './bake';
import { SimulationScenarioSchema } from './simulation';
import type {
  BloomSettings,
  FogSettings,
  GroundStyle,
  JsonValue,
  LightingPreset,
  SceneDocument,
  SceneEnvironmentSettings,
  SceneLightingSettings,
  ShadowQuality,
  ToneMappingMode,
  TransformData
} from './types';
import { WarehouseProfileSchema } from './warehouse';

const Id = z.string().uuid();
const finite = z.number().finite();
const vec3 = z.tuple([finite, finite, finite]);
const quaternion = z.tuple([finite, finite, finite, finite]).refine(
  (q) => Math.hypot(...q) > 1e-12,
  '旋转四元数不能为零'
);
const name = z.string().min(1).max(200).refine((s) => s.trim().length > 0, '名称不能为空');
const relativePath = z.string().min(1).max(2048).refine(
  (s) => !s.includes('\\') && !s.startsWith('/') && !/^[a-z]:/i.test(s) &&
    !s.includes('\0') && s.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
  '资源路径必须是安全的项目相对路径'
);

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.string(), finite, z.boolean(), z.null(), z.array(JsonValueSchema), z.record(z.string(), JsonValueSchema)
]));

export const TransformSchema = z.object({
  position: vec3,
  rotationQuaternion: quaternion,
  scale: vec3
}).strict();

export const SceneFolderSchema = z.object({
  folderId: Id,
  name,
  parentFolderId: Id.nullable(),
  visible: z.boolean(),
  locked: z.boolean()
}).strict();

export const SceneEntitySchema = z.object({
  entityId: Id,
  name,
  kind: z.string().min(1).max(100).regex(/^[a-z][a-z0-9-]*$/),
  folderId: Id.nullable(),
  visible: z.boolean(),
  locked: z.boolean(),
  assetId: Id.optional(),
  transform: TransformSchema,
  parameters: z.record(z.string(), JsonValueSchema),
  components: z.record(z.string(), JsonValueSchema)
}).strict().superRefine((entity, context) => {
  if (['directional-light', 'point-light', 'spot-light'].includes(entity.kind) &&
      entity.parameters.castShadow !== undefined && typeof entity.parameters.castShadow !== 'boolean') {
    context.addIssue({ code: 'custom', path: ['parameters', 'castShadow'], message: '实时阴影设置必须是布尔值' });
  }
  if (entity.parameters.warehouse !== undefined) {
    const warehouse = WarehouseProfileSchema.safeParse(entity.parameters.warehouse);
    if (!warehouse.success) {
      for (const issue of warehouse.error.issues) {
        context.addIssue({
          code: 'custom',
          path: ['parameters', 'warehouse', ...issue.path],
          message: issue.message
        });
      }
    }
  }
  if (entity.parameters.materialVariant !== undefined && entity.parameters.materialVariant !== null) {
    const variant = entity.parameters.materialVariant;
    if (typeof variant !== 'string' || variant.trim().length === 0 || variant.length > 200) {
      context.addIssue({
        code: 'custom',
        path: ['parameters', 'materialVariant'],
        message: '材质变体名称必须为 1 到 200 个字符的非空字符串或 null'
      });
    }
  }
});

const parameterKey = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
  .refine((value) => !['constructor', 'prototype'].includes(value.toLowerCase()), '模型参数名称不能使用保留键');
const gltfPartPath = z.string().regex(/^\d+\/\d+\/\d+$/).max(100);
export const ModelParameterDefinitionSchema = z.discriminatedUnion('kind', [
  z.object({
    key: parameterKey, label: name, kind: z.literal('number'), defaultValue: finite,
    min: finite, max: finite,
    target: z.object({ kind: z.enum(['node-scale', 'node-position', 'node-rotation']), nodeIndex: z.number().int().min(0).max(1_000_000), axis: z.enum(['x', 'y', 'z']) }).strict()
  }).strict(),
  z.object({ key: parameterKey, label: name, kind: z.literal('color'), defaultValue: z.string().regex(/^#[0-9a-f]{6}$/i),
    target: z.object({ kind: z.literal('base-color'), partPath: gltfPartPath }).strict() }).strict(),
  z.object({ key: parameterKey, label: name, kind: z.literal('image'),
    target: z.object({ kind: z.literal('base-color-map'), partPath: gltfPartPath }).strict() }).strict()
]);
export const ModelParameterPackSchema = z.object({
  version: z.literal(1), parameters: z.array(ModelParameterDefinitionSchema).min(1).max(64)
}).strict().superRefine((pack, context) => {
  const keys = new Set<string>();
  const targets = new Set<string>();
  for (const parameter of pack.parameters) {
    const target = JSON.stringify(parameter.target);
    if (keys.has(parameter.key) || targets.has(target)) context.addIssue({ code: 'custom', message: '模型参数名称或作用目标重复' });
    if (parameter.kind === 'number' && (parameter.min > parameter.max || parameter.defaultValue < parameter.min || parameter.defaultValue > parameter.max)) {
      context.addIssue({ code: 'custom', message: `模型参数 ${parameter.label} 的默认值或范围无效` });
    }
    keys.add(parameter.key);
    targets.add(target);
  }
});
export const ModelParameterValueSchema = z.union([
  z.object({ value: z.union([finite, z.string().regex(/^#[0-9a-f]{6}$/i)]) }).strict(),
  z.object({ imageAssetId: Id.nullable() }).strict()
]);
export type ModelParameterDefinition = z.infer<typeof ModelParameterDefinitionSchema>;
export type ModelParameterPack = z.infer<typeof ModelParameterPackSchema>;
export type ModelParameterValue = z.infer<typeof ModelParameterValueSchema>;

export const ModelGeneratorParametersSchema = z.object({
  idPath: z.string().min(1).max(300),
  positionPath: z.string().min(1).max(300),
  rotationPath: z.string().max(300),
  scalePath: z.string().max(300),
  maxInstances: z.number().int().min(1).max(200)
}).strict();

export const PatrolRouteParametersSchema = z.object({
  waypoints: z.array(z.object({
    waypointId: Id,
    position: vec3,
    target: vec3,
    durationSeconds: finite.min(0.1).max(3600)
  }).strict().refine((point) => Math.hypot(...point.position.map((value, index) => value - point.target[index])) > 1e-6, '巡检视点与目标不能重合')).max(256),
  loop: z.boolean()
}).strict().refine((route) => new Set(route.waypoints.map((point) => point.waypointId)).size === route.waypoints.length, '巡检视点 ID 不能重复');

const cameraFields = z.object({
  projection: z.enum(['perspective', 'orthographic']),
  position: vec3,
  target: vec3,
  fov: finite.min(1).max(179),
  near: finite.positive(),
  far: finite.positive(),
  zoom: finite.positive()
}).strict();
const CameraSchema = cameraFields.refine((c) => c.far > c.near, '相机远裁剪面必须大于近裁剪面');

export const MAX_REGION_VIEWS = 256;
export const MAX_REGION_VIEW_NAME_LENGTH = 80;
export const RegionCameraSchema = cameraFields.omit({ near: true, far: true }).refine(({ position, target }) => {
  const distanceSquared = position.reduce((sum, value, axis) => sum + (value - target[axis]) ** 2, 0);
  return Number.isFinite(distanceSquared) && distanceSquared > 0;
}, '区域视角的相机与观察目标须保持有效距离');
const RegionViewsSchema = z.array(z.object({
  id: z.uuidv4(),
  name: z.string().max(MAX_REGION_VIEW_NAME_LENGTH).refine((value) => value.trim().length > 0, '区域视角名称不能为空'),
  camera: RegionCameraSchema
}).strict()).max(MAX_REGION_VIEWS).superRefine((views, context) => {
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const [index, view] of views.entries()) {
    const id = view.id.toLowerCase();
    const name = normalizeName(view.name);
    if (ids.has(id)) context.addIssue({ code: 'custom', path: [index, 'id'], message: '区域视角 ID 重复' });
    if (names.has(name)) context.addIssue({ code: 'custom', path: [index, 'name'], message: '区域视角名称重复' });
    ids.add(id);
    names.add(name);
  }
});

const TextureBackgroundSchema = z.object({
  kind: z.enum(['equirectangular', 'cubemap']),
  assetId: Id,
  visible: z.boolean(),
  rotationYDegrees: finite,
  intensity: finite.min(0),
  blurriness: finite.min(0).max(1)
}).strict();

export const SkyBackgroundSchema = z.union([
  z.object({ kind: z.literal('none') }).strict(),
  z.object({ kind: z.literal('color'), visible: z.boolean(), color: z.string().regex(/^#[0-9a-f]{6}$/i) }).strict(),
  TextureBackgroundSchema,
  z.object({
    kind: z.literal('procedural'),
    visible: z.boolean(),
    turbidity: finite.min(0),
    rayleigh: finite.min(0),
    mieCoefficient: finite.min(0),
    mieDirectionalG: finite.min(-1).max(1),
    sunElevationDegrees: finite,
    sunAzimuthDegrees: finite,
    sunLightEntityId: Id.optional()
  }).strict()
]);

export const EnvironmentLightingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('off') }).strict(),
  z.object({ kind: z.literal('background'), intensity: finite.min(0), rotationYDegrees: finite }).strict(),
  z.object({ kind: z.literal('asset'), assetId: Id, intensity: finite.min(0), rotationYDegrees: finite }).strict()
]);

export const FogSettingsSchema = z.object({
  enabled: z.boolean(),
  kind: z.enum(['linear', 'exp2']),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  near: finite.min(0).max(100_000),
  far: finite.positive().max(1_000_000),
  density: finite.min(0).max(1)
}).strict().refine((fog) => fog.kind !== 'linear' || fog.far > fog.near, '线性雾远距必须大于近距');

export const BloomSettingsSchema = z.object({
  enabled: z.boolean(),
  strength: finite.min(0).max(3),
  radius: finite.min(0).max(2),
  threshold: finite.min(0).max(5)
}).strict();

export const EnvironmentSchema = z.object({
  modelAssetId: Id.nullable(),
  modelTransform: TransformSchema,
  modelVisible: z.boolean(),
  modelOpacity: finite.min(0).max(1),
  modelVariant: z.string().min(1).max(200).nullable(),
  background: SkyBackgroundSchema,
  illumination: EnvironmentLightingSchema,
  fog: FogSettingsSchema.optional()
}).strict().refine(
  (e) => e.illumination.kind !== 'background' || ['equirectangular', 'cubemap', 'procedural'].includes(e.background.kind),
  '环境照明不能引用空背景或纯色背景'
).refine((e) => e.modelVariant === null || e.modelAssetId !== null, '环境模型变体需要选择环境资源');

export const LightingRuleSchema = z.object({
  ruleId: Id,
  name,
  enabled: z.boolean(),
  field: z.enum(['name', 'kind', 'all']),
  value: z.string().max(200),
  category: z.enum(['static', 'dynamic', 'excluded'])
}).strict().refine((rule) => rule.field === 'all' ? rule.value === '' : rule.value.trim().length > 0, '灯光规则需要有效的匹配内容');

export const LightingOverrideSchema = z.object({
  entityId: Id.nullable(),
  partPath: z.string().regex(/^(?:0|[1-9]\d*)\/(?:0|[1-9]\d*)\/(?:0|[1-9]\d*)$/).max(1000).nullable(),
  assetVersion: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  category: z.enum(['static', 'dynamic', 'excluded'])
}).strict().refine((item) => (item.partPath === null) === (item.assetVersion === null), '部件例外必须同时指定部件路径和资源版本');

export const LightingSchema = z.object({
  ambientIntensity: finite.min(0),
  sceneLightsEnabled: z.boolean().optional(),
  shadows: z.boolean(),
  exposure: finite.min(0),
  preset: z.enum(['default', 'soft', 'bright', 'studio', 'daylight', 'warehouse-indoor', 'cyber-night', 'custom']),
  toneMapping: z.enum(['aces', 'agx', 'neutral']).optional(),
  shadowQuality: z.enum(['low', 'medium', 'high']).optional(),
  defaultIbl: z.boolean().optional(),
  groundStyle: z.enum(['none', 'grid', 'matte-shadow', 'concrete']).optional(),
  bloom: BloomSettingsSchema.optional(),
  rules: z.array(LightingRuleSchema).max(10_000),
  overrides: z.array(LightingOverrideSchema).max(100_000).default([]),
  bake: z.record(z.string(), JsonValueSchema).refine((value) => Object.keys(value).length === 0 || BakeResultSchema.safeParse(value).success, '烘焙设置格式无效')
}).strict().superRefine((settings, context) => {
  if (new Set(settings.rules.map((rule) => rule.ruleId)).size !== settings.rules.length) {
    context.addIssue({ code: 'custom', message: '灯光规则 ID 不能重复' });
  }
  const targets = settings.overrides.map((item) => `${item.entityId ?? 'environment'}:${item.partPath ?? 'root'}`);
  if (new Set(targets).size !== targets.length) {
    context.addIssue({ code: 'custom', message: '同一对象或部件不能有重复的灯光例外' });
  }
});

export const DeviceBindingSchema = z.object({
  bindingId: Id,
  deviceId: z.string().max(300),
  entityId: Id,
  topic: z.string().max(1000),
  deviceIdPath: z.string().max(300),
  statePath: z.string().max(300),
  positionPath: z.string().max(300),
  rotationPath: z.string().max(300),
  coordinateSpace: z.enum(['scene-meters', 'unknown']),
  ttlMs: z.number().int().min(1000).max(86_400_000).nullable(),
  timestampPath: z.string().max(300),
  timestampFormat: z.enum(['unix-ms', 'unix-s', 'iso-utc']),
  eventIdPath: z.string().max(300),
  sequencePath: z.string().max(300)
}).strict();

export const MqttSettingsSchema = z.object({
  enabled: z.boolean(),
  url: z.string().max(2000).refine((value) => {
    if (!value) return true;
    try {
      const parsed = new URL(value);
      return ['mqtt:', 'mqtts:', 'ws:', 'wss:'].includes(parsed.protocol) && Boolean(parsed.hostname) &&
        !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
    } catch {
      return false;
    }
  }, 'MQTT 地址必须有效且不能包含账号、密码、查询参数或片段'),
  username: z.string().max(500),
  credentialRef: Id.nullable(),
  subscriptions: z.array(z.string().min(1).max(1000)),
  bindings: z.array(DeviceBindingSchema),
  simulator: z.object({
    enabled: z.boolean(),
    deviceId: z.string().max(300),
    topic: z.string().max(1000),
    intervalMs: z.number().int().min(100).max(86_400_000)
  }).strict()
}).strict();

export const SceneDocumentSchema = z.object({
  format: z.literal('twin-studio/scene'),
  schemaVersion: z.literal(1),
  sceneId: Id,
  projectId: Id,
  revision: z.number().int().nonnegative().safe(),
  modifiedAt: z.string().refine((s) => Number.isFinite(Date.parse(s)), '场景修改时间无效'),
  coordinateSystem: z.literal('right-handed-y-up-meters'),
  folders: z.array(SceneFolderSchema),
  entities: z.array(SceneEntitySchema),
  camera: CameraSchema,
  regionViews: RegionViewsSchema.default(() => []),
  environment: EnvironmentSchema,
  lighting: LightingSchema,
  mqtt: MqttSettingsSchema,
  simulation: SimulationScenarioSchema.optional()
}).strict().superRefine((scene, context) => {
  if (scene.mqtt.username) {
    context.addIssue({ code: 'custom', message: '场景不能保存 MQTT 用户名，请使用本次凭据或本机安全凭据引用' });
  }
  const folders = new Map(scene.folders.map((folder) => [folder.folderId, folder]));
  const entities = new Set(scene.entities.map((entity) => entity.entityId));
  if (folders.size !== scene.folders.length || entities.size !== scene.entities.length) {
    context.addIssue({ code: 'custom', message: '场景中存在重复对象或文件夹 ID' });
  }
  const sky = scene.environment.background;
  if (sky.kind === 'procedural' && sky.sunLightEntityId &&
      !scene.entities.some((entity) => entity.entityId === sky.sunLightEntityId && entity.kind === 'directional-light')) {
    context.addIssue({ code: 'custom', path: ['environment', 'background', 'sunLightEntityId'], message: '程序化天空关联的太阳灯必须是当前场景中的方向光' });
  }
  for (const override of scene.lighting.overrides) {
    if (override.entityId !== null && !entities.has(override.entityId)) {
      context.addIssue({ code: 'custom', message: '灯光例外引用了不存在的场景对象' });
    }
  }
  for (const folder of scene.folders) {
    const visited = new Set<string>([folder.folderId]);
    let parent = folder.parentFolderId;
    while (parent !== null) {
      const item = folders.get(parent);
      if (!item || visited.has(parent)) {
        context.addIssue({ code: 'custom', message: `文件夹 ${folder.name} 的父级无效或形成循环` });
        break;
      }
      visited.add(parent);
      parent = item.parentFolderId;
    }
  }
  for (const entity of scene.entities) {
    if (entity.folderId && !folders.has(entity.folderId)) {
      context.addIssue({ code: 'custom', message: `对象 ${entity.name} 引用了不存在的文件夹` });
    }
    if (entity.kind === 'patrol-route') {
      const route = PatrolRouteParametersSchema.safeParse(entity.parameters);
      if (!route.success) context.addIssue({ code: 'custom', message: `巡检路线 ${entity.name} 的参数无效：${route.error.issues[0]?.message ?? '数据错误'}` });
    }
    if (entity.kind === 'model-generator') {
      const generator = ModelGeneratorParametersSchema.safeParse(entity.parameters);
      if (!entity.assetId || !generator.success) context.addIssue({ code: 'custom', message: `模型生成器 ${entity.name} 需要模型资源和有效的字段配置` });
    }
  }
  for (const binding of scene.mqtt.bindings) {
    if (!entities.has(binding.entityId)) {
      context.addIssue({ code: 'custom', message: `设备绑定 ${binding.deviceId} 引用了不存在的对象` });
    }
  }
  if (scene.simulation) {
    for (const [index, rule] of scene.simulation.rules.entries()) {
      if (!entities.has(rule.entityId)) {
        context.addIssue({ code: 'custom', path: ['simulation', 'rules', index, 'entityId'], message: `仿真规则 ${rule.name} 引用了不存在的对象` });
      }
      if (rule.kind === 'agv-path' && rule.routeEntityId && !entities.has(rule.routeEntityId)) {
        context.addIssue({ code: 'custom', path: ['simulation', 'rules', index, 'routeEntityId'], message: `仿真路径规则 ${rule.name} 引用了不存在的路径对象` });
      }
      if (rule.kind === 'conveyor-flow' && rule.generatorEntityId && !entities.has(rule.generatorEntityId)) {
        context.addIssue({ code: 'custom', path: ['simulation', 'rules', index, 'generatorEntityId'], message: `仿真输送规则 ${rule.name} 引用了不存在的生成器对象` });
      }
    }
    for (const [index, fault] of scene.simulation.faults.entries()) {
      if (fault.targetEntityId && !entities.has(fault.targetEntityId)) {
        context.addIssue({ code: 'custom', path: ['simulation', 'faults', index, 'targetEntityId'], message: `仿真故障触发器 ${fault.name} 引用了不存在的对象` });
      }
    }
  }
});

export const ProjectDocumentSchema = z.object({
  format: z.literal('twin-studio/project'),
  schemaVersion: z.literal(1),
  projectId: Id,
  name,
  revision: z.number().int().nonnegative().safe(),
  defaultSceneId: Id.nullable(),
  assetManifest: z.literal('assets/manifest.json'),
  scenes: z.array(z.object({ sceneId: Id, name, path: relativePath, order: z.number().int().nonnegative() }).strict())
}).strict().superRefine((project, context) => {
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const scene of project.scenes) {
    const normalized = normalizeName(scene.name);
    if (ids.has(scene.sceneId) || names.has(normalized)) {
      context.addIssue({ code: 'custom', message: '项目包含重复场景 ID 或名称' });
    }
    if (scene.path !== `scenes/${scene.sceneId}/scene.json`) {
      context.addIssue({ code: 'custom', message: `场景 ${scene.name} 的路径无效` });
    }
    ids.add(scene.sceneId);
    names.add(normalized);
  }
  if (project.defaultSceneId && !ids.has(project.defaultSceneId)) {
    context.addIssue({ code: 'custom', message: '启动场景不在项目中' });
  }
});

export const ProjectAssetSchema = z.object({
  assetId: Id,
  name,
  kind: z.enum(['model', 'environment', 'skybox', 'image', 'dxf', 'script', 'bake']),
  entry: relativePath,
  files: z.array(z.object({ path: relativePath, sha256: z.string().regex(/^[a-f0-9]{64}$/), size: z.number().int().nonnegative().safe() }).strict()).min(1),
  createdAt: z.string().refine((s) => Number.isFinite(Date.parse(s)), '资源创建时间无效'),
  sourceUnit: z.enum(['m', 'cm', 'mm']),
  metadata: z.record(z.string(), JsonValueSchema)
}).strict().superRefine((asset, context) => {
  const prefix = `assets/packages/${asset.assetId}/`;
  if (!asset.files.every((file) => file.path.startsWith(prefix)) || !asset.files.some((file) => file.path === asset.entry)) {
    context.addIssue({ code: 'custom', message: `资源 ${asset.name} 的文件路径或入口无效` });
  }
  if (new Set(asset.files.map((file) => file.path)).size !== asset.files.length) {
    context.addIssue({ code: 'custom', message: `资源 ${asset.name} 包含重复文件路径` });
  }
});

export const AssetManifestSchema = z.object({
  format: z.literal('twin-studio/assets'),
  schemaVersion: z.literal(1),
  projectId: Id,
  revision: z.number().int().nonnegative().safe(),
  assets: z.array(ProjectAssetSchema)
}).strict().refine((manifest) => new Set(manifest.assets.map((asset) => asset.assetId)).size === manifest.assets.length, '资源 ID 重复');

export const SceneDraftSchema = z.object({
  format: z.literal('twin-studio/scene-draft'),
  schemaVersion: z.literal(1),
  savedAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  sceneName: name,
  scene: SceneDocumentSchema,
  assets: z.array(ProjectAssetSchema).max(50_000),
  missingAssetIds: z.array(z.string().max(2048)).max(50_000)
}).strict().superRefine((draft, context) => {
  const assets = new Set(draft.assets.map((asset) => asset.assetId.toLowerCase()));
  const missing = new Set(draft.missingAssetIds.map((id) => id.toLowerCase()));
  if (assets.size !== draft.assets.length || missing.size !== draft.missingAssetIds.length || [...missing].some((id) => assets.has(id))) {
    context.addIssue({ code: 'custom', message: '草稿包含重复或冲突的资源 ID' });
  }
});

export const HistorySettingsSchema = z.object({
  localEnabled: z.boolean(),
  recordSimulation: z.boolean(),
  recordSceneVersions: z.boolean(),
  retentionDays: z.number().int().positive().nullable()
}).strict();

export const HistoryAuditCursorSchema = z.object({
  timeUtcMs: z.number().int().safe(),
  auditId: z.number().int().positive().safe()
}).strict();

export const HistoryQuerySchema = z.object({
  projectId: Id,
  sceneId: Id,
  startUtcMs: z.number().int().safe(),
  endUtcMsExclusive: z.number().int().safe(),
  deviceIds: z.array(z.string().min(1).max(300)).max(10_000).optional()
}).strict().refine((query) => query.startUtcMs < query.endUtcMsExclusive, '历史查询的结束时间必须晚于开始时间');

export function normalizeName(value: string): string {
  return value.trim().normalize('NFC').toLowerCase();
}

export function identityTransform(): TransformData {
  return { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] };
}

export const DEFAULT_BLOOM_SETTINGS: Readonly<BloomSettings> = {
  enabled: false,
  strength: 0.35,
  radius: 0.4,
  threshold: 0.9
};

export const DEFAULT_FOG_SETTINGS: Readonly<FogSettings> = {
  enabled: false,
  kind: 'exp2',
  color: '#1e2c3a',
  near: 20,
  far: 180,
  density: 0.004
};

export interface LightingVisualPresetConfig {
  label: string;
  ambientIntensity: number;
  sceneLightsEnabled: boolean;
  exposure: number;
  shadows: boolean;
  toneMapping: ToneMappingMode;
  shadowQuality: ShadowQuality;
  defaultIbl: boolean;
  groundStyle: GroundStyle;
  bloom: BloomSettings;
}

export const LIGHTING_VISUAL_PRESETS: Record<Exclude<LightingPreset, 'custom'>, LightingVisualPresetConfig> = {
  default: {
    label: '标准均衡',
    ambientIntensity: 0.8,
    sceneLightsEnabled: true,
    exposure: 1,
    shadows: true,
    toneMapping: 'aces',
    shadowQuality: 'high',
    defaultIbl: true,
    groundStyle: 'grid',
    bloom: { ...DEFAULT_BLOOM_SETTINGS }
  },
  soft: {
    label: '柔和漫射',
    ambientIntensity: 0.65,
    sceneLightsEnabled: true,
    exposure: 1,
    shadows: false,
    toneMapping: 'neutral',
    shadowQuality: 'medium',
    defaultIbl: true,
    groundStyle: 'matte-shadow',
    bloom: { ...DEFAULT_BLOOM_SETTINGS }
  },
  bright: {
    label: '高明通透',
    ambientIntensity: 1.15,
    sceneLightsEnabled: true,
    exposure: 1.1,
    shadows: true,
    toneMapping: 'aces',
    shadowQuality: 'high',
    defaultIbl: true,
    groundStyle: 'concrete',
    bloom: { ...DEFAULT_BLOOM_SETTINGS }
  },
  studio: {
    label: '展厅棚拍',
    ambientIntensity: 0.9,
    sceneLightsEnabled: true,
    exposure: 1.05,
    shadows: true,
    toneMapping: 'agx',
    shadowQuality: 'high',
    defaultIbl: true,
    groundStyle: 'matte-shadow',
    bloom: { enabled: true, strength: 0.25, radius: 0.35, threshold: 0.95 }
  },
  daylight: {
    label: '户外晴昼',
    ambientIntensity: 1.0,
    sceneLightsEnabled: true,
    exposure: 1.05,
    shadows: true,
    toneMapping: 'agx',
    shadowQuality: 'high',
    defaultIbl: true,
    groundStyle: 'concrete',
    bloom: { ...DEFAULT_BLOOM_SETTINGS }
  },
  'warehouse-indoor': {
    label: '工业仓储室',
    ambientIntensity: 0.85,
    sceneLightsEnabled: true,
    exposure: 1.0,
    shadows: true,
    toneMapping: 'agx',
    shadowQuality: 'high',
    defaultIbl: true,
    groundStyle: 'concrete',
    bloom: { enabled: false, strength: 0.25, radius: 0.35, threshold: 0.92 }
  },
  'cyber-night': {
    label: '夜视数字孪生',
    ambientIntensity: 0.45,
    sceneLightsEnabled: true,
    exposure: 1.15,
    shadows: true,
    toneMapping: 'aces',
    shadowQuality: 'high',
    defaultIbl: true,
    groundStyle: 'grid',
    bloom: { enabled: true, strength: 0.55, radius: 0.5, threshold: 0.78 }
  }
};

export interface ResolvedLightingVisualSettings {
  toneMapping: ToneMappingMode;
  shadowQuality: ShadowQuality;
  defaultIbl: boolean;
  groundStyle: GroundStyle;
  bloom: BloomSettings;
}

export function resolveLightingVisualSettings(lighting: SceneLightingSettings): ResolvedLightingVisualSettings {
  const presetConfig = lighting.preset !== 'custom' ? LIGHTING_VISUAL_PRESETS[lighting.preset] : LIGHTING_VISUAL_PRESETS.default;
  return {
    toneMapping: lighting.toneMapping ?? presetConfig.toneMapping,
    shadowQuality: lighting.shadowQuality ?? presetConfig.shadowQuality,
    defaultIbl: lighting.defaultIbl ?? presetConfig.defaultIbl,
    groundStyle: lighting.groundStyle ?? presetConfig.groundStyle,
    bloom: lighting.bloom ? { ...lighting.bloom } : { ...presetConfig.bloom }
  };
}

export function resolveEnvironmentFogSettings(environment: SceneEnvironmentSettings): FogSettings {
  return environment.fog ? { ...environment.fog } : { ...DEFAULT_FOG_SETTINGS };
}

export function createEmptyScene(projectId: string, sceneId: string): SceneDocument {
  return {
    format: 'twin-studio/scene', schemaVersion: 1, sceneId, projectId, revision: 0,
    modifiedAt: new Date().toISOString(), coordinateSystem: 'right-handed-y-up-meters',
    folders: [], entities: [],
    camera: { projection: 'perspective', position: [10, 8, 10], target: [0, 0, 0], fov: 50, near: 0.1, far: 2000, zoom: 1 },
    regionViews: [],
    environment: {
      modelAssetId: null, modelTransform: identityTransform(), modelVisible: true, modelOpacity: 1, modelVariant: null,
      background: { kind: 'color', visible: true, color: '#263b4b' }, illumination: { kind: 'off' }
    },
    lighting: { ambientIntensity: 0.8, shadows: true, exposure: 1, preset: 'default', rules: [], overrides: [], bake: {} },
    mqtt: { enabled: false, url: '', username: '', credentialRef: null, subscriptions: [], bindings: [], simulator: { enabled: false, deviceId: '', topic: '', intervalMs: 1000 } }
  };
}
