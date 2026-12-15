import { dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { freemem } from 'node:os';
import path from 'node:path';
import { BakeResultSchema } from '../../../shared/bake';
import { IPC } from '../../../shared/channels';
import { ApplicationError } from '../../../shared/errors';
import { SceneDocumentSchema, SceneDraftSchema, createEmptyScene, normalizeName } from '../../../shared/schema';
import type { AssetManifest, JsonValue, ProjectAsset, SceneDocument, SceneDraft, SceneListItem, SceneLoadEstimate, SceneSummary } from '../../../shared/types';
import type { MainServicesContext } from '../../context';
import { atomicWrite, canonicalDirectory, cleanName, digest, digestFile, ensureProjectDirectory, isMissing, jsonBytes, linkOrCopyFile, parseJson, projectPath, readProjectFile } from '../../util/files';
import { imageDimensions } from '../../util/images';
import { rejectEmbeddedMqttCredentials, requireExplicitBindingTtl } from '../../util/scene-validation';
import { containsAssetId, referencedAssetIds } from '../../util/asset-references';
import { pathsOverlap } from '../export/files';
import { ProjectManager, type OpenProject } from '../projects';
import { assetIdentity, copyImportedAssets, inspectImportedAssets, verifyImportFiles, verifyImportSource } from './import-assets';

function sceneSummary(project: OpenProject, sceneId: string): SceneSummary {
  const summary = project.session.project.scenes.find((scene) => scene.sceneId === sceneId);
  if (!summary) throw new ApplicationError('SCENE_NOT_FOUND', '场景不属于当前项目。');
  return summary;
}

function uniqueName(project: OpenProject, raw: string, exceptId?: string): string {
  const name = cleanName(raw);
  if (project.session.project.scenes.some((scene) => scene.sceneId !== exceptId && normalizeName(scene.name) === normalizeName(name))) {
    throw new ApplicationError('DUPLICATE_SCENE_NAME', '项目中已有同名场景。');
  }
  return name;
}

export function sceneAssetIds(document: SceneDocument): Set<string> { return referencedAssetIds(document); }

export async function readScene(project: OpenProject, sceneId: string, requireUnchanged = false): Promise<SceneDocument> {
  const summary = sceneSummary(project, sceneId);
  const bytes = await readProjectFile(project.session.rootPath, summary.path);
  const currentHash = digest(bytes);
  const previousHash = project.sceneHashes.get(sceneId);
  if (requireUnchanged && (!previousHash || previousHash !== currentHash)) throw new ApplicationError('FILE_CONFLICT', `场景 ${summary.name} 已在外部更改，请重新加载。`, undefined, true);
  const raw = parseJson(bytes, `场景 ${summary.name}`);
  rejectEmbeddedMqttCredentials(raw);
  requireExplicitBindingTtl(raw);
  const result = SceneDocumentSchema.safeParse(raw);
  if (!result.success || result.data.projectId !== project.session.project.projectId || result.data.sceneId !== sceneId) {
    throw new ApplicationError('INVALID_SCENE', `场景 ${summary.name} 格式无效或不属于当前项目。`, result.success ? undefined : result.error.message);
  }
  project.sceneHashes.set(sceneId, currentHash);
  project.sceneMetadata.set(sceneId, { hash: currentHash, modifiedAt: result.data.modifiedAt });
  return result.data;
}

export async function validateAssets(project: OpenProject, manifest: AssetManifest, scene: SceneDocument, allowUnavailableBake = false): Promise<void> {
  const assets = new Map(manifest.assets.map((asset) => [asset.assetId, asset]));
  const needed = sceneAssetIds(scene);
  const bakeId = Object.keys(scene.lighting.bake).length ? BakeResultSchema.parse(scene.lighting.bake).assetId : null;
  for (const id of needed) {
    if (allowUnavailableBake && id === bakeId) continue;
    const asset = assets.get(id);
    if (!asset) throw new ApplicationError('MISSING_ASSET', '场景或资源引用了当前项目中不存在的资源。', id);
    for (const dependency of referencedAssetIds(asset.metadata)) needed.add(dependency);
    for (const file of asset.files) {
      try {
        const resolved = await projectPath(project.session.rootPath, file.path);
        if (!(await fs.lstat(resolved)).isFile()) throw new Error('不是普通文件');
        const contents = await digestFile(resolved);
        if (contents.sha256 !== file.sha256 || contents.size !== file.size) throw new Error('内容与资源清单不一致');
      } catch (error) {
        throw new ApplicationError('MISSING_ASSET_FILE', `资源 ${asset.name} 的文件不可用或已更改。`, error instanceof Error ? error.message : file.path);
      }
    }
  }
  if (bakeId && !allowUnavailableBake) {
    const bake = BakeResultSchema.parse(scene.lighting.bake);
    const asset = assets.get(bake.assetId);
    const files = new Set(asset?.files.map((file) => file.path) ?? []);
    if (!asset || asset.kind !== 'bake' || bake.targets.some((target) => !files.has(target.uvFile) || !files.has(target.lightMapFile))) {
      throw new ApplicationError('INVALID_BAKE_ASSET', '烘焙结果引用的资源类型或文件不匹配。');
    }
  }
  for (const entity of scene.entities) {
    if (entity.kind === 'model' && entity.parameters.scriptAssetId !== undefined) {
      const script = typeof entity.parameters.scriptAssetId === 'string' ? assets.get(entity.parameters.scriptAssetId) : undefined;
      if (!script || script.kind !== 'script') throw new ApplicationError('INVALID_MODEL_SCRIPT', '模型参数脚本必须引用项目内的脚本资源。');
    }
    if (entity.kind !== 'model-generator') continue;
    const asset = entity.assetId ? assets.get(entity.assetId) : undefined;
    if (!asset || asset.kind !== 'model' || !/\.(glb|gltf)$/i.test(asset.entry)) throw new ApplicationError('INVALID_GENERATOR_MODEL', '模型生成器必须引用项目中的 GLB/glTF 模型资源。');
  }
  const modelId = scene.environment.modelAssetId;
  if (modelId) {
    const asset = assets.get(modelId)!;
    if (!['model', 'environment'].includes(asset.kind) || !/\.(glb|gltf)$/i.test(asset.entry)) throw new ApplicationError('INVALID_ENVIRONMENT_MODEL', '环境模型必须引用当前项目中的 GLB/glTF 资源。');
  }
  const validateTexture = async (id: string, layout: 'cubemap' | 'equirectangular'): Promise<void> => {
    const asset = assets.get(id)!;
    if (!['environment', 'skybox', 'image'].includes(asset.kind)) throw new ApplicationError('INVALID_SKYBOX', '天空或环境照明引用的资源不是图片。');
    const fileSet = new Set(asset.files.map((file) => file.path));
    if (layout === 'cubemap') {
      const faces = asset.metadata.faces;
      if (!faces || Array.isArray(faces) || typeof faces !== 'object') throw new ApplicationError('INVALID_SKYBOX', '立方天空缺少六面文件。');
      const values = ['px', 'nx', 'py', 'ny', 'pz', 'nz'].map((face) => faces[face]);
      if (!values.every((entry): entry is string => typeof entry === 'string' && fileSet.has(entry)) || new Set(values).size !== 6) throw new ApplicationError('INVALID_SKYBOX', '立方天空六面不完整或不属于此资源。');
      const paths = values as string[];
      const formats = paths.map((entry) => path.extname(entry).toLowerCase().replace('.jpeg', '.jpg'));
      if (!(formats.every((format) => format === '.hdr') || formats.every((format) => ['.jpg', '.png', '.webp'].includes(format)))) throw new ApplicationError('INVALID_SKYBOX', '立方天空六面必须全部为普通图片或全部为 HDR。');
      let expected: { width: number; height: number } | null = null;
      for (const entry of paths) {
        const size = await imageDimensions(await projectPath(project.session.rootPath, entry));
        if (size.width !== size.height || (expected && (size.width !== expected.width || size.height !== expected.height))) throw new ApplicationError('INVALID_SKYBOX', '立方天空六面必须为相同尺寸的正方形。');
        expected = size;
      }
    } else {
      if (asset.metadata.faces || !/\.(hdr|exr|png|jpe?g|webp)$/i.test(asset.entry)) throw new ApplicationError('INVALID_SKYBOX', '全景天空需要单张受支持的图片资源。');
      await imageDimensions(await projectPath(project.session.rootPath, asset.entry));
    }
  };
  const background = scene.environment.background;
  if (background.kind === 'cubemap' || background.kind === 'equirectangular') await validateTexture(background.assetId, background.kind);
  const illumination = scene.environment.illumination;
  if (illumination.kind === 'asset') await validateTexture(illumination.assetId, assets.get(illumination.assetId)?.metadata.faces ? 'cubemap' : 'equirectangular');
}

function copyScene(source: SceneDocument, projectId: string, sceneId: string): SceneDocument {
  // 未知组件没有公开的引用契约时不能保证复制后仍指向正确对象。
  if (source.entities.some((entity) => Object.keys(entity.components).length > 0)) {
    throw new ApplicationError('UNSUPPORTED_COMPONENT_COPY', '场景包含未知组件，无法安全重映射内部引用。');
  }
  const folders = new Map(source.folders.map((folder) => [folder.folderId, randomUUID()]));
  const entities = new Map(source.entities.map((entity) => [entity.entityId, randomUUID()]));
  const bindings = new Map(source.mqtt.bindings.map((binding) => [binding.bindingId, randomUUID()]));
  if (bindings.size !== source.mqtt.bindings.length) throw new ApplicationError('UNSUPPORTED_SCENE_REFERENCE', '场景包含重复的设备绑定 ID，无法安全复制。');
  const simulationRules = new Map((source.simulation?.rules ?? []).map((rule) => [rule.ruleId.toLowerCase(), randomUUID()]));
  if (simulationRules.size !== (source.simulation?.rules.length ?? 0)) {
    throw new ApplicationError('UNSUPPORTED_SCENE_REFERENCE', '场景包含重复的仿真规则 ID，无法安全复制。');
  }
  const simulationFaults = new Map((source.simulation?.faults ?? []).map((fault) => [fault.faultId.toLowerCase(), randomUUID()]));
  if (simulationFaults.size !== (source.simulation?.faults.length ?? 0)) {
    throw new ApplicationError('UNSUPPORTED_SCENE_REFERENCE', '场景包含重复的仿真故障 ID，无法安全复制。');
  }
  const simulationEntities = new Map(source.entities.map((entity) => [entity.entityId.toLowerCase(), entities.get(entity.entityId)!]));
  const resolveSimulationEntity = (id: string): string | undefined => entities.get(id) ?? simulationEntities.get(id.toLowerCase());
  const sceneIds = new Map([[source.sceneId, sceneId]]);
  const projectIds = new Map([[source.projectId, projectId]]);
  const internalIds = [...folders.keys(), ...entities.keys(), ...bindings.keys(), ...simulationRules.keys(), ...simulationFaults.keys(), source.sceneId];
  if (source.projectId !== projectId) internalIds.push(source.projectId);
  const remapJson = (value: JsonValue, key = ''): JsonValue => {
    if (typeof value === 'string') {
      // 资源 ID 属于共享资源，不能因数值与对象 ID 偶然相同而改写。
      if (/assetids?$/i.test(key)) return value;
      let map: Map<string, string> | undefined;
      if (/entityids?$/i.test(key)) map = entities;
      else if (/folderids?$/i.test(key)) map = folders;
      else if (/bindingids?$/i.test(key)) map = bindings;
      else if (/ruleids?$/i.test(key)) map = simulationRules;
      else if (/faultids?$/i.test(key)) map = simulationFaults;
      else if (/sceneids?$/i.test(key)) map = sceneIds;
      else if (/projectids?$/i.test(key)) map = projectIds;
      if (map === simulationRules || map === simulationFaults) {
        const mapped = map.get(value.toLowerCase());
        if (mapped) return mapped;
      } else if (map?.has(value)) {
        return map.get(value)!;
      }
      if (internalIds.some((id) => value.toLowerCase().includes(id.toLowerCase()))) throw new ApplicationError('UNSUPPORTED_SCENE_REFERENCE', '场景包含无法安全重映射的内部 ID。');
      if (map && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value)) throw new ApplicationError('UNSUPPORTED_SCENE_REFERENCE', '场景引用了未知的内部对象。');
      return value;
    }
    if (Array.isArray(value)) return value.map((item) => remapJson(item, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([childKey, item]) => [childKey, remapJson(item, childKey)]));
    return value;
  };
  const candidate: SceneDocument = {
    ...structuredClone(source), projectId, sceneId, revision: 0, modifiedAt: new Date().toISOString(),
    folders: source.folders.map((folder) => ({ ...folder, folderId: folders.get(folder.folderId)!, parentFolderId: folder.parentFolderId ? folders.get(folder.parentFolderId)! : null })),
    entities: source.entities.map((entity) => ({ ...structuredClone(entity), entityId: entities.get(entity.entityId)!, folderId: entity.folderId ? folders.get(entity.folderId)! : null, parameters: remapJson(entity.parameters) as Record<string, JsonValue> })),
    environment: {
      ...structuredClone(source.environment),
      background: source.environment.background.kind === 'procedural' && source.environment.background.sunLightEntityId
        ? { ...source.environment.background, sunLightEntityId: entities.get(source.environment.background.sunLightEntityId)! }
        : structuredClone(source.environment.background)
    },
    lighting: {
      ...structuredClone(source.lighting),
      rules: structuredClone(source.lighting.rules),
      overrides: source.lighting.overrides.map((item) => ({ ...item, entityId: item.entityId === null ? null : entities.get(item.entityId)! })),
      bake: remapJson(source.lighting.bake) as Record<string, JsonValue>
    },
    mqtt: { ...structuredClone(source.mqtt), credentialRef: null, bindings: source.mqtt.bindings.map((binding) => ({ ...binding, bindingId: bindings.get(binding.bindingId)!, entityId: entities.get(binding.entityId)! })) },
    ...(source.simulation ? {
      simulation: {
        ...structuredClone(source.simulation),
        rules: source.simulation.rules.map((rule) => {
          const remappedRuleId = simulationRules.get(rule.ruleId.toLowerCase())!;
          const mappedEntityId = resolveSimulationEntity(rule.entityId);
          if (!mappedEntityId) throw new ApplicationError('UNSUPPORTED_SCENE_REFERENCE', '仿真规则引用了不存在的场景对象。');
          if (rule.kind === 'agv-path') {
            const routeEntityId = rule.routeEntityId ? resolveSimulationEntity(rule.routeEntityId) : undefined;
            if (rule.routeEntityId && !routeEntityId) throw new ApplicationError('UNSUPPORTED_SCENE_REFERENCE', '仿真路径规则引用了不存在的路径对象。');
            return { ...structuredClone(rule), ruleId: remappedRuleId, entityId: mappedEntityId, ...(routeEntityId ? { routeEntityId } : {}) };
          }
          if (rule.kind === 'conveyor-flow') {
            const generatorEntityId = rule.generatorEntityId ? resolveSimulationEntity(rule.generatorEntityId) : undefined;
            if (rule.generatorEntityId && !generatorEntityId) throw new ApplicationError('UNSUPPORTED_SCENE_REFERENCE', '仿真输送规则引用了不存在的生成器对象。');
            return { ...structuredClone(rule), ruleId: remappedRuleId, entityId: mappedEntityId, ...(generatorEntityId ? { generatorEntityId } : {}) };
          }
          if (rule.kind === 'scanner-gate') {
            const conveyorRuleId = rule.conveyorRuleId ? simulationRules.get(rule.conveyorRuleId.toLowerCase()) : undefined;
            if (rule.conveyorRuleId && !conveyorRuleId) throw new ApplicationError('UNSUPPORTED_SCENE_REFERENCE', '扫描门规则引用了不存在的输送线规则。');
            return { ...structuredClone(rule), ruleId: remappedRuleId, entityId: mappedEntityId, ...(conveyorRuleId ? { conveyorRuleId } : {}) };
          }
          return { ...structuredClone(rule), ruleId: remappedRuleId, entityId: mappedEntityId };
        }),
        faults: source.simulation.faults.map((fault) => {
          const targetRuleId = fault.targetRuleId ? simulationRules.get(fault.targetRuleId.toLowerCase()) : undefined;
          if (fault.targetRuleId && !targetRuleId) throw new ApplicationError('UNSUPPORTED_SCENE_REFERENCE', '仿真故障触发器引用了不存在的规则。');
          const targetEntityId = fault.targetEntityId ? resolveSimulationEntity(fault.targetEntityId) : undefined;
          if (fault.targetEntityId && !targetEntityId) throw new ApplicationError('UNSUPPORTED_SCENE_REFERENCE', '仿真故障触发器引用了不存在的对象。');
          return {
            ...structuredClone(fault),
            faultId: simulationFaults.get(fault.faultId.toLowerCase())!,
            ...(targetRuleId ? { targetRuleId } : {}),
            ...(targetEntityId ? { targetEntityId } : {})
          };
        })
      }
    } : {})
  };
  const result = SceneDocumentSchema.safeParse(candidate);
  if (!result.success) throw new ApplicationError('INVALID_SCENE', '复制后的场景未通过校验。', result.error.message);
  return result.data;
}

async function addScene(manager: ProjectManager, project: OpenProject, document: SceneDocument, rawName: string, operation: string, setAsDefault = false): Promise<SceneDocument> {
  manager.requireWritable(project);
  const current = await manager.readProject(project);
  const name = uniqueName(project, rawName);
  const parsed = SceneDocumentSchema.safeParse(document);
  if (!parsed.success || parsed.data.projectId !== current.projectId || current.scenes.some((scene) => scene.sceneId === parsed.data.sceneId)) {
    throw new ApplicationError('INVALID_SCENE', '新场景无效或 ID 已存在。', parsed.success ? undefined : parsed.error.message);
  }
  const relative = `scenes/${document.sceneId}/scene.json`;
  const transaction = await manager.beginTransaction(project, operation, { sceneId: document.sceneId, name, scenePath: relative, order: current.scenes.length, baseRevision: current.revision, setAsDefault });
  const bytes = jsonBytes(parsed.data);
  const hash = await atomicWrite(project.session.rootPath, relative, bytes, null);
  const scenes = [...current.scenes].sort((a, b) => a.order - b.order).map((scene, order) => ({ ...scene, order }));
  scenes.push({ sceneId: document.sceneId, name, path: relative, order: scenes.length });
  await manager.updateProject(project, { ...current, scenes, defaultSceneId: setAsDefault ? document.sceneId : current.defaultSceneId }, current.revision);
  project.sceneHashes.set(document.sceneId, hash);
  project.sceneMetadata.set(document.sceneId, { hash, modifiedAt: parsed.data.modifiedAt });
  await manager.finishTransaction(project, transaction);
  return parsed.data;
}

function importName(project: OpenProject, rawName: string): string {
  const base = cleanName(rawName || '导入场景');
  if (!project.session.project.scenes.some((scene) => normalizeName(scene.name) === normalizeName(base))) return base;
  for (let index = 2; index < 100_000; index += 1) {
    const suffix = ` (${index})`;
    const candidate = `${base.slice(0, 200 - suffix.length)}${suffix}`;
    if (!project.session.project.scenes.some((scene) => normalizeName(scene.name) === normalizeName(candidate))) return candidate;
  }
  throw new ApplicationError('DUPLICATE_SCENE_NAME', '无法为导入场景分配唯一名称。');
}

function draftAssets(scene: SceneDocument, cached: ProjectAsset[]): { assets: ProjectAsset[]; missingAssetIds: string[] } {
  const byId = new Map(cached.map((asset) => [asset.assetId.toLowerCase(), asset]));
  if (byId.size !== cached.length) throw new ApplicationError('INVALID_ASSET_MANIFEST', '当前资源列表包含冲突的资源 ID。');
  const wanted = sceneAssetIds(scene);
  for (const asset of cached) if (containsAssetId(scene, asset.assetId)) wanted.add(asset.assetId);
  const assets: ProjectAsset[] = [];
  const missingAssetIds: string[] = [];
  const visited = new Set<string>();
  for (const id of wanted) {
    const key = id.toLowerCase();
    if (visited.has(key)) continue;
    visited.add(key);
    const asset = byId.get(key);
    if (!asset) { missingAssetIds.push(id); continue; }
    assets.push(asset);
    for (const dependency of referencedAssetIds(asset.metadata)) wanted.add(dependency);
  }
  return { assets, missingAssetIds };
}

function parseDraft(bytes: Buffer): SceneDraft {
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown; }
  catch (error) { throw new ApplicationError('INVALID_DRAFT', '场景草稿不是有效的 UTF-8 JSON。', error instanceof Error ? error.message : String(error)); }
  const pending: Array<{ value: unknown; depth: number }> = [{ value: raw, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (++count > 2_000_000 || item.depth > 64) throw new ApplicationError('INVALID_DRAFT', '场景草稿结构过大或嵌套过深。');
    if (!item.value || typeof item.value !== 'object') continue;
    for (const [key, value] of Object.entries(item.value)) {
      if (!Array.isArray(item.value) && ['__proto__', 'prototype', 'constructor'].includes(key.toLowerCase())) throw new ApplicationError('INVALID_DRAFT', '场景草稿包含不安全的对象键。');
      pending.push({ value, depth: item.depth + 1 });
    }
  }
  rejectEmbeddedMqttCredentials(raw && typeof raw === 'object' && 'scene' in raw ? raw.scene : null);
  requireExplicitBindingTtl(raw && typeof raw === 'object' && 'scene' in raw ? raw.scene : null);
  const result = SceneDraftSchema.safeParse(raw);
  if (!result.success) throw new ApplicationError('INVALID_DRAFT', '场景草稿格式无效或版本不受支持。', result.error.message);
  return result.data;
}

async function writeDraftExclusive(parent: string, target: string, bytes: Buffer): Promise<string | null> {
  try {
    await fs.lstat(target);
    throw new ApplicationError('DRAFT_TARGET_EXISTS', '目标文件已存在，未覆盖；请选择新文件名。', target);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const stage = path.join(parent, `.twin-scene-draft-${randomUUID()}.tmp`);
  let handle: fs.FileHandle;
  try { handle = await fs.open(stage, 'wx', 0o600); }
  catch (error) { throw new ApplicationError('DRAFT_BACKUP_FAILED', '无法创建草稿暂存文件。', error instanceof Error ? error.message : String(error)); }
  let written: { dev: number; ino: number; size: number; mtimeMs: number };
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    written = await handle.stat();
  } catch (error) {
    let closeError = '';
    try { await handle.close(); } catch (failure) { closeError = `；关闭暂存文件失败：${failure instanceof Error ? failure.message : String(failure)}`; }
    throw new ApplicationError('DRAFT_BACKUP_FAILED', '草稿未能完整写入；未覆盖目标。', `暂存文件：${stage}；${error instanceof Error ? error.message : String(error)}${closeError}`);
  }
  try { await handle.close(); }
  catch (error) { throw new ApplicationError('DRAFT_BACKUP_FAILED', '无法关闭草稿暂存文件；未覆盖目标。', `暂存文件：${stage}；${error instanceof Error ? error.message : String(error)}`); }
  let created = false;
  try {
    await linkOrCopyFile(
      stage,
      target,
      { dev: written.dev, ino: written.ino, size: bytes.length, mtimeMs: written.mtimeMs },
      { onCreated: () => { created = true; } }
    );
  } catch (error) {
    if (created) {
      throw new ApplicationError('DRAFT_OUTPUT_UNCERTAIN', '草稿目标已创建，但无法确认其内容，请检查。', `目标：${target}；暂存文件：${stage}；${error instanceof Error ? error.message : String(error)}`);
    }
    throw new ApplicationError('DRAFT_BACKUP_FAILED', '无法安全创建草稿目标，未覆盖已有文件。', `暂存文件：${stage}；${error instanceof Error ? error.message : String(error)}`);
  }
  try { await fs.unlink(stage); return null; }
  catch { return stage; }
}

export function registerSceneServices(context: MainServicesContext, manager: ProjectManager): void {
  context.handle(IPC.scenesList, (projectId: string) => manager.run(async (): Promise<SceneListItem[]> => {
    const project = manager.getOpenProject(projectId);
    const document = await manager.readProject(project);
    const items: SceneListItem[] = [];
    for (const summary of [...document.scenes].sort((a, b) => a.order - b.order)) {
      let modifiedAt: string | null = null;
      try {
        const bytes = await readProjectFile(project.session.rootPath, summary.path);
        const hash = digest(bytes);
        const cached = project.sceneMetadata.get(summary.sceneId);
        if (cached?.hash === hash) modifiedAt = cached.modifiedAt;
        else {
          const raw = parseJson(bytes, `场景 ${summary.name}`);
          rejectEmbeddedMqttCredentials(raw);
          requireExplicitBindingTtl(raw);
          const result = SceneDocumentSchema.safeParse(raw);
          if (result.success && result.data.projectId === projectId && result.data.sceneId === summary.sceneId) {
            modifiedAt = result.data.modifiedAt;
            project.sceneMetadata.set(summary.sceneId, { hash, modifiedAt });
          } else project.sceneMetadata.delete(summary.sceneId);
        }
      } catch (error) {
        if (!(error instanceof ApplicationError) && !(error instanceof Error && typeof (error as NodeJS.ErrnoException).code === 'string')) throw error;
        project.sceneMetadata.delete(summary.sceneId);
      }
      items.push({ ...summary, modifiedAt });
    }
    return items;
  }));
  context.handle(IPC.scenesCreate, (projectId: string, name: string, setAsDefault: boolean) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    return addScene(manager, project, createEmptyScene(projectId, randomUUID()), name, 'create-scene', setAsDefault);
  }));
  context.handle(IPC.scenesLoad, (projectId: string, sceneId: string) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    await manager.readProject(project);
    const previousHash = project.sceneHashes.get(sceneId);
    const wasDirty = context.isDirty();
    try {
      const scene = await readScene(project, sceneId);
      await validateAssets(project, await manager.readManifest(project), scene, true);
      // 预加载失败或尚有未保存草稿时不能改变旧文档的并发基线。
      if (wasDirty || context.isDirty()) {
        if (previousHash) project.sceneHashes.set(sceneId, previousHash); else project.sceneHashes.delete(sceneId);
      }
      return scene;
    } catch (error) {
      if (previousHash) project.sceneHashes.set(sceneId, previousHash); else project.sceneHashes.delete(sceneId);
      throw error;
    }
  }));
  context.handle(IPC.scenesEstimateLoad, (projectId: string, scene: SceneDocument, assets: ProjectAsset[]) => manager.run(async (): Promise<SceneLoadEstimate> => {
    const project = manager.getOpenProject(projectId);
    await manager.readProject(project);
    if (scene.projectId !== projectId) throw new ApplicationError('PROJECT_MISMATCH', '待加载场景不属于当前项目。');
    sceneSummary(project, scene.sceneId);
    const byId = new Map(assets.map((asset) => [asset.assetId, asset]));
    if (byId.size !== assets.length) throw new ApplicationError('INVALID_ASSET_MANIFEST', '资源列表包含重复 ID。');
    const wanted = sceneAssetIds(scene);
    const missingAssetIds: string[] = [];
    let assetBytes = 0n;
    for (const id of wanted) {
      const asset = byId.get(id);
      if (!asset) { missingAssetIds.push(id); continue; }
      for (const dependency of referencedAssetIds(asset.metadata)) wanted.add(dependency);
      for (const file of asset.files) assetBytes += BigInt(file.size);
    }
    const free = freemem();
    return { assetBytes: assetBytes.toString(), freeMemoryBytes: Number.isSafeInteger(free) && free > 0 ? free : null, missingAssetIds };
  }));
  context.handle(IPC.scenesSave, (projectId: string, document: SceneDocument, expectedRevision: number) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    rejectEmbeddedMqttCredentials(document);
    requireExplicitBindingTtl(document);
    await manager.readProject(project);
    if (document.projectId !== projectId || document.revision !== expectedRevision) throw new ApplicationError('REVISION_CONFLICT', '待保存的场景不属于当前项目或版本不匹配。');
    const existing = await readScene(project, document.sceneId, true);
    if (existing.revision !== expectedRevision) throw new ApplicationError('REVISION_CONFLICT', '场景已被其他操作修改，请重新加载。', undefined, true);
    await validateAssets(project, await manager.readManifest(project), document);
    const result = SceneDocumentSchema.safeParse({ ...document, revision: expectedRevision + 1, modifiedAt: new Date().toISOString() });
    if (!result.success) throw new ApplicationError('INVALID_SCENE', '场景数据未通过校验。', result.error.message);
    const summary = sceneSummary(project, document.sceneId);
    const hash = await atomicWrite(project.session.rootPath, summary.path, jsonBytes(result.data), project.sceneHashes.get(document.sceneId));
    project.sceneHashes.set(document.sceneId, hash);
    project.sceneMetadata.set(document.sceneId, { hash, modifiedAt: result.data.modifiedAt });
    return result.data;
  }));
  context.handle(IPC.scenesSaveAs, (projectId: string, document: SceneDocument, name: string) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    rejectEmbeddedMqttCredentials(document);
    requireExplicitBindingTtl(document);
    await manager.readProject(project);
    if (document.projectId !== projectId || project.activeSceneId !== document.sceneId) throw new ApplicationError('SCENE_NOT_ACTIVE', '只能另存当前项目中正在编辑的场景。');
    sceneSummary(project, document.sceneId);
    uniqueName(project, name);
    await validateAssets(project, await manager.readManifest(project), document);
    return addScene(manager, project, copyScene(document, projectId, randomUUID()), name, 'save-scene-as');
  }));
  context.handle(IPC.scenesBackupDraft, (projectId: string, document: SceneDocument, cachedAssets: ProjectAsset[]) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    rejectEmbeddedMqttCredentials(document);
    requireExplicitBindingTtl(document);
    if (document.projectId !== projectId || project.activeSceneId !== document.sceneId) throw new ApplicationError('SCENE_NOT_ACTIVE', '只能备份当前项目中正在编辑的场景草稿。');
    const summary = sceneSummary(project, document.sceneId);
    const resources = draftAssets(document, cachedAssets);
    const draft: SceneDraft = { format: 'twin-studio/scene-draft', schemaVersion: 1, savedAt: new Date().toISOString(), sceneName: summary.name, scene: document, ...resources };
    const parsed = SceneDraftSchema.safeParse(draft);
    if (!parsed.success) throw new ApplicationError('INVALID_DRAFT', '场景草稿未通过校验。', parsed.error.message);
    const bytes = jsonBytes(parsed.data);
    if (bytes.length > 64 * 1024 * 1024) throw new ApplicationError('DRAFT_TOO_LARGE', '场景草稿超过 64 MiB，无法备份。');
    parseDraft(bytes);
    const window = context.getWindow();
    if (!window || window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用。');
    const choice = await dialog.showSaveDialog(window, { title: '备份场景草稿（不会覆盖已有文件）', defaultPath: `scene-draft-${document.sceneId.slice(0, 8)}-${randomUUID().slice(0, 8)}.json`, filters: [{ name: '场景草稿 JSON', extensions: ['json'] }], properties: ['createDirectory'] });
    if (choice.canceled || !choice.filePath) return null;
    const selected = /\.json$/i.test(choice.filePath) ? choice.filePath : `${choice.filePath}.json`;
    const parent = await canonicalDirectory(path.dirname(selected));
    const target = await projectPath(parent, path.basename(selected), true);
    if (pathsOverlap(project.session.rootPath, target)) throw new ApplicationError('DRAFT_INVALID_TARGET', '草稿备份必须保存到项目目录之外。');
    const temporaryPath = await writeDraftExclusive(parent, target, bytes);
    return { path: target, missingAssetIds: resources.missingAssetIds, temporaryPath };
  }));
  context.handle(IPC.scenesRestoreDraft, (projectId: string) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    await manager.readProject(project);
    const window = context.getWindow();
    if (!window || window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用。');
    const choice = await dialog.showOpenDialog(window, { title: '选择场景草稿备份', filters: [{ name: '场景草稿 JSON', extensions: ['json'] }], properties: ['openFile'] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    const file = choice.filePaths[0];
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 * 1024) throw new ApplicationError('INVALID_DRAFT', '所选草稿不是普通文件或文件过大。');
    const sourceBase = await canonicalDirectory(path.dirname(file));
    const sourceName = path.basename(file);
    const bytes = await readProjectFile(sourceBase, sourceName);
    const sourceHash = digest(bytes);
    const draft = parseDraft(bytes);
    if (draft.scene.projectId !== projectId) throw new ApplicationError('DRAFT_PROJECT_MISMATCH', '草稿不属于当前项目，不能直接恢复。');
    if (draft.missingAssetIds.length) throw new ApplicationError('DRAFT_ASSETS_UNRESOLVED', '备份时无法确认部分资源版本，不能自动恢复。', draft.missingAssetIds.join('、'));
    const manifest = await manager.readManifest(project);
    const actual = new Map(manifest.assets.map((asset) => [asset.assetId.toLowerCase(), asset]));
    const recorded = new Map(draft.assets.map((asset) => [asset.assetId.toLowerCase(), asset]));
    const required = draftAssets(draft.scene, manifest.assets);
    if (required.missingAssetIds.length) throw new ApplicationError('DRAFT_ASSETS_UNRESOLVED', '当前项目缺少草稿引用的资源。', required.missingAssetIds.join('、'));
    for (const expected of draft.assets) {
      const asset = actual.get(expected.assetId.toLowerCase());
      if (!asset || assetIdentity(asset) !== assetIdentity(expected)) throw new ApplicationError('DRAFT_ASSET_CHANGED', '草稿依赖的资源已缺失或发生变化。', expected.name);
      for (const file of asset.files) {
        try {
          const info = await digestFile(await projectPath(project.session.rootPath, file.path));
          if (info.sha256 !== file.sha256 || info.size !== file.size) throw new Error('文件内容与资源清单不一致');
        } catch (error) {
          throw new ApplicationError('DRAFT_ASSET_CHANGED', '草稿依赖的资源文件不可用或发生变化。', `${file.path}；${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    if (required.assets.some((asset) => !recorded.has(asset.assetId.toLowerCase()))) throw new ApplicationError('DRAFT_ASSETS_UNRESOLVED', '草稿没有记录全部依赖资源的版本。');
    await validateAssets(project, manifest, draft.scene);
    if (digest(await readProjectFile(sourceBase, sourceName)) !== sourceHash) throw new ApplicationError('SOURCE_CHANGED', '恢复期间草稿文件发生变化，未创建场景。');
    const name = importName(project, `${draft.sceneName.slice(0, 190)} - 草稿`);
    return addScene(manager, project, copyScene(draft.scene, projectId, randomUUID()), name, 'restore-scene-draft');
  }));
  context.handle(IPC.scenesRename, (projectId: string, sceneId: string, name: string, expectedRevision: number) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    const current = await manager.readProject(project);
    sceneSummary(project, sceneId);
    const nextName = uniqueName(project, name, sceneId);
    return manager.updateProject(project, { ...current, scenes: current.scenes.map((scene) => scene.sceneId === sceneId ? { ...scene, name: nextName } : scene) }, expectedRevision);
  }));
  context.handle(IPC.scenesDuplicate, (projectId: string, sceneId: string, name: string, setAsDefault: boolean) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    await manager.readProject(project);
    uniqueName(project, name);
    const source = await readScene(project, sceneId, true);
    await validateAssets(project, await manager.readManifest(project), source);
    await readScene(project, sceneId, true);
    return addScene(manager, project, copyScene(source, projectId, randomUUID()), name, 'duplicate-scene', setAsDefault);
  }));
  context.handle(IPC.scenesRemove, (projectId: string, sceneId: string, expectedRevision: number) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    manager.assertNotDirty();
    const current = await manager.readProject(project);
    const summary = sceneSummary(project, sceneId);
    if (current.revision !== expectedRevision) throw new ApplicationError('REVISION_CONFLICT', '项目已更改，请刷新后重试。');
    if (project.activeSceneId === sceneId) throw new ApplicationError('SCENE_ACTIVE', '该场景仍在编辑或预览，请先退出场景再删除。');
    if (current.defaultSceneId === sceneId) throw new ApplicationError('DEFAULT_SCENE', '请先更改或清除启动场景，再删除此场景。');
    await readScene(project, sceneId, true);
    const window = context.getWindow();
    if (!window || window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用。');
    const answer = await dialog.showMessageBox(window, { type: 'warning', title: '删除场景', message: `确定删除“${summary.name}”吗？`, detail: '共享资源、历史数据和本机 MQTT 凭据不会删除；场景文件会保留在项目的恢复目录。本机凭据可在项目列表中单独管理。', buttons: ['取消', '删除'], defaultId: 0, cancelId: 0, noLink: true });
    if (answer.response !== 1) throw new ApplicationError('CANCELLED', '已取消删除场景。');
    manager.assertNotDirty();
    await readScene(project, sceneId, true);
    const recovery = `.twin/recovery/deleted-scenes/${sceneId}-${randomUUID()}`;
    const transaction = await manager.beginTransaction(project, 'remove-scene', { scene: summary, scenePath: `scenes/${sceneId}`, recoveryPath: recovery, baseRevision: current.revision });
    const scenes = current.scenes.filter((scene) => scene.sceneId !== sceneId).sort((a, b) => a.order - b.order).map((scene, order) => ({ ...scene, order }));
    const result = await manager.updateProject(project, { ...current, scenes }, expectedRevision);
    await ensureProjectDirectory(project.session.rootPath, '.twin/recovery/deleted-scenes');
    await fs.rename(await projectPath(project.session.rootPath, `scenes/${sceneId}`), await projectPath(project.session.rootPath, recovery, true));
    project.sceneHashes.delete(sceneId);
    project.sceneMetadata.delete(sceneId);
    await manager.finishTransaction(project, transaction);
    return result;
  }));
  context.handle(IPC.scenesImport, (projectId: string, requestedName: string | null) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    await manager.readProject(project);
    const chosenName = requestedName === null ? null : uniqueName(project, requestedName);
    const window = context.getWindow();
    if (!window || window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用。');
    const choice = await dialog.showOpenDialog(window, { title: '选择 Twin Studio 场景 JSON', filters: [{ name: '场景 JSON', extensions: ['json'] }], properties: ['openFile'] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    const file = choice.filePaths[0];
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 * 1024) throw new ApplicationError('INVALID_SCENE', '所选场景不是普通文件或文件过大。');
    const sourceBase = await canonicalDirectory(path.dirname(file));
    const sourceName = path.basename(file);
    const sourceBytes = await readProjectFile(sourceBase, sourceName);
    const sourceHash = digest(sourceBytes);
    const verifySource = async (): Promise<void> => {
      if (digest(await readProjectFile(sourceBase, sourceName)) !== sourceHash) throw new ApplicationError('SOURCE_CHANGED', '导入期间源场景发生变化，未覆盖源文件。');
    };
    const raw = parseJson(sourceBytes, '导入的场景');
    rejectEmbeddedMqttCredentials(raw);
    requireExplicitBindingTtl(raw);
    const parsed = SceneDocumentSchema.safeParse(raw);
    if (!parsed.success) throw new ApplicationError('UNSUPPORTED_SCENE_FORMAT', '仅支持当前版本的 Twin Studio 场景文件；旧项目需要单独迁移。', parsed.error.message);
    const source = parsed.data;
    const result = copyScene(source, projectId, randomUUID());
    const manifest = await manager.readManifest(project);
    const ids = sceneAssetIds(source);
    const canonicalFile = await projectPath(sourceBase, sourceName);
    const parent = path.dirname(canonicalFile);
    const isProjectScene = path.basename(canonicalFile).toLowerCase() === 'scene.json' && path.basename(parent).toLowerCase() === source.sceneId.toLowerCase() && path.basename(path.dirname(parent)).toLowerCase() === 'scenes';
    if (ids.size === 0 && !isProjectScene) {
      await verifySource();
      return addScene(manager, project, result, chosenName ?? importName(project, path.basename(file, path.extname(file))), 'import-scene');
    }
    const prepared = await inspectImportedAssets(context, project, manifest, source, canonicalFile, ids);
    await verifyImportSource(prepared);
    const name = chosenName ?? importName(project, prepared.sceneName);
    if (prepared.missing.length === 0) {
      await validateAssets(project, manifest, result);
      await verifySource();
      await verifyImportSource(prepared);
      return addScene(manager, project, result, name, 'import-scene');
    }
    await verifyImportFiles(prepared.missing, prepared.locations);
    // 场景索引是可见性提交点；若索引尚未提交而导入失败，恢复原资源清单。
    const originalManifest = await readProjectFile(project.session.rootPath, 'assets/manifest.json');
    const transaction = await manager.beginTransaction(project, 'import-scene-assets', {
      sceneId: result.sceneId, assetIds: prepared.missing.map((asset) => asset.assetId), baseRevision: manifest.revision
    });
    let manifestCommitted = false;
    try {
      await copyImportedAssets(project, prepared.missing, prepared.locations);
      await verifySource();
      await verifyImportSource(prepared);
      const nextManifest = await manager.updateManifest(project, { ...manifest, assets: [...manifest.assets, ...prepared.missing] });
      manifestCommitted = true;
      await validateAssets(project, nextManifest, result);
      const imported = await addScene(manager, project, result, name, 'import-scene');
      await manager.finishTransaction(project, transaction);
      return imported;
    } catch (error) {
      if (manifestCommitted && !project.session.project.scenes.some((scene) => scene.sceneId === result.sceneId)) {
        try { project.manifestHash = await atomicWrite(project.session.rootPath, 'assets/manifest.json', originalManifest, project.manifestHash); }
        catch (rollback) { throw new ApplicationError('IMPORT_RECOVERY_REQUIRED', '场景导入未完成，资源清单回滚失败；请保留事务记录并人工恢复。', rollback instanceof Error ? rollback.message : String(rollback)); }
      }
      throw error;
    }
  }));
  context.handle(IPC.scenesReorder, (projectId: string, sceneIds: string[], expectedRevision: number) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    const current = await manager.readProject(project);
    const byId = new Map(current.scenes.map((scene) => [scene.sceneId, scene]));
    if (sceneIds.length !== byId.size || new Set(sceneIds).size !== byId.size || sceneIds.some((id) => !byId.has(id))) throw new ApplicationError('INVALID_SCENE_ORDER', '场景排序必须恰好包含项目中的全部场景。');
    const scenes = sceneIds.map((id, order) => ({ ...byId.get(id)!, order }));
    return manager.updateProject(project, { ...current, scenes }, expectedRevision);
  }));
}
