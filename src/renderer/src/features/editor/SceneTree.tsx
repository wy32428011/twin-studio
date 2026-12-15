import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { App as AntApplication, Button, Dropdown, Input, Modal, Tooltip, Tree } from 'antd';
import type { MenuProps, TreeDataNode, TreeProps } from 'antd';
import {
  DeleteOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  FolderOutlined,
  LockOutlined,
  MoreOutlined,
  PlusOutlined,
  UngroupOutlined,
  UnlockOutlined
} from '@ant-design/icons';
import type { Id, SceneDocument, SceneFolder } from '@shared/types';
import { useAppStore } from '../../store/app';
import { changesOnlyRegionViews, type SceneHistoryEntry } from './sceneHistory';
import { editScene, entityIsLocked, folderIsLocked, moveEntityToFolder, updateEntity, updateFolders } from './sceneOps';
import { folderSubtreeIds, planFolderRemoval, projectTreeRows, protectedFolderIds, survivingTreeRows, type FolderRemoval, type FolderRemovalMode } from './sceneFolderEdits';
import { captureTreeClipboard, treePasteTarget, type SceneTreeClipboard } from './sceneTreeClipboard';
import { commitTreePaste, pastedRoots } from './sceneTreeClipboardEdit';
import { getRuntime } from './runtimeRef';
import { focusEditorScope, hasEditorOverlay, isEditorTypingTarget, shortcutLabel, useEditorCommands } from './editorCommands';

export function commitFolderRemoval(expected: SceneDocument, rootPath: string, plan: FolderRemoval): Promise<void> {
  return editScene((draft) => {
    const current = useAppStore.getState();
    if (current.scene !== expected || current.session?.rootPath !== rootPath) {
      throw new Error('项目或场景已变化，请重新检查文件夹内容。');
    }
    draft.folders = plan.next.folders;
    draft.entities = plan.next.entities;
    draft.lighting = plan.next.lighting;
  }, async (_before, after) => {
    const runtime = getRuntime();
    if (!runtime) throw new Error('三维场景尚未就绪。');
    const { assets } = useAppStore.getState();
    // 先把直属对象挂到仍然存在的上级，再移除旧容器，避免运行态经过悬空父级。
    for (const entity of plan.promotedEntities) await runtime.upsertEntity(entity, assets);
    const { selectedIds } = useAppStore.getState();
    const selection = selectedIds.some((id) => plan.removedEntityIds.has(id))
      ? selectedIds.filter((id) => !plan.removedEntityIds.has(id)) : selectedIds;
    for (const id of plan.removedEntityIds) runtime.removeEntity(id);
    runtime.setFolders(after.folders);
    if (plan.removedEntityIds.size) runtime.setLighting(after.lighting);
    const latest = useAppStore.getState();
    if (latest.runtimeError || latest.contextState !== 'ready' || getRuntime() !== runtime) {
      throw new Error(latest.runtimeError ?? '三维场景状态已变化。');
    }
    if (latest.selectedIds !== selection) latest.setSelectedIds(selection);
    runtime.setSelection(selection);
  });
}

// 通用编辑历史只存实体 ID。树行跟随同一条目的生命周期，退出预览后仍能撤销回文件夹选区。
const treeRowsByEntry = new WeakMap<SceneHistoryEntry, { before: string[] | null; after: string[] | null }>();

export function trackFolderSelectionHistory(readRows: () => string[] | null, restore: (keys: string[] | null, ids: Id[]) => void) {
  let before: string[] | null = null;
  return useAppStore.subscribe((state, previous) => {
    if (state.operationPending && !previous.operationPending) before = readRows();
    if (state.undoStack === previous.undoStack && state.redoStack === previous.redoStack) return;
    const undo = state.undoStack.at(-1);
    const redo = state.redoStack.at(-1);
    if (redo && redo === previous.undoStack.at(-1)) {
      if (!changesOnlyRegionViews(redo)) restore(treeRowsByEntry.get(redo)?.before ?? null, state.selectedIds);
    } else if (undo && undo === previous.redoStack.at(-1)) {
      if (!changesOnlyRegionViews(undo)) restore(treeRowsByEntry.get(undo)?.after ?? null, state.selectedIds);
    } else if (undo && state.scene && (before || pastedRoots.has(state.scene))) {
      const removed = new Set(undo.entities?.items.filter((item) => item.after === null).map((item) => item.id));
      const expected = undo.selectionBefore.filter((id) => !removed.has(id));
      const sameSelection = expected.length === state.selectedIds.length && expected.every((id, index) => id === state.selectedIds[index]);
      const after = pastedRoots.get(state.scene) ?? (before && sameSelection ? survivingTreeRows(state.scene, before, state.selectedIds) : null);
      treeRowsByEntry.set(undo, { before, after });
      restore(after, state.selectedIds);
    }
    before = null;
  });
}

let prevTreeScene: SceneDocument | null = null;
let prevTreeKey = '';
function selectSceneTreeKey(state: { scene: SceneDocument | null }): string {
  const s = state.scene;
  if (s === prevTreeScene) return prevTreeKey;
  prevTreeScene = s;
  if (!s) { prevTreeKey = ''; return ''; }
  let key = `${s.sceneId}:`;
  for (const f of s.folders) key += `F(${f.folderId},${f.name},${f.parentFolderId ?? ''},${f.visible ? 1 : 0},${f.locked ? 1 : 0});`;
  for (const e of s.entities) key += `E(${e.entityId},${e.name},${e.folderId ?? ''},${e.visible ? 1 : 0},${e.locked ? 1 : 0});`;
  prevTreeKey = key;
  return key;
}

export function SceneTree() {
  const { message, modal } = AntApplication.useApp();
  const commands = useEditorCommands();
  const sceneId = useAppStore((state) => state.scene?.sceneId ?? null);
  const projectId = useAppStore((state) => state.session?.project.projectId);
  const rootPath = useAppStore((state) => state.session?.rootPath);
  const [clipboard, setClipboard] = useState<SceneTreeClipboard | null>(null);
  const activeClip = clipboard && clipboard.projectId === projectId && clipboard.sceneId === sceneId && clipboard.rootPath === rootPath ? clipboard : null;
  const treeKey = useAppStore(selectSceneTreeKey);
  const selectedIds = useAppStore((state) => state.selectedIds);
  const contextUnavailable = useAppStore((state) => state.contextState !== 'ready');
  const readOnly = !commands.canExecute('tool.select', { entityIds: [] });
  const operationPending = useAppStore((state) => state.operationPending);
  const [query, setQuery] = useState('');
  // 树选的是容器或对象行；三维视口选的是这些行覆盖的实体。视口重选后，以新的实体选区为准。
  const [treeSelection, setTreeSelection] = useState<{ keys: string[]; projectedIds: Id[] } | null>(null);
  const selectionRef = useRef(treeSelection);
  const [expandedFolders, setExpandedFolders] = useState<string[]>(() => useAppStore.getState().scene?.folders.map((folder) => `f:${folder.folderId}`) ?? []);
  const [searchCollapsed, setSearchCollapsed] = useState<Set<string>>(() => new Set());
  const [folderParent, setFolderParent] = useState<Id | null>(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [renamingFolder, setRenamingFolder] = useState<SceneFolder | null>(null);
  const [folderName, setFolderName] = useState('');

  useEffect(() => {
    setExpandedFolders(useAppStore.getState().scene?.folders.map((folder) => `f:${folder.folderId}`) ?? []);
    setSearchCollapsed(new Set());
    setClipboard(null);
  }, [projectId, rootPath, sceneId]);

  async function run(action: () => Promise<void>) {
    try { await action(); } catch (error) { void message.error(error instanceof Error ? error.message : '场景操作失败'); }
  }

  async function toggleFolder(folder: SceneFolder, field: 'visible' | 'locked') {
    await updateFolders((folders, draft) => {
      const target = folders.find((item) => item.folderId === folder.folderId);
      if (!target) throw new Error('文件夹已不存在');
      if (folderIsLocked(draft, target.parentFolderId)) throw new Error('上级文件夹已锁定，请先解锁。');
      target[field] = !target[field];
    });
  }

  async function toggleEntity(entityId: Id, field: 'visible' | 'locked') {
    await updateEntity(entityId, (entity) => {
      const current = useAppStore.getState().scene;
      if (!current || folderIsLocked(current, entity.folderId)) throw new Error('所属文件夹已锁定，请先解锁。');
      entity[field] = !entity[field];
    });
  }

  async function createFolder() {
    const value = folderName.trim().normalize('NFC');
    if (!value) { void message.warning('请输入文件夹名称'); return; }
    await run(async () => {
      await updateFolders((folders, draft) => {
        if (folderIsLocked(draft, folderParent)) throw new Error('目标文件夹已锁定，请先解锁。');
        folders.push({ folderId: crypto.randomUUID(), name: value, parentFolderId: folderParent, visible: true, locked: false });
      });
      setFolderName('');
      setNewFolderOpen(false);
    });
  }

  async function renameFolder() {
    const name = folderName.trim().normalize('NFC');
    const id = renamingFolder?.folderId;
    if (!name || !id) { void message.warning('请输入文件夹名称'); return; }
    await run(async () => {
      await updateFolders((folders, draft) => {
        const target = folders.find((folder) => folder.folderId === id);
        if (!target) throw new Error('文件夹已不存在。');
        if (folderIsLocked(draft, target.parentFolderId)) throw new Error('上级文件夹已锁定，请先解锁。');
        target.name = name;
      });
      setRenamingFolder(null);
      setFolderName('');
    });
  }

  async function moveFolder(folderId: Id, parentId: Id | null) {
    await updateFolders((folders, draft) => {
      const folder = folders.find((item) => item.folderId === folderId);
      if (!folder) throw new Error('文件夹已不存在。');
      if (protectedFolderIds(draft).has(folderId) || folderIsLocked(draft, parentId)) throw new Error('文件夹、其中的内容或目标文件夹已锁定，请先解锁。');
      if (parentId && folderSubtreeIds(folders, [folderId]).has(parentId)) throw new Error('文件夹不能移入自身或其子文件夹。');
      folder.parentFolderId = parentId;
    });
  }

  async function removeFolders(ids: Id[], mode: FolderRemovalMode) {
    const { scene, session } = useAppStore.getState();
    if (!scene || !session) return;
    const plan = planFolderRemoval(scene, ids, mode);
    if (mode === 'dissolve') {
      await commitFolderRemoval(scene, session.rootPath, plan);
      void message.success('已解散文件夹并保留内容。');
      return;
    }
    const name = scene.folders.find((folder) => folder.folderId === ids[0])!.name;
    modal.confirm({
      title: `连同内容删除文件夹“${name}”？`,
      content: `将删除 ${scene.folders.length - plan.next.folders.length} 个文件夹（含当前文件夹）和 ${plan.removedEntityIds.size} 个场景对象。项目共享资源保留。`,
      okText: '删除文件夹及全部内容', cancelText: '取消', okButtonProps: { danger: true },
      focusable: { autoFocusButton: 'cancel' },
      onOk: () => run(() => commitFolderRemoval(scene, session.rootPath, plan))
    });
  }

  function confirmRemoveEntities(ids: Id[]) {
    commands.execute('edit.delete', { entityIds: ids });
  }

  function restoreRows(keys: string[] | null, projectedIds: Id[]) {
    const selection = keys?.some((key) => key.startsWith('f:')) ? { keys, projectedIds } : null;
    selectionRef.current = selection;
    setTreeSelection(selection);
  }

  function currentFolderRows(): string[] | null {
    const { scene, selectedIds } = useAppStore.getState();
    const selection = selectionRef.current;
    return scene && selection?.projectedIds === selectedIds ? survivingTreeRows(scene, selection.keys, selectedIds) : null;
  }

  function currentKeys(): string[] {
    return currentFolderRows() ?? useAppStore.getState().selectedIds.map((id) => `e:${id}`);
  }

  function selectRows(rows: string[]) {
    const state = useAppStore.getState();
    if (!state.scene || state.operationPending) return;
    const ids = projectTreeRows(state.scene, rows);
    restoreRows(rows, ids);
    state.setSelectedIds(ids);
    getRuntime()?.setSelection(ids);
  }

  function selectMenuRow(key: string) {
    if (!currentKeys().includes(key)) selectRows([key]);
  }

  function copyRows() {
    const { scene, session } = useAppStore.getState();
    if (!scene || !session || readOnly || operationPending) return;
    const clip = captureTreeClipboard(scene, session.rootPath, currentKeys());
    setClipboard(clip);
    void message.success(`已复制 ${clip.folders.length} 个文件夹、${clip.entities.length} 个对象。离开当前场景编辑页后剪贴板清空。`);
  }

  async function pasteRows(target: Id | null) {
    if (!activeClip || readOnly || operationPending) return;
    await commitTreePaste(activeClip, target);
    if (target) setExpandedFolders((keys) => [...new Set([...keys, `f:${target}`])]);
    void message.success(`已粘贴 ${activeClip.folders.length} 个文件夹、${activeClip.entities.length} 个对象。设备绑定仅保留在原对象。`);
  }

  const { nodes, searchFolders, protectedIds } = useMemo(() => {
    const scene = useAppStore.getState().scene;
    const protectedIds = scene ? protectedFolderIds(scene) : new Set<Id>();
    if (!scene) return { nodes: [], searchFolders: [], protectedIds };
    const folderNodes = new Map<Id, TreeDataNode>();
    const matches = query.trim().toLocaleLowerCase();
    const isMatch = (value: string) => !matches || value.toLocaleLowerCase().includes(matches);
    const includedFolders = new Set<Id>();
    for (const folder of scene.folders) if (isMatch(folder.name)) includedFolders.add(folder.folderId);
    for (const entity of scene.entities) if (isMatch(entity.name) && entity.folderId) includedFolders.add(entity.folderId);
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const folder of scene.folders) {
        if (includedFolders.has(folder.folderId) && folder.parentFolderId && !includedFolders.has(folder.parentFolderId)) {
          includedFolders.add(folder.parentFolderId);
          expanded = true;
        }
      }
    }
    const root: TreeDataNode[] = [];
    for (const folder of scene.folders) {
      if (!includedFolders.has(folder.folderId)) continue;
      const locked = folderIsLocked(scene, folder.folderId);
      const protectedBranch = protectedIds.has(folder.folderId);
      const removalDisabled = readOnly || operationPending || protectedBranch;
      const lockHint = protectedBranch ? '请先解锁文件夹、上级或其中的内容' : undefined;
      const rowKey = `f:${folder.folderId}`;
      const menu: MenuProps = { items: [
        { key: 'copy', label: '复制选区（Ctrl+C）', disabled: removalDisabled, title: lockHint },
        { key: 'paste', label: '粘贴到此文件夹（Ctrl+V）', disabled: !activeClip || readOnly || operationPending || locked },
        { type: 'divider' },
        { key: 'new', label: '新建子文件夹', disabled: readOnly || operationPending || locked },
        { key: 'rename', label: '重命名', disabled: readOnly || operationPending || locked },
        { key: 'root', label: '移至根目录', disabled: removalDisabled || !folder.parentFolderId, title: lockHint },
        { key: 'dissolve', label: '解散文件夹，保留内容', disabled: removalDisabled, title: lockHint },
        { type: 'divider' },
        { key: 'recursive', label: '删除文件夹及全部内容…', danger: true, disabled: removalDisabled, title: lockHint }
      ], onClick: ({ key, domEvent }) => {
        domEvent.stopPropagation();
        if (key === 'copy') void run(async () => copyRows());
        else if (key === 'paste') void run(() => pasteRows(folder.folderId));
        else if (key === 'new') { setFolderParent(folder.folderId); setFolderName(''); setNewFolderOpen(true); }
        else if (key === 'rename') { setFolderName(folder.name); setRenamingFolder(folder); }
        else if (key === 'root') void run(() => moveFolder(folder.folderId, null));
        else if (key === 'dissolve' || key === 'recursive') void run(() => removeFolders([folder.folderId], key));
      }};
      folderNodes.set(folder.folderId, {
        key: rowKey,
        isLeaf: false,
        icon: <FolderOutlined />,
        title: <Dropdown menu={menu} trigger={['contextMenu']}><span className="tree-label" onContextMenuCapture={() => selectMenuRow(rowKey)}>
          <span className="tree-name">{folder.name}</span>
          <span className="tree-actions">
            <button aria-label={folder.visible ? '隐藏文件夹' : '显示文件夹'} disabled={readOnly || operationPending || folderIsLocked(scene, folder.parentFolderId)} onClick={(event) => { event.stopPropagation(); void run(() => toggleFolder(folder, 'visible')); }}>{folder.visible ? <EyeOutlined /> : <EyeInvisibleOutlined />}</button>
            <button aria-label={folder.locked ? '解锁文件夹' : '锁定文件夹'} disabled={readOnly || operationPending || folderIsLocked(scene, folder.parentFolderId)} onClick={(event) => { event.stopPropagation(); void run(() => toggleFolder(folder, 'locked')); }}>{folder.locked ? <LockOutlined /> : <UnlockOutlined />}</button>
            <Dropdown menu={menu} trigger={['click']} disabled={readOnly || operationPending}>
              <button type="button" aria-label={`文件夹操作：${folder.name}`} aria-haspopup="menu" disabled={readOnly || operationPending}
                onClick={(event) => { event.stopPropagation(); selectMenuRow(rowKey); }} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}><MoreOutlined /></button>
            </Dropdown>
          </span>
        </span></Dropdown>,
        children: []
      });
    }
    for (const folder of scene.folders) {
      const node = folderNodes.get(folder.folderId);
      if (!node) continue;
      const parent = folder.parentFolderId ? folderNodes.get(folder.parentFolderId) : null;
      (parent?.children ?? root).push(node);
    }
    for (const entity of scene.entities) {
      if (!isMatch(entity.name) && !(entity.folderId && includedFolders.has(entity.folderId) && !matches)) continue;
      const locked = entityIsLocked(scene, entity);
      const rowKey = `e:${entity.entityId}`;
      const menu: MenuProps = { items: [
        { key: 'copy', label: '复制选区（Ctrl+C）', disabled: readOnly || operationPending || locked || entity.kind === 'model-generator' },
        { key: 'paste', label: '粘贴到同级（Ctrl+V）', disabled: !activeClip || readOnly || operationPending || folderIsLocked(scene, entity.folderId) },
        { type: 'divider' },
        { key: 'root', label: '移至根目录', disabled: readOnly || operationPending || locked || !entity.folderId },
        { key: 'remove', label: '删除对象', danger: true, disabled: readOnly || operationPending || locked }
      ], onClick: ({ key, domEvent }) => {
        domEvent.stopPropagation();
        if (key === 'copy') void run(async () => copyRows());
        else if (key === 'paste') void run(() => pasteRows(entity.folderId));
        else if (key === 'root') void run(() => moveEntityToFolder(entity.entityId, null));
        else if (key === 'remove') confirmRemoveEntities([entity.entityId]);
      } };
      const node: TreeDataNode = {
        key: rowKey,
        title: <Dropdown menu={menu} trigger={['contextMenu']}><span className="tree-label" onContextMenuCapture={() => selectMenuRow(rowKey)}><span className="tree-name">{entity.name}</span><span className="tree-actions"><button aria-label={entity.visible ? '隐藏对象' : '显示对象'} disabled={readOnly || operationPending || folderIsLocked(scene, entity.folderId)} onClick={(event) => { event.stopPropagation(); void run(() => toggleEntity(entity.entityId, 'visible')); }}>{entity.visible ? <EyeOutlined /> : <EyeInvisibleOutlined />}</button><button aria-label={entity.locked ? '解锁对象' : '锁定对象'} disabled={readOnly || operationPending || folderIsLocked(scene, entity.folderId)} onClick={(event) => { event.stopPropagation(); void run(() => toggleEntity(entity.entityId, 'locked')); }}>{entity.locked ? <LockOutlined /> : <UnlockOutlined />}</button></span></span></Dropdown>
      };
      const parent = entity.folderId ? folderNodes.get(entity.folderId) : null;
      (parent?.children ?? root).push(node);
    }
    return { nodes: root, searchFolders: [...includedFolders].map((id) => `f:${id}`), protectedIds };
  }, [treeKey, query, readOnly, operationPending, activeClip]);

  const selectedRows = useMemo(() => {
    const scene = useAppStore.getState().scene;
    return scene && treeSelection?.projectedIds === selectedIds ? survivingTreeRows(scene, treeSelection.keys, selectedIds) : null;
  }, [treeKey, treeSelection, selectedIds]);
  const selectedFolderIds = selectedRows?.filter((key) => key.startsWith('f:')).map((key) => key.slice(2)) ?? [];
  const hasFolderSelection = selectedFolderIds.length > 0;
  const selectedKeys = selectedRows ?? selectedIds.map((id) => `e:${id}`);

  const readRows = useEffectEvent(currentFolderRows);
  useEffect(() => trackFolderSelectionHistory(readRows, restoreRows), []);

  // 点选文件夹的唯一实体（或空目录下点空白）时视口不会重复发布相同的 ID。
  // 只交还普通短点击的树行身份，保留修饰键多选、相机拖动和树键盘操作。
  useEffect(() => {
    let down: PointerEvent | null = null;
    const modified = (event: PointerEvent) => event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;
    const cancel = () => { down = null; };
    function start(event: PointerEvent) {
      if (!event.isPrimary) return;
      // 到达冒泡阶段时，视口已经通过 onTransformActive 标记了命中手柄的按下。
      const { operationPending, transformDragging } = useAppStore.getState();
      down = selectionRef.current && !operationPending && !transformDragging && event.button === 0 && !modified(event) &&
        event.target instanceof HTMLCanvasElement && event.target.closest('[data-editor-shortcut-scope="viewport"]') ? event : null;
    }
    function move(event: PointerEvent) {
      if (down?.pointerId === event.pointerId && Math.hypot(down.clientX - event.clientX, down.clientY - event.clientY) > 4) cancel();
    }
    function finish(event: PointerEvent) {
      if (down?.pointerId !== event.pointerId) return;
      const { operationPending, transformDragging, selectedIds } = useAppStore.getState();
      if (down.target === event.target && event.button === 0 && !modified(event) && !operationPending && !transformDragging &&
          Math.hypot(down.clientX - event.clientX, down.clientY - event.clientY) <= 4) restoreRows(null, selectedIds);
      cancel();
    }
    document.addEventListener('pointerdown', start);
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointerup', finish);
    document.addEventListener('pointercancel', cancel, true);
    document.addEventListener('lostpointercapture', cancel, true);
    window.addEventListener('blur', cancel);
    return () => {
      document.removeEventListener('pointerdown', start);
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', cancel, true);
      document.removeEventListener('lostpointercapture', cancel, true);
      window.removeEventListener('blur', cancel);
    };
  }, []);
  const dissolveDisabled = readOnly || operationPending || selectedFolderIds.some((id) => protectedIds.has(id));
  const deleteLabel = hasFolderSelection ? '解散选中文件夹，保留内容' : '删除选中对象';

  const onTreeShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    const clipboardKey = event.ctrlKey !== event.metaKey && (key === 'c' || key === 'v');
    const folderDelete = hasFolderSelection && key === 'delete' && !event.ctrlKey && !event.metaKey;
    if (!clipboardKey && !folderDelete) return;
    const target = event.target;
    if (!(target instanceof Element) || !target.closest('[data-editor-shortcut-scope]') || hasEditorOverlay()) return;
    if (isEditorTypingTarget(target)) return;
    if (folderDelete) {
      // 即使文件夹已锁定，也不能让 Delete 落回“删除对象”，误用视口中的展开选区。
      event.preventDefault();
      if (!dissolveDisabled) void run(() => removeFolders(selectedFolderIds, 'dissolve'));
      return;
    }
    const { scene } = useAppStore.getState();
    if (readOnly || operationPending || !scene) return;
    const keys = currentKeys();
    if (key === 'c' ? !keys.length || window.getSelection()?.type === 'Range' : !activeClip) return;
    event.preventDefault();
    void run(async () => {
      if (key === 'c') copyRows();
      else await pasteRows(treePasteTarget(scene, keys.at(-1)));
    });
  });
  useEffect(() => {
    document.addEventListener('keydown', onTreeShortcut);
    return () => document.removeEventListener('keydown', onTreeShortcut);
  }, []);

  const searchActive = query.trim().length > 0;
  const expandedKeys = searchActive ? searchFolders.filter((key) => !searchCollapsed.has(key)) : expandedFolders;
  const onExpand: TreeProps['onExpand'] = (keys) => {
    const next = new Set(keys.map(String));
    if (searchActive) setSearchCollapsed(new Set(searchFolders.filter((key) => !next.has(key))));
    else setExpandedFolders([...next]);
  };

  const onSelect: TreeProps['onSelect'] = (keys, info) => {
    const event = info?.nativeEvent;
    const multiModifier = Boolean(event && (event.ctrlKey || event.metaKey || event.shiftKey));
    if (!multiModifier && info?.node?.key !== undefined) {
      selectRows([String(info.node.key)]);
      return;
    }
    selectRows(keys.map(String));
  };

  const onDrop: TreeProps['onDrop'] = (info) => {
    const scene = useAppStore.getState().scene;
    if (!scene || readOnly || info.dropToGap) return;
    const source = String(info.dragNode.key);
    const target = String(info.node.key);
    if (!target.startsWith('f:')) { void message.info('请将对象或文件夹拖放到目标文件夹上'); return; }
    const parentId = target.slice(2);
    if (source.startsWith('f:')) {
      const folderId = source.slice(2);
      void run(() => moveFolder(folderId, parentId));
    } else if (source.startsWith('e:')) {
      void run(() => moveEntityToFolder(source.slice(2), parentId));
    }
  };

  return (
    <aside className="editor-side hierarchy-panel" inert={contextUnavailable} data-editor-shortcut-scope="tree" tabIndex={0} onPointerDownCapture={focusEditorScope}>
      <div className="panel-heading"><strong>场景层级</strong><div>
        <Button aria-label="新建文件夹" type="text" size="small" icon={<PlusOutlined />} disabled={readOnly || operationPending} onClick={() => { setFolderParent(null); setFolderName(''); setNewFolderOpen(true); }} />
        <Tooltip title={`${deleteLabel}（${shortcutLabel('edit.delete')}）`}><Button aria-label={deleteLabel} type="text" size="small" icon={hasFolderSelection ? <UngroupOutlined /> : <DeleteOutlined />}
          disabled={hasFolderSelection ? dissolveDisabled : !commands.canExecute('edit.delete')}
          onClick={() => hasFolderSelection ? void run(() => removeFolders(selectedFolderIds, 'dissolve')) : confirmRemoveEntities(selectedIds)} /></Tooltip>
      </div></div>
      <div className="panel-search"><Input.Search placeholder="搜索场景对象" aria-label="搜索场景对象" allowClear value={query} onChange={(event) => { setQuery(event.target.value); setSearchCollapsed(new Set()); }} /></div>
      <Dropdown trigger={['contextMenu']} menu={{ items: [{ key: 'paste-root', label: '粘贴到场景根目录', disabled: !activeClip || readOnly || operationPending }], onClick: () => void run(() => pasteRows(null)) }}>
        <div className="hierarchy-root"><span>◇</span>{sceneId ? '当前场景' : '未打开场景'}{activeClip && <Button type="text" size="small" disabled={readOnly || operationPending} onClick={() => void run(() => pasteRows(null))}>粘贴到根目录</Button>}</div>
      </Dropdown>
      <div className="tree-scroll"><Tree className="scene-tree" showIcon multiple draggable={!readOnly && !operationPending} blockNode autoExpandParent={false} expandedKeys={expandedKeys} onExpand={onExpand} treeData={nodes} selectedKeys={selectedKeys} onSelect={onSelect} onDrop={onDrop} /></div>
      <Modal title="新建文件夹" open={newFolderOpen} onOk={() => void createFolder()} onCancel={() => setNewFolderOpen(false)} okText="创建" cancelText="取消" destroyOnHidden><Input value={folderName} autoFocus maxLength={200} placeholder="文件夹名称" onChange={(event) => setFolderName(event.target.value)} onPressEnter={() => void createFolder()} /></Modal>
      <Modal title="重命名文件夹" open={renamingFolder !== null} onOk={() => void renameFolder()} onCancel={() => setRenamingFolder(null)} okText="保存" cancelText="取消" destroyOnHidden><Input value={folderName} autoFocus maxLength={200} aria-label="文件夹名称" onChange={(event) => setFolderName(event.target.value)} onPressEnter={() => void renameFolder()} /></Modal>
    </aside>
  );
}
