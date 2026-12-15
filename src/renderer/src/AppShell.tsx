import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { Alert, App as AntApplication, Button, Drawer, Radio, Space } from 'antd';
import { PatrolRouteParametersSchema, createEmptyScene } from '@shared/schema';
import { findBuiltinModel } from '@shared/builtin-models';
import type { DashboardWidget } from '@shared/dashboard';
import type { ReplayFrame } from '@shared/replay';
import type { ModelScriptStatus } from '@engine/ModelScript';
import type {
  Id,
  ProjectAsset,
  ProjectSession,
  SceneCameraSettings,
  SceneDocument,
  SceneDraftBackupResult,
  SimulationRuntimeStatus
} from '@shared/types';
import { TitleBar } from './components/TitleBar';
import DashboardLibrary from '../../ui/dashboard/DashboardLibrary';
import DashboardWorkspace, { type DashboardStorage } from '../../ui/dashboard/DashboardWorkspace';
import type { CommandResult } from '../../ui/dashboard/extended-widgets';
import type { DashboardTwinSceneHostAdapter } from '../../ui/dashboard/linkage';
import { MqttModal } from './features/editor/MqttModal';
import { getRuntime } from './features/editor/runtimeRef';
import { addEntities, entityIsVisible, waitForEditorOperations } from './features/editor/sceneOps';
import { formatBytes } from './features/editor/SceneSettingsModal';
import { SceneViewport } from './features/editor/SceneViewport';
import { useSceneFullscreen } from './features/editor/useSceneFullscreen';
import {
  EditorCommandsContext,
  useEditorCommandController,
  useEditorOverlayState
} from './features/editor/editorCommands';
import { HistoryArchivePage } from './features/history/HistoryArchivePage';
import type {
  HistoryPanelControl,
  HistoryReplaySyncState,
  HistorySceneSwitchRequest
} from './features/history/HistoryPanel';
import { HistorySettingsModal } from './features/history/HistorySettingsModal';
import { renderHistoryFrame, type ReplayDisplay } from './features/history/replayScene';
import { ProjectHome, ProjectWorkspace } from './features/projects/ProjectPages';
import { SimulationRingBuffer } from './features/runtime/SimulationRingBuffer';
import { useRealtime, type SessionCredentials, type SimulationControls } from './features/runtime/useRealtime';
import {
  DashboardLiveSnapshotStore,
  createDashboardHistoryAdapter,
  createDashboardRealtimeAdapter
} from './features/dashboard/data-adapters';
import { useTwinHostAdapter } from './features/dashboard/hostAdapter';
import './features/runtime-dashboard.css';
import {
  ArrayModal,
  ExportViewerModal,
  PublishToPlatformModal,
  SaveAsModal,
  SceneBackupModal,
  ShortcutHelpModal,
  SyncFromPlatformModal,
  emptyCredentials,
  errorText,
  makeEntity,
  type DashboardPresentationMode,
  type DashboardStudioTab,
  type HistoryTarget,
  type ProjectLoadIssue,
  type SceneTransitionStage
} from './features/workspace';
import { BridgeError, bridge, commitLoadedScene, reloadProject, saveScene, unwrap, useAppStore, waitForMutations } from './store/app';
import { WorkspaceHeader } from './WorkspaceHeader';
import { EditorWorkspace } from './EditorWorkspace';
import { PreviewWorkspace } from './PreviewWorkspace';
import { HistoryWorkspace } from './HistoryWorkspace';

export const dashboardLiveStore = new DashboardLiveSnapshotStore();
export const desktopDashboardAdapters = {
  'desktop-mqtt': createDashboardRealtimeAdapter(dashboardLiveStore),
  'desktop-history': createDashboardHistoryAdapter({
    getCapabilities: (...args) => bridge().history.getCapabilities(...args),
    startQuery: (...args) => bridge().history.startQuery(...args),
    readPage: (...args) => bridge().history.readPage(...args),
    cancel: (...args) => bridge().history.cancel(...args)
  })
};

export const desktopDashboardStorage: DashboardStorage = {
  list: async (projectId) => unwrap(await bridge().dashboards.list(projectId)),
  load: async (projectId, dashboardId) => unwrap(await bridge().dashboards.load(projectId, dashboardId)),
  create: async (projectId, name) => unwrap(await bridge().dashboards.create(projectId, name)),
  save: async (projectId, document, expectedRevision) =>
    unwrap(await bridge().dashboards.save(projectId, document, expectedRevision))
};

interface SceneSessionShellProps {
  dashboardMode: DashboardPresentationMode;
  dashboardDrawerOpen: boolean;
  dashboardRefreshKey: number;
  liveEditPassthrough: boolean;
  onLiveEditPassthroughChange(passthrough: boolean): void;
  onDashboardDirtyChange(dirty: boolean): void;
  onExitLiveEdit(): void;
  onLeaveLiveEditForNavigation(): Promise<boolean>;
  activeDashboardId: string | null;
  onActiveDashboardChange(dashboardId: string | null): void;
  hostAdapter: DashboardTwinSceneHostAdapter;
  layerOverrides: Readonly<Record<Id, boolean>>;
  simulationRingBuffer: SimulationRingBuffer;
  simulationControlsRef: MutableRefObject<SimulationControls | null>;
  historySyncState: HistoryReplaySyncState;
  onHistorySyncStateChange(state: HistoryReplaySyncState): void;
  historyControlRef: MutableRefObject<HistoryPanelControl | null>;
  onSimulationStatusChange(status: SimulationRuntimeStatus | null): void;
  onSimulationActiveChange(active: boolean): void;
  onDashboardCommand(payload: { widget: DashboardWidget; value: boolean | number }): Promise<CommandResult>;
  onOpenStudioWorkspace(): void;
  onDashboardModeChange(mode: DashboardPresentationMode): void;
  visualsOpen: boolean;
  onToggleVisuals(): void;
  onCloseVisuals(): void;
  bakeOpen: boolean;
  onOpenBake(): void;
  onCloseBake(): void;
  historyTarget: HistoryTarget | null;
  projectPreview: boolean;
  projectLoadError: ProjectLoadIssue | null;
  projectLoadPending: boolean;
  sceneTransitionStage: SceneTransitionStage;
  onRetrySceneRecovery(): Promise<void>;
  onHistoryTarget(target: HistoryTarget | null): void;
  onSwitchHistory(
    request: HistorySceneSwitchRequest,
    display: ReplayDisplay
  ): Promise<{ frame: ReplayFrame | null; display: ReplayDisplay } | null>;
  onOpenScene(sceneId: Id): Promise<void>;
  onLeaveScene(): Promise<void>;
  onRefreshFailure(projectId: Id, rootPath: string, outcome: string, error: unknown): void;
  onRetryProjectLoad(): Promise<void>;
  onSaveAs(name: string): Promise<boolean>;
  onBackupDraft(): Promise<SceneDraftBackupResult | null>;
}

function SceneSessionShell({
  dashboardMode,
  dashboardDrawerOpen,
  dashboardRefreshKey,
  liveEditPassthrough,
  onLiveEditPassthroughChange,
  onDashboardDirtyChange,
  onExitLiveEdit,
  onLeaveLiveEditForNavigation,
  activeDashboardId,
  onActiveDashboardChange,
  hostAdapter,
  layerOverrides,
  simulationRingBuffer,
  simulationControlsRef,
  historySyncState,
  onHistorySyncStateChange,
  historyControlRef,
  onSimulationStatusChange,
  onSimulationActiveChange,
  onDashboardCommand,
  onOpenStudioWorkspace,
  onDashboardModeChange,
  visualsOpen,
  onToggleVisuals,
  onCloseVisuals,
  bakeOpen,
  onOpenBake,
  onCloseBake,
  historyTarget,
  projectPreview,
  projectLoadError,
  projectLoadPending,
  sceneTransitionStage,
  onRetrySceneRecovery,
  onHistoryTarget,
  onSwitchHistory,
  onOpenScene,
  onLeaveScene,
  onRefreshFailure,
  onRetryProjectLoad,
  onSaveAs,
  onBackupDraft
}: SceneSessionShellProps) {
  const { message, modal } = AntApplication.useApp();
  const page = useAppStore((state) => state.page);
  const session = useAppStore((state) => state.session);
  const scene = useAppStore((state) => state.scene);
  const scenes = useAppStore((state) => state.scenes);
  const assets = useAppStore((state) => state.assets);
  const selectedIds = useAppStore((state) => state.selectedIds);
  const dirty = useAppStore((state) => state.dirty);
  const saving = useAppStore((state) => state.saving);
  const runtimeLoading = useAppStore((state) => state.runtimeLoading);
  const contextState = useAppStore((state) => state.contextState);
  const runtimeError = useAppStore((state) => state.runtimeError);
  const operationPending = useAppStore((state) => state.operationPending);
  const transformDragging = useAppStore((state) => state.transformDragging);
  const activePatrolId = useAppStore((state) => state.activePatrolId);
  const [credentialState, setCredentialState] = useState<{ projectId: Id; sceneId: Id; value: SessionCredentials } | null>(null);
  const [mqttOpen, setMqttOpen] = useState(false);
  const [historySettingsOpen, setHistorySettingsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [viewportReady, setViewportReady] = useState(false);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [arraySourceId, setArraySourceId] = useState<Id | null>(null);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const overlays = useEditorOverlayState();
  const [patrolRouteId, setPatrolRouteId] = useState<Id | null>(null);
  const replayDisplay = useRef<ReplayDisplay>({ key: null, unavailable: new Set() });
  const projectId = session?.project.projectId;
  const credentials =
    credentialState && credentialState.projectId === projectId && credentialState.sceneId === scene?.sceneId
      ? credentialState.value
      : emptyCredentials;
  const realtimeActive = page === 'preview' || (page === 'history' && historyTarget?.returnTo === 'preview');
  const realtime = useRealtime(realtimeActive, scene, assets, credentials, simulationRingBuffer);
  const dashboardOwner = useRef(Symbol('dashboard-realtime'));

  useEffect(() => {
    simulationControlsRef.current = realtime.simulationControls;
    return () => {
      if (simulationControlsRef.current === realtime.simulationControls) {
        simulationControlsRef.current = null;
      }
    };
  }, [realtime.simulationControls, simulationControlsRef]);

  useEffect(() => {
    onSimulationStatusChange(realtime.simulationStatus);
  }, [realtime.simulationStatus, onSimulationStatusChange]);

  useEffect(() => {
    onSimulationActiveChange(realtime.simulationActive);
  }, [realtime.simulationActive, onSimulationActiveChange]);

  useEffect(() => () => {
    onSimulationStatusChange(null);
    onSimulationActiveChange(false);
  }, [onSimulationStatusChange, onSimulationActiveChange]);

  useEffect(() => {
    const owner = dashboardOwner.current;
    const liveSourceSessionId = realtime.status?.sessionId ?? realtime.simulationSessionId;
    if (
      !realtimeActive ||
      !session ||
      !scene ||
      !liveSourceSessionId ||
      (realtime.status &&
        (realtime.status.projectId !== session.project.projectId || realtime.status.sceneId !== scene.sceneId))
    ) {
      dashboardLiveStore.unregister(owner);
      return;
    }
    dashboardLiveStore.publish(owner, {
      projectId: session.project.projectId,
      sceneId: scene.sceneId,
      session: `${session.project.projectId}:${session.rootPath}`,
      sourceSessionId: liveSourceSessionId,
      simulationSessionId: realtime.simulationSessionId,
      simulationActive: realtime.simulationActive,
      status: realtime.status,
      devices: realtime.devices
    });
    return () => dashboardLiveStore.unregister(owner);
  }, [
    realtimeActive,
    session,
    scene,
    realtime.status,
    realtime.simulationSessionId,
    realtime.simulationActive,
    realtime.devices
  ]);

  const sceneName =
    historyTarget && page === 'history'
      ? historyTarget.sceneName
      : scenes.find((item) => item.sceneId === scene?.sceneId)?.name ?? '场景';
  const disabled = !scene || runtimeLoading || operationPending || transformDragging || saving || modeBusy;
  const editingDisabled = disabled || contextState !== 'ready' || (page === 'editor' && Boolean(runtimeError));

  useEffect(() => {
    setCredentialState(null);
  }, [projectId, scene?.sceneId]);

  useEffect(() => {
    onCloseVisuals();
    onCloseBake();
  }, [scene?.sceneId, onCloseVisuals, onCloseBake]);

  useEffect(() => {
    if (page !== 'editor') {
      onCloseVisuals();
      onCloseBake();
    }
  }, [page, onCloseVisuals, onCloseBake]);

  // 3D 背景透明直编模式（dashboardMode === 'studio'）绝不置 modalOpen，保证底层真实 3D 视口可实时交互。
  const modalOpen =
    dashboardDrawerOpen ||
    overlays.modalOpen ||
    shortcutHelpOpen ||
    mqttOpen ||
    bakeOpen ||
    historySettingsOpen ||
    exportOpen ||
    publishOpen ||
    syncOpen ||
    saveAsOpen ||
    backupOpen ||
    arraySourceId !== null;
  const fullscreen = useSceneFullscreen(
    (page === 'editor' || page === 'preview') && scene && projectId ? `${projectId}/${scene.sceneId}` : null,
    modalOpen || transformDragging || sceneTransitionStage !== null
  );
  const commands = useEditorCommandController({
    viewportReady,
    blocked: modeBusy || sceneTransitionStage !== null,
    modalOpen,
    onSave: saveCurrentScene,
    onOpenArray: openArray,
    onOpenHelp: () => setShortcutHelpOpen(true)
  });

  async function run(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      void message.error(errorText(error));
    }
  }

  async function saveCurrentScene() {
    try {
      await saveScene();
      void message.success('场景已保存');
    } catch (error) {
      if (error instanceof BridgeError && (error.code === 'FILE_CONFLICT' || error.code === 'REVISION_CONFLICT')) {
        modal.confirm({
          title: '项目或场景文件已发生变化',
          content: `${errorText(error)} 当前草稿仍在内存中；另存会新建场景，不覆盖原场景，并重新校验项目和资源。`,
          okText: '另存为新场景',
          cancelText: '稍后处理',
          onOk: () => setSaveAsOpen(true)
        });
      } else {
        throw error;
      }
    }
  }

  function authorizeScript(script: ModelScriptStatus) {
    modal.confirm({
      title: `授权“${script.scriptName}”运行？`,
      content: (
        <div>
          <p>
            脚本只能读取此模型的参数与设备消息，并返回已声明的参数；不会获得文件、网络或设备控制接口。执行受时间和内存限制，历史回放不会执行脚本。
          </p>
          <p>
            脚本 SHA-256：<span className="mono-value">{script.sha256 || '不可用'}</span>
          </p>
          <p>授权仅对当前预览有效。MQTT 设备身份可能未验证。</p>
        </div>
      ),
      okText: '授权并启用',
      cancelText: '取消',
      onOk: () =>
        realtime.enableScript(script.entityId).catch((error: unknown) => {
          void message.error(errorText(error));
          throw error;
        })
    });
  }

  async function addModel(source: ProjectAsset | string, pointer?: { x: number; y: number }) {
    if (projectLoadError) throw new BridgeError('PROJECT_REFRESH_REQUIRED', '请先重新读取项目资源。');
    let state = useAppStore.getState();
    const runtime = getRuntime();
    if (!state.scene || !state.session || state.page !== 'editor' || state.session.readOnly || !runtime) {
      throw new BridgeError('SCENE_UNAVAILABLE', '当前场景不可放置模型。');
    }
    if (state.runtimeError) throw new BridgeError('SCENE_RENDER_ERROR', '场景存在未解决的运行错误，请先恢复。', state.runtimeError);
    if (state.runtimeLoading || state.contextState !== 'ready' || state.saving || state.operationPending || state.transformDragging) {
      throw new BridgeError('SCENE_BUSY', '场景正在处理其他操作，请稍候。');
    }
    const point = runtime.getPlacementPoint(pointer?.x, pointer?.y);
    if (!point) throw new BridgeError('PLACEMENT_UNAVAILABLE', '无法确定放置位置，请调整视角后重试。');
    let asset: ProjectAsset;
    if (typeof source === 'string') {
      const model = findBuiltinModel(source);
      if (!model) throw new BridgeError('BUILTIN_MODEL_NOT_FOUND', '默认模型不存在。');
      const expectedScene = state.scene;
      const expectedSession = state.session;
      state.setOperationPending(true);
      const dismiss = message.loading(`正在准备${model.name}…`, 0);
      try {
        asset = unwrap(await bridge().assets.importBuiltin(expectedSession.project.projectId, model.key));
        const current = useAppStore.getState();
        if (current.session?.project.projectId !== expectedSession.project.projectId || current.session.rootPath !== expectedSession.rootPath) {
          throw new BridgeError('PROJECT_CHANGED', '项目已切换，模型未放置。');
        }
        try {
          await reloadProject();
        } catch (error) {
          onRefreshFailure(expectedSession.project.projectId, expectedSession.rootPath, '默认模型已入库，尚未放置', error);
          throw new BridgeError('PROJECT_REFRESH_REQUIRED', '默认模型已入库，请重新读取资源后再放置。');
        }
        state = useAppStore.getState();
        if (
          state.scene !== expectedScene ||
          state.page !== 'editor' ||
          getRuntime() !== runtime ||
          state.session?.readOnly ||
          state.runtimeLoading ||
          state.runtimeError ||
          state.contextState !== 'ready' ||
          state.saving ||
          state.transformDragging
        ) {
          throw new BridgeError('SCENE_CHANGED', '场景状态已改变；模型已入库，但未放置，请重试。');
        }
      } finally {
        dismiss();
        useAppStore.getState().setOperationPending(false);
      }
    } else {
      asset = source;
    }
    const prepared = await runtime.prepareModelPlacement(asset, state.assets, point);
    try {
      const entity = makeEntity('model', asset.name, asset.assetId);
      entity.transform.position = prepared.position;
      await addEntities([entity], { scene: state.scene!, assets: state.assets });
    } finally {
      prepared.release();
    }
  }

  async function addGenerator(asset: ProjectAsset) {
    await addEntities([makeEntity('model-generator', `${asset.name.slice(0, 190)} 生成器`, asset.assetId)]);
  }

  async function addDxf(asset: ProjectAsset) {
    const entity = makeEntity('dxf', asset.name, asset.assetId);
    await addEntities([entity]);
    if (getRuntime()?.getDxfInfo(entity.entityId)?.warnings.length) {
      void message.warning('DXF 部分内容可能未显示，请查看属性检查器中的解析提示。');
    }
  }

  function openArray() {
    const entity = scene?.entities.find((item) => item.entityId === selectedIds[0]);
    if (selectedIds.length !== 1 || !entity || !['model', 'box', 'sphere', 'plane', 'cylinder'].includes(entity.kind)) {
      void message.warning('请选择一个模型或几何体进行阵列。');
      return;
    }
    setArraySourceId(entity.entityId);
  }

  async function enterPreview() {
    if (disabled || runtimeError) throw new Error('请等待场景加载并处理当前错误后再进入预览。');
    await waitForEditorOperations();
    await waitForMutations();
    useAppStore.getState().setPage('preview');
  }

  async function exitPreview() {
    if (!scene || disabled) return;
    if (projectPreview) {
      await onLeaveScene();
      return;
    }
    if (!(await onLeaveLiveEditForNavigation())) return;
    const runtime = getRuntime();
    if (!runtime) throw new Error('三维场景尚未就绪。');
    setModeBusy(true);
    useAppStore.getState().setRuntimeLoading(true);
    useAppStore.getState().setPage('editor');
    try {
      await runtime.load(scene, assets);
      useAppStore.getState().setRuntimeError(null);
    } catch (error) {
      useAppStore.getState().setPage('preview');
      throw error;
    } finally {
      useAppStore.getState().setRuntimeLoading(false);
      setModeBusy(false);
    }
  }

  async function enterHistory() {
    if (!scene || !projectId || disabled) return;
    const runtime = getRuntime();
    if (!runtime) throw new Error('三维场景尚未就绪。');
    setModeBusy(true);
    useAppStore.getState().setRuntimeLoading(true);
    try {
      if (realtime.simulationStatus?.playback === 'running') {
        await bridge().simulation?.pause(projectId, scene.sceneId).catch(() => undefined);
      }
      await runtime.load(scene, assets);
      replayDisplay.current = { key: 'current', unavailable: new Set() };
      onHistoryTarget({ sceneId: scene.sceneId, sceneName, returnTo: 'preview', currentSceneAvailable: true });
      useAppStore.getState().setRuntimeError(null);
      useAppStore.getState().setPage('history');
    } finally {
      useAppStore.getState().setRuntimeLoading(false);
      setModeBusy(false);
    }
  }

  async function exitHistory() {
    if (!historyTarget || !projectId) return;
    if (historyTarget.returnTo === 'archive') {
      if (!(await onLeaveLiveEditForNavigation())) return;
      unwrap(await bridge().app.setActiveScene(projectId, null));
      onHistorySyncStateChange({ timeCursorUtcMs: null, timeRange: null, frame: null, playing: false });
      useAppStore.getState().setScene(null);
      onHistoryTarget(null);
      useAppStore.getState().setPage('archive');
      return;
    }
    const confirmed = await new Promise<boolean>((resolve) => {
      modal.confirm({
        title: '返回实时预览？',
        content: '历史回放将结束，视口重新显示当前场景和当前可确认的实时数据。',
        okText: '返回实时',
        cancelText: '继续回放',
        onOk: () => resolve(true),
        onCancel: () => resolve(false)
      });
    });
    if (!confirmed) return;
    const runtime = getRuntime();
    const current = useAppStore.getState();
    if (!runtime || !current.scene) throw new Error('当前场景不可用。');
    runtime.scrubAnimations(null);
    await runtime.load(current.scene, current.assets);
    replayDisplay.current = { key: null, unavailable: new Set() };
    onHistorySyncStateChange({ timeCursorUtcMs: null, timeRange: null, frame: null, playing: false });
    useAppStore.getState().setRuntimeError(null);
    onHistoryTarget(null);
    useAppStore.getState().setPage('preview');
  }

  if (!session || !scene || !projectId || (page !== 'editor' && page !== 'preview' && page !== 'history')) return null;

  const readOnly = session.readOnly;
  const editorToolsDisabled = editingDisabled || readOnly || !viewportReady || sceneTransitionStage !== null;
  const patrolRoutes = scene.entities.filter((entity) => entity.kind === 'patrol-route' && entityIsVisible(scene, entity));
  const selectedPatrol = patrolRoutes.find((route) => route.entityId === patrolRouteId) ?? patrolRoutes[0];
  const selectedRoute = selectedPatrol ? PatrolRouteParametersSchema.safeParse(selectedPatrol.parameters) : null;
  const patrolReady = selectedRoute?.success === true && selectedRoute.data.waypoints.length >= 2;

  return (
    <EditorCommandsContext.Provider value={commands}>
      <div className={`scene-workspace${fullscreen.expanded ? ' scene-expanded' : ''}`}>
        <WorkspaceHeader
          page={page}
          projectName={session.project.name}
          sceneId={scene.sceneId}
          scenes={scenes}
          readOnly={readOnly}
          dirty={dirty}
          saving={saving}
          disabled={disabled}
          editingDisabled={editingDisabled}
          hasProjectLoadError={Boolean(projectLoadError)}
          hasRuntimeError={Boolean(runtimeError)}
          canSave={commands.canExecute('file.save')}
          canShortcutHelp={commands.canExecute('help.shortcuts')}
          fullscreenExpanded={fullscreen.expanded}
          fullscreenDisabled={modalOpen || transformDragging || sceneTransitionStage !== null}
          visualsOpen={visualsOpen}
          dashboardMode={dashboardMode}
          patrolRoutes={patrolRoutes}
          selectedPatrolId={selectedPatrol?.entityId}
          patrolReady={patrolReady}
          activePatrolId={activePatrolId}
          onLeaveScene={() => void run(onLeaveScene)}
          onSelectScene={(value) => void run(() => onOpenScene(value))}
          onToggleVisuals={onToggleVisuals}
          onOpenBake={onOpenBake}
          onOpenMqtt={() => setMqttOpen(true)}
          onOpenExport={() => setExportOpen(true)}
          onOpenPublish={() => setPublishOpen(true)}
          onOpenSync={() => setSyncOpen(true)}
          onSave={() => commands.execute('file.save')}
          onOpenSaveAs={() => setSaveAsOpen(true)}
          onOpenBackup={() => setBackupOpen(true)}
          onEnterPreview={() => void run(enterPreview)}
          onExitPreview={() => void run(exitPreview)}
          onSelectPatrolRoute={setPatrolRouteId}
          onTogglePatrol={() =>
            void run(async () => {
              const runtime = getRuntime();
              if (!runtime || !selectedPatrol) throw new Error('巡检路线不可用');
              if (activePatrolId) runtime.stopPatrol();
              else runtime.startPatrol(selectedPatrol.entityId);
            })
          }
          onOpenHistorySettings={() => setHistorySettingsOpen(true)}
          onEnterHistory={() => void run(enterHistory)}
          onToggleFullscreen={fullscreen.toggle}
          onOpenShortcutHelp={() => commands.execute('help.shortcuts')}
          onDashboardModeChange={onDashboardModeChange}
        />

        {(session.recoveryRequired || (readOnly && dirty)) && (
          <Alert
            type="warning"
            banner
            showIcon
            title={session.recoveryRequired ? '项目存在未完成事务，当前为只读' : '项目当前为只读'}
            description={
              dirty
                ? `未保存修改仍在内存中，但当前无法保存；关闭或放弃会丢失草稿。可先备份草稿，并备份项目及资源。${session.recoveryRequired ? '请检查 .twin/transactions。' : ''}`
                : '请先备份项目并检查 .twin/transactions，不要直接删除事务记录。'
            }
            action={
              page === 'editor' && dirty ? (
                <Button size="small" disabled={disabled} onClick={() => setBackupOpen(true)}>
                  备份草稿
                </Button>
              ) : undefined
            }
          />
        )}

        <div className={`scene-body mode-${page}`}>
          <div className="scene-viewport-host">
            <SceneViewport
              interactionDisabled={modeBusy || modalOpen || overlays.overlayOpen}
              onReadyChange={setViewportReady}
              transitionStage={sceneTransitionStage}
              onRetryTransition={async () => {
                replayDisplay.current = { key: null, unavailable: new Set() };
                await onRetrySceneRecovery();
              }}
              onBackupDraft={dirty ? () => setBackupOpen(true) : undefined}
              onDropModel={(asset, pointer) => run(() => addModel(asset, pointer))}
              onExitInitialLoad={() =>
                page === 'history' && historyTarget?.returnTo === 'archive' ? exitHistory() : onLeaveScene()
              }
            />
          </div>

          {page === 'editor' && (
            <EditorWorkspace
              disabled={editorToolsDisabled}
              modalOpen={modalOpen}
              projectLoadError={projectLoadError}
              projectLoadPending={projectLoadPending}
              visualsOpen={visualsOpen}
              onCloseVisuals={onCloseVisuals}
              bakeOpen={bakeOpen}
              onOpenBake={onOpenBake}
              onCloseBake={onCloseBake}
              onAddModel={addModel}
              onAddGenerator={addGenerator}
              onAddDxf={addDxf}
              onOpenSync={() => setSyncOpen(true)}
              onRefreshFailure={onRefreshFailure}
              onRetryProjectLoad={onRetryProjectLoad}
              onRunAction={run}
            />
          )}

          {page === 'preview' && (
            <PreviewWorkspace
              projectId={projectId}
              sessionId={`${session.project.projectId}:${session.rootPath}`}
              readOnly={readOnly}
              dirty={dirty}
              scene={scene}
              realtime={realtime}
              dashboardMode={dashboardMode}
              dashboardRefreshKey={dashboardRefreshKey}
              activeDashboardId={activeDashboardId}
              onActiveDashboardChange={onActiveDashboardChange}
              storage={desktopDashboardStorage}
              adapters={desktopDashboardAdapters}
              hostAdapter={hostAdapter}
              onCommand={onDashboardCommand}
              onOpenStudioWorkspace={onOpenStudioWorkspace}
              onDashboardModeChange={onDashboardModeChange}
              onAuthorizeScript={authorizeScript}
              onEnterHistory={editingDisabled ? undefined : () => void run(enterHistory)}
            />
          )}

          {page === 'history' && historyTarget && (
            <HistoryWorkspace
              projectId={projectId}
              sessionId={`${session.project.projectId}:${session.rootPath}`}
              historyTarget={historyTarget}
              scenes={scenes}
              sceneDocument={scene}
              runtimeLoading={runtimeLoading}
              replayDisplay={replayDisplay}
              dashboardMode={dashboardMode}
              dashboardRefreshKey={dashboardRefreshKey}
              activeDashboardId={activeDashboardId}
              onActiveDashboardChange={onActiveDashboardChange}
              storage={desktopDashboardStorage}
              adapters={desktopDashboardAdapters}
              hostAdapter={hostAdapter}
              layerOverrides={layerOverrides}
              simulationRingBuffer={simulationRingBuffer}
              historySyncState={historySyncState}
              onHistorySyncStateChange={onHistorySyncStateChange}
              historyControlRef={historyControlRef}
              onCommand={onDashboardCommand}
              onOpenStudioWorkspace={onOpenStudioWorkspace}
              onDashboardModeChange={onDashboardModeChange}
              onSwitchHistory={onSwitchHistory}
              onExitHistory={exitHistory}
            />
          )}

          {(page === 'preview' || page === 'history') && dashboardMode === 'studio' && (
            <div className={page === 'history' ? 'history-live-edit-layer' : 'preview-live-edit-layer'}>
              <DashboardWorkspace
                key={`${session.project.projectId}:${session.rootPath}:live`}
                projectId={projectId}
                sessionId={`${session.project.projectId}:${session.rootPath}`}
                readOnly={readOnly}
                storage={desktopDashboardStorage}
                adapters={desktopDashboardAdapters}
                sceneDocument={scene}
                onDirtyChange={onDashboardDirtyChange}
                presentationMode="studio"
                liveBackdrop
                hostAdapter={hostAdapter}
                timeCursorUtcMs={page === 'history' ? historySyncState.timeCursorUtcMs : null}
                timeRange={page === 'history' ? historySyncState.timeRange : null}
                simulationStatus={realtime.simulationStatus}
                replayFrame={page === 'history' ? historySyncState.frame : null}
                activeDashboardId={activeDashboardId}
                onActiveDashboardChange={onActiveDashboardChange}
                onCommand={onDashboardCommand}
                onExitLiveEdit={onExitLiveEdit}
                interactionPassthrough={liveEditPassthrough}
                onInteractionPassthroughChange={onLiveEditPassthroughChange}
              />
            </div>
          )}
        </div>

        <footer className="statusbar">
          <span>
            <i />
            {page === 'editor'
              ? readOnly
                ? '只读项目'
                : dirty
                  ? '场景有未保存修改'
                  : '编辑模式'
              : page === 'history'
                ? '历史回放 · 只读'
                : '运行预览'}
          </span>
          <span>Three.js 场景 · {sceneName}</span>
        </footer>

        <SceneBackupModal
          open={backupOpen}
          hasUnknownComponents={scene.entities.some((entity) => Object.keys(entity.components).length > 0)}
          onBackupDraft={onBackupDraft}
          onClose={() => setBackupOpen(false)}
        />
        <SaveAsModal open={saveAsOpen} sceneName={sceneName} onSaveAs={onSaveAs} onClose={() => setSaveAsOpen(false)} />
        <ArrayModal sourceId={arraySourceId} scene={scene} onClose={() => setArraySourceId(null)} />
        <MqttModal
          open={mqttOpen}
          onClose={() => setMqttOpen(false)}
          credentials={credentials}
          onCredentials={(value) => setCredentialState({ projectId, sceneId: scene.sceneId, value })}
        />
        <HistorySettingsModal
          projectId={projectId}
          open={historySettingsOpen}
          onClose={() => {
            setHistorySettingsOpen(false);
            void realtime.refreshHistorySettings().catch((error: unknown) => message.error(errorText(error)));
          }}
        />
        <ExportViewerModal
          open={exportOpen}
          projectId={projectId}
          scenes={scenes}
          defaultSceneId={session.project.defaultSceneId}
          onClose={() => setExportOpen(false)}
        />
        <PublishToPlatformModal
          open={publishOpen}
          projectId={projectId}
          projectName={session.project.name}
          scenes={scenes}
          defaultSceneId={session.project.defaultSceneId}
          onClose={() => setPublishOpen(false)}
        />
        <SyncFromPlatformModal
          open={syncOpen}
          projectId={projectId}
          projectName={session.project.name}
          onClose={() => setSyncOpen(false)}
        />
        <ShortcutHelpModal open={shortcutHelpOpen} onClose={() => setShortcutHelpOpen(false)} />
      </div>
    </EditorCommandsContext.Provider>
  );
}

export function AppShell() {
  const { message, modal } = AntApplication.useApp();
  const page = useAppStore((state) => state.page);
  const theme = useAppStore((state) => state.theme);
  const session = useAppStore((state) => state.session);
  const projectScenes = useAppStore((state) => state.scenes);
  const activeScene = useAppStore((state) => state.scene);
  const selectedIds = useAppStore((state) => state.selectedIds);
  const [bootError, setBootError] = useState<string | null>(null);
  const [dashboardMode, setDashboardMode] = useState<DashboardPresentationMode>('off');
  const [dashboardDrawerOpen, setDashboardDrawerOpen] = useState(false);
  const [dashboardStudioTab, setDashboardStudioTab] = useState<DashboardStudioTab>('library');
  const [activeDashboardId, setActiveDashboardId] = useState<string | null>(null);
  const activeDashboardIdRef = useRef<string | null>(null);
  activeDashboardIdRef.current = activeDashboardId;
  const [liveEditPassthrough, setLiveEditPassthrough] = useState(false);
  const [dashboardRefreshKey, setDashboardRefreshKey] = useState(0);
  const [activeRegionId, setActiveRegionId] = useState<Id | null>(null);
  const [runtimeLayerOverrides, setRuntimeLayerOverrides] = useState<Record<Id, boolean>>({});
  const [historySyncState, setHistorySyncState] = useState<HistoryReplaySyncState>({
    timeCursorUtcMs: null,
    timeRange: null,
    frame: null,
    playing: false
  });
  const [realtimeSimulationStatus, setRealtimeSimulationStatus] = useState<SimulationRuntimeStatus | null>(null);
  const [realtimeSimulationActive, setRealtimeSimulationActive] = useState(false);
  const historyControlRef = useRef<HistoryPanelControl | null>(null);
  const ringBufferRef = useRef(new SimulationRingBuffer());
  const simulationControlsRef = useRef<SimulationControls | null>(null);
  const prevNonStudioMode = useRef<Exclude<DashboardPresentationMode, 'studio'>>('off');
  const dashboardDirty = useRef(false);
  const syncDashboardDirty = useCallback((dirty: boolean) => {
    dashboardDirty.current = dirty;
    void bridge().app.setDashboardDirty(dirty).catch(() => undefined);
  }, []);
  const onDashboardDirtyChange = useCallback((dirty: boolean) => {
    syncDashboardDirty(dirty);
  }, [syncDashboardDirty]);
  const [visualsDrawerOpen, setVisualsDrawerOpen] = useState(false);
  const [bakeModalOpen, setBakeModalOpen] = useState(false);
  const [projectPublishOpen, setProjectPublishOpen] = useState(false);
  const [projectSyncOpen, setProjectSyncOpen] = useState(false);
  const [projectLoadError, setProjectLoadError] = useState<ProjectLoadIssue | null>(null);
  const [projectLoadPending, setProjectLoadPending] = useState(false);
  const [historyTarget, setHistoryTarget] = useState<HistoryTarget | null>(null);
  const [projectPreview, setProjectPreview] = useState(false);
  const [sceneTransitionStage, setSceneTransitionStage] = useState<SceneTransitionStage>(null);
  const navigating = useRef(false);
  const recoveryView = useRef<{ projectId: Id; sceneId: Id; camera: SceneCameraSettings; selection: Id[] } | null>(null);

  useEffect(() => {
    setActiveDashboardId(null);
    setProjectPublishOpen(false);
    setProjectSyncOpen(false);
    setDashboardDrawerOpen(false);
    setLiveEditPassthrough(false);
    syncDashboardDirty(false);
    ringBufferRef.current.clear();
  }, [session?.project.projectId, session?.rootPath, syncDashboardDirty]);

  // 使用 useLayoutEffect 在子组件 DashboardHudOverlay 的入场 3D 预设 useEffect 之前复位视角与图层，避免覆盖入场飞镜/图层
  useLayoutEffect(() => {
    setActiveRegionId(null);
    setRuntimeLayerOverrides({});
  }, [activeScene?.sceneId, page]);

  useEffect(() => {
    if (page !== 'history') {
      setHistorySyncState({ timeCursorUtcMs: null, timeRange: null, frame: null, playing: false });
    }
    if (page !== 'preview' && page !== 'history') {
      setLiveEditPassthrough(false);
    }
  }, [page]);

  const handleLayerOverride = useCallback((folderId: Id, visible: boolean) => {
    setRuntimeLayerOverrides((prev) => ({ ...prev, [folderId]: visible }));
  }, []);

  const handleAdapterSeek = useCallback((utcMs: number, play?: boolean) => {
    if (useAppStore.getState().page === 'history') {
      historyControlRef.current?.seek(utcMs, play);
    }
  }, []);

  const handleSimulationNotice = useCallback(
    (text: string) => {
      void message.warning(text);
    },
    [message]
  );

  const sceneHostAdapter = useTwinHostAdapter({
    active:
      (page === 'preview' || page === 'history') &&
      (dashboardMode === 'hud' || dashboardMode === 'split' || dashboardMode === 'studio' || dashboardDrawerOpen),
    page,
    projectId: session?.project.projectId ?? null,
    scene: activeScene,
    selectedIds,
    activeRegionId,
    onActiveRegionChange: setActiveRegionId,
    layerOverrides: runtimeLayerOverrides,
    onLayerOverride: handleLayerOverride,
    currentTimeUtcMs: page === 'history' ? historySyncState.timeCursorUtcMs : null,
    onSeekTime: handleAdapterSeek,
    simulationStatus: realtimeSimulationStatus,
    simulationControlsRef,
    simulationRingBuffer: ringBufferRef.current,
    liveStore: dashboardLiveStore,
    provideViewportRect: !dashboardDrawerOpen && (dashboardMode === 'hud' || dashboardMode === 'studio'),
    onSimulationNotice: handleSimulationNotice
  });

  const handleDashboardCommand = useCallback(
    async ({ widget, value }: { widget: DashboardWidget; value: boolean | number }): Promise<CommandResult> => {
      const currentPage = useAppStore.getState().page;
      if (currentPage === 'history') {
        return { message: '历史回放为只读模式，不支持下发控制命令' };
      }
      const simActive =
        realtimeSimulationActive ||
        realtimeSimulationStatus?.playback === 'running' ||
        realtimeSimulationStatus?.playback === 'paused';
      if (currentPage === 'preview' && simActive) {
        return { message: `已向本地仿真发送指令（${widget.name || widget.type} = ${String(value)}，非真实物理设备）` };
      }
      return { message: '当前未接入真实设备回控通道' };
    },
    [realtimeSimulationActive, realtimeSimulationStatus?.playback]
  );

  const closeVisuals = useCallback(() => setVisualsDrawerOpen(false), []);
  const toggleVisuals = useCallback(() => {
    setBakeModalOpen(false);
    setVisualsDrawerOpen((open) => !open);
  }, []);
  const openBake = useCallback(() => {
    setVisualsDrawerOpen(false);
    setBakeModalOpen(true);
  }, []);
  const closeBake = useCallback(() => setBakeModalOpen(false), []);

  useEffect(() => {
    let active = true;
    try {
      const api = bridge();
      void api.app
        .getPreferences()
        .then((result) => {
          if (active) useAppStore.getState().setTheme(unwrap(result).theme);
        })
        .catch((error: unknown) => {
          if (active) setBootError(errorText(error));
        });
      const unsubscribe = api.app.onCloseRequested(() => {
        void withNavigation(async () => {
          if (!(await confirmDashboardDiscard())) return;
          const decision = await confirmUnsaved();
          if (decision !== 'cancel') unwrap(await api.app.confirmClose());
        }).catch((error: unknown) => message.error(errorText(error)));
      });
      const unsubscribeProject = api.projects.onStateChanged((changed) => {
        const current = useAppStore.getState().session;
        if (!current || current.project.projectId !== changed.project.projectId || current.rootPath !== changed.rootPath) return;
        useAppStore
          .getState()
          .setSession({
            ...current,
            readOnly: current.readOnly || changed.readOnly,
            recoveryRequired: current.recoveryRequired || changed.recoveryRequired
          });
        if (changed.recoveryRequired && !current.recoveryRequired) {
          setProjectLoadError({
            title: '项目存在未完成事务，操作可能已部分提交',
            detail: '项目已转为只读。请先备份项目并检查 .twin/transactions；如有未保存的场景修改，请先备份草稿，当前不能保存到项目。',
            recovery: true
          });
        }
        void api.projects
          .current()
          .then((result) => {
            if (!active) return;
            const actual = unwrap(result);
            const latest = useAppStore.getState().session;
            if (
              !actual ||
              !latest ||
              actual.project.projectId !== changed.project.projectId ||
              actual.rootPath !== changed.rootPath ||
              latest.project.projectId !== actual.project.projectId ||
              latest.rootPath !== actual.rootPath
            ) {
              return;
            }
            useAppStore
              .getState()
              .setSession({ ...latest, readOnly: actual.readOnly, recoveryRequired: actual.recoveryRequired });
            if (!actual.recoveryRequired) setProjectLoadError((issue) => (issue?.recovery ? null : issue));
          })
          .catch((error: unknown) => {
            if (active) void message.error(errorText(error));
          });
      });
      return () => {
        active = false;
        unsubscribe();
        unsubscribeProject();
      };
    } catch (error) {
      setBootError(errorText(error));
      return () => {
        active = false;
      };
    }
  }, []);

  async function withNavigation(action: () => Promise<void>): Promise<void> {
    if (navigating.current) return;
    navigating.current = true;
    try {
      await waitForEditorOperations();
      await waitForMutations();
      useAppStore.getState().setOperationPending(true);
      await action();
    } finally {
      useAppStore.getState().setOperationPending(false);
      navigating.current = false;
    }
  }

  async function confirmDashboardDiscard(): Promise<boolean> {
    if (!dashboardDirty.current) return true;
    return await new Promise((resolve) => {
      modal.confirm({
        title: '大屏有未保存的修改',
        content: '关闭后未保存的大屏草稿会丢失；如果刚提交了保存，请先核对保存结果。',
        okText: '放弃草稿',
        cancelText: '继续编辑',
        okButtonProps: { danger: true },
        onOk: () => resolve(true),
        onCancel: () => resolve(false)
      });
    });
  }

  const isLiveEditPage = page === 'preview' || page === 'history';
  const isLiveEditActive = isLiveEditPage && dashboardMode === 'studio';

  const handleDashboardModeChange = useCallback(
    (next: DashboardPresentationMode) => {
      if (next === dashboardMode) return;
      if (dashboardMode === 'studio') {
        void confirmDashboardDiscard().then((confirmed) => {
          if (!confirmed) return;
          syncDashboardDirty(false);
          setLiveEditPassthrough(false);
          setDashboardRefreshKey((value) => value + 1);
          setDashboardMode(next);
        });
        return;
      }
      if (next === 'studio') {
        const enterStudio = () => {
          prevNonStudioMode.current = dashboardMode;
          setDashboardDrawerOpen(false);
          setLiveEditPassthrough(false);
          setDashboardMode('studio');
        };
        if (dashboardDrawerOpen && dashboardDirty.current) {
          void confirmDashboardDiscard().then((confirmed) => {
            if (!confirmed) return;
            syncDashboardDirty(false);
            setDashboardRefreshKey((value) => value + 1);
            enterStudio();
          });
          return;
        }
        enterStudio();
        return;
      }
      setDashboardMode(next);
    },
    [dashboardMode, dashboardDrawerOpen, syncDashboardDirty]
  );

  const openDashboardWorkspace = useCallback(() => {
    const currentPage = useAppStore.getState().page;
    if (currentPage === 'preview' || currentPage === 'history') {
      handleDashboardModeChange('studio');
      return;
    }
    setDashboardStudioTab('workspace');
    setDashboardDrawerOpen(true);
  }, [handleDashboardModeChange]);

  const exitLiveDashboardEdit = useCallback(() => {
    void confirmDashboardDiscard().then((confirmed) => {
      if (!confirmed) return;
      syncDashboardDirty(false);
      setLiveEditPassthrough(false);
      setDashboardRefreshKey((value) => value + 1);
      const nextMode: Exclude<DashboardPresentationMode, 'studio'> =
        prevNonStudioMode.current === 'split'
          ? 'split'
          : prevNonStudioMode.current === 'hud' || activeDashboardIdRef.current !== null
            ? 'hud'
            : 'off';
      setDashboardMode(nextMode);
    });
  }, [syncDashboardDirty]);

  const leaveLiveEditForNavigation = useCallback(async (): Promise<boolean> => {
    if (dashboardMode !== 'studio') return true;
    if (!(await confirmDashboardDiscard())) return false;
    syncDashboardDirty(false);
    setLiveEditPassthrough(false);
    setDashboardRefreshKey((value) => value + 1);
    setDashboardMode('off');
    return true;
  }, [dashboardMode, syncDashboardDirty]);

  async function closeDashboardStudioDrawer() {
    if (!isLiveEditActive) {
      if (!(await confirmDashboardDiscard())) return;
      syncDashboardDirty(false);
      setDashboardRefreshKey((value) => value + 1);
    }
    setDashboardDrawerOpen(false);
  }

  async function switchToLiveEditFromDrawer() {
    if (!isLiveEditPage) return;
    if (isLiveEditActive) {
      setDashboardDrawerOpen(false);
      return;
    }
    if (dashboardDirty.current && !(await confirmDashboardDiscard())) return;
    syncDashboardDirty(false);
    setDashboardRefreshKey((value) => value + 1);
    if (dashboardMode !== 'studio') {
      prevNonStudioMode.current = dashboardMode;
    }
    setDashboardDrawerOpen(false);
    setLiveEditPassthrough(false);
    setDashboardMode('studio');
  }

  function openDashboardLibrary() {
    setDashboardStudioTab('library');
    setDashboardDrawerOpen(true);
  }

  async function confirmUnsaved(): Promise<'proceed' | 'discard' | 'cancel'> {
    const current = useAppStore.getState();
    if (!current.dirty) return 'proceed';
    const readOnly = current.session?.readOnly ?? true;
    const contextUnavailable = current.contextState !== 'ready';
    const sceneUnavailable = current.runtimeLoading || Boolean(current.runtimeError);
    const canSave = !readOnly && !contextUnavailable && !sceneUnavailable;
    return await new Promise((resolve) => {
      let settled = false;
      const finish = (value: 'proceed' | 'discard' | 'cancel') => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const dialog = modal.confirm({
        title: '场景有未保存的修改',
        content: !canSave
          ? `${readOnly ? '项目当前为只读' : contextUnavailable ? '图形上下文尚未恢复' : '当前场景尚未恢复'}，无法保存这些修改。放弃后草稿将丢失；可取消并先备份草稿。`
          : '保存修改后继续，或明确放弃本次修改。',
        okText: '保存并继续',
        cancelText: '取消',
        onOk: async () => {
          try {
            await saveScene();
            finish('proceed');
          } catch (error) {
            void message.error(errorText(error));
            throw error;
          }
        },
        onCancel: () => finish('cancel'),
        footer: (_origin, { OkBtn, CancelBtn }) => (
          <Space>
            <CancelBtn />
            <Button
              danger
              onClick={() => {
                finish('discard');
                dialog.destroy();
              }}
            >
              不保存
            </Button>
            {canSave && <OkBtn />}
          </Space>
        )
      });
    });
  }

  async function confirmSceneLoad(projectId: Id, candidates: Array<{ scene: SceneDocument; assets: ProjectAsset[] }>): Promise<boolean> {
    const estimates = await Promise.all(
      candidates.map(async ({ scene, assets }) => unwrap(await bridge().scenes.estimateLoad(projectId, scene, assets)))
    );
    const total = estimates.reduce((sum, estimate) => sum + BigInt(estimate.assetBytes), 0n);
    const free = estimates.some((estimate) => estimate.freeMemoryBytes === null)
      ? null
      : Math.min(...estimates.map((estimate) => estimate.freeMemoryBytes!));
    const missing = new Set(estimates.flatMap((estimate) => estimate.missingAssetIds));
    if (free !== null && total <= BigInt(free) && missing.size === 0) return true;
    return await new Promise((resolve) => {
      modal.confirm({
        title: '场景加载资源预检',
        content: (
          <div>
            <p>
              候选场景关联资源的清单文件大小合计：{formatBytes(total)}；系统当前空闲内存：
              {free === null ? '无法确认' : formatBytes(BigInt(free))}。
            </p>
            {free !== null && total > BigInt(free) && <p>资源文件大小合计超过当前空闲内存，加载可能因资源不足而失败。</p>}
            {missing.size > 0 && <p>有 {missing.size} 个关联资源未计入大小，加载可能降级或失败。</p>}
            {candidates.length > 1 && <p>合计包含历史版本和可能的当前场景降级，共享资源可能重复计算，并不代表实际加载峰值。</p>}
            <p>文件大小不等于运行内存；解码、共享资源、显存及其他进程变化均未计入，不能据此保证可加载。可先保存草稿并返回场景列表，再减少资源或重试。</p>
          </div>
        ),
        okText: '仍尝试加载',
        cancelText: '取消切换',
        onOk: () => resolve(true),
        onCancel: () => resolve(false)
      });
    });
  }

  async function projectOpened(opened: ProjectSession, options?: { autoCreateScene?: boolean }) {
    const current = useAppStore.getState();
    current.setSession(opened);
    current.setScenes([]);
    current.setAssets([]);
    let loadedOk = false;
    try {
      await reloadProject();
      setProjectLoadError(null);
      loadedOk = true;
    } catch (error) {
      setProjectLoadError({ title: '项目已打开，但场景或资源读取失败', detail: errorText(error) });
    }
    if (loadedOk && options?.autoCreateScene && !opened.readOnly && useAppStore.getState().scenes.length === 0) {
      try {
        const created = unwrap(await bridge().scenes.create(opened.project.projectId, '默认仓储场景', true));
        await reloadProject();
        await openScene(created.sceneId, 'editor');
        if (useAppStore.getState().page !== 'home') return;
      } catch (error) {
        if (!(error instanceof BridgeError && error.code === 'CANCELLED')) {
          void message.error(`默认仓储场景创建失败：${errorText(error)}`);
        }
      }
    }
    useAppStore.getState().setPage('project');
  }

  async function retryProjectLoad() {
    setProjectLoadPending(true);
    try {
      await withNavigation(async () => {
        try {
          if (projectLoadError?.resetActiveScene) {
            const current = useAppStore.getState();
            if (!current.session || current.scene || current.dirty) throw new Error('当前项目仍有场景草稿，不能重置活动场景。');
            unwrap(await bridge().app.setActiveScene(current.session.project.projectId, null));
            unwrap(await bridge().app.setDirty(false));
          }
          await reloadProject();
          setProjectLoadError(null);
        } catch (error) {
          setProjectLoadError((current) => (current ? { ...current, detail: errorText(error) } : null));
        }
      });
    } finally {
      setProjectLoadPending(false);
    }
  }

  function projectRefreshFailed(projectId: Id, rootPath: string, outcome: string, error: unknown) {
    const current = useAppStore.getState().session;
    if (current?.project.projectId === projectId && current.rootPath === rootPath) {
      setProjectLoadError({ title: `${outcome}，但项目列表读取失败`, detail: errorText(error) });
    }
  }

  async function backupSceneDraft(): Promise<SceneDraftBackupResult | null> {
    let result: SceneDraftBackupResult | null = null;
    await withNavigation(async () => {
      const current = useAppStore.getState();
      if (!['editor', 'preview', 'history'].includes(current.page) || !current.session || !current.scene) {
        throw new BridgeError('SCENE_UNAVAILABLE', '当前没有可备份的场景草稿。');
      }
      if (sceneTransitionStage === 'failed') {
        unwrap(await bridge().app.setActiveScene(current.session.project.projectId, current.scene.sceneId));
      }
      result = unwrap(
        await bridge().scenes.backupDraft(
          current.session.project.projectId,
          structuredClone(current.scene),
          structuredClone(current.assets)
        )
      );
    });
    return result;
  }

  async function saveAsScene(name: string): Promise<boolean> {
    let created = false;
    await withNavigation(async () => {
      const current = useAppStore.getState();
      if (
        current.page !== 'editor' ||
        !current.session ||
        !current.scene ||
        current.session.readOnly ||
        current.contextState !== 'ready' ||
        current.runtimeError ||
        projectLoadError
      ) {
        throw new BridgeError('SCENE_UNAVAILABLE', '当前场景不能另存，请先处理只读、加载或资源错误。');
      }
      const projectId = current.session.project.projectId;
      const rootPath = current.session.rootPath;
      unwrap(await bridge().scenes.saveAs(projectId, structuredClone(current.scene), name));
      created = true;
      try {
        await reloadProject();
        void message.success('已另存为新场景；原场景及其未保存状态保持不变。');
      } catch (error) {
        projectRefreshFailed(projectId, rootPath, '场景已另存', error);
      }
    });
    return created;
  }

  async function openScene(sceneId: Id, targetPage?: 'editor' | 'preview') {
    if (projectLoadError) throw new BridgeError('PROJECT_REFRESH_REQUIRED', '请先重新读取项目列表。');
    if (useAppStore.getState().contextState !== 'ready') {
      throw new BridgeError('WEBGL_CONTEXT_UNAVAILABLE', '图形上下文尚未恢复，不能切换场景。');
    }
    await withNavigation(async () => {
      const before = useAppStore.getState();
      if (!before.session) throw new Error('项目未打开。');
      if (before.scene?.sceneId === sceneId && (before.page === 'editor' || before.page === 'preview')) return;
      const decision = await confirmUnsaved();
      if (decision === 'cancel') return;
      const current = useAppStore.getState();
      const projectId = current.session!.project.projectId;
      const oldScene = current.scene;
      const oldSelection = current.selectedIds;
      const oldError = current.runtimeError;
      const oldDirty = current.dirty;
      const runtime = getRuntime();
      const oldView =
        runtime && oldScene
          ? { projectId, sceneId: oldScene.sceneId, camera: runtime.captureCamera(), selection: [...oldSelection] }
          : null;
      const candidate = unwrap(await bridge().scenes.load(projectId, sceneId));
      if (!(await confirmSceneLoad(projectId, [{ scene: candidate, assets: current.assets }]))) return;
      let loaded = false;
      let loading = false;
      let cleared = false;
      let activated = false;
      let recoveryFailed = false;
      try {
        if (runtime) {
          useAppStore.getState().setRuntimeLoading(true);
          loading = true;
          await runtime.load(candidate, current.assets);
          loaded = true;
          setSceneTransitionStage('confirming');
        }
        if (oldDirty && decision === 'discard') {
          unwrap(await bridge().app.setDirty(false));
          cleared = true;
        }
        const confirmed = unwrap(await bridge().scenes.load(projectId, sceneId));
        if (JSON.stringify(candidate) !== JSON.stringify(confirmed)) throw new Error('目标场景在加载期间发生变化，请重试。');
        unwrap(await bridge().app.setActiveScene(projectId, sceneId));
        activated = true;
        await commitLoadedScene(confirmed);
        setHistoryTarget(null);
        if (before.page === 'project') setProjectPreview(targetPage === 'preview');
        useAppStore.getState().setPage(targetPage ?? (before.page === 'preview' ? 'preview' : 'editor'));
      } catch (error) {
        const needsRestore = loaded || Boolean(runtime && oldScene && runtime.getLoadedSceneId() !== oldScene.sceneId);
        if (needsRestore) {
          setSceneTransitionStage('restoring');
          recoveryView.current = oldView;
        }
        const failures: string[] = [];
        if (activated) {
          try {
            unwrap(await bridge().app.setActiveScene(projectId, oldScene?.sceneId ?? null));
          } catch (failure) {
            failures.push(errorText(failure));
          }
        }
        if (cleared) {
          try {
            unwrap(await bridge().app.setDirty(true));
          } catch (failure) {
            failures.push(errorText(failure));
          }
        }
        if (runtime && oldScene && needsRestore) {
          try {
            await runtime.load(oldView ? { ...oldScene, camera: oldView.camera } : oldScene, current.assets);
            runtime.setSelection(oldSelection);
          } catch (failure) {
            failures.push(`恢复原场景失败：${errorText(failure)}`);
          }
          useAppStore.getState().setSelectedIds(oldSelection);
        }
        recoveryFailed = failures.length > 0;
        useAppStore.getState().setRuntimeError(recoveryFailed ? failures.join('；') : oldError);
        if (recoveryFailed) {
          if (runtime && oldScene) setSceneTransitionStage('failed');
          else
            setProjectLoadError({
              title: '场景切换失败且状态未能恢复',
              detail: `${failures.join('；')}。请重新读取或关闭项目。`,
              resetActiveScene: true
            });
        }
        if (error instanceof Error && error.name === 'AbortError' && !needsRestore && !failures.length) {
          void message.info('已取消场景加载，原场景保持不变。');
          return;
        }
        throw error;
      } finally {
        if (!recoveryFailed || !runtime || !oldScene) {
          recoveryView.current = null;
          setSceneTransitionStage(null);
          if (loading) useAppStore.getState().setRuntimeLoading(false);
        }
      }
    });
  }

  async function switchHistoryScene(
    request: HistorySceneSwitchRequest,
    display: ReplayDisplay
  ): Promise<{ frame: ReplayFrame | null; display: ReplayDisplay } | null> {
    if (navigating.current) throw new Error('当前有场景操作正在进行，请稍候。');
    let result: { frame: ReplayFrame | null; display: ReplayDisplay } | null = null;
    await withNavigation(async () => {
      const before = useAppStore.getState();
      const target = historyTarget;
      if (
        !target ||
        before.page !== 'history' ||
        !before.session ||
        !before.scene ||
        before.scene.sceneId !== target.sceneId ||
        before.session.project.projectId !== request.dataset.query.projectId ||
        request.dataset.query.sceneId === target.sceneId ||
        !before.scenes.some((item) => item.sceneId === request.dataset.query.sceneId)
      ) {
        throw new Error('项目或历史场景已变化，请重新选择。');
      }
      const runtime = getRuntime();
      if (!runtime || before.contextState !== 'ready') throw new Error('三维场景或图形上下文不可用。');
      const decision = await confirmUnsaved();
      if (decision === 'cancel') return;
      const current = useAppStore.getState();
      if (
        !current.session ||
        !current.scene ||
        current.page !== 'history' ||
        current.scene.sceneId !== target.sceneId ||
        current.session.project.projectId !== request.dataset.query.projectId ||
        getRuntime() !== runtime
      ) {
        throw new Error('场景切换期间项目已变化，请重试。');
      }
      const projectId = current.session.project.projectId;
      const oldScene = current.scene;
      const oldDirty = current.dirty;
      const oldError = current.runtimeError;
      const oldView = { projectId, sceneId: oldScene.sceneId, camera: runtime.captureCamera(), selection: [...current.selectedIds] };
      const nextSceneId = request.dataset.query.sceneId;
      const name = current.scenes.find((item) => item.sceneId === nextSceneId)?.name;
      if (!name) throw new Error('目标场景不在当前项目中。');
      let activated = false;
      let cleared = false;
      try {
        const candidate = unwrap(await bridge().scenes.load(projectId, nextSceneId));
        const nextDisplay: ReplayDisplay = { key: null, unavailable: new Set() };
        const versions = request.dataset.versions.filter(
          (version) =>
            version.effectiveFromUtcMs <= request.timeUtcMs &&
            (version.effectiveToUtcMs === null || request.timeUtcMs < version.effectiveToUtcMs)
        );
        const hasData = request.dataset.events.length > 0 || request.dataset.versions.length > 0 || request.dataset.checkpoints.length > 0;
        const candidates: Array<{ scene: SceneDocument; assets: ProjectAsset[] }> = [];
        if (hasData && versions.length === 1) candidates.push({ scene: versions[0].scene, assets: versions[0].assets });
        if (!hasData || versions.length !== 1 || request.allowCurrentScene) candidates.push({ scene: candidate, assets: current.assets });
        if (!(await confirmSceneLoad(projectId, candidates))) return;
        let frame: ReplayFrame | null = null;
        if (hasData && (versions.length === 1 || request.allowCurrentScene)) {
          frame = await renderHistoryFrame(runtime, request.dataset, request.timeUtcMs, request.allowCurrentScene, candidate, current.assets, nextDisplay);
          if (frame.timeUtcMs !== request.timeUtcMs || (!request.allowCurrentScene && frame.fidelity !== 'full')) {
            throw new Error('目标历史画面与所选时点或还原方式不一致。');
          }
        } else {
          await runtime.load(candidate, current.assets);
          nextDisplay.key = 'current';
        }
        const confirmed = unwrap(await bridge().scenes.load(projectId, nextSceneId));
        if (JSON.stringify(candidate) !== JSON.stringify(confirmed)) throw new Error('目标场景在加载期间发生变化，请重试。');
        if (oldDirty && decision === 'discard') {
          unwrap(await bridge().app.setDirty(false));
          cleared = true;
        }
        unwrap(await bridge().app.setActiveScene(projectId, nextSceneId));
        activated = true;
        await commitLoadedScene(confirmed);
        setHistoryTarget({ ...target, sceneId: nextSceneId, sceneName: name, currentSceneAvailable: true });
        result = { frame, display: nextDisplay };
      } catch (error) {
        const failures: string[] = [];
        if (activated) {
          try {
            unwrap(await bridge().app.setActiveScene(projectId, target.currentSceneAvailable ? oldScene.sceneId : null));
          } catch (failure) {
            failures.push(errorText(failure));
          }
        }
        if (cleared) {
          try {
            unwrap(await bridge().app.setDirty(true));
          } catch (failure) {
            failures.push(errorText(failure));
          }
        }
        if (runtime.getLoadedSceneId() !== oldScene.sceneId) {
          try {
            const restored: ReplayDisplay = { key: null, unavailable: new Set(display.unavailable) };
            if (request.previous) {
              const previous = request.previous.frame;
              const frame = await renderHistoryFrame(
                runtime,
                request.previous.dataset,
                previous.timeUtcMs,
                previous.fidelity === 'current-scene',
                target.currentSceneAvailable ? oldScene : null,
                current.assets,
                restored,
                oldView.camera
              );
              if (frame.sceneVersionId !== previous.sceneVersionId || frame.fidelity !== previous.fidelity) {
                throw new Error('原历史画面的版本或还原方式已变化。');
              }
            } else {
              await runtime.load({ ...oldScene, camera: oldView.camera }, current.assets);
              restored.key = 'current';
            }
            display.key = restored.key;
            display.unavailable = restored.unavailable;
          } catch (failure) {
            failures.push(`恢复原历史画面失败：${errorText(failure)}`);
          }
        }
        useAppStore.getState().setRuntimeError(failures.length ? [`切换历史场景失败：${errorText(error)}`, ...failures].join('；') : oldError);
        if (failures.length) {
          recoveryView.current = oldView;
          useAppStore.getState().setRuntimeLoading(true);
          setSceneTransitionStage('failed');
        } else {
          recoveryView.current = null;
        }
        throw error;
      }
    });
    return result;
  }

  async function retrySceneRecovery() {
    await withNavigation(async () => {
      const current = useAppStore.getState();
      const runtime = getRuntime();
      if (!current.session || !current.scene || !runtime || current.contextState !== 'ready') {
        throw new Error('当前场景或图形上下文不可用，无法恢复。');
      }
      const projectId = current.session.project.projectId;
      const previous = recoveryView.current;
      const view =
        previous?.projectId === projectId && previous.sceneId === current.scene.sceneId
          ? previous
          : { projectId, sceneId: current.scene.sceneId, camera: runtime.captureCamera(), selection: [...current.selectedIds] };
      recoveryView.current = view;
      useAppStore.getState().setRuntimeLoading(true);
      setSceneTransitionStage('restoring');
      try {
        unwrap(
          await bridge().app.setActiveScene(
            projectId,
            current.page === 'history' && !historyTarget?.currentSceneAvailable ? null : current.scene.sceneId
          )
        );
        unwrap(await bridge().app.setDirty(current.dirty));
        await runtime.load({ ...current.scene, camera: view.camera }, current.assets);
        const latest = useAppStore.getState();
        if (getRuntime() !== runtime || latest.scene !== current.scene || latest.session?.project.projectId !== current.session.project.projectId) {
          throw new Error('恢复期间项目或场景已变化。');
        }
        const selection = view.selection.filter((id) => latest.scene?.entities.some((entity) => entity.entityId === id));
        latest.setSelectedIds(selection);
        runtime.setSelection(selection);
        latest.setRuntimeError(null);
        recoveryView.current = null;
        setSceneTransitionStage(null);
        latest.setRuntimeLoading(false);
      } catch (error) {
        useAppStore.getState().setRuntimeError(`恢复原场景失败：${errorText(error)}`);
        setSceneTransitionStage('failed');
      }
    });
  }

  async function leaveScene() {
    await withNavigation(async () => {
      if (!(await leaveLiveEditForNavigation())) return;
      const decision = await confirmUnsaved();
      if (decision === 'cancel') return;
      const current = useAppStore.getState();
      if (!current.session) return;
      const projectId = current.session.project.projectId;
      const rootPath = current.session.rootPath;
      unwrap(await bridge().app.setActiveScene(projectId, null));
      try {
        unwrap(await bridge().app.setDirty(false));
      } catch (error) {
        if (current.scene) unwrap(await bridge().app.setActiveScene(projectId, current.scene.sceneId));
        throw error;
      }
      try {
        await reloadProject();
      } catch (error) {
        projectRefreshFailed(projectId, rootPath, '已返回场景列表', error);
      }
      current.setScene(null);
      recoveryView.current = null;
      setSceneTransitionStage(null);
      current.setRuntimeLoading(false);
      setHistoryTarget(null);
      setProjectPreview(false);
      setVisualsDrawerOpen(false);
      setBakeModalOpen(false);
      setLiveEditPassthrough(false);
      setDashboardMode('off');
      current.setPage('project');
    });
  }

  async function leaveProject() {
    await withNavigation(async () => {
      if (!(await confirmDashboardDiscard())) return;
      syncDashboardDirty(false);
      setProjectPublishOpen(false);
      setDashboardDrawerOpen(false);
      setLiveEditPassthrough(false);
      prevNonStudioMode.current = 'off';
      setDashboardMode('off');
      const current = useAppStore.getState();
      if (!current.session) return;
      unwrap(await bridge().projects.close(current.session.project.projectId));
      current.setSession(null);
      current.setScene(null);
      current.setScenes([]);
      current.setAssets([]);
      setProjectLoadError(null);
      setVisualsDrawerOpen(false);
      setBakeModalOpen(false);
      current.setPage('home');
    });
  }

  async function openArchive(sceneId: Id, name: string) {
    await withNavigation(async () => {
      const current = useAppStore.getState();
      if (!current.session) throw new Error('项目未打开。');
      const projectId = current.session.project.projectId;
      const exists = current.scenes.some((item) => item.sceneId === sceneId);
      const scene = exists ? unwrap(await bridge().scenes.load(projectId, sceneId)) : createEmptyScene(projectId, sceneId);
      unwrap(await bridge().app.setActiveScene(projectId, exists ? sceneId : null));
      await commitLoadedScene(scene);
      setHistoryTarget({ sceneId, sceneName: name, returnTo: 'archive', currentSceneAvailable: exists });
      current.setPage('history');
    });
  }

  return (
    <div className={`app-shell theme-${theme}`}>
      <TitleBar
        subtitle={page === 'history' ? '时光回溯' : page === 'preview' ? '运行预览' : undefined}
        onDashboardComponents={openDashboardLibrary}
      />

      <Drawer
        title="大屏组件与编辑"
        placement="right"
        size="min(1460px, calc(100vw - 32px))"
        open={dashboardDrawerOpen}
        onClose={() => void closeDashboardStudioDrawer()}
        destroyOnHidden
      >
        <div className="dashboard-workspace-tabs">
          <Radio.Group
            aria-label="大屏工作区"
            value={dashboardStudioTab}
            onChange={(event) => setDashboardStudioTab(event.target.value as DashboardStudioTab)}
            options={[
              { label: '组件库', value: 'library' },
              { label: '大屏编辑', value: 'workspace' }
            ]}
          />
          {session && isLiveEditPage && (
            <Button type="primary" size="small" onClick={() => void switchToLiveEditFromDrawer()}>
              {isLiveEditActive ? '返回 3D 背景透明直编' : '切换到 3D 背景透明直编'}
            </Button>
          )}
        </div>
        {dashboardStudioTab === 'library' ? <DashboardLibrary /> : null}
        {session ? (
          isLiveEditActive ? (
            dashboardStudioTab === 'workspace' ? (
              <Alert
                showIcon
                type="info"
                title="当前正在 3D 背景透明直编模式中"
                description="关闭右侧抽屉即可在实时三维场景背景上直接拖拽编排大屏并与 3D 模型联动。"
                action={
                  <Button size="small" type="primary" onClick={() => setDashboardDrawerOpen(false)}>
                    返回直编
                  </Button>
                }
              />
            ) : null
          ) : (
            <div hidden={dashboardStudioTab !== 'workspace'}>
              <DashboardWorkspace
                key={`${session.project.projectId}:${session.rootPath}:drawer`}
                projectId={session.project.projectId}
                sessionId={`${session.project.projectId}:${session.rootPath}`}
                readOnly={session.readOnly}
                storage={desktopDashboardStorage}
                adapters={desktopDashboardAdapters}
                sceneDocument={activeScene}
                onDirtyChange={onDashboardDirtyChange}
                presentationMode="studio"
                hostAdapter={isLiveEditPage ? sceneHostAdapter : null}
                timeCursorUtcMs={page === 'history' ? historySyncState.timeCursorUtcMs : null}
                timeRange={page === 'history' ? historySyncState.timeRange : null}
                simulationStatus={realtimeSimulationStatus}
                replayFrame={page === 'history' ? historySyncState.frame : null}
                activeDashboardId={activeDashboardId}
                onActiveDashboardChange={setActiveDashboardId}
                onCommand={handleDashboardCommand}
                onExitPresentation={() => void closeDashboardStudioDrawer()}
              />
            </div>
          )
        ) : dashboardStudioTab === 'workspace' ? (
          <Alert showIcon type="info" title="请先打开项目" description="大屏配置按项目保存。" />
        ) : null}
      </Drawer>

      {bootError ? (
        <main className="boot-error">
          <Alert className="boot-error-alert" type="error" showIcon title="无法初始化应用" description={bootError} />
        </main>
      ) : (
        <>
          {page === 'home' && <ProjectHome onProjectOpened={projectOpened} />}
          {page === 'project' &&
            (projectLoadError ? (
              <main className="boot-error">
                <div className="project-load-error">
                  <Alert type="error" showIcon title={projectLoadError.title} description={projectLoadError.detail} />
                  <div className="button-row">
                    <Button type="primary" loading={projectLoadPending} onClick={() => void retryProjectLoad()}>
                      重新读取
                    </Button>
                    <Button
                      disabled={projectLoadPending}
                      onClick={() =>
                        void leaveProject().catch((error: unknown) => {
                          void message.error(errorText(error));
                        })
                      }
                    >
                      关闭项目
                    </Button>
                  </div>
                </div>
              </main>
            ) : (
              <ProjectWorkspace
                onOpenScene={openScene}
                onPreviewProject={(sceneId) => openScene(sceneId, 'preview')}
                onOpenPublish={() => setProjectPublishOpen(true)}
                onOpenSync={() => setProjectSyncOpen(true)}
                onLeaveProject={leaveProject}
                onOpenArchive={() => useAppStore.getState().setPage('archive')}
                onRefreshFailure={(outcome, error) => {
                  if (session) projectRefreshFailed(session.project.projectId, session.rootPath, outcome, error);
                }}
              />
            ))}
          {page === 'archive' && session && (
            <HistoryArchivePage
              projectId={session.project.projectId}
              onOpen={openArchive}
              onBack={() => useAppStore.getState().setPage('project')}
            />
          )}
          {(page === 'editor' || page === 'preview' || page === 'history') && (
            <SceneSessionShell
              dashboardMode={dashboardMode}
              dashboardDrawerOpen={dashboardDrawerOpen}
              dashboardRefreshKey={dashboardRefreshKey}
              liveEditPassthrough={liveEditPassthrough}
              onLiveEditPassthroughChange={setLiveEditPassthrough}
              onDashboardDirtyChange={onDashboardDirtyChange}
              onExitLiveEdit={exitLiveDashboardEdit}
              onLeaveLiveEditForNavigation={leaveLiveEditForNavigation}
              activeDashboardId={activeDashboardId}
              onActiveDashboardChange={setActiveDashboardId}
              hostAdapter={sceneHostAdapter}
              layerOverrides={runtimeLayerOverrides}
              simulationRingBuffer={ringBufferRef.current}
              simulationControlsRef={simulationControlsRef}
              historySyncState={historySyncState}
              onHistorySyncStateChange={setHistorySyncState}
              historyControlRef={historyControlRef}
              onSimulationStatusChange={setRealtimeSimulationStatus}
              onSimulationActiveChange={setRealtimeSimulationActive}
              onDashboardCommand={handleDashboardCommand}
              onOpenStudioWorkspace={openDashboardWorkspace}
              onDashboardModeChange={handleDashboardModeChange}
              visualsOpen={visualsDrawerOpen}
              onToggleVisuals={toggleVisuals}
              onCloseVisuals={closeVisuals}
              bakeOpen={bakeModalOpen}
              onOpenBake={openBake}
              onCloseBake={closeBake}
              historyTarget={historyTarget}
              projectPreview={projectPreview}
              projectLoadError={projectLoadError}
              projectLoadPending={projectLoadPending}
              sceneTransitionStage={sceneTransitionStage}
              onRetrySceneRecovery={retrySceneRecovery}
              onHistoryTarget={setHistoryTarget}
              onSwitchHistory={switchHistoryScene}
              onOpenScene={openScene}
              onLeaveScene={leaveScene}
              onRefreshFailure={projectRefreshFailed}
              onRetryProjectLoad={retryProjectLoad}
              onSaveAs={saveAsScene}
              onBackupDraft={backupSceneDraft}
            />
          )}
          {session && page === 'project' && (
            <>
              <PublishToPlatformModal
                open={projectPublishOpen}
                projectId={session.project.projectId}
                projectName={session.project.name}
                scenes={projectScenes}
                defaultSceneId={session.project.defaultSceneId}
                onClose={() => setProjectPublishOpen(false)}
              />
              <SyncFromPlatformModal
                open={projectSyncOpen}
                projectId={session.project.projectId}
                projectName={session.project.name}
                onClose={() => setProjectSyncOpen(false)}
              />
            </>
          )}
          {(page === 'home' || page === 'project' || page === 'archive') && (
            <footer className="statusbar">
              <span>
                <i />
                {page === 'home' ? '项目工作台' : page === 'archive' ? '历史归档' : '项目场景'}
              </span>
              <span>本地项目</span>
            </footer>
          )}
        </>
      )}
    </div>
  );
}
