import { useEffect, useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import { Alert, App as AntApplication, Button, Spin } from 'antd';
import { SceneRuntime } from '@engine/SceneRuntime';
import type { ArrayDragCommit, BakeRuntimeStatus, SceneViewState, TransformChange } from '@shared/engine';
import type { ProjectAsset, SceneDocument } from '@shared/types';
import { BUILTIN_MODEL_DRAG_TYPE, findBuiltinModel } from '@shared/builtin-models';
import { BridgeError, useAppStore, waitForMutations } from '../../store/app';
import { commitArrayDrag, commitTransforms, waitForEditorOperations } from './sceneOps';
import { clearRuntime, getRuntime, setRuntime } from './runtimeRef';
import { ViewportNavigation } from './ViewportTools';
import { focusEditorScope, hasEditorOverlay } from './editorCommands';

interface SceneViewportProps {
  overlay?: ReactNode;
  interactionDisabled?: boolean;
  onReadyChange?(ready: boolean): void;
  transitionStage: 'confirming' | 'restoring' | 'failed' | null;
  onRetryTransition(): Promise<void>;
  onBackupDraft?: () => void;
  onDropModel(asset: ProjectAsset | string, pointer: { x: number; y: number }): Promise<void>;
  onExitInitialLoad(): Promise<void>;
}

export function SceneViewport({ overlay, interactionDisabled = false, onReadyChange, transitionStage, onRetryTransition, onBackupDraft, onDropModel, onExitInitialLoad }: SceneViewportProps) {
  const { message } = AntApplication.useApp();
  const container = useRef<HTMLDivElement>(null);
  const projectId = useAppStore((state) => state.session?.project.projectId);
  const readOnly = Boolean(useAppStore((state) => state.session?.readOnly));
  const folders = useAppStore((state) => state.scene?.folders);
  const selectedIds = useAppStore((state) => state.selectedIds);
  const tool = useAppStore((state) => state.tool);
  const space = useAppStore((state) => state.space);
  const page = useAppStore((state) => state.page);
  const runtimeError = useAppStore((state) => state.runtimeError);
  const runtimeLoading = useAppStore((state) => state.runtimeLoading);
  const operationPending = useAppStore((state) => state.operationPending);
  const saving = useAppStore((state) => state.saving);
  const arrayGap = useAppStore((state) => state.arrayGap);
  const contextState = useAppStore((state) => state.contextState);
  const runtimeRef = useRef<SceneRuntime | null>(null);
  const interactionBlocked = useRef(interactionDisabled || Boolean(transitionStage));
  interactionBlocked.current = interactionDisabled || Boolean(transitionStage);
  const retryInitialLoad = useRef<(() => void) | null>(null);
  const retryContextRecovery = useRef<(() => void) | null>(null);
  const placing = useRef(false);
  const [initialLoadState, setInitialLoadState] = useState<'loading' | 'ready' | 'cancelled' | 'error'>('loading');
  const [cancellingLoad, setCancellingLoad] = useState(false);
  const [modelDragOver, setModelDragOver] = useState(false);
  const [bakeStatus, setBakeStatus] = useState<BakeRuntimeStatus>({ state: 'none', message: null });
  const [view, setView] = useState<SceneViewState>(() => ({ projection: useAppStore.getState().scene?.camera.projection ?? 'perspective', preset: 'free' }));
  const initial = useRef({ scene: useAppStore.getState().scene, assets: useAppStore.getState().assets });

  useEffect(() => {
    onReadyChange?.(initialLoadState === 'ready');
    return () => onReadyChange?.(false);
  }, [initialLoadState, onReadyChange]);

  useEffect(() => {
    if (!container.current || !projectId || !initial.current.scene) return;
    let disposed = false;
    let lastPreviewAt = 0;
    let initialRunning = false;
    let initialCompleted = false;
    let retryAfterContext = false;
    let recoveryEpoch = 0;
    let recoveryError: string | null = null;
    let sceneAtLoss: SceneDocument | null = null;
    let assetsAtLoss: ProjectAsset[] = [];
    let releaseIdleWait: (() => void) | null = null;
    let loadInitial = () => {};
    let runtime: SceneRuntime;
    try {
      runtime = new SceneRuntime(container.current, {
        projectId,
        showViewHelper: true,
        onViewChange(next) {
          if (!disposed) setView(next);
        },
        onSelectionChange(ids) {
          const previous = useAppStore.getState().selectedIds;
          if (previous.length !== ids.length || previous.some((id, index) => id !== ids[index])) {
            useAppStore.getState().setSelectedIds(ids);
          }
        },
        onTransformPreview(changes) {
          if (!changes.length) { useAppStore.getState().setPreviewTransforms({}); return; }
          const now = performance.now();
          if (now - lastPreviewAt < 60) return;
          lastPreviewAt = now;
          useAppStore.getState().setPreviewTransforms(Object.fromEntries(changes.map((change) => [change.entityId, structuredClone(change.after)])));
        },
        onTransformCommit(changes: TransformChange[]) {
          useAppStore.getState().setPreviewTransforms({});
          const state = useAppStore.getState();
          if (state.page !== 'editor' || state.session?.readOnly || state.runtimeLoading || state.runtimeError || state.contextState !== 'ready' || state.operationPending || state.saving) {
            for (const change of changes) runtime.setTransientTransform(change.entityId, change.before);
            return;
          }
          const sceneId = state.scene?.sceneId;
          queueMicrotask(() => {
            if (disposed || useAppStore.getState().scene?.sceneId !== sceneId) return;
            runtime.setTool('select');
            void commitTransforms(changes).catch((error: unknown) => {
              const current = useAppStore.getState();
              if (!disposed && current.scene && current.scene.sceneId === sceneId) {
                for (const change of changes) {
                  const entity = current.scene.entities.find((item) => item.entityId === change.entityId);
                  if (entity) runtime.setTransientTransform(change.entityId, entity.transform);
                }
                if (!current.runtimeError) current.setRuntimeError(error instanceof Error ? error.message : '无法更新对象变换');
              }
            }).finally(() => {
              if (!disposed) {
                const latest = useAppStore.getState();
                runtime.setTool(latest.page === 'editor' && !latest.session?.readOnly && latest.contextState === 'ready' &&
                  !latest.runtimeError && !latest.runtimeLoading && !latest.operationPending && !latest.saving ? latest.tool : 'select');
              }
            });
          });
        },
        onArrayPreview(preview) {
          if (!disposed) useAppStore.getState().setArrayPreview(preview);
        },
        onArrayCommit(change: ArrayDragCommit) {
          queueMicrotask(() => {
            if (disposed || runtimeRef.current !== runtime) return;
            const current = useAppStore.getState();
            if (interactionBlocked.current || hasEditorOverlay() || current.page !== 'editor' || current.session?.readOnly ||
                current.session?.project.projectId !== projectId || current.scene?.sceneId !== change.sceneId ||
                current.runtimeLoading || current.runtimeError || current.contextState !== 'ready' ||
                current.operationPending || current.saving || current.transformDragging) {
              void message.warning('场景状态已变化，阵列未创建，请重新拖动。');
              return;
            }
            void commitArrayDrag(change).then(() => {
              if (!disposed) void message.success(`已创建 ${change.offsets.length} 个阵列副本；设备绑定不会自动复制。`);
            }).catch((error: unknown) => {
              if (!disposed) void message.error(error instanceof Error ? error.message : '阵列创建失败，已尝试恢复原场景。');
            });
          });
        },
        onInteractionHint(text) {
          if (!disposed) void message.info(text);
        },
        onTransformActive(active) {
          if (!disposed) useAppStore.getState().setTransformDragging(active);
        },
        onPatrolChanged(id) {
          if (!disposed) useAppStore.getState().setActivePatrol(id);
        },
        onBakeStatus(status) {
          if (!disposed) setBakeStatus(status);
        },
        onContextStateChange(state) {
          if (disposed) return;
          if (state === 'lost') {
            recoveryEpoch++;
            releaseIdleWait?.();
            sceneAtLoss = useAppStore.getState().scene;
            assetsAtLoss = useAppStore.getState().assets;
            if (initialRunning) retryAfterContext = true;
            useAppStore.getState().setContextState('lost');
          } else if (state === 'ready') {
            if (!initialCompleted) {
              useAppStore.getState().setContextState('ready');
              if (retryAfterContext && !initialRunning) { retryAfterContext = false; loadInitial(); }
            } else {
              void recoverDocument(++recoveryEpoch);
            }
          } else {
            useAppStore.getState().setContextState(state);
          }
        },
        onError(error) {
          if (!disposed) {
            if (useAppStore.getState().contextState === 'restoring') recoveryError = error.message;
            useAppStore.getState().setRuntimeError(error.message);
          }
        }
      });
    } catch (error) {
      useAppStore.getState().setRuntimeError(error instanceof Error ? error.message : '无法初始化三维视口');
      useAppStore.getState().setRuntimeLoading(true);
      setInitialLoadState('error');
      return () => { useAppStore.getState().setRuntimeLoading(false); };
    }
    runtimeRef.current = runtime;
    setRuntime(runtime, container.current);

    async function waitForIdle(): Promise<void> {
      if (!useAppStore.getState().operationPending) return;
      await new Promise<void>((resolve) => {
        let finished = false;
        let unsubscribe = () => {};
        const finish = () => {
          if (finished) return;
          finished = true;
          unsubscribe();
          if (releaseIdleWait === finish) releaseIdleWait = null;
          resolve();
        };
        unsubscribe = useAppStore.subscribe((state) => { if (!state.operationPending) finish(); });
        releaseIdleWait = finish;
        if (!useAppStore.getState().operationPending) finish();
      });
    }

    async function recoverDocument(epoch: number): Promise<void> {
      releaseIdleWait?.();
      try {
        await waitForEditorOperations();
        await waitForMutations();
        await waitForIdle();
        if (disposed || epoch !== recoveryEpoch) return;
        const current = useAppStore.getState();
        const needsReload = current.page === 'editor' && Boolean(current.scene) && current.session?.project.projectId === projectId &&
          (current.scene !== sceneAtLoss || current.assets !== assetsAtLoss || runtime.getLoadedSceneId() !== current.scene?.sceneId || Boolean(recoveryError));
        if (needsReload && current.scene) {
          useAppStore.getState().setContextState('restoring');
          const document = structuredClone(current.scene);
          document.camera = runtime.captureCamera();
          const selected = [...current.selectedIds];
          await runtime.load(document, current.assets);
          if (disposed || epoch !== recoveryEpoch) return;
          const latest = useAppStore.getState();
          if (latest.scene !== current.scene || latest.session?.project.projectId !== projectId) {
            void recoverDocument(++recoveryEpoch);
            return;
          }
          const selection = selected.filter((id) => latest.scene?.entities.some((entity) => entity.entityId === id));
          latest.setSelectedIds(selection);
          runtime.setSelection(selection);
        }
        const latest = useAppStore.getState();
        if (recoveryError && latest.runtimeError === recoveryError) latest.setRuntimeError(null);
        recoveryError = null;
        latest.setContextState('ready');
      } catch (error) {
        if (disposed || epoch !== recoveryEpoch) return;
        recoveryError = error instanceof Error ? error.message : '无法从当前文档恢复场景。';
        useAppStore.getState().setRuntimeError(recoveryError);
        useAppStore.getState().setContextState('failed');
      }
    }

    retryContextRecovery.current = () => {
      if (!disposed && !runtime.retryContextRestore()) void recoverDocument(++recoveryEpoch);
    };
    loadInitial = () => {
      if (disposed || initialRunning) return;
      initialRunning = true;
      setInitialLoadState('loading');
      setCancellingLoad(false);
      useAppStore.getState().setRuntimeError(null);
      useAppStore.getState().setRuntimeLoading(true);
      void runtime.load(initial.current.scene!, initial.current.assets).then(() => {
        if (!disposed) {
          initialCompleted = true;
          runtime.setSelection(useAppStore.getState().selectedIds);
          useAppStore.getState().setRuntimeError(null);
          setInitialLoadState('ready');
          useAppStore.getState().setRuntimeLoading(false);
        }
      }).catch((error: unknown) => {
        if (!disposed) {
          const cancelled = error instanceof Error && error.name === 'AbortError';
          setInitialLoadState(cancelled ? 'cancelled' : 'error');
          useAppStore.getState().setRuntimeError(cancelled ? null : error instanceof Error ? error.message : '场景加载失败');
        }
      }).finally(() => {
        initialRunning = false;
        if (!disposed) {
          setCancellingLoad(false);
          if (retryAfterContext && useAppStore.getState().contextState === 'ready') {
            retryAfterContext = false;
            queueMicrotask(loadInitial);
          }
        }
      });
    };
    retryInitialLoad.current = loadInitial;
    loadInitial();
    return () => {
      disposed = true;
      recoveryEpoch++;
      releaseIdleWait?.();
      retryInitialLoad.current = null;
      retryContextRecovery.current = null;
      clearRuntime(runtime);
      runtimeRef.current = null;
      runtime.dispose();
      useAppStore.getState().setPreviewTransforms({});
      useAppStore.getState().setArrayPreview(null);
      useAppStore.getState().setTransformDragging(false);
      useAppStore.getState().setActivePatrol(null);
      useAppStore.getState().setRuntimeLoading(false);
      useAppStore.getState().setContextState('ready');
    };
  }, [projectId]);

  useEffect(() => {
    if (!runtimeLoading || transitionStage === 'failed') setCancellingLoad(false);
  }, [runtimeLoading, transitionStage]);

  useEffect(() => {
    runtimeRef.current?.setSelection(selectedIds);
  }, [selectedIds]);

  useEffect(() => {
    const mode = readOnly ? 'viewer' : page === 'editor' ? 'editor' : page === 'history' ? 'history' : 'preview';
    runtimeRef.current?.setPresentationMode(mode);
    runtimeRef.current?.setTool(mode === 'editor' && contextState === 'ready' && !runtimeError && !runtimeLoading && !operationPending && !saving && !interactionDisabled && !transitionStage ? tool : 'select');
    runtimeRef.current?.setSpace(space);
  }, [page, tool, space, readOnly, contextState, runtimeError, runtimeLoading, operationPending, saving, interactionDisabled, transitionStage]);

  useEffect(() => {
    runtimeRef.current?.setArrayOptions({
      enabled: page === 'editor' && !readOnly && initialLoadState === 'ready' && !runtimeLoading &&
        !operationPending && !saving && !interactionDisabled && !transitionStage && contextState === 'ready' && !runtimeError,
      gap: arrayGap
    });
  }, [page, readOnly, initialLoadState, runtimeLoading, operationPending, saving, interactionDisabled, transitionStage, contextState, runtimeError, arrayGap]);

  useEffect(() => {
    if (folders && page !== 'history') runtimeRef.current?.setFolders(folders);
  }, [folders, page]);

  function acceptsModel(event: DragEvent<HTMLDivElement>): boolean {
    const state = useAppStore.getState();
    return (event.dataTransfer.types.includes('application/x-twin-studio-model') || event.dataTransfer.types.includes(BUILTIN_MODEL_DRAG_TYPE)) &&
      state.page === 'editor' && Boolean(state.session && !state.session.readOnly && state.scene && runtimeRef.current) &&
      !state.runtimeLoading && !state.runtimeError && state.contextState === 'ready' && !state.saving && !state.operationPending && !state.transformDragging && !placing.current;
  }

  function onModelDragOver(event: DragEvent<HTMLDivElement>) {
    if (!acceptsModel(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setModelDragOver(true);
  }

  function onModelDrop(event: DragEvent<HTMLDivElement>) {
    const builtin = event.dataTransfer.types.includes(BUILTIN_MODEL_DRAG_TYPE);
    if (!builtin && !event.dataTransfer.types.includes('application/x-twin-studio-model')) return;
    event.preventDefault();
    setModelDragOver(false);
    if (!acceptsModel(event)) return;
    const raw = event.dataTransfer.getData(builtin ? BUILTIN_MODEL_DRAG_TYPE : 'application/x-twin-studio-model');
    if (raw.length > 512) return;
    let payload: unknown;
    try { payload = JSON.parse(raw) as unknown; } catch { return; }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    const { projectId: sourceProjectId, assetId, modelKey } = payload as { projectId?: unknown; assetId?: unknown; modelKey?: unknown };
    const state = useAppStore.getState();
    if (typeof sourceProjectId !== 'string' || sourceProjectId !== state.session?.project.projectId) return;
    let source: ProjectAsset | string;
    if (builtin) {
      if (typeof modelKey !== 'string' || !findBuiltinModel(modelKey)) return;
      source = modelKey;
    } else {
      const asset = typeof assetId === 'string' ? state.assets.find((item) => item.assetId === assetId && item.kind === 'model') : undefined;
      if (!asset) return;
      source = asset;
    }
    const pointer = { x: event.clientX, y: event.clientY };
    placing.current = true;
    void onDropModel(source, pointer).finally(() => { placing.current = false; });
  }

  async function recoverScene() {
    const current = useAppStore.getState();
    if (current.operationPending || current.saving || current.runtimeLoading || current.contextState !== 'ready') return;
    const runtime = runtimeRef.current;
    if (runtime?.isRenderStopped()) {
      if (runtime.retryRendering()) current.setRuntimeError(null);
      return;
    }
    await onRetryTransition();
  }

  return (
    <div className="scene-viewport">
      <div ref={container} className={`scene-canvas${modelDragOver && page === 'editor' && !readOnly ? ' model-drag-over' : ''}`} aria-label="三维场景视口" data-editor-shortcut-scope="viewport" tabIndex={0} onPointerDownCapture={focusEditorScope}
        onDragEnter={onModelDragOver} onDragOver={onModelDragOver} onDragLeave={(event) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setModelDragOver(false); }} onDrop={onModelDrop} />
      <div className="viewport-overlays">
        <div className="viewport-badges"><span>{page === 'history' ? '历史视口 · ' : ''}{view.projection === 'orthographic' ? '正交' : '透视'}</span><span>右键旋转 · Shift+右键平移 · 滚轮缩放</span></div>
        {(bakeStatus.state === 'stale' || bakeStatus.state === 'error' || (bakeStatus.state === 'ready' && bakeStatus.message)) && <div className="viewport-bake-warning"><Alert type="warning" showIcon title="烘焙光照" description={bakeStatus.message ?? '当前结果未应用。'} /></div>}
        {overlay}
      </div>
      <ViewportNavigation view={view} />
      {contextState !== 'ready' && <div className="viewport-loading"><div className="viewport-loading-content" role="status">
        {contextState !== 'failed' && <Spin size="large" />}
        <strong>{contextState === 'lost' ? '图形上下文已丢失' : contextState === 'restoring' ? '正在恢复图形上下文' : '图形上下文恢复失败'}</strong>
        <p>{contextState === 'lost' ? '正在等待系统恢复，当前场景和未保存修改仍会保留。' : contextState === 'restoring' ? '正在恢复图形资源和当前场景，请稍候。' : '请重试恢复；也可返回上一页，未保存修改会先提示处理。'}</p>
        <div>{contextState === 'failed' && <Button onClick={() => retryContextRecovery.current?.()}>重试恢复</Button>}<Button onClick={() => void onExitInitialLoad().catch((error: unknown) => useAppStore.getState().setRuntimeError(error instanceof Error ? error.message : '无法返回上一页'))}>返回上一页</Button></div>
      </div></div>}
      {contextState === 'ready' && runtimeLoading && <div className="viewport-loading"><div className="viewport-loading-content" role="status">
        {transitionStage === 'failed' ? <>
          <strong>原场景未能恢复</strong>
          {runtimeError && <p>{runtimeError}</p>}
          <p>当前文档仍在内存中；恢复前不会应用实时消息或允许编辑。</p>
          <div><Button onClick={() => void onRetryTransition().catch((error: unknown) => useAppStore.getState().setRuntimeError(error instanceof Error ? error.message : '无法恢复场景'))}>重新恢复</Button>
            {onBackupDraft && <Button onClick={onBackupDraft}>备份草稿</Button>}
            <Button onClick={() => void onExitInitialLoad().catch((error: unknown) => useAppStore.getState().setRuntimeError(error instanceof Error ? error.message : '无法返回上一页'))}>返回上一页</Button></div>
        </> : transitionStage ? <>
          <Spin size="large" />
          <strong>{transitionStage === 'confirming' ? '正在确认并提交场景' : '正在恢复原场景'}</strong>
          {transitionStage === 'confirming' ? <p>此阶段不能取消，请等待完成。</p> : <><p>取消恢复后会保留当前草稿，并继续阻止编辑。</p><Button disabled={cancellingLoad} onClick={() => { if (runtimeRef.current?.cancelPendingLoad()) setCancellingLoad(true); }}>取消恢复</Button></>}
        </> : initialLoadState === 'cancelled' || initialLoadState === 'error' ? <>
          <strong>{initialLoadState === 'cancelled' ? '场景加载已取消' : '场景未能加载'}</strong>
          {runtimeError && <p>{runtimeError}</p>}
          <div>{retryInitialLoad.current && <Button onClick={() => retryInitialLoad.current?.()}>重新加载</Button>}
            <Button onClick={() => void onExitInitialLoad().catch((error: unknown) => useAppStore.getState().setRuntimeError(error instanceof Error ? error.message : '无法返回上一页'))}>返回上一页</Button></div>
        </> : <>
          <Spin size="large" />
          <strong>{cancellingLoad ? '正在取消场景加载' : initialLoadState === 'ready' ? '正在准备目标场景' : '正在加载场景'}</strong>
          <p>{cancellingLoad ? '部分资源加载或解析无法立即中断，正在等待其结束并释放。' : '取消不会提交尚未完成的场景。'}</p>
          <Button disabled={cancellingLoad} onClick={() => { if (runtimeRef.current?.cancelPendingLoad()) setCancellingLoad(true); }}>取消加载</Button>
        </>}
      </div></div>}
      {runtimeError && contextState === 'ready' && !transitionStage && !runtimeLoading && <div className="viewport-error">
        <Alert type="error" showIcon title={page === 'editor' ? '场景运行异常，编辑已暂停' : '场景运行异常，画面已暂停'} description={<><p>{runtimeError}</p><p>{page === 'history' ? '请先恢复渲染；若需重载场景，将重新查询历史。' : '请先重新恢复当前场景；未保存草稿会保留。'}</p><div className="viewport-error-actions">
          <Button size="small" disabled={operationPending || saving} onClick={() => void recoverScene().catch((error: unknown) => useAppStore.getState().setRuntimeError(error instanceof Error ? error.message : '无法恢复场景'))}>重新恢复</Button>
          {onBackupDraft && <Button size="small" disabled={operationPending || saving} onClick={onBackupDraft}>备份草稿</Button>}
          <Button size="small" disabled={operationPending || saving} onClick={() => void onExitInitialLoad().catch((error: unknown) => useAppStore.getState().setRuntimeError(error instanceof Error ? error.message : '无法返回上一页'))}>返回上一页</Button>
        </div></>} /></div>}
    </div>
  );
}
