import { assertEntitySupported } from '@engine/capabilities';
import { normalizeName, PatrolRouteParametersSchema } from '@shared/schema';
import type { Id, JsonValue, LightingOverride, ProjectAsset, SceneDocument, SceneEntity, SceneFolder } from '@shared/types';
import { folderSubtreeIds } from './sceneFolderEdits';
import { folderIsLocked } from './sceneOps';

export interface SceneTreeClipboard {
  rootPath: string;
  projectId: Id;
  sceneId: Id;
  roots: string[];
  folders: SceneFolder[];
  entities: SceneEntity[];
  overrides: LightingOverride[];
}

interface References {
  entities: Map<Id, Id>;
  folders: Map<Id, Id>;
  assets?: Set<Id>;
  opaqueIds?: Set<Id>;
}

function checkOpaque(value: string, refs: References): void {
  if (!refs.opaqueIds) return;
  for (const [id] of value.matchAll(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/gi)) {
    if (refs.opaqueIds.has(id.toLowerCase())) throw new Error('对象参数包含无法安全重映射的引用。');
  }
}

function copyParameter(value: JsonValue, key: string, refs: References): JsonValue {
  if (/assetids?$/i.test(key)) {
    const ids = /assetids$/i.test(key) ? value : value === null ? [] : [value];
    if (!Array.isArray(ids)) throw new Error('对象参数中的资源引用列表无效。');
    for (const id of ids) {
      if (typeof id !== 'string') throw new Error('对象参数中的资源引用无效。');
      if (refs.assets && !refs.assets.has(id)) throw new Error(`剪贴板引用的项目资源已不存在：${id}`);
    }
    return Array.isArray(value) ? [...value] : value;
  }
  if (Array.isArray(value)) return value.map((item) => copyParameter(item, key, refs));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([child, item]) => {
    checkOpaque(child, refs);
    // modelParameters 的第一层键是模型作者自定义的参数名称。
    return [child, copyParameter(item, key === 'modelParameters' ? '' : child, refs)];
  }));
  if (typeof value !== 'string') return value;
  if (/bindingids?$/i.test(key)) throw new Error('对象参数显式引用设备绑定，不能为副本复用该绑定。');
  const ids = /entityids?$/i.test(key) ? refs.entities : /folderids?$/i.test(key) ? refs.folders : null;
  if (ids) {
    const mapped = ids.get(value);
    if (!mapped) throw new Error('剪贴板中的对象或文件夹引用已失效，无法安全粘贴。');
    return mapped;
  }
  checkOpaque(value, refs);
  return value;
}

function copyParameters(entity: SceneEntity, refs: References): SceneEntity['parameters'] {
  if (entity.kind === 'patrol-route') {
    const route = PatrolRouteParametersSchema.parse(entity.parameters);
    if (refs.assets) for (const point of route.waypoints) point.waypointId = crypto.randomUUID();
    return route;
  }
  return Object.fromEntries(Object.entries(entity.parameters).map(([key, value]) => {
    checkOpaque(key, refs);
    if ((key === 'label' && (entity.kind === 'poi' || entity.kind === 'location-marker')) ||
        (key === 'layerVisibility' && entity.kind === 'dxf')) return [key, structuredClone(value)];
    return [key, copyParameter(value, key, refs)];
  }));
}

function sceneReferences(scene: SceneDocument): References {
  return { entities: new Map(scene.entities.map(({ entityId }) => [entityId, entityId])),
    folders: new Map(scene.folders.map(({ folderId }) => [folderId, folderId])) };
}

export function captureTreeClipboard(scene: SceneDocument, rootPath: string, keys: readonly string[]): SceneTreeClipboard {
  const selected = new Set(keys);
  const selectedFolders = scene.folders.filter((folder) => selected.has(`f:${folder.folderId}`));
  const selectedEntities = scene.entities.filter((entity) => selected.has(`e:${entity.entityId}`));
  if (!selected.size || selected.size !== selectedFolders.length + selectedEntities.length) throw new Error('请重新选择要复制的文件夹或对象。');

  const included = folderSubtreeIds(scene.folders, selectedFolders.map((folder) => folder.folderId));
  const locked = folderSubtreeIds(scene.folders, scene.folders.filter((folder) => folder.locked).map((folder) => folder.folderId));
  const folders = scene.folders.filter((folder) => included.has(folder.folderId));
  const entities = scene.entities.filter((entity) => selected.has(`e:${entity.entityId}`) || (entity.folderId !== null && included.has(entity.folderId)));
  if (folders.some((folder) => locked.has(folder.folderId)) || entities.some((entity) => entity.locked || (entity.folderId !== null && locked.has(entity.folderId)))) {
    throw new Error('选区、上级或其中的内容已锁定，请先解锁再复制。');
  }
  const ids = new Set(entities.map((entity) => entity.entityId));
  const refs = sceneReferences(scene);
  refs.opaqueIds = new Set([...refs.folders.keys(), ...refs.entities.keys(), ...scene.mqtt.bindings.map((item) => item.bindingId)].map((id) => id.toLowerCase()));
  // 截断外部父级。保留文档的兄弟顺序，重叠选区只产生一份快照。
  const parent = (id: Id | null) => id !== null && included.has(id) ? id : null;
  const rootKeys = new Set([
    ...selectedFolders.filter((folder) => parent(folder.parentFolderId) === null).map((folder) => `f:${folder.folderId}`),
    ...selectedEntities.filter((entity) => parent(entity.folderId) === null).map((entity) => `e:${entity.entityId}`)
  ]);
  return { rootPath, projectId: scene.projectId, sceneId: scene.sceneId, roots: [...selected].filter((key) => rootKeys.has(key)),
    folders: folders.map((folder) => ({ ...folder, parentFolderId: parent(folder.parentFolderId) })),
    entities: entities.map((entity) => {
      if (entity.kind === 'model-generator') throw new Error('模型生成器是场景唯一对象，不能单独或随文件夹复制。');
      assertEntitySupported(entity);
      return { ...entity, folderId: parent(entity.folderId), transform: structuredClone(entity.transform),
        parameters: copyParameters(entity, refs), components: {} };
    }),
    overrides: scene.lighting.overrides.filter((item) => item.entityId !== null && ids.has(item.entityId)).map((item) => ({ ...item })) };
}

export function treePasteTarget(scene: SceneDocument, key?: string): Id | null {
  if (!key) return null;
  const id = key.slice(2);
  if (key.startsWith('f:') && scene.folders.some((folder) => folder.folderId === id)) return id;
  const entity = key.startsWith('e:') && scene.entities.find((item) => item.entityId === id);
  if (!entity) throw new Error('粘贴目标已不存在，请重新选择。');
  return entity.folderId;
}

/** 所有身份先分配，再重建层级和引用；调用方只提交一次草稿。 */
export function prepareTreePaste(scene: SceneDocument, rootPath: string, assets: readonly ProjectAsset[], clip: SceneTreeClipboard, target: Id | null) {
  if (clip.rootPath !== rootPath || clip.projectId !== scene.projectId || clip.sceneId !== scene.sceneId) {
    throw new Error('场景树剪贴板仅适用于复制时的项目目录和场景。');
  }
  if (folderIsLocked(scene, target)) throw new Error('目标文件夹或其上级已锁定，请先解锁。');
  const refs = sceneReferences(scene);
  const assetIds = new Set(assets.map((asset) => asset.assetId));
  refs.assets = assetIds;
  for (const folder of clip.folders) refs.folders.set(folder.folderId, crypto.randomUUID());
  for (const entity of clip.entities) refs.entities.set(entity.entityId, crypto.randomUUID());

  const names = new Set([...scene.folders, ...scene.entities].map(({ name }) => normalizeName(name)));
  const nextSuffix = new Map<string, number>();
  function copyName(source: string): string {
    const base = source.slice(0, 180).replace(/[\uD800-\uDBFF]$/, '');
    const key = normalizeName(base);
    let index = nextSuffix.get(key) ?? 1;
    let name: string;
    do { name = `${base} - 副本 ${index++}`; } while (names.has(normalizeName(name)));
    nextSuffix.set(key, index);
    names.add(normalizeName(name));
    return name;
  }
  const roots = clip.roots.map((key) => key.startsWith('f:') ? `f:${refs.folders.get(key.slice(2))!}` : `e:${refs.entities.get(key.slice(2))!}`);
  const parent = (id: Id | null) => id === null ? target : refs.folders.get(id)!;
  const folders = clip.folders.map((source) => {
    const folderId = refs.folders.get(source.folderId)!;
    return { ...source, folderId, name: copyName(source.name), parentFolderId: parent(source.parentFolderId) };
  });
  const entities = clip.entities.map((source) => {
    const entityId = refs.entities.get(source.entityId)!;
    if (source.assetId && !assetIds.has(source.assetId)) throw new Error(`对象“${source.name}”引用的项目资源已不存在。`);
    return { ...source, entityId, name: copyName(source.name), folderId: parent(source.folderId),
      transform: structuredClone(source.transform), parameters: copyParameters(source, refs), components: {} };
  });
  const overrides = clip.overrides.map((item) => ({ ...item, entityId: refs.entities.get(item.entityId!)! }));
  const next = { ...scene, folders: scene.folders.concat(folders), entities: scene.entities.concat(entities),
    lighting: { ...scene.lighting, overrides: scene.lighting.overrides.concat(overrides) } };
  // 与 IPC.scenesSave 和 jsonBytes 一致，计入下一次保存的版本、ISO 时间及末尾换行。
  const revision = next.revision + 1;
  if (!Number.isSafeInteger(revision)) throw new Error('场景版本已达上限，不能保存粘贴结果。');
  const persisted = { ...next, revision, modifiedAt: new Date().toISOString() };
  if (new Blob([JSON.stringify(persisted, null, 2), '\n']).size > 64 * 1024 * 1024) throw new Error('粘贴后场景文件会超过项目的 64 MiB 上限。');
  return { next, roots, folders, entities };
}
