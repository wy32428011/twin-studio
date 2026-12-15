import type { Id, SceneDocument, SceneEntity, SceneFolder, TransformData } from '@shared/types';

type Direction = 'before' | 'after';
interface ValueChange<T> { before: T; after: T; }
interface ItemChange<T> { id: Id; before: T | null; after: T | null; }
interface CollectionChange<T> {
  items: ItemChange<T>[];
  order: ValueChange<Id[]> | null;
}

export interface SceneHistoryEntry {
  projectId: Id;
  sceneId: Id;
  entities: CollectionChange<SceneEntity> | null;
  folders: CollectionChange<SceneFolder> | null;
  regionViews: CollectionChange<SceneDocument['regionViews'][number]> | null;
  camera: ValueChange<SceneDocument['camera']> | null;
  environment: ValueChange<SceneDocument['environment']> | null;
  lighting: ValueChange<SceneDocument['lighting']> | null;
  mqtt: ValueChange<SceneDocument['mqtt']> | null;
  simulation?: ValueChange<SceneDocument['simulation']> | null;
  selectionBefore: Id[];
  selectionAfter: Id[];
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function valueChange<T>(before: T, after: T): ValueChange<T> | null {
  return same(before, after) ? null : { before: structuredClone(before), after: structuredClone(after) };
}

function collectionChange<T>(before: T[], after: T[], idOf: (item: T) => Id): CollectionChange<T> | null {
  const previous = new Map(before.map((item) => [idOf(item), item]));
  const next = new Map(after.map((item) => [idOf(item), item]));
  const items: ItemChange<T>[] = [];
  for (const id of new Set([...previous.keys(), ...next.keys()])) {
    const left = previous.get(id) ?? null;
    const right = next.get(id) ?? null;
    if (!same(left, right)) items.push({ id, before: structuredClone(left), after: structuredClone(right) });
  }
  const order = valueChange(before.map(idOf), after.map(idOf));
  return items.length || order ? { items, order } : null;
}

export function createSceneHistoryEntry(before: SceneDocument, after: SceneDocument, selectionBefore: Id[], selectionAfter: Id[]): SceneHistoryEntry | null {
  if (before.projectId !== after.projectId || before.sceneId !== after.sceneId) throw new Error('不能跨场景记录编辑历史。');
  const entry: SceneHistoryEntry = {
    projectId: before.projectId,
    sceneId: before.sceneId,
    entities: collectionChange(before.entities, after.entities, (entity) => entity.entityId),
    folders: collectionChange(before.folders, after.folders, (folder) => folder.folderId),
    regionViews: collectionChange(before.regionViews, after.regionViews, (view) => view.id),
    camera: valueChange(before.camera, after.camera),
    environment: valueChange(before.environment, after.environment),
    lighting: valueChange(before.lighting, after.lighting),
    mqtt: valueChange(before.mqtt, after.mqtt),
    simulation: valueChange(before.simulation, after.simulation),
    selectionBefore: [...selectionBefore],
    selectionAfter: [...selectionAfter]
  };
  return entry.entities || entry.folders || entry.regionViews || entry.camera || entry.environment || entry.lighting || entry.mqtt || entry.simulation ? entry : null;
}

export function changesOnlyRegionViews(entry: SceneHistoryEntry): boolean {
  return Boolean(entry.regionViews && !entry.entities && !entry.folders && !entry.camera && !entry.environment && !entry.lighting && !entry.mqtt && !entry.simulation);
}

function applyCollection<T>(current: T[], change: CollectionChange<T>, direction: Direction, idOf: (item: T) => Id): T[] {
  const expected: Direction = direction === 'before' ? 'after' : 'before';
  const values = new Map(current.map((item) => [idOf(item), item]));
  if (change.order && !same(current.map(idOf), change.order[expected])) throw new Error('场景对象顺序已改变，无法安全应用编辑历史。');
  for (const item of change.items) {
    if (!same(values.get(item.id) ?? null, item[expected])) throw new Error('场景对象已改变，无法安全应用编辑历史。');
    const target = item[direction];
    if (target === null) values.delete(item.id);
    else values.set(item.id, structuredClone(target));
  }
  const order = change.order?.[direction] ?? [...values.keys()];
  if (order.length !== values.size || order.some((id) => !values.has(id))) throw new Error('编辑历史中的对象顺序无效。');
  return order.map((id) => values.get(id)!);
}

export function applySceneHistoryEntry(scene: SceneDocument, entry: SceneHistoryEntry, direction: Direction): SceneDocument {
  if (scene.projectId !== entry.projectId || scene.sceneId !== entry.sceneId) throw new Error('编辑历史不属于当前场景。');
  const expected: Direction = direction === 'before' ? 'after' : 'before';
  const next = structuredClone(scene);
  if (entry.entities) next.entities = applyCollection(next.entities, entry.entities, direction, (entity) => entity.entityId);
  if (entry.folders) next.folders = applyCollection(next.folders, entry.folders, direction, (folder) => folder.folderId);
  if (entry.regionViews) next.regionViews = applyCollection(next.regionViews, entry.regionViews, direction, (view) => view.id);
  for (const key of ['camera', 'environment', 'lighting', 'mqtt', 'simulation'] as const) {
    const change = entry[key];
    if (!change) continue;
    if (!same(scene[key], change[expected])) throw new Error('场景设置已改变，无法安全应用编辑历史。');
    const targetValue = change[direction];
    if (targetValue === undefined) delete (next as unknown as Record<string, unknown>)[key];
    else (next as unknown as Record<string, unknown>)[key] = structuredClone(targetValue);
  }
  return next;
}

export function historyTransformChanges(entry: SceneHistoryEntry, direction: Direction): Array<{ entityId: Id; transform: TransformData }> | null {
  if (!entry.entities || entry.entities.order || entry.folders || entry.regionViews || entry.camera || entry.environment || entry.lighting || entry.mqtt || entry.simulation) return null;
  const result: Array<{ entityId: Id; transform: TransformData }> = [];
  for (const item of entry.entities.items) {
    if (!item.before || !item.after) return null;
    const { transform: _before, ...before } = item.before;
    const { transform: _after, ...after } = item.after;
    if (!same(before, after)) return null;
    result.push({ entityId: item.id, transform: structuredClone(item[direction]!.transform) });
  }
  return result.length ? result : null;
}
