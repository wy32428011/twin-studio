import { create } from 'zustand';
import { SceneDocumentSchema } from '@shared/schema';
import type {
  Id,
  Preferences,
  ProjectAsset,
  ProjectSession,
  Result,
  SceneDocument,
  SceneListItem,
  TransformData
} from '@shared/types';
import type { ArrayDragPreview, TransformSpace, TransformTool, WebGLContextState } from '@shared/engine';
import type { SceneHistoryEntry } from '../features/editor/sceneHistory';

export type Page = 'home' | 'project' | 'editor' | 'preview' | 'history' | 'archive';

export class BridgeError extends Error {
  readonly code: string;
  readonly detail?: string;

  constructor(code: string, message: string, detail?: string) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.detail = detail;
  }
}

export function unwrap<T>(result: Result<T>): T {
  if (result.ok) return result.data;
  throw new BridgeError(result.error.code, result.error.message, result.error.detail);
}

export function bridge() {
  if (!window.twinStudio) {
    throw new BridgeError('DESKTOP_BRIDGE_UNAVAILABLE', '桌面安全接口不可用，请从 Twin Studio 桌面应用打开。');
  }
  return window.twinStudio;
}

interface AppState {
  page: Page;
  session: ProjectSession | null;
  scene: SceneDocument | null;
  scenes: SceneListItem[];
  assets: ProjectAsset[];
  selectedIds: Id[];
  previewTransforms: Record<Id, TransformData>;
  arrayGap: number;
  arrayPreview: ArrayDragPreview | null;
  dirty: boolean;
  savedFingerprint: string | null;
  editVersion: number;
  undoStack: SceneHistoryEntry[];
  redoStack: SceneHistoryEntry[];
  saving: boolean;
  operationPending: boolean;
  transformDragging: boolean;
  activePatrolId: Id | null;
  theme: Preferences['theme'];
  tool: TransformTool;
  space: TransformSpace;
  runtimeError: string | null;
  runtimeLoading: boolean;
  contextState: WebGLContextState;
  setPage(page: Page): void;
  setSession(session: ProjectSession | null): void;
  setScene(scene: SceneDocument | null): void;
  setScenes(scenes: SceneListItem[]): void;
  setAssets(assets: ProjectAsset[]): void;
  setSelectedIds(ids: Id[]): void;
  setPreviewTransforms(transforms: Record<Id, TransformData>): void;
  setArrayGap(gap: number): void;
  setArrayPreview(preview: ArrayDragPreview | null): void;
  setTheme(theme: Preferences['theme']): void;
  setTool(tool: TransformTool): void;
  setSpace(space: TransformSpace): void;
  setRuntimeError(message: string | null): void;
  setRuntimeLoading(loading: boolean): void;
  setContextState(state: WebGLContextState): void;
  setOperationPending(pending: boolean): void;
  setTransformDragging(dragging: boolean): void;
  setActivePatrol(id: Id | null): void;
}

export const useAppStore = create<AppState>((set) => ({
  page: 'home', session: null, scene: null, scenes: [], assets: [], selectedIds: [], previewTransforms: {}, arrayGap: 0, arrayPreview: null,
  dirty: false, savedFingerprint: null, editVersion: 0, undoStack: [], redoStack: [], saving: false, operationPending: false, transformDragging: false, activePatrolId: null, theme: 'light', tool: 'select', space: 'world', runtimeError: null, runtimeLoading: false, contextState: 'ready',
  setPage: (page) => set((state) => ({ page, ...(state.page !== page ? { arrayPreview: null } : {}) })),
  setSession: (session) => set({ session }),
  setScene: (scene) => set({ scene, selectedIds: [], previewTransforms: {}, arrayPreview: null, dirty: false, savedFingerprint: scene ? JSON.stringify(scene) : null, editVersion: 0, undoStack: [], redoStack: [], transformDragging: false, activePatrolId: null, runtimeError: null }),
  setScenes: (scenes) => set({ scenes }),
  setAssets: (assets) => set({ assets }),
  setSelectedIds: (selectedIds) => set((state) => ({ selectedIds, tool: selectedIds.length > 1 && state.tool === 'scale' ? 'select' : state.tool })),
  setPreviewTransforms: (previewTransforms) => set({ previewTransforms }),
  setArrayGap: (arrayGap) => { if (Number.isFinite(arrayGap)) set({ arrayGap }); },
  setArrayPreview: (arrayPreview) => set({ arrayPreview }),
  setTheme: (theme) => set({ theme }),
  setTool: (tool) => set({ tool }),
  setSpace: (space) => set({ space }),
  setRuntimeError: (runtimeError) => set({ runtimeError }),
  setRuntimeLoading: (runtimeLoading) => set({ runtimeLoading }),
  setContextState: (contextState) => set({ contextState }),
  setOperationPending: (operationPending) => set({ operationPending }),
  setTransformDragging: (transformDragging) => set({ transformDragging }),
  setActivePatrol: (activePatrolId) => set({ activePatrolId })
}));

let mutationTail: Promise<unknown> = Promise.resolve();

export function mutateScene(update: (draft: SceneDocument) => void): Promise<SceneDocument> {
  const expectedSceneId = useAppStore.getState().scene?.sceneId;
  const expectedProjectId = useAppStore.getState().session?.project.projectId;
  const next = mutationTail.then(async () => {
    const current = useAppStore.getState();
    if (!current.scene || current.scene.sceneId !== expectedSceneId || !current.session || current.session.project.projectId !== expectedProjectId) {
      throw new BridgeError('SCENE_CHANGED', '场景已切换，操作未应用。');
    }
    if (current.session.readOnly) throw new BridgeError('PROJECT_READ_ONLY', '当前项目为只读，不能修改场景。');
    const draft = structuredClone(current.scene);
    update(draft);
    const parsed = SceneDocumentSchema.parse(draft) as SceneDocument;
    const dirty = JSON.stringify(parsed) !== current.savedFingerprint;
    if (dirty !== current.dirty) unwrap(await bridge().app.setDirty(dirty));
    const latest = useAppStore.getState();
    if (latest.scene?.sceneId !== expectedSceneId || latest.session?.project.projectId !== expectedProjectId) {
      unwrap(await bridge().app.setDirty(latest.dirty));
      throw new BridgeError('SCENE_CHANGED', '场景已切换，操作未应用。');
    }
    useAppStore.setState({ scene: parsed, dirty, editVersion: latest.editVersion + 1 });
    return parsed;
  });
  mutationTail = next.catch(() => undefined);
  return next;
}

export async function waitForMutations(): Promise<void> {
  await mutationTail;
}

function enqueueSceneOperation<T>(operation: () => Promise<T>): Promise<T> {
  const next = mutationTail.then(operation);
  mutationTail = next.catch(() => undefined);
  return next;
}

export function saveScene(): Promise<SceneDocument> {
  const expectedSceneId = useAppStore.getState().scene?.sceneId;
  const expectedProjectId = useAppStore.getState().session?.project.projectId;
  return enqueueSceneOperation(async () => {
    const state = useAppStore.getState();
    if (!state.session || state.session.project.projectId !== expectedProjectId || !state.scene || state.scene.sceneId !== expectedSceneId) {
      throw new BridgeError('NO_SCENE', '当前没有可保存的场景。');
    }
    if (state.session.readOnly) throw new BridgeError('PROJECT_READ_ONLY', '当前项目为只读，不能保存。');
    if (state.saving) throw new BridgeError('SAVE_IN_PROGRESS', '场景正在保存，请稍候。');
    if (state.transformDragging || state.operationPending || state.runtimeLoading) throw new BridgeError('SCENE_BUSY', '请先完成或取消当前拖动及场景操作，再保存场景。');
    if (state.contextState !== 'ready') throw new BridgeError('WEBGL_CONTEXT_UNAVAILABLE', '图形上下文尚未恢复，不能保存场景。');
    if (state.runtimeError) throw new BridgeError('SCENE_RENDER_ERROR', '场景存在未解决的运行错误，请先处理后再保存。', state.runtimeError);
    const snapshot = structuredClone(state.scene);
    useAppStore.setState({ saving: true });
    try {
      const saved = unwrap(await bridge().scenes.save(state.session.project.projectId, snapshot, snapshot.revision));
      if (useAppStore.getState().scene?.sceneId !== saved.sceneId) {
        throw new BridgeError('SCENE_CHANGED', '场景已切换，未更改当前场景状态。');
      }
      unwrap(await bridge().app.setDirty(false));
      useAppStore.setState((current) => ({
        scene: saved, dirty: false, savedFingerprint: JSON.stringify(saved),
        scenes: current.scenes.map((item) => item.sceneId === saved.sceneId ? { ...item, modifiedAt: saved.modifiedAt } : item)
      }));
      return saved;
    } finally {
      useAppStore.setState({ saving: false });
    }
  });
}

export function commitLoadedScene(scene: SceneDocument): Promise<void> {
  return enqueueSceneOperation(async () => {
    unwrap(await bridge().app.setDirty(false));
    useAppStore.getState().setScene(scene);
  });
}

export async function reloadProject(): Promise<ProjectSession> {
  const expected = useAppStore.getState().session;
  if (!expected) throw new BridgeError('PROJECT_CLOSED', '当前项目已关闭。');
  const current = unwrap(await bridge().projects.current());
  if (!current) throw new BridgeError('PROJECT_CLOSED', '当前项目已关闭。');
  const beforeLists = useAppStore.getState().session;
  if (current.project.projectId !== expected.project.projectId || current.rootPath !== expected.rootPath || !beforeLists || beforeLists.project.projectId !== expected.project.projectId || beforeLists.rootPath !== expected.rootPath) {
    throw new BridgeError('PROJECT_CHANGED', '项目已切换，未应用过期的读取结果。');
  }
  useAppStore.getState().setSession(current);
  const [scenesResult, assetsResult] = await Promise.all([
    bridge().scenes.list(current.project.projectId),
    bridge().assets.list(current.project.projectId)
  ]);
  const latest = useAppStore.getState().session;
  if (!latest || latest.project.projectId !== current.project.projectId || latest.rootPath !== current.rootPath) {
    throw new BridgeError('PROJECT_CHANGED', '项目已切换，未应用过期的读取结果。');
  }
  useAppStore.setState({ scenes: unwrap(scenesResult), assets: unwrap(assetsResult) });
  return current;
}
