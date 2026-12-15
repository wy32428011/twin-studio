import { Quaternion } from 'three';
import { builtinModelForAsset, findBuiltinModel } from '@shared/builtin-models';
import { ARRAY_MAX_COUNT, type ArrayDragCommit, type TransformChange } from '@shared/engine';
import { createDefaultSimulationScenario } from '@shared/simulation';
import type {
  DeviceBinding,
  Id,
  JsonValue,
  ProjectAsset,
  SceneDocument,
  SceneEntity,
  SceneEnvironmentSettings,
  SceneFolder,
  SceneLightingSettings,
  SimulationRule,
  Vec3,
  WarehouseProfile
} from '@shared/types';
import { BridgeError, bridge, mutateScene, unwrap, useAppStore } from '../../store/app';
import { getRuntime } from './runtimeRef';
import { applySceneHistoryEntry, changesOnlyRegionViews, createSceneHistoryEntry, historyTransformChanges } from './sceneHistory';

let editorTail: Promise<unknown> = Promise.resolve();

export function waitForEditorOperations(): Promise<void> {
  return editorTail.then(() => undefined);
}

function replaceDocument(target: SceneDocument, source: SceneDocument): void {
  for (const key of Object.keys(target)) {
    if (!(key in source)) delete (target as unknown as Record<string, unknown>)[key];
  }
  Object.assign(target, structuredClone(source));
}

function cleanupOrphanedSimulationRefs(draft: SceneDocument): void {
  if (!draft.simulation) return;
  const entityIds = new Set(draft.entities.map((entity) => entity.entityId));
  const keptRules = draft.simulation.rules.filter((rule) => entityIds.has(rule.entityId));
  const keptRuleIds = new Set(keptRules.map((rule) => rule.ruleId.toLowerCase()));
  draft.simulation.rules = keptRules.map((rule) => {
    if (rule.kind === 'agv-path' && rule.routeEntityId && !entityIds.has(rule.routeEntityId)) {
      const next = { ...rule };
      delete next.routeEntityId;
      return next;
    }
    if (rule.kind === 'conveyor-flow' && rule.generatorEntityId && !entityIds.has(rule.generatorEntityId)) {
      const next = { ...rule };
      delete next.generatorEntityId;
      return next;
    }
    if (rule.kind === 'scanner-gate' && rule.conveyorRuleId && !keptRuleIds.has(rule.conveyorRuleId.toLowerCase())) {
      const next = { ...rule };
      delete next.conveyorRuleId;
      return next;
    }
    return rule;
  });
  draft.simulation.faults = draft.simulation.faults.filter(
    (fault) =>
      (!fault.targetEntityId || entityIds.has(fault.targetEntityId)) &&
      (!fault.targetRuleId || keptRuleIds.has(fault.targetRuleId.toLowerCase()))
  );
}

export function folderIsLocked(scene: SceneDocument, folderId: Id | null): boolean {
  while (folderId) {
    const folder = scene.folders.find((item) => item.folderId === folderId);
    if (!folder) throw new BridgeError('FOLDER_NOT_FOUND', '对象所属文件夹已不存在。');
    if (folder.locked) return true;
    folderId = folder.parentFolderId;
  }
  return false;
}

export function entityIsLocked(scene: SceneDocument, entity: SceneEntity): boolean {
  return entity.locked || folderIsLocked(scene, entity.folderId);
}

export function entityIsVisible(scene: SceneDocument, entity: SceneEntity): boolean {
  if (!entity.visible) return false;
  let folderId = entity.folderId;
  while (folderId) {
    const folder = scene.folders.find((item) => item.folderId === folderId);
    if (!folder) throw new BridgeError('FOLDER_NOT_FOUND', '对象所属文件夹已不存在。');
    if (!folder.visible) return false;
    folderId = folder.parentFolderId;
  }
  return true;
}

export function editScene(
  mutate: (draft: SceneDocument) => void,
  synchronize?: (before: SceneDocument, after: SceneDocument) => Promise<void> | void
): Promise<void> {
  const sceneId = useAppStore.getState().scene?.sceneId;
  const projectId = useAppStore.getState().session?.project.projectId;
  const operation = editorTail.then(async () => {
    const state = useAppStore.getState();
    if (!state.scene || !state.session || state.scene.sceneId !== sceneId || state.session.project.projectId !== projectId || state.page !== 'editor') {
      throw new BridgeError('SCENE_CHANGED', '当前场景不可编辑，操作未应用。');
    }
    if (state.session?.readOnly) throw new BridgeError('PROJECT_READ_ONLY', '当前项目为只读。');
    if (state.contextState !== 'ready') throw new BridgeError('WEBGL_CONTEXT_UNAVAILABLE', '图形上下文尚未恢复，不能编辑场景。');
    if (state.runtimeError) throw new BridgeError('SCENE_RENDER_ERROR', '场景存在未解决的运行错误，请先恢复。', state.runtimeError);
    if (state.runtimeLoading || state.saving || state.operationPending || state.transformDragging) throw new BridgeError('SCENE_BUSY', '场景正在加载、保存或变换，请稍候。');
    const runtime = getRuntime();
    if (!runtime) throw new BridgeError('ENGINE_UNAVAILABLE', '三维场景尚未就绪。');
    const before = structuredClone(state.scene);
    const selectionBefore = [...state.selectedIds];
    useAppStore.getState().setOperationPending(true);
    try {
      const after = await mutateScene(mutate);
      try {
        const current = useAppStore.getState();
        if (current.runtimeError) throw new BridgeError('SCENE_RENDER_ERROR', '场景出现运行错误，操作未应用。', current.runtimeError);
        if (current.contextState !== 'ready' || current.runtimeLoading || getRuntime() !== runtime) {
          throw new BridgeError('SCENE_CHANGED', '场景运行状态已变化，操作未应用。');
        }
        await synchronize?.(before, after);
        const latest = useAppStore.getState();
        const entry = createSceneHistoryEntry(before, after, selectionBefore, latest.selectedIds);
        if (entry) useAppStore.setState((current) => ({ undoStack: [...current.undoStack.slice(-99), entry], redoStack: [] }));
      } catch (error) {
        const current = useAppStore.getState();
        if (current.scene?.sceneId === sceneId && current.session?.project.projectId === projectId && current.page === 'editor') {
          try {
            await mutateScene((draft) => replaceDocument(draft, before));
            if (synchronize) {
              await runtime.load(before, useAppStore.getState().assets);
              const selection = selectionBefore.filter((id) => before.entities.some((entity) => entity.entityId === id));
              useAppStore.getState().setSelectedIds(selection);
              runtime.setSelection(selection);
            }
          } catch (restoreError) {
            const latest = useAppStore.getState();
            latest.setSelectedIds(selectionBefore.filter((id) => latest.scene?.entities.some((entity) => entity.entityId === id)));
            latest.setRuntimeError(restoreError instanceof Error ? `恢复原场景失败：${restoreError.message}` : '无法恢复场景，请重新打开。');
          }
        }
        throw error;
      }
    } finally {
      useAppStore.getState().setOperationPending(false);
    }
  });
  editorTail = operation.catch(() => undefined);
  return operation;
}

function sameTransform(left: SceneEntity['transform'], right: SceneEntity['transform']): boolean {
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-8 * Math.max(1, Math.abs(a), Math.abs(b));
  return left.position.every((value, index) => close(value, right.position[index])) &&
    left.scale.every((value, index) => close(value, right.scale[index])) &&
    new Quaternion(...left.rotationQuaternion).normalize().angleTo(new Quaternion(...right.rotationQuaternion).normalize()) < 1e-7;
}

export function commitTransforms(changes: TransformChange[]): Promise<void> {
  return editScene(
    (draft) => {
      const ids = new Set<Id>();
      for (const change of changes) {
        if (ids.has(change.entityId)) throw new BridgeError('DUPLICATE_ENTITY', '变换包含重复对象。');
        ids.add(change.entityId);
        const entity = draft.entities.find((item) => item.entityId === change.entityId);
        if (!entity || !sameTransform(entity.transform, change.before)) throw new BridgeError('ENTITY_CHANGED', '对象已改变，变换未应用。');
        if (entityIsLocked(draft, entity) || !entityIsVisible(draft, entity)) throw new BridgeError('ENTITY_LOCKED', '对象或所属文件夹已锁定或隐藏。');
        entity.transform = structuredClone(change.after);
      }
    },
    (_before, after) => {
      const runtime = getRuntime();
      if (!runtime) throw new BridgeError('ENGINE_UNAVAILABLE', '三维场景尚未就绪。');
      runtime.setEntityTransforms(changes.map((change) => ({
        entityId: change.entityId,
        transform: after.entities.find((entity) => entity.entityId === change.entityId)!.transform
      })));
    }
  );
}

function applyHistory(direction: 'undo' | 'redo'): Promise<void> {
  const expectedSceneId = useAppStore.getState().scene?.sceneId;
  const expectedProjectId = useAppStore.getState().session?.project.projectId;
  const operation = editorTail.then(async () => {
    const state = useAppStore.getState();
    if (!state.scene || !state.session || state.scene.sceneId !== expectedSceneId || state.session.project.projectId !== expectedProjectId || state.page !== 'editor') throw new BridgeError('SCENE_CHANGED', '当前场景不可编辑。');
    if (state.session?.readOnly) throw new BridgeError('PROJECT_READ_ONLY', '当前项目为只读。');
    if (state.contextState !== 'ready') throw new BridgeError('WEBGL_CONTEXT_UNAVAILABLE', '图形上下文尚未恢复，不能撤销或重做。');
    if (state.runtimeLoading || state.saving || state.operationPending || state.transformDragging) throw new BridgeError('SCENE_BUSY', '场景正在处理其他操作，请稍候。');
    if (state.runtimeError) throw new BridgeError('SCENE_RENDER_ERROR', '场景存在未解决的运行错误，请先处理。', state.runtimeError);
    const runtime = getRuntime();
    if (!runtime) throw new BridgeError('ENGINE_UNAVAILABLE', '三维场景尚未就绪。');
    const entry = direction === 'undo' ? state.undoStack.at(-1) : state.redoStack.at(-1);
    if (!entry) return;
    const targetDirection = direction === 'undo' ? 'before' : 'after';
    const before = structuredClone(state.scene);
    const previousSelection = [...state.selectedIds];
    const target = applySceneHistoryEntry(before, entry, targetDirection);
    cleanupOrphanedSimulationRefs(target);
    const transforms = historyTransformChanges(entry, targetDirection);
    // 书签只描述保存的取景，不投影为场景对象，也不占用当前相机或选区。
    const currentView = changesOnlyRegionViews(entry) ? null : runtime.captureCamera();
    const preserveView = !entry.camera || entry.camera.before.projection === entry.camera.after.projection;
    let documentApplied = false;
    useAppStore.getState().setOperationPending(true);
    try {
      if (transforms) runtime.setEntityTransforms(transforms);
      else if (currentView) await runtime.load(preserveView ? { ...target, camera: currentView } : target, state.assets);
      await mutateScene((draft) => {
        replaceDocument(draft, target);
        cleanupOrphanedSimulationRefs(draft);
      });
      documentApplied = true;
      if (currentView) {
        const selection = (direction === 'undo' ? entry.selectionBefore : entry.selectionAfter)
          .filter((id) => target.entities.some((entity) => entity.entityId === id));
        useAppStore.getState().setSelectedIds(selection);
        runtime.setSelection(selection);
      }
      useAppStore.setState((current) => direction === 'undo'
        ? { undoStack: current.undoStack.slice(0, -1), redoStack: [...current.redoStack, entry] }
        : { redoStack: current.redoStack.slice(0, -1), undoStack: [...current.undoStack, entry] });
    } catch (error) {
      // 加载抛错时也可能已经提交运行态，同场景 ID 不能证明原画面仍在。
      try {
        if (documentApplied) await mutateScene((draft) => replaceDocument(draft, before));
        if (currentView) {
          await runtime.load({ ...before, camera: currentView }, state.assets);
          unwrap(await bridge().app.setDirty(state.dirty));
          useAppStore.getState().setSelectedIds(previousSelection);
          runtime.setSelection(previousSelection);
          useAppStore.getState().setRuntimeError(state.runtimeError);
        }
      } catch (restoreError) {
        const latest = useAppStore.getState();
        latest.setSelectedIds(previousSelection.filter((id) => latest.scene?.entities.some((entity) => entity.entityId === id)));
        latest.setRuntimeError(restoreError instanceof Error ? `恢复原场景失败：${restoreError.message}` : '恢复原场景失败。');
      }
      throw error;
    } finally {
      useAppStore.getState().setOperationPending(false);
    }
  });
  editorTail = operation.catch(() => undefined);
  return operation;
}

export function undoScene(): Promise<void> { return applyHistory('undo'); }
export function redoScene(): Promise<void> { return applyHistory('redo'); }

export function addEntities(entities: SceneEntity[], expected?: { scene: SceneDocument; assets: ProjectAsset[] }): Promise<void> {
  return editScene(
    (draft) => {
      const current = useAppStore.getState();
      if (expected && (current.scene !== expected.scene || current.assets !== expected.assets)) {
        throw new BridgeError('SCENE_CHANGED', '场景或项目资源已发生变化，未放置模型，请重试。');
      }
      const hydrated = structuredClone(entities).map((entity) => {
        if (entity.kind !== 'model' || !entity.assetId || entity.parameters.warehouse !== undefined) {
          return entity;
        }
        const asset = current.assets.find((item) => item.assetId === entity.assetId);
        const builtin = asset
          ? builtinModelForAsset(asset) ??
            (typeof asset.metadata.builtinKey === 'string' ? findBuiltinModel(asset.metadata.builtinKey) : undefined)
          : undefined;
        if (builtin) {
          entity.parameters.warehouse = structuredClone(builtin.defaultWarehouseProfile);
        }
        return entity;
      });
      draft.entities.push(...hydrated);
    },
    async (_before, after) => {
      const runtime = getRuntime();
      if (!runtime) throw new BridgeError('ENGINE_UNAVAILABLE', '三维场景尚未就绪。');
      for (const entity of entities) {
        const item = after.entities.find((candidate) => candidate.entityId === entity.entityId);
        if (!item) throw new BridgeError('ENTITY_NOT_FOUND', '新增对象不存在。');
        await runtime.upsertEntity(item, useAppStore.getState().assets);
      }
      useAppStore.getState().setSelectedIds(entities.map((entity) => entity.entityId));
      runtime.setSelection(entities.map((entity) => entity.entityId));
    }
  );
}

function copyParameter(value: JsonValue, sourceId: Id, copyId: Id, key = ''): JsonValue {
  if (typeof value === 'string') {
    if (/assetids?$/i.test(key)) return value;
    if (/entityids?$/i.test(key) && value.toLowerCase() === sourceId.toLowerCase()) return copyId;
    if (value.toLowerCase().includes(sourceId.toLowerCase())) throw new BridgeError('UNSUPPORTED_ENTITY_REFERENCE', '对象参数包含无法安全重映射的自身引用。');
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => copyParameter(item, sourceId, copyId, key));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([childKey, item]) => [childKey, copyParameter(item, sourceId, copyId, childKey)]));
  return value;
}

function refersToEntity(value: JsonValue, entityId: Id, key = ''): boolean {
  if (/assetids?$/i.test(key)) return false;
  if (typeof value === 'string') return value.toLowerCase().includes(entityId.toLowerCase());
  if (Array.isArray(value)) return value.some((item) => refersToEntity(item, entityId, key));
  return !!value && typeof value === 'object' && Object.entries(value).some(([childKey, item]) => refersToEntity(item, entityId, childKey));
}

export async function commitArrayDrag(change: ArrayDragCommit): Promise<void> {
  if (!change.offsets.length || change.offsets.length >= ARRAY_MAX_COUNT || change.offsets.some((offset) =>
    offset.length !== 3 || !offset.every(Number.isFinite) || offset.every((value) => value === 0))) {
    throw new BridgeError('INVALID_ARRAY', '阵列副本数量或排列偏移无效，请重新拖动。');
  }
  const expected = { sceneId: change.sceneId, source: structuredClone(change.source) };
  await copyEntity(change.source.entityId, structuredClone(change.offsets), false, expected);
}

export function copyEntity(
  entityId: Id,
  offsets: Vec3[],
  removeOriginal = false,
  expected?: { sceneId: Id; source: SceneEntity }
): Promise<void> {
  let copies: SceneEntity[] = [];
  return editScene(
    (draft) => {
      const source = draft.entities.find((entity) => entity.entityId === entityId);
      if (!source) throw new BridgeError('ENTITY_NOT_FOUND', '对象已不存在。');
      if (expected) {
        if (draft.sceneId !== expected.sceneId || JSON.stringify(source) !== JSON.stringify(expected.source)) {
          throw new BridgeError('ENTITY_CHANGED', '场景或源对象已改变，阵列未应用，请重新拖动。');
        }
        if (!['model', 'box', 'sphere', 'plane', 'cylinder'].includes(source.kind)) {
          throw new BridgeError('UNSUPPORTED_ARRAY', '拖拽阵列仅支持单个模型或基础几何体。');
        }
        if (entityIsLocked(draft, source) || !entityIsVisible(draft, source)) {
          throw new BridgeError('ENTITY_LOCKED', '对象或所属文件夹已锁定或隐藏，阵列未应用。');
        }
      }
      if (Object.keys(source.components).length) throw new BridgeError('UNSUPPORTED_COMPONENT', '对象包含尚不能安全复制的组件。');
      if (removeOriginal && draft.environment.background.kind === 'procedural' && draft.environment.background.sunLightEntityId === entityId) {
        throw new BridgeError('ENTITY_REFERENCED', '方向光正与程序化天空关联，请先解除关联。');
      }
      if (removeOriginal && draft.mqtt.bindings.some((binding) => binding.entityId === entityId)) {
        throw new BridgeError('ENTITY_REFERENCED', '对象仍被设备绑定引用，不能移除原对象。');
      }
      if (removeOriginal && draft.entities.some((entity) => entity.entityId !== entityId &&
          (refersToEntity(entity.parameters, entityId) || refersToEntity(entity.components, entityId)))) {
        throw new BridgeError('ENTITY_REFERENCED', '其他对象仍引用该对象，不能移除原对象。');
      }
      if (removeOriginal && entityIsLocked(draft, source)) {
        throw new BridgeError('ENTITY_LOCKED', '原对象或所属文件夹已锁定，不能移除原对象。');
      }
      copies = offsets.map((offset, index) => {
        const copy = structuredClone(source);
        copy.entityId = crypto.randomUUID();
        copy.name = `${source.name.slice(0, 180)} - 副本 ${index + 1}`;
        copy.parameters = copyParameter(source.parameters, source.entityId, copy.entityId) as Record<string, JsonValue>;
        copy.transform.position = source.transform.position.map((value, axis) => value + offset[axis]) as Vec3;
        return copy;
      });
      const sourceOverrides = draft.lighting.overrides.filter((item) => item.entityId === entityId);
      if (removeOriginal) {
        draft.entities = draft.entities.filter((entity) => entity.entityId !== entityId);
        draft.lighting.overrides = draft.lighting.overrides.filter((item) => item.entityId !== entityId);
      }
      draft.entities.push(...copies);
      draft.lighting.overrides.push(...copies.flatMap((copy) => sourceOverrides.map((item) => ({ ...item, entityId: copy.entityId }))));
    },
    async (_before, after) => {
      const runtime = getRuntime();
      if (!runtime) throw new BridgeError('ENGINE_UNAVAILABLE', '三维场景尚未就绪。');
      for (const copy of copies) {
        const entity = after.entities.find((item) => item.entityId === copy.entityId);
        if (!entity) throw new BridgeError('ENTITY_NOT_FOUND', '复制后的对象不存在。');
        await runtime.upsertEntity(entity, useAppStore.getState().assets);
      }
      if (removeOriginal) runtime.removeEntity(entityId);
      runtime.setLighting(after.lighting);
      const ids = copies.map((copy) => copy.entityId);
      useAppStore.getState().setSelectedIds(ids);
      runtime.setSelection(ids);
    }
  );
}

export function updateEntity(entityId: Id, update: (entity: SceneEntity) => void): Promise<void> {
  return editScene(
    (draft) => {
      const entity = draft.entities.find((item) => item.entityId === entityId);
      if (!entity) throw new BridgeError('ENTITY_NOT_FOUND', '对象已不存在。');
      update(entity);
    },
    async (_before, after) => {
      const entity = after.entities.find((item) => item.entityId === entityId);
      const runtime = getRuntime();
      if (!runtime || !entity) throw new BridgeError('ENTITY_NOT_FOUND', '对象或三维场景不可用。');
      await runtime.upsertEntity(entity, useAppStore.getState().assets);
      runtime.setSelection(useAppStore.getState().selectedIds);
    }
  );
}

export function moveEntityToFolder(entityId: Id, folderId: Id | null): Promise<void> {
  return editScene(
    (draft) => {
      const entity = draft.entities.find((item) => item.entityId === entityId);
      if (!entity) throw new BridgeError('ENTITY_NOT_FOUND', '对象已不存在。');
      if (entityIsLocked(draft, entity) || folderIsLocked(draft, folderId)) throw new BridgeError('ENTITY_LOCKED', '对象或目标文件夹已锁定，请先解锁。');
      entity.folderId = folderId;
    },
    async (_before, after) => {
      const entity = after.entities.find((item) => item.entityId === entityId);
      const runtime = getRuntime();
      if (!runtime || !entity) throw new BridgeError('ENTITY_NOT_FOUND', '对象或三维场景不可用。');
      await runtime.upsertEntity(entity, useAppStore.getState().assets);
      runtime.setSelection(useAppStore.getState().selectedIds);
    }
  );
}

export function assertEntitiesRemovable(scene: SceneDocument, ids: Set<Id>): void {
  if (scene.entities.some((entity) => ids.has(entity.entityId) && entityIsLocked(scene, entity))) {
    throw new BridgeError('ENTITY_LOCKED', '选中对象或所属文件夹已锁定，请先解锁。');
  }
  if (scene.mqtt.bindings.some((binding) => ids.has(binding.entityId))) {
    throw new BridgeError('ENTITY_REFERENCED', '对象仍被设备绑定引用，请先解除绑定。');
  }
  const sky = scene.environment.background;
  if (sky.kind === 'procedural' && sky.sunLightEntityId && ids.has(sky.sunLightEntityId)) {
    throw new BridgeError('ENTITY_REFERENCED', '方向光正与程序化天空关联，请先解除关联。');
  }
  if (scene.entities.some((entity) => !ids.has(entity.entityId) && [...ids].some((id) =>
    refersToEntity(entity.parameters, id) || refersToEntity(entity.components, id)))) {
    throw new BridgeError('ENTITY_REFERENCED', '其他对象仍引用所选对象，请先解除引用。');
  }
}

export function removeEntities(entityIds: Id[]): Promise<void> {
  const ids = new Set(entityIds);
  return editScene(
    (draft) => {
      assertEntitiesRemovable(draft, ids);
      draft.entities = draft.entities.filter((entity) => !ids.has(entity.entityId));
      draft.lighting.overrides = draft.lighting.overrides.filter((item) => item.entityId === null || !ids.has(item.entityId));
      cleanupOrphanedSimulationRefs(draft);
    },
    (_before, after) => {
      const runtime = getRuntime();
      if (!runtime) throw new BridgeError('ENGINE_UNAVAILABLE', '三维场景尚未就绪。');
      for (const id of ids) runtime.removeEntity(id);
      runtime.setLighting(after.lighting);
      useAppStore.getState().setSelectedIds([]);
      runtime.setSelection([]);
    }
  );
}

export function updateFolders(update: (folders: SceneFolder[], scene: SceneDocument) => void): Promise<void> {
  return editScene(
    (draft) => update(draft.folders, draft),
    (_before, after) => {
      const runtime = getRuntime();
      if (!runtime) throw new BridgeError('ENGINE_UNAVAILABLE', '三维场景尚未就绪。');
      runtime.setFolders(after.folders);
    }
  );
}

export function updateEnvironment(settings: SceneEnvironmentSettings): Promise<void> {
  return editScene(
    (draft) => { draft.environment = structuredClone(settings); },
    async (_before, after) => {
      const runtime = getRuntime();
      if (!runtime) throw new BridgeError('ENGINE_UNAVAILABLE', '三维场景尚未就绪。');
      await runtime.setEnvironment(after.environment, useAppStore.getState().assets);
    }
  );
}

export function updateLighting(settings: SceneLightingSettings): Promise<void> {
  return editScene(
    (draft) => { draft.lighting = structuredClone(settings); },
    (_before, after) => {
      const runtime = getRuntime();
      if (!runtime) throw new BridgeError('ENGINE_UNAVAILABLE', '三维场景尚未就绪。');
      runtime.setLighting(after.lighting);
    }
  );
}

export function updateVisualSettings(
  mutate: (draft: SceneDocument) => void,
  sync?: { environment?: boolean; lighting?: boolean }
): Promise<void> {
  return editScene(
    mutate,
    async (_before, after) => {
      const runtime = getRuntime();
      if (!runtime) throw new BridgeError('ENGINE_UNAVAILABLE', '三维场景尚未就绪。');
      if (sync?.environment) await runtime.setEnvironment(after.environment, useAppStore.getState().assets);
      if (sync?.lighting !== false) runtime.setLighting(after.lighting);
    }
  );
}

export function updateEntityWarehouse(entityId: Id, profile: WarehouseProfile | null): Promise<void> {
  return editScene(
    (draft) => {
      const entity = draft.entities.find((item) => item.entityId === entityId);
      if (!entity) throw new BridgeError('ENTITY_NOT_FOUND', '对象已不存在。');
      if (profile === null) delete entity.parameters.warehouse;
      else entity.parameters.warehouse = structuredClone(profile);
    },
    (_before, after) => {
      const runtime = getRuntime();
      if (!runtime) throw new BridgeError('ENGINE_UNAVAILABLE', '三维场景尚未就绪。');
      const entity = after.entities.find((item) => item.entityId === entityId);
      if (!entity) throw new BridgeError('ENTITY_NOT_FOUND', '对象已不存在。');
      runtime.applyWarehouseVisuals(entityId, profile);
    }
  );
}

export function updateEntityVariant(entityId: Id, variant: string | null): Promise<void> {
  return editScene(
    (draft) => {
      const entity = draft.entities.find((item) => item.entityId === entityId);
      if (!entity) throw new BridgeError('ENTITY_NOT_FOUND', '对象已不存在。');
      if (variant === null) delete entity.parameters.materialVariant;
      else entity.parameters.materialVariant = variant;
    },
    async () => {
      const runtime = getRuntime();
      if (!runtime) throw new BridgeError('ENGINE_UNAVAILABLE', '三维场景尚未就绪。');
      await runtime.setModelVariant(entityId, variant);
      runtime.setSelection(useAppStore.getState().selectedIds);
    }
  );
}

export function upsertEntityInlineBinding(
  entityId: Id,
  nextBinding: DeviceBinding,
  nextRule?: SimulationRule | null
): Promise<void> {
  if (nextBinding.entityId !== entityId) {
    return Promise.reject(new BridgeError('INVALID_BINDING', '设备绑定与当前对象不匹配。'));
  }
  if (
    nextBinding.ttlMs !== null &&
    (!Number.isInteger(nextBinding.ttlMs) || nextBinding.ttlMs < 1000 || nextBinding.ttlMs > 86_400_000)
  ) {
    return Promise.reject(new BridgeError('INVALID_BINDING', '设备绑定有效时长必须为 1000 ~ 86400000 毫秒整数或 null。'));
  }
  return editScene((draft) => {
    const entity = draft.entities.find((item) => item.entityId === entityId);
    if (!entity) throw new BridgeError('ENTITY_NOT_FOUND', '对象已不存在。');
    const clonedBinding = structuredClone(nextBinding);
    const existingIndex = draft.mqtt.bindings.findIndex(
      (item) => item.bindingId === clonedBinding.bindingId || item.entityId === entityId
    );
    if (existingIndex >= 0) draft.mqtt.bindings[existingIndex] = clonedBinding;
    else draft.mqtt.bindings.push(clonedBinding);

    if (nextRule) {
      if (!draft.simulation) {
        draft.simulation = createDefaultSimulationScenario();
        draft.simulation.enabled = true;
      }
      const clonedRule = structuredClone(nextRule);
      const ruleIndex = draft.simulation.rules.findIndex((item) => item.entityId === entityId);
      if (ruleIndex >= 0) draft.simulation.rules[ruleIndex] = clonedRule;
      else draft.simulation.rules.push(clonedRule);
    } else if (nextRule === null && draft.simulation) {
      const removedRuleIds = new Set(
        draft.simulation.rules.filter((rule) => rule.entityId === entityId).map((rule) => rule.ruleId.toLowerCase())
      );
      draft.simulation.rules = draft.simulation.rules
        .filter((rule) => rule.entityId !== entityId)
        .map((rule) => {
          if (rule.kind === 'scanner-gate' && rule.conveyorRuleId && removedRuleIds.has(rule.conveyorRuleId.toLowerCase())) {
            const next = { ...rule };
            delete next.conveyorRuleId;
            return next;
          }
          return rule;
        });
      draft.simulation.faults = draft.simulation.faults.filter(
        (fault) =>
          fault.targetEntityId !== entityId &&
          (!fault.targetRuleId || !removedRuleIds.has(fault.targetRuleId.toLowerCase()))
      );
    }
  });
}

export function removeEntityInlineBinding(entityId: Id): Promise<void> {
  return editScene((draft) => {
    draft.mqtt.bindings = draft.mqtt.bindings.filter((item) => item.entityId !== entityId);
    if (draft.simulation) {
      const removedRuleIds = new Set(
        draft.simulation.rules.filter((rule) => rule.entityId === entityId).map((rule) => rule.ruleId.toLowerCase())
      );
      draft.simulation.rules = draft.simulation.rules
        .filter((rule) => rule.entityId !== entityId)
        .map((rule) => {
          if (rule.kind === 'scanner-gate' && rule.conveyorRuleId && removedRuleIds.has(rule.conveyorRuleId.toLowerCase())) {
            const next = { ...rule };
            delete next.conveyorRuleId;
            return next;
          }
          return rule;
        });
      draft.simulation.faults = draft.simulation.faults.filter(
        (fault) =>
          fault.targetEntityId !== entityId &&
          (!fault.targetRuleId || !removedRuleIds.has(fault.targetRuleId.toLowerCase()))
      );
    }
  });
}
