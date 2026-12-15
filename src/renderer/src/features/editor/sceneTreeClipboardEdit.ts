import type { Id, SceneDocument } from '@shared/types';
import { bridge, unwrap, useAppStore } from '../../store/app';
import { getRuntime } from './runtimeRef';
import { projectTreeRows } from './sceneFolderEdits';
import { editScene } from './sceneOps';
import { prepareTreePaste, type SceneTreeClipboard } from './sceneTreeClipboard';

// 空目录没有视口实体。只为本次成功提交的文档补充树行身份。
export const pastedRoots = new WeakMap<SceneDocument, string[]>();

export async function commitTreePaste(clip: SceneTreeClipboard, target: Id | null): Promise<void> {
  const { scene: original, assets } = useAppStore.getState();
  const runtime = getRuntime();
  if (!original || !runtime) throw new Error('三维场景尚未就绪。');
  let roots: string[];
  let pending: SceneDocument | undefined;
  let view: SceneDocument['camera'] | undefined;
  let selection: Id[] = [];
  let dirty = false;
  let loadError: string | null = null;

  function checkScope(expected: SceneDocument) {
    const state = useAppStore.getState();
    if (state.scene !== expected || state.assets !== assets || state.session?.project.projectId !== clip.projectId ||
        state.session.rootPath !== clip.rootPath || state.session.readOnly || state.page !== 'editor' ||
        state.contextState !== 'ready' || state.runtimeError || getRuntime() !== runtime) {
      throw new Error(state.runtimeError ?? '项目、资源或场景状态已变化，请重新粘贴。');
    }
    return state;
  }

  try {
    await editScene((draft) => {
      const state = checkScope(original);
      const plan = prepareTreePaste(draft, clip.rootPath, assets, clip, target);
      selection = state.selectedIds;
      dirty = state.dirty;
      view = runtime.captureCamera();
      roots = plan.roots;
      draft.folders = plan.next.folders;
      draft.entities = plan.next.entities;
      draft.lighting = plan.next.lighting;
    }, async (_before, after) => {
      pending = after;
      checkScope(after);
      if (clip.entities.length) {
        // 资源和标签准备完成后再替换画面，同时保留粘贴前的实际取景。
        try { await runtime.load({ ...after, camera: view! }, assets); }
        catch (error) { loadError = useAppStore.getState().runtimeError; throw error; }
      } else runtime.setFolders(after.folders);
      const state = checkScope(after);
      const ids = projectTreeRows(after, roots);
      runtime.setSelection(ids);
      state.setSelectedIds(ids);
      pastedRoots.set(after, roots);
    });
  } catch (error) {
    const state = useAppStore.getState();
    if (!pending || !view || state.scene?.sceneId !== original.sceneId || state.session?.rootPath !== clip.rootPath ||
        state.session.project.projectId !== clip.projectId || state.page !== 'editor' || getRuntime() !== runtime) throw error;
    try {
      if (state.scene === pending && state.session.readOnly) {
        // 同一草稿在准备过程中变为只读，常规 mutateScene 回滚会拒写。只撤回本次尚未保存的草稿。
        useAppStore.setState({ scene: original, dirty, selectedIds: selection });
        unwrap(await bridge().app.setDirty(dirty));
        if (useAppStore.getState().scene !== original || getRuntime() !== runtime) throw error;
        await runtime.load({ ...original, camera: view }, useAppStore.getState().assets);
        if (useAppStore.getState().scene !== original || getRuntime() !== runtime) throw error;
        runtime.setSelection(selection);
        useAppStore.getState().setSelectedIds(selection);
        useAppStore.getState().setRuntimeError(null);
      } else if (state.scene !== pending && state.contextState === 'ready' && (!state.runtimeError || state.runtimeError === loadError)) {
        // editScene 已恢复文档和运行态。补回临时取景及原选区引用，树才能识别同一个空目录。
        if (JSON.stringify(runtime.captureCamera()) !== JSON.stringify(view)) {
          const { near: _near, far: _far, ...pose } = view;
          runtime.restoreRegionCamera(pose);
        }
        if (state.selectedIds.length === selection.length && state.selectedIds.every((id, i) => id === selection[i])) state.setSelectedIds(selection);
        if (loadError && state.runtimeError === loadError && !runtime.isRenderStopped()) state.setRuntimeError(null);
      }
    } catch (restoreError) {
      if (getRuntime() === runtime && useAppStore.getState().scene?.sceneId === original.sceneId) {
        useAppStore.getState().setRuntimeError(`恢复原场景失败：${restoreError instanceof Error ? restoreError.message : String(restoreError)}`);
      }
    }
    throw error;
  }
}
