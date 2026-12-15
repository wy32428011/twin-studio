import type { Id, SceneDocument, SceneEntity, SceneFolder } from '@shared/types';
import { assertEntitiesRemovable } from './sceneOps';

function indexChildren(folders: readonly SceneFolder[]): Map<Id, SceneFolder[]> {
  const children = new Map<Id, SceneFolder[]>();
  for (const folder of folders) {
    if (folder.parentFolderId === null) continue;
    const siblings = children.get(folder.parentFolderId);
    if (siblings) siblings.push(folder);
    else children.set(folder.parentFolderId, [folder]);
  }
  return children;
}

export function folderSubtreeIds(folders: readonly SceneFolder[], roots: readonly Id[]): Set<Id> {
  const ids = new Set(roots);
  if (!ids.size) return ids;
  const children = indexChildren(folders);
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child.folderId);
  }
  return ids;
}

/** 移动或移除容器会影响整棵子树。锁定节点的祖先和锁定文件夹的后代均受保护，兄弟分支仍可编辑。 */
export function protectedFolderIds(scene: SceneDocument): Set<Id> {
  const lockedFolders = scene.folders.filter((folder) => folder.locked).map((folder) => folder.folderId);
  const protectedIds = folderSubtreeIds(scene.folders, lockedFolders);
  const parents = new Map(scene.folders.map((folder) => [folder.folderId, folder.parentFolderId]));
  const ancestors = new Set(lockedFolders);
  for (const entity of scene.entities) {
    if (entity.locked && entity.folderId !== null) ancestors.add(entity.folderId);
  }
  for (const id of ancestors) {
    protectedIds.add(id);
    const parent = parents.get(id);
    if (parent) ancestors.add(parent);
  }
  return protectedIds;
}

export function projectTreeRows(scene: SceneDocument, keys: readonly string[]): Id[] {
  const folders = folderSubtreeIds(scene.folders, keys.filter((key) => key.startsWith('f:')).map((key) => key.slice(2)));
  const ids = new Set(keys.filter((key) => key.startsWith('e:')).map((key) => key.slice(2)));
  if (folders.size) {
    for (const entity of scene.entities) if (entity.folderId && folders.has(entity.folderId)) ids.add(entity.entityId);
  }
  return [...ids];
}

/** 文件夹变化后，只在其整个子树仍属于实际实体选区时显示容器选区；已提升的成员显示为独立对象。 */
export function survivingTreeRows(scene: SceneDocument, keys: readonly string[], selectedIds: readonly Id[]): string[] | null {
  const existing = new Set(scene.folders.map((folder) => `f:${folder.folderId}`));
  const folders = keys.filter((key) => existing.has(key));
  if (!folders.length) return null;
  const covered = new Set(projectTreeRows(scene, folders));
  const selected = new Set(selectedIds);
  for (const id of covered) if (!selected.has(id)) return null;
  const rows = keys.filter((key) => existing.has(key) || (key.startsWith('e:') && selected.has(key.slice(2))));
  const explicit = new Set(rows);
  // 保留原点击顺序（末行是键盘粘贴目标），只在末尾追加解散后提升的对象。
  return rows.concat(selectedIds.filter((id) => !covered.has(id) && !explicit.has(`e:${id}`)).map((id) => `e:${id}`));
}

export type FolderRemovalMode = 'dissolve' | 'recursive';

export interface FolderRemoval {
  next: SceneDocument;
  promotedEntities: SceneEntity[];
  removedEntityIds: Set<Id>;
}

/** 只计算下一份文档。调用者在同一个 editScene 历史步骤中应用结果并同步运行态。 */
export function planFolderRemoval(scene: SceneDocument, folderIds: readonly Id[], mode: FolderRemovalMode): FolderRemoval {
  const selected = new Set(folderIds);
  const existing = new Set(scene.folders.map((folder) => folder.folderId));
  if (!selected.size || folderIds.some((id) => !existing.has(id))) throw new Error('文件夹已不存在，请重新选择。');
  const protectedIds = protectedFolderIds(scene);
  if (folderIds.some((id) => protectedIds.has(id))) throw new Error('文件夹、上级或其中的内容已锁定，请先解锁。');

  const removedEntityIds = new Set<Id>();
  const promotedEntities: SceneEntity[] = [];
  if (mode === 'recursive') {
    const subtree = folderSubtreeIds(scene.folders, folderIds);
    const entities = scene.entities.filter((entity) => {
      if (entity.folderId === null || !subtree.has(entity.folderId)) return true;
      removedEntityIds.add(entity.entityId);
      return false;
    });
    assertEntitiesRemovable(scene, removedEntityIds);
    const folders = scene.folders.filter((folder) => !subtree.has(folder.folderId));
    const overrides = scene.lighting.overrides.filter((item) => item.entityId === null || !removedEntityIds.has(item.entityId));
    return { next: { ...scene, folders, entities, lighting: { ...scene.lighting, overrides } }, promotedEntities, removedEntityIds };
  }

  const children = indexChildren(scene.folders);
  const destinations = new Map<Id, { parentId: Id | null; visible: boolean }>();
  const folders: SceneFolder[] = [];
  for (const folder of scene.folders) {
    // 被解散容器的子文件夹在原容器的兄弟位置展开，保留其显示顺序（包括空目录）。
    if (folder.parentFolderId !== null && selected.has(folder.parentFolderId)) continue;
    if (!selected.has(folder.folderId)) { folders.push(folder); continue; }
    const parentId = folder.parentFolderId;
    const stack = [{ current: folder, visible: true }];
    while (stack.length) {
      const { current, visible } = stack.pop()!;
      const promotedVisible = visible && current.visible;
      if (!selected.has(current.folderId)) {
        folders.push({ ...current, parentFolderId: parentId, visible: promotedVisible });
        continue;
      }
      destinations.set(current.folderId, { parentId, visible: promotedVisible });
      const direct = children.get(current.folderId) ?? [];
      for (let index = direct.length - 1; index >= 0; index--) stack.push({ current: direct[index], visible: promotedVisible });
    }
  }
  const entities = scene.entities.map((entity) => {
    const destination = entity.folderId === null ? undefined : destinations.get(entity.folderId);
    if (!destination) return entity;
    const promoted = { ...entity, folderId: destination.parentId, visible: entity.visible && destination.visible };
    promotedEntities.push(promoted);
    return promoted;
  });
  return { next: { ...scene, folders, entities }, promotedEntities, removedEntityIds };
}
