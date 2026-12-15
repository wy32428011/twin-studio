import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { App as AntApplication, Button, Modal } from 'antd';
import { useShallow } from 'zustand/react/shallow';
import type { CameraViewPreset, TransformTool } from '@shared/engine';
import type { Id } from '@shared/types';
import { BridgeError, useAppStore } from '../../store/app';
import { getRuntime } from './runtimeRef';
import { assertEntitiesRemovable, copyEntity, entityIsLocked, entityIsVisible, redoScene, removeEntities, undoScene } from './sceneOps';

export type EditorCommandId =
  | `tool.${TransformTool}` | 'space.toggle' | 'space.world' | 'space.local'
  | 'focus.selection' | 'focus.all' | 'edit.duplicate' | 'edit.array' | 'edit.delete' | 'edit.selectAll' | 'edit.cancel'
  | 'file.save' | 'history.undo' | 'history.redo' | `view.${CameraViewPreset}`
  | 'view.projection.toggle' | 'view.projection.perspective' | 'view.projection.orthographic' | 'view.compass' | 'help.shortcuts';

type Shortcut = { label: string; key?: string; code?: string; ctrl?: boolean; shift?: boolean; allowMeta?: boolean };
type CommandDescription = { id: EditorCommandId; label: string; group: string; detail?: string; keys: Shortcut[] };
const ctrl = { ctrl: true, allowMeta: true };

export const EDITOR_SHORTCUTS: CommandDescription[] = [
  { id: 'focus.selection', label: '聚焦选区', group: '视角', keys: [{ key: 'f', label: 'F' }] },
  { id: 'focus.all', label: '全景', group: '视角', keys: [{ key: 'f', shift: true, label: 'Shift+F' }] },
  { id: 'tool.select', label: '选择', group: '编辑', keys: [{ key: 'q', label: 'Q' }] },
  { id: 'tool.translate', label: '移动', group: '编辑', keys: [{ key: 'w', label: 'W' }] },
  { id: 'tool.rotate', label: '旋转', group: '编辑', keys: [{ key: 'e', label: 'E' }] },
  { id: 'tool.scale', label: '缩放', group: '编辑', keys: [{ key: 'r', label: 'R' }] },
  { id: 'space.toggle', label: '切换世界 / 局部坐标', group: '编辑', detail: '仅单选；多选仅支持世界坐标移动、旋转。', keys: [{ key: 'l', label: 'L' }] },
  { id: 'edit.duplicate', label: '单对象原位复制', group: '编辑', keys: [{ key: 'd', ...ctrl, label: 'Ctrl+D' }] },
  { id: 'edit.array', label: '精确阵列参数', group: '编辑', detail: '常用入口为 Shift+拖动模型本体或移动轴柄；仅模型与基础几何体。', keys: [{ key: 'd', ...ctrl, shift: true, label: 'Ctrl+Shift+D' }] },
  { id: 'edit.delete', label: '删除选中对象', group: '编辑', detail: '选区包含文件夹时解散所选文件夹，保留全部内容。仅选中对象时先确认删除。锁定与引用保护生效。', keys: [{ key: 'delete', label: 'Delete' }] },
  { id: 'edit.selectAll', label: '全选可见可编辑对象', group: '编辑', keys: [{ key: 'a', ...ctrl, label: 'Ctrl+A' }] },
  { id: 'edit.cancel', label: '取消当前交互 / 清空选区', group: '编辑', detail: '优先取消拖动，空闲时才清空选区。弹窗与下拉菜单保留自己的 Esc。', keys: [{ key: 'escape', label: 'Esc' }] },
  { id: 'file.save', label: '保存场景', group: '文档', keys: [{ key: 's', ...ctrl, label: 'Ctrl+S' }] },
  { id: 'history.undo', label: '撤销', group: '文档', keys: [{ key: 'z', ...ctrl, label: 'Ctrl+Z' }] },
  { id: 'history.redo', label: '重做', group: '文档', keys: [{ key: 'z', ...ctrl, shift: true, label: 'Ctrl+Shift+Z' }, { key: 'y', ...ctrl, label: 'Ctrl+Y' }] },
  { id: 'view.front', label: '前视图', group: '视角', keys: [{ code: 'Numpad1', label: 'Numpad1' }] },
  { id: 'view.back', label: '后视图', group: '视角', keys: [{ code: 'Numpad1', ctrl: true, label: 'Ctrl+Numpad1' }] },
  { id: 'view.right', label: '右视图', group: '视角', keys: [{ code: 'Numpad3', label: 'Numpad3' }] },
  { id: 'view.left', label: '左视图', group: '视角', keys: [{ code: 'Numpad3', ctrl: true, label: 'Ctrl+Numpad3' }] },
  { id: 'view.top', label: '俯视图', group: '视角', keys: [{ code: 'Numpad7', label: 'Numpad7' }] },
  { id: 'view.bottom', label: '仰视图', group: '视角', keys: [{ code: 'Numpad7', ctrl: true, label: 'Ctrl+Numpad7' }] },
  { id: 'view.projection.toggle', label: '切换透视 / 正交投影', group: '视角', keys: [{ code: 'Numpad5', label: 'Numpad5' }] },
  { id: 'view.isometric', label: '等轴测视图', group: '视角', keys: [{ code: 'Numpad0', label: 'Numpad0' }] },
  { id: 'help.shortcuts', label: '快捷键帮助', group: '帮助', keys: [{ key: 'f1', label: 'F1' }] }
];

export function shortcutLabel(id: EditorCommandId): string {
  return EDITOR_SHORTCUTS.find((command) => command.id === id)?.keys.map((key) => key.label).join(' / ') ?? '';
}

const modalSelector = '[role="dialog"], [role="alertdialog"]';
const overlaySelector = `${modalSelector}, [role="menu"], [role="listbox"], .twin-overlay-popup`;
const inputSelector = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="spinbutton"], [data-editor-shortcuts="off"]';

export function hasEditorOverlay(modalOnly = false): boolean {
  return [...document.querySelectorAll<HTMLElement>(modalOnly ? modalSelector : overlaySelector)].some((element) =>
    !element.closest('[hidden], [aria-hidden="true"]') && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden');
}

export function useEditorOverlayState(): { modalOpen: boolean; overlayOpen: boolean } {
  const [state, setState] = useState({ modalOpen: false, overlayOpen: false });
  useEffect(() => {
    let disposed = false;
    let queued = false;
    const update = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (disposed) return;
        const modalOpen = hasEditorOverlay(true);
        const overlayOpen = modalOpen || hasEditorOverlay();
        setState((previous) => previous.modalOpen === modalOpen && previous.overlayOpen === overlayOpen ? previous : { modalOpen, overlayOpen });
      });
    };
    const observer = new MutationObserver((records) => {
      // 只观察弹层相关变动，不让三维标签逐帧更新触发全页面扫描。
      if (records.some((record) => record.type === 'childList'
        ? [...record.addedNodes, ...record.removedNodes].some((node) => node instanceof Element && (node.matches(overlaySelector) || node.querySelector(overlaySelector)))
        : record.target instanceof Element && (record.target.matches(overlaySelector) || record.target.closest(overlaySelector) || record.target.querySelector(overlaySelector)))) update();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'] });
    update();
    return () => { disposed = true; observer.disconnect(); };
  }, []);
  return state;
}

export function isEditorTypingTarget(target: Element): boolean {
  // Tree 的只读辅助输入仅用于原生方向键导航，并不是文本编辑框。
  if (target instanceof HTMLInputElement && target.readOnly && target.closest('.scene-tree')) return false;
  return Boolean(target.closest(inputSelector));
}

export function focusEditorScope(event: ReactPointerEvent<HTMLElement>): void {
  const target = event.target instanceof Element ? event.target : null;
  if (!target || !event.currentTarget.contains(target) || target.closest(`${inputSelector}, ${overlaySelector}, button, a, [role="button"], [role="tree"]`)) return;
  event.currentTarget.focus({ preventScroll: true });
}

function matchesShortcut(event: KeyboardEvent, shortcut: Shortcut): boolean {
  if (event.altKey || event.shiftKey !== Boolean(shortcut.shift)) return false;
  if (shortcut.ctrl) {
    if (!(event.ctrlKey && !event.metaKey) && !(shortcut.allowMeta && event.metaKey && !event.ctrlKey)) return false;
  } else if (event.ctrlKey || event.metaKey) return false;
  return shortcut.code ? event.code === shortcut.code : event.key.toLowerCase() === shortcut.key;
}

function errorText(error: unknown): string {
  return error instanceof BridgeError ? [error.message, error.detail].filter(Boolean).join('：') : error instanceof Error ? error.message : '操作未完成';
}

type CommandArguments = { entityIds?: Id[]; pointerEvent?: MouseEvent };
export interface EditorCommands {
  canExecute(id: EditorCommandId, args?: CommandArguments): boolean;
  disabledReason(id: EditorCommandId, args?: CommandArguments): string | null;
  execute(id: EditorCommandId, args?: CommandArguments): void;
}

export const EditorCommandsContext = createContext<EditorCommands | null>(null);
export function useEditorCommands(): EditorCommands {
  const commands = useContext(EditorCommandsContext);
  if (!commands) throw new Error('编辑命令缺少场景上下文。');
  return commands;
}

interface CommandOptions {
  viewportReady: boolean;
  blocked: boolean;
  modalOpen: boolean;
  onSave(): Promise<void>;
  onOpenArray(): void;
  onOpenHelp(): void;
}

type CommandState = Pick<ReturnType<typeof useAppStore.getState>, 'page' | 'session' | 'scene' | 'selectedIds' | 'runtimeLoading' | 'contextState' | 'runtimeError' | 'operationPending' | 'saving' | 'transformDragging' | 'undoStack' | 'redoStack' | 'dirty'>;

export function useEditorCommandController(options: CommandOptions): EditorCommands {
  const { modal, message } = AntApplication.useApp();
  const state = useAppStore(useShallow((value) => ({
    page: value.page, session: value.session, scene: value.scene, selectedIds: value.selectedIds,
    runtimeLoading: value.runtimeLoading, contextState: value.contextState, runtimeError: value.runtimeError,
    operationPending: value.operationPending, saving: value.saving, transformDragging: value.transformDragging,
    undoStack: value.undoStack, redoStack: value.redoStack, dirty: value.dirty
  })));
  const latestOptions = useRef(options);
  latestOptions.current = options;

  function reason(id: EditorCommandId, current: CommandState, args?: CommandArguments, ignoreModal = false): string | null {
    const settings = latestOptions.current;
    if (!ignoreModal && settings.modalOpen) return '请先关闭当前弹窗或菜单';
    if (id === 'help.shortcuts') return null;
    if (!current.scene || !settings.viewportReady || !getRuntime()) return '三维场景尚未就绪';
    if (id === 'edit.cancel' && current.transformDragging) return null;
    if (settings.blocked || current.runtimeLoading || current.operationPending || current.saving || current.transformDragging) return '场景正在处理其他操作';
    if (current.contextState !== 'ready' || current.runtimeError) return '请先恢复场景运行状态';
    if (id.startsWith('view.') || id.startsWith('focus.') || id === 'edit.cancel') return null;
    if (current.page !== 'editor' || !current.session || current.session.readOnly) return '当前场景不可编辑';
    const ids = args?.entityIds ?? current.selectedIds;
    const selected = current.scene.entities.filter((entity) => ids.includes(entity.entityId));
    if (id === 'edit.delete') {
      if (!ids.length || selected.length !== ids.length) return '请先选择场景对象';
      if (selected.some((entity) => entityIsLocked(current.scene!, entity))) return '选中对象或所属文件夹已锁定';
    }
    const needsEditableSelection = id.startsWith('space.') || (id.startsWith('tool.') && id !== 'tool.select');
    if (needsEditableSelection && (selected.length !== ids.length || selected.some((entity) => entityIsLocked(current.scene!, entity) || !entityIsVisible(current.scene!, entity)))) return '选区包含隐藏、锁定或已移除对象';
    if ((id.startsWith('space.') || id === 'edit.duplicate' || id === 'edit.array') && selected.length !== 1) return '请选择一个对象';
    if (id === 'edit.array' && !['model', 'box', 'sphere', 'plane', 'cylinder'].includes(selected[0].kind)) return '请选择一个模型或基础几何体';
    if (id === 'tool.scale' && selected.length > 1) return '群组不支持缩放';
    const sky = current.scene.environment.background;
    if (id === 'tool.rotate' && sky.kind === 'procedural' && sky.sunLightEntityId && ids.includes(sky.sunLightEntityId)) return '关联天空的太阳灯不能旋转';
    if (id === 'file.save' && !current.dirty) return '场景没有未保存修改';
    if (id === 'history.undo' && !current.undoStack.length) return '没有可撤销的操作';
    if (id === 'history.redo' && !current.redoStack.length) return '没有可重做的操作';
    return null;
  }

  function confirmDelete(args?: CommandArguments) {
    const before = useAppStore.getState();
    if (!before.scene || !before.session) return;
    const ids = [...new Set(args?.entityIds ?? before.selectedIds)];
    assertEntitiesRemovable(before.scene, new Set(ids));
    modal.confirm({
      title: `删除选中的 ${ids.length} 个对象？`,
      content: '只删除场景中的对象实例，不删除项目共享资源或文件夹。',
      okText: '删除', cancelText: '取消', okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const current = useAppStore.getState();
          if (current.scene?.sceneId !== before.scene?.sceneId || current.session?.project.projectId !== before.session?.project.projectId || current.session?.rootPath !== before.session?.rootPath) throw new Error('项目或场景已切换，删除未应用。');
          const blocked = reason('edit.delete', current, { entityIds: ids }, true);
          if (blocked) throw new Error(blocked);
          await removeEntities(ids);
        } catch (error) { void message.error(errorText(error)); throw error; }
      }
    });
  }

  async function perform(id: EditorCommandId, args?: CommandArguments) {
    const current = useAppStore.getState();
    const blocked = reason(id, current, args);
    if (blocked) { void message.info(blocked); return; }
    const runtime = getRuntime();
    if (id === 'help.shortcuts') { latestOptions.current.onOpenHelp(); return; }
    if (!runtime || !current.scene) return;
    if (id.startsWith('tool.')) { current.setTool(id.slice(5) as TransformTool); return; }
    if (id.startsWith('space.')) {
      current.setSpace(id === 'space.toggle' ? current.space === 'world' ? 'local' : 'world' : id === 'space.world' ? 'world' : 'local');
      return;
    }
    if (id === 'focus.selection') {
      const ids = current.selectedIds.filter((entityId) => current.scene!.entities.some((entity) => entity.entityId === entityId && entityIsVisible(current.scene!, entity)));
      if (!ids.length || !runtime.getBounds(ids)) { void message.info('没有可聚焦的有效选区，请先选择可见对象。'); return; }
      runtime.focusSelection();
    } else if (id === 'focus.all') runtime.focusAll();
    else if (id === 'edit.duplicate') {
      await copyEntity(current.selectedIds[0], [[0, 0, 0]]);
      void message.success('已复制对象；设备绑定不会自动复制。');
    } else if (id === 'edit.array') latestOptions.current.onOpenArray();
    else if (id === 'edit.delete') confirmDelete(args);
    else if (id === 'edit.selectAll') {
      const ids = current.scene.entities.filter((entity) => entityIsVisible(current.scene!, entity) && !entityIsLocked(current.scene!, entity)).map((entity) => entity.entityId);
      current.setSelectedIds(ids);
      runtime.setSelection(ids);
    } else if (id === 'edit.cancel') {
      if (runtime.cancelInteraction()) return;
      current.setSelectedIds([]);
      runtime.setSelection([]);
    } else if (id === 'file.save') await latestOptions.current.onSave();
    else if (id === 'history.undo') await undoScene();
    else if (id === 'history.redo') await redoScene();
    else if (id.startsWith('view.projection.')) runtime.setCameraProjection(id === 'view.projection.toggle' ? runtime.captureCamera().projection === 'perspective' ? 'orthographic' : 'perspective' : id === 'view.projection.perspective' ? 'perspective' : 'orthographic');
    else if (id === 'view.compass') { if (args?.pointerEvent) runtime.handleViewHelperClick(args.pointerEvent); }
    else if (id.startsWith('view.')) runtime.setViewPreset(id.slice(5) as CameraViewPreset);
  }

  const commands: EditorCommands = {
    canExecute: (id, args) => reason(id, state, args) === null,
    disabledReason: (id, args) => reason(id, state, args),
    execute: (id, args) => { void perform(id, args).catch((error: unknown) => message.error(errorText(error))); }
  };
  const latestCommands = useRef(commands);
  latestCommands.current = commands;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (!target || !target.closest('[data-editor-shortcut-scope]') || isEditorTypingTarget(target) || hasEditorOverlay()) return;
      const command = EDITOR_SHORTCUTS.find((entry) => entry.keys.some((shortcut) => matchesShortcut(event, shortcut)));
      if (!command) return;
      // 已声明的编辑键在禁用状态也不落回浏览器；Ctrl+R、F5 等未绑定系统键完全放行。
      event.preventDefault();
      latestCommands.current.execute(command.id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  return commands;
}

export function EditorShortcutHelp({ open, onClose }: { open: boolean; onClose(): void }) {
  return <Modal title="场景快捷键" open={open} onCancel={onClose} footer={<Button onClick={onClose}>关闭</Button>} width={760} destroyOnHidden>
    <p className="dialog-description">点击或用 Tab 聚焦三维视口、场景层级或工具栏后生效；输入框保留文字编辑快捷键。编辑类 Ctrl 组合兼容 Meta。视角命令也可用于正常预览、历史回放和只读项目。编辑与运行预览中按 F11 切换场景全屏，无弹窗时按 Esc 退出。</p>
    <div className="shortcut-array-help"><strong>Shift+拖动：快速阵列</strong><p>选择单个模型或基础几何体，设置净间距后按住 Shift 拖动模型本体或移动轴柄，原件保留在起点。本体按起拖方向锁定世界轴，也可按 X/Y/Z 切换轴。拖远增加副本、拖回减少；释放左键确认，Esc 取消，包含原对象最多 200 个。Shift 单击仍用于多选。精确数量可用 {shortcutLabel('edit.array')}，Enter 校验并确认，Esc 取消未提交参数。</p></div>
    <div className="shortcut-array-help"><strong>场景层级内复制与粘贴</strong><p>在场景树中按 <kbd>Ctrl+C</kbd> 复制选中的对象和文件夹，再按 <kbd>Ctrl+V</kbd> 粘贴。选中文件夹时粘贴到其中，选中对象时粘贴到同级，清空选区或选择“粘贴到根目录”时粘贴到场景根目录。整批粘贴可以一次撤销。设备绑定保留在原对象上。</p></div>
    <div className="editor-shortcut-groups">{['编辑', '视角', '文档', '帮助'].map((group) => <section key={group}><h3>{group}</h3><dl>{EDITOR_SHORTCUTS.filter((entry) => entry.group === group).map((entry) => <div key={entry.id}><dt>{entry.label}{entry.detail && <small>{entry.detail}</small>}</dt><dd>{entry.keys.map((key) => <kbd key={key.label}>{key.label}</kbd>)}</dd></div>)}</dl></section>)}</div>
    <p className="dialog-hint">数字小键盘按物理键位识别；不接管场景树方向键，也不覆盖 Ctrl+R、F5 等系统快捷键。拖动中禁止保存、删除与其他变换。</p>
  </Modal>;
}
