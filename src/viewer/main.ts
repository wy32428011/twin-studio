import { SceneRuntime } from '../engine/SceneRuntime';
import { PatrolRouteParametersSchema, SceneDocumentSchema } from '../shared/schema';
import { historicalGeneratorModels, historyBaselineWarning } from '../shared/history-reconstruct';
import { resolveReplayVisualState, type ReplayDevice as SharedReplayDevice, type ReplayFrame, type ReplayVisualStatus } from '../shared/replay';
import type { DashboardDocument, DashboardSwitchTarget } from '../shared/dashboard';
import type { HistoryEvent, ProjectAsset, SceneDocument, TransformData } from '../shared/types';
import type { CameraViewPreset, WebGLContextState } from '../shared/engine';
import { readHistoryArchive } from './archive';
import { fieldIsCurrent, parseHistoryBundle, reconstruct, sceneForReplay, type HistoryBundle, type HistoryReplayInput, type ReplayDevice, type ReplayField, type ReplayState } from './history';
import { packageUrl, ViewerManifestSchema, type ViewerDashboardItem, type ViewerManifest } from './manifest';
import { ViewerLive, type ViewerLiveState } from './live';
import { bindViewerFullscreen } from './fullscreen';
import type {
  ViewerDashboardBridgeHandle,
  ViewerDashboardMode,
  ViewerHistoryDashboardState
} from './dashboardBridge';
import './style.css';

const node = <T extends HTMLElement>(id: string): T => {
  const value = document.getElementById(id);
  if (!value) throw new Error(`Viewer 界面缺少 ${id}`);
  return value as T;
};
const ui = {
  project: node<HTMLElement>('project-name'), select: node<HTMLSelectElement>('scene-select'),
  workspace: node<HTMLElement>('workspace'),
  dashboardControls: node<HTMLElement>('dashboard-controls'),
  dashboardModeSelect: node<HTMLSelectElement>('dashboard-mode-select'),
  dashboardPickerWrap: node<HTMLElement>('dashboard-picker-wrap'),
  dashboardSelect: node<HTMLSelectElement>('dashboard-select'),
  dashboardHudRoot: node<HTMLElement>('dashboard-hud-root'),
  dashboardSplitPane: node<HTMLElement>('dashboard-split-pane'),
  mode: node<HTMLElement>('mode-badge'), choose: node<HTMLButtonElement>('choose-history'),
  openLive: node<HTMLButtonElement>('open-live'), liveDialog: node<HTMLDialogElement>('live-dialog'),
  liveBindingSummary: node<HTMLElement>('live-binding-summary'), liveUrl: node<HTMLInputElement>('live-url'),
  liveUsername: node<HTMLInputElement>('live-username'), livePassword: node<HTMLInputElement>('live-password'),
  liveError: node<HTMLElement>('live-error'), liveClose: node<HTMLButtonElement>('live-close'),
  liveConnect: node<HTMLButtonElement>('live-connect'), liveDisconnect: node<HTMLButtonElement>('live-disconnect'),
  liveSection: node<HTMLElement>('live-section'), liveState: node<HTMLElement>('live-state'), liveDevices: node<HTMLElement>('live-device-list'),
  liveScripts: node<HTMLElement>('live-script-list'), scriptDialog: node<HTMLDialogElement>('script-dialog'),
  scriptName: node<HTMLElement>('script-dialog-name'), scriptHash: node<HTMLElement>('script-dialog-hash'),
  scriptError: node<HTMLElement>('script-dialog-error'), scriptCancel: node<HTMLButtonElement>('script-dialog-cancel'), scriptAccept: node<HTMLButtonElement>('script-dialog-accept'),
  standardView: node<HTMLSelectElement>('standard-view'),
  regionSection: node<HTMLElement>('region-section'), regionSelect: node<HTMLSelectElement>('region-select'),
  patrolSection: node<HTMLElement>('patrol-section'), patrolSelect: node<HTMLSelectElement>('patrol-select'),
  patrolToggle: node<HTMLButtonElement>('patrol-toggle'), patrolHint: node<HTMLElement>('patrol-hint'),
  file: node<HTMLInputElement>('history-file'), back: node<HTMLButtonElement>('return-current'),
  theme: node<HTMLButtonElement>('theme-toggle'), message: node<HTMLElement>('message'),
  viewport: node<HTMLElement>('viewport'), empty: node<HTMLElement>('viewport-empty'),
  loading: node<HTMLElement>('loading'), loadingText: node<HTMLElement>('loading-text'), cancelSceneLoad: node<HTMLButtonElement>('cancel-scene-load'), notice: node<HTMLElement>('scene-notice'),
  contextRecovery: node<HTMLElement>('context-recovery'), contextTitle: node<HTMLElement>('context-title'), contextDetail: node<HTMLElement>('context-detail'), contextRetry: node<HTMLButtonElement>('context-retry'),
  sidebarTitle: node<HTMLElement>('sidebar-title'), detailProject: node<HTMLElement>('detail-project'),
  detailScene: node<HTMLElement>('detail-scene'), detailVersion: node<HTMLElement>('detail-version'),
  detailSource: node<HTMLElement>('detail-source'), noHistory: node<HTMLElement>('no-history'),
  historyDetails: node<HTMLElement>('history-details'), detailTime: node<HTMLElement>('detail-time'),
  detailCoverage: node<HTMLElement>('detail-coverage'), warning: node<HTMLElement>('history-warning'),
  degraded: node<HTMLButtonElement>('degraded-mode'), deviceList: node<HTMLElement>('device-list'),
  devicePrevPage: node<HTMLButtonElement>('device-prev-page'), deviceNextPage: node<HTMLButtonElement>('device-next-page'),
  devicePage: node<HTMLElement>('device-page'), sourceFilter: node<HTMLSelectElement>('history-source-filter'),
  sourceIdFilter: node<HTMLInputElement>('history-source-id'),
  eventsSection: node<HTMLElement>('events-section'), eventCount: node<HTMLElement>('event-count'),
  eventList: node<HTMLElement>('event-list'), eventPrevPage: node<HTMLButtonElement>('event-prev-page'),
  eventNextPage: node<HTMLButtonElement>('event-next-page'), eventPage: node<HTMLElement>('event-page'),
  playback: node<HTMLElement>('playback'), rangeLabel: node<HTMLElement>('range-label'),
  play: node<HTMLButtonElement>('play-toggle'), speed: node<HTMLSelectElement>('speed'),
  direction: node<HTMLButtonElement>('direction'), previous: node<HTMLButtonElement>('previous-event'),
  next: node<HTMLButtonElement>('next-event'), timeInput: node<HTMLInputElement>('time-input'),
  timeGo: node<HTMLButtonElement>('time-go'), playState: node<HTMLElement>('play-state'),
  slider: node<HTMLInputElement>('time-slider'), rangeStart: node<HTMLElement>('range-start'),
  rangeEnd: node<HTMLElement>('range-end'), coverageTrack: node<HTMLElement>('coverage-track'),
  gapTrack: node<HTMLElement>('gap-track'), markers: node<HTMLElement>('event-markers'), markerNote: node<HTMLElement>('marker-note'),
  playhead: node<HTMLElement>('playhead'), footer: node<HTMLElement>('footer-status')
};

const base = new URL('.', location.href);
let manifest: ViewerManifest | null = null;
let currentScene: SceneDocument | null = null;
let currentSceneId = '';
let navigation = 0;
let navigating = false;
let sceneLoadController: AbortController | null = null;
let seekGeneration = 0;
let seekRunning = false;
let lastFrame = 0;
let animation = 0;
let eventPage = 0;
let devicePage = 0;
let historyCounter = 0;

interface MountedScene {
  runtime: SceneRuntime;
  layer: HTMLElement;
  scene: SceneDocument;
  key: string;
  release(): void;
  visibility: Map<string, boolean>;
  touched: Set<string>;
}
interface Playback {
  id: number;
  bundle: HistoryBundle;
  input: HistoryReplayInput;
  time: number;
  displayedTime: number | null;
  displayedBaselineWarning: string | null;
  degraded: boolean;
  source: 'all' | 'device' | 'simulation' | 'unverified';
  sourceId: string;
  hasSimulation: boolean;
  playing: boolean;
  reverse: boolean;
}
let active: MountedScene | null = null;
let playback: Playback | null = null;
let live: ViewerLive | null = null;
let liveState: ViewerLiveState | null = null;
let pendingScript: { live: ViewerLive; entityId: string; sha256: string } | null = null;
let activePatrolId: string | null = null;
let contextState: WebGLContextState = 'ready';
let contextRuntime: SceneRuntime | null = null;
let renderFailed = false;

type ViewerDashboardBridgeModule = typeof import('./dashboardBridge');
let dashboardModulePromise: Promise<ViewerDashboardBridgeModule> | null = null;
let dashboardBridge: ViewerDashboardBridgeHandle | null = null;
let dashboardMode: ViewerDashboardMode = 'off';
let activeDashboardId: string | null = null;
let activeDashboardDoc: DashboardDocument | null = null;
let activePageId: string | null = null;
let activeInitialRegionId: string | null = null;
let dashboardLoading = false;
let dashboardError: string | null = null;
let dashboardLoadController: AbortController | null = null;
const dashboardDocCache = new Map<string, DashboardDocument>();
let selectedEntityId: string | null = null;
let activeRegionId: string | null = null;
let layerOverrides: Record<string, boolean> = {};
let liveSessionId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `viewer-${Date.now()}`;
let latestReplayState: ReplayState | null = null;
let urlSyncEnabled = false;

interface ViewerUrlParams {
  scene: string | null;
  dashboard: string | null;
  page: string | null;
  mode: ViewerDashboardMode | null;
}

function parseViewerUrlParams(): ViewerUrlParams {
  const params = new URLSearchParams(location.search);
  const clean = (key: string): string | null => {
    const val = params.get(key)?.trim() ?? '';
    return val && val.length <= 128 ? val : null;
  };
  const rawMode = clean('mode');
  const mode: ViewerDashboardMode | null = rawMode === 'hud' || rawMode === 'split' || rawMode === 'off' ? rawMode : null;
  return {
    scene: clean('scene'),
    dashboard: clean('dashboard'),
    page: clean('page'),
    mode
  };
}

function syncViewerUrl(): void {
  if (!urlSyncEnabled || !manifest) return;
  try {
    const url = new URL(location.href);
    if (currentSceneId) url.searchParams.set('scene', currentSceneId);
    if (manifest.dashboards?.length) {
      if (activeDashboardId) url.searchParams.set('dashboard', activeDashboardId);
      else url.searchParams.delete('dashboard');
      if (activePageId) url.searchParams.set('page', activePageId);
      else url.searchParams.delete('page');
      url.searchParams.set('mode', dashboardMode);
    }
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // 某些嵌入式浏览环境可能限制 history.replaceState，安全忽略。
  }
}

function buildReplayFrameForDashboard(history: Playback, state: ReplayState): ReplayFrame {
  const devices: Record<string, SharedReplayDevice> = {};
  for (const device of state.devices) {
    if (!sourceSelected(history, device.sourceKind, device.sourceId)) continue;
    const visual = resolveReplayVisualState(currentReplayDeviceForVisual(history, device, history.time));
    const key = device.entityId ?? device.deviceId;
    devices[key] = {
      deviceId: device.deviceId,
      sourceKind: device.sourceKind,
      sourceId: device.sourceId,
      entityId: device.entityId,
      state: {
        value: device.state?.value ?? null,
        quality: device.state?.quality ?? 'unknown',
        eventTimeUtcMs: device.state?.eventTimeUtcMs ?? null,
        timeBasis: device.state?.timeBasis ?? null,
        sourceKind: device.state?.sourceKind ?? null,
        interpolated: device.state?.interpolated
      },
      position: {
        value: device.position?.value ?? null,
        coordinateSpace: device.position?.coordinateSpace ?? 'unknown',
        quality: device.position?.quality ?? 'unknown',
        eventTimeUtcMs: device.position?.eventTimeUtcMs ?? null,
        timeBasis: device.position?.timeBasis ?? null,
        sourceKind: device.position?.sourceKind ?? null,
        interpolated: device.position?.interpolated
      },
      rotation: {
        value: device.rotation?.value ?? null,
        coordinateSpace: device.rotation?.coordinateSpace ?? 'unknown',
        quality: device.rotation?.quality ?? 'unknown',
        eventTimeUtcMs: device.rotation?.eventTimeUtcMs ?? null,
        timeBasis: device.rotation?.timeBasis ?? null,
        sourceKind: device.rotation?.sourceKind ?? null,
        interpolated: device.rotation?.interpolated
      },
      ...(device.alarm ? {
        alarm: {
          value: device.alarm.value ?? null,
          quality: device.alarm.quality ?? 'unknown',
          eventTimeUtcMs: device.alarm.eventTimeUtcMs ?? null,
          timeBasis: device.alarm.timeBasis ?? null,
          sourceKind: device.alarm.sourceKind ?? null,
          interpolated: device.alarm.interpolated
        }
      } : {}),
      visualStatus: visual.status
    };
  }
  return {
    timeUtcMs: history.time,
    sceneVersionId: state.version?.sceneVersionId ?? null,
    fidelity: history.degraded ? 'current-scene' : state.version ? 'full' : 'unknown',
    devices,
    warnings: state.versionMissingReason ? [state.versionMissingReason] : []
  };
}

function buildViewerHistoryDashboardState(): ViewerHistoryDashboardState | null {
  const history = playback;
  if (!history || !currentSceneId) return null;
  const { startUtcMs, endUtcMsExclusive, coverageStatus, coverage, gaps } = history.bundle.archive.manifest;
  return {
    sceneId: currentSceneId,
    timeUtcMs: history.time,
    timeRange: { startUtcMs, endUtcMsExclusive },
    events: visibleEvents(history),
    coverageStatus,
    coverage,
    gaps,
    replayFrame: latestReplayState ? buildReplayFrameForDashboard(history, latestReplayState) : null
  };
}

function buildDashboardSnapshot() {
  return {
    projectId: manifest?.projectId ?? '',
    mode: dashboardMode,
    dashboards: manifest?.dashboards ?? [],
    activeDashboardId,
    activeDocument: activeDashboardDoc,
    loading: dashboardLoading,
    error: dashboardError,
    initialPageId: activePageId,
    initialRegionId: activeInitialRegionId,
    sceneDocument: active?.scene ?? currentScene,
    runtime: active?.runtime ?? null,
    viewportElement: ui.viewport,
    selectedEntityId,
    activeRegionId,
    layerOverrides,
    liveState,
    liveSessionId,
    historyState: buildViewerHistoryDashboardState()
  };
}

function syncDashboardBridge(): void {
  if (!dashboardBridge) return;
  dashboardBridge.update(buildDashboardSnapshot());
}

function applyDashboardLayoutClasses(): void {
  const hasDashboards = Boolean(manifest?.dashboards?.length);
  const effectiveMode: ViewerDashboardMode = hasDashboards ? dashboardMode : 'off';
  ui.workspace.classList.toggle('is-dashboard-hud', effectiveMode === 'hud');
  ui.workspace.classList.toggle('is-dashboard-split', effectiveMode === 'split');
  ui.dashboardHudRoot.hidden = effectiveMode !== 'hud';
  ui.dashboardSplitPane.hidden = effectiveMode !== 'split';
  ui.dashboardPickerWrap.hidden = !hasDashboards || effectiveMode === 'off';
  ui.dashboardModeSelect.value = effectiveMode;
  if (activeDashboardId) ui.dashboardSelect.value = activeDashboardId;
  window.dispatchEvent(new Event('resize'));
}

async function ensureDashboardBridgeMounted(): Promise<ViewerDashboardBridgeModule | null> {
  if (!manifest?.dashboards?.length) return null;
  if (!dashboardModulePromise) {
    dashboardModulePromise = import('./dashboardBridge');
  }
  const mod = await dashboardModulePromise;
  if (!dashboardBridge) {
    dashboardBridge = mod.mountViewerDashboardBridge({
      hudContainer: ui.dashboardHudRoot,
      splitContainer: ui.dashboardSplitPane,
      initial: buildDashboardSnapshot(),
      callbacks: {
        onSelectEntity(entityId) {
          selectedEntityId = entityId;
          syncDashboardBridge();
        },
        onActiveRegionChange(regionId) {
          activeRegionId = regionId;
          ui.regionSelect.value = regionId ?? '';
          if (regionId) ui.standardView.value = '';
          syncDashboardBridge();
        },
        onLayerOverride(folderId, visible) {
          layerOverrides = { ...layerOverrides, [folderId]: visible };
          syncDashboardBridge();
        },
        onPatrolRouteHint(routeId) {
          if (ui.patrolSelect.querySelector(`option[value="${CSS.escape(routeId)}"]`)) {
            ui.patrolSelect.value = routeId;
            renderPatrol();
          }
        },
        onSeekTime(utcMs, play) {
          if (!playback) {
            status('尚未加载离线历史包，无法定位历史时间点。');
            return;
          }
          if (play === false && playback.playing) pause();
          requestSeek(utcMs);
          if (play === true && !playback.playing) ui.play.click();
        },
        onActivePageChange(pageId) {
          if (activePageId === pageId) return;
          activePageId = pageId;
          syncViewerUrl();
          syncDashboardBridge();
        },
        onSwitchDashboard(target: DashboardSwitchTarget) {
          void selectViewerDashboard(target.dashboardId, {
            pageId: target.pageId ?? null,
            regionId: target.regionId ?? null,
            openIfOff: true
          });
        },
        onCloseMode() {
          setDashboardMode('off');
        },
        onNotice(text) {
          status(text);
        }
      }
    });
  }
  return mod;
}

async function loadActiveDashboardDocument(dashboardId: string): Promise<void> {
  if (!manifest?.dashboards?.length) return;
  const item = manifest.dashboards.find((entry) => entry.dashboardId.toLowerCase() === dashboardId.toLowerCase());
  if (!item) {
    activeDashboardDoc = null;
    dashboardLoading = false;
    dashboardError = '所选大屏不在 Viewer 清单中';
    syncDashboardBridge();
    return;
  }
  const cached = dashboardDocCache.get(item.dashboardId);
  if (cached) {
    activeDashboardDoc = cached;
    dashboardLoading = false;
    dashboardError = null;
    syncDashboardBridge();
    return;
  }
  dashboardLoadController?.abort();
  const controller = new AbortController();
  dashboardLoadController = controller;
  dashboardLoading = true;
  dashboardError = null;
  syncDashboardBridge();
  try {
    const mod = await ensureDashboardBridgeMounted();
    if (!mod || controller.signal.aborted || activeDashboardId?.toLowerCase() !== item.dashboardId.toLowerCase()) return;
    const raw = await fetchJson(item.path, controller.signal);
    if (controller.signal.aborted || activeDashboardId?.toLowerCase() !== item.dashboardId.toLowerCase()) return;
    const doc = mod.parseViewerDashboardDocument(raw, manifest.projectId, item.dashboardId, item.revision);
    dashboardDocCache.set(item.dashboardId, doc);
    activeDashboardDoc = doc;
    dashboardLoading = false;
    dashboardError = null;
    syncDashboardBridge();
  } catch (error) {
    if (controller.signal.aborted) return;
    activeDashboardDoc = null;
    dashboardLoading = false;
    dashboardError = error instanceof Error ? error.message : '大屏配置加载失败';
    syncDashboardBridge();
  } finally {
    if (dashboardLoadController === controller) dashboardLoadController = null;
  }
}

function setDashboardMode(nextMode: ViewerDashboardMode): void {
  if (!manifest?.dashboards?.length) return;
  dashboardMode = nextMode;
  applyDashboardLayoutClasses();
  syncViewerUrl();
  if (nextMode !== 'off') {
    void ensureDashboardBridgeMounted().then(() => {
      syncDashboardBridge();
      if (activeDashboardId && (!activeDashboardDoc || activeDashboardDoc.dashboardId !== activeDashboardId)) {
        void loadActiveDashboardDocument(activeDashboardId);
      }
    });
  } else {
    syncDashboardBridge();
  }
}

async function selectViewerDashboard(
  dashboardId: string,
  options?: { pageId?: string | null; regionId?: string | null; openIfOff?: boolean }
): Promise<void> {
  if (!manifest?.dashboards?.length) return;
  const item = manifest.dashboards.find((entry) => entry.dashboardId.toLowerCase() === dashboardId.toLowerCase());
  if (!item) return;
  activeDashboardId = item.dashboardId;
  activePageId = options?.pageId ?? null;
  activeInitialRegionId = options?.regionId ?? null;
  ui.dashboardSelect.value = item.dashboardId;
  if (options?.openIfOff && dashboardMode === 'off') {
    dashboardMode = 'hud';
    applyDashboardLayoutClasses();
  }
  if (dashboardMode === 'off' && options?.regionId && active) {
    const region = active.scene.regionViews.find((view) => view.id === options.regionId);
    if (region) {
      try {
        active.runtime.restoreRegionCamera(region.camera);
        activeRegionId = region.id;
        ui.regionSelect.value = region.id;
        ui.standardView.value = '';
      } catch {
        // 相机恢复失败不阻断切屏
      }
    }
  }
  syncViewerUrl();
  if (dashboardMode !== 'off') {
    if (
      item.sceneId &&
      currentSceneId &&
      item.sceneId.toLowerCase() !== currentSceneId.toLowerCase() &&
      manifest.scenes.some((scene) => scene.sceneId.toLowerCase() === item.sceneId!.toLowerCase())
    ) {
      const targetScene = manifest.scenes.find((scene) => scene.sceneId.toLowerCase() === item.sceneId!.toLowerCase())!;
      await openScene(targetScene.sceneId, { preserveInitialRegion: true });
    }
    await ensureDashboardBridgeMounted();
    await loadActiveDashboardDocument(item.dashboardId);
  } else {
    syncDashboardBridge();
  }
}

function pickInitialDashboard(dashboards: readonly ViewerDashboardItem[], sceneId: string, requestedDashboardId: string | null): ViewerDashboardItem {
  if (requestedDashboardId) {
    const matched = dashboards.find((item) => item.dashboardId.toLowerCase() === requestedDashboardId.toLowerCase());
    if (matched) return matched;
  }
  if (manifest?.primaryDashboardId) {
    const primary = dashboards.find((item) => item.dashboardId.toLowerCase() === manifest!.primaryDashboardId!.toLowerCase());
    if (primary) return primary;
  }
  const sceneMatched = dashboards.find(
    (item) => item.compatibilityMode === 'scene-linked' && item.sceneId?.toLowerCase() === sceneId.toLowerCase()
  );
  if (sceneMatched) return sceneMatched;
  const linked = dashboards.find((item) => item.compatibilityMode === 'scene-linked');
  return linked ?? dashboards[0];
}

function setContextState(state: WebGLContextState, restoreData = true): void {
  const previous = contextState;
  contextState = state;
  const blocked = state !== 'ready' || renderFailed;
  ui.contextRecovery.hidden = !blocked;
  ui.contextRetry.hidden = state !== 'failed' && !(state === 'ready' && renderFailed);
  ui.contextTitle.textContent = state === 'ready' && renderFailed ? '场景渲染已暂停' : state === 'lost' ? '图形上下文已丢失' : state === 'restoring' ? '正在恢复图形上下文' : '图形上下文恢复失败';
  ui.contextDetail.textContent = state === 'ready' && renderFailed ? '请重试恢复；成功绘制后才会恢复操作，历史回放保持暂停。' : state === 'lost' ? '正在等待浏览器恢复，当前场景不会切换。' : state === 'restoring' ? '正在恢复图形资源，请稍候。' : '请重试恢复，或重新加载 Viewer。';
  for (const control of [ui.select, ui.dashboardModeSelect, ui.dashboardSelect, ui.choose, ui.openLive, ui.back, ui.file, ui.liveSection, ui.patrolSection, ui.regionSection, ui.historyDetails, ui.eventsSection, ui.playback]) control.inert = blocked;
  if (blocked) clearCameraSelection();
  updateCameraAvailability();
  if (blocked && previous === 'ready') {
    pause();
    if (state !== 'ready') seekGeneration++;
    if (playback) {
      playback.displayedTime = null;
      ui.warning.hidden = false;
      ui.warning.textContent = state === 'ready' ? '场景渲染已暂停，历史画面需要重新确认。' : '图形上下文不可用，历史画面尚未重新确认。';
    }
  } else if (!blocked && previous !== 'ready' && restoreData) {
    if (playback) {
      ui.warning.hidden = false;
      ui.warning.textContent = '图形上下文已恢复，正在重新确认历史画面。';
      requestSeek(playback.time);
    } else {
      live?.refresh();
    }
  }
}
ui.contextRetry.addEventListener('click', () => {
  if (contextState !== 'ready' || !renderFailed) { contextRuntime?.retryContextRestore(); return; }
  const runtime = contextRuntime;
  if (!runtime || (runtime.isRenderStopped() && !runtime.retryRendering())) return;
  renderFailed = false;
  setContextState('ready', false);
  status('场景渲染已恢复；历史回放保持暂停。');
  if (playback) requestSeek(playback.time);
  else live?.refresh();
});

let statusOwner: 'general' | 'history-load' | 'camera' = 'general';
function status(message: string, error = false, owner: typeof statusOwner = 'general'): void {
  statusOwner = owner;
  ui.message.textContent = message;
  ui.message.classList.toggle('error', error);
  ui.message.hidden = !message;
}
const disabledBeforeLoading = new Map<HTMLButtonElement | HTMLSelectElement | HTMLInputElement, boolean>();
function loading(show: boolean, text = '正在加载场景', cancellable = false): void {
  ui.loading.hidden = !show;
  ui.loadingText.textContent = text;
  ui.cancelSceneLoad.hidden = !show || !cancellable;
  ui.cancelSceneLoad.disabled = false;
  updateCameraAvailability();
  if (show) {
    const controls = [ui.select, ui.choose, ui.openLive, ui.back, ui.patrolSelect, ui.patrolToggle, ui.degraded, ui.play, ui.speed, ui.direction, ui.previous,
      ui.next, ui.timeInput, ui.timeGo, ui.slider, ui.sourceFilter, ui.sourceIdFilter, ui.eventPrevPage, ui.eventNextPage,
      ui.devicePrevPage, ui.deviceNextPage, ...ui.eventList.querySelectorAll('button')];
    for (const control of controls) {
      if (!disabledBeforeLoading.has(control)) disabledBeforeLoading.set(control, control.disabled);
      control.disabled = true;
    }
  } else {
    for (const [control, disabled] of disabledBeforeLoading) control.disabled = disabled;
    disabledBeforeLoading.clear();
    ui.select.disabled = !manifest || navigating;
    ui.choose.disabled = !active || navigating;
    ui.openLive.disabled = !active || navigating || Boolean(playback);
    renderPatrol();
    if (playback) {
      const pages = Math.max(1, Math.ceil((visibleEvents(playback).length + playback.bundle.archive.manifest.gaps.length) / 30));
      ui.eventPrevPage.disabled = eventPage <= 0;
      ui.eventNextPage.disabled = eventPage >= pages - 1;
      ui.devicePrevPage.disabled = devicePage <= 0;
      ui.deviceNextPage.disabled = devicePage >= Number(ui.devicePage.dataset.pages ?? 1) - 1;
    }
  }
}
function notice(message: string): void { ui.notice.textContent = message; ui.notice.hidden = !message; }
function sceneNotices(mounted: MountedScene | null): string {
  if (!mounted) return '';
  const notices = mounted.scene.entities.flatMap((entity) => {
    const warnings = mounted.runtime.getDxfInfo(entity.entityId)?.warnings ?? [];
    const incompatible = mounted.runtime.getModelParameterWarnings(entity.entityId);
    return [...(warnings.length ? [`${entity.name}：${warnings.join('；')}`] : []),
      ...(incompatible.length ? [`${entity.name}：模型参数不兼容（${incompatible.join('、')}），已使用默认值。`] : [])];
  });
  const bake = mounted.runtime.getBakeStatus();
  if (bake.state === 'stale' || bake.state === 'error' || bake.message) notices.push(`烘焙光照：${bake.message ?? '未应用。'}`);
  if (mounted.scene.entities.some((entity) => entity.kind === 'poi' || entity.kind === 'location-marker')) notices.push('场景标记和定位线框在非 100% 显示缩放下可能出现位置偏差。');
  if (playback && mounted.scene.entities.some((entity) => entity.kind === 'model' && (typeof entity.parameters.scriptAssetId === 'string' || entity.parameters.__twinHistoryScript !== undefined))) notices.push('模型脚本源码和历史输出未写入历史场景，回放使用场景基准参数。');
  return notices.join(' ');
}
function textElement<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}
function iso(value: number): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '时间无效';
}
function sourceLabel(source: string): string { return source === 'device' ? '设备' : source === 'simulation' ? '模拟' : '未验证来源'; }
function containsSimulation(bundle: HistoryBundle): boolean {
  return bundle.events.some((event) => event.sourceKind === 'simulation') || bundle.checkpoints.some((checkpoint) =>
    Object.values(checkpoint.state).some((device) => device !== null && typeof device === 'object' && !Array.isArray(device) &&
      Object.values(device).some((field) => field !== null && typeof field === 'object' && !Array.isArray(field) && field.sourceKind === 'simulation')));
}
function eventKind(kind: string): string {
  return ({ state: '状态变化', position: '位置变化', rotation: '方向变化', alarm: '告警事件', spawn: '对象出现', despawn: '对象消失', quality: '数据质量' } as Record<string, string>)[kind] ?? kind;
}
function displayValue(value: unknown): string {
  if (value === null || value === undefined) return '未知';
  const text = (typeof value === 'string' ? value : JSON.stringify(value)) ?? '未知';
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}

function renderLive(state: ViewerLiveState): void {
  liveState = state;
  ui.liveState.textContent = state.message;
  ui.liveDisconnect.disabled = state.state === 'disconnected';
  ui.liveDevices.replaceChildren();
  for (const device of state.devices.slice(0, 100)) {
    const item = textElement('article', 'live-device', '');
    item.append(textElement('strong', '', `${device.observation.deviceId} · 来源未验证`));
    item.append(textElement('p', '', `状态：${device.observation.state === undefined ? '未提供' : displayValue(device.observation.state)}`));
    if (device.observation.position) {
      const position = device.current && !device.conflicting && device.observation.coordinateSpace === 'scene-meters'
        ? device.observation.position.map((value) => Number(value.toFixed(3))).join(', ') : '未知';
      item.append(textElement('p', '', `位置（米）：${position}`));
    }
    item.append(textElement('p', 'muted', device.conflicting ? '来源或同一时点观测冲突，不驱动对象。' : device.current ? '在配置的有效期内。' : '仅为最后观测，当前状态未知。'));
    ui.liveDevices.append(item);
  }
  if (state.devices.length > 100) ui.liveDevices.append(textElement('p', 'muted', `仅显示前 100 个观测，共 ${state.devices.length} 个。`));
  ui.liveScripts.replaceChildren();
  if (state.scripts.length) ui.liveScripts.append(textElement('h3', '', '模型参数脚本'));
  for (const script of state.scripts) {
    const item = textElement('article', 'live-device', '');
    item.append(textElement('strong', '', `${script.entityName} · ${script.scriptName}`), textElement('p', 'muted', script.message));
    const button = textElement('button', '', script.authorized ? '撤销授权' : '授权并启用');
    button.type = 'button';
    button.disabled = script.state === 'loading' || !script.sha256;
    button.addEventListener('click', () => {
      if (!live || playback || navigating) return;
      if (script.authorized) { live.disableScript(script.entityId); return; }
      pendingScript = { live, entityId: script.entityId, sha256: script.sha256 };
      ui.scriptName.textContent = `${script.entityName} · ${script.scriptName}`;
      ui.scriptHash.textContent = `SHA-256：${script.sha256}`;
      ui.scriptError.hidden = true;
      ui.scriptError.textContent = '';
      ui.scriptAccept.disabled = false;
      if (!ui.scriptDialog.open) ui.scriptDialog.showModal();
    });
    item.append(button);
    ui.liveScripts.append(item);
  }
  if (!playback) ui.footer.textContent = state.state === 'connected' ? 'MQTT 已连接 · 来源未验证' : '未连接实时设备';
  syncDashboardBridge();
}

function updateCameraAvailability(): void {
  const blocked = !active || navigating || !ui.loading.hidden || contextState !== 'ready' || renderFailed;
  ui.standardView.disabled = blocked;
  ui.regionSelect.disabled = blocked || !active?.scene.regionViews.length;
}

function clearCameraSelection(): void {
  if (ui.regionSelect.value) ui.regionSelect.value = '';
  if (ui.standardView.value) ui.standardView.value = '';
  if (activeRegionId !== null) {
    activeRegionId = null;
    syncDashboardBridge();
  }
}

function renderRegionViews(scene: SceneDocument): void {
  const views = scene.regionViews;
  const prompt = new Option('选择保存的视角', '');
  prompt.disabled = true;
  ui.regionSelect.replaceChildren(prompt, ...views.map((view) => new Option(view.name, view.id)));
  clearCameraSelection();
  ui.regionSection.hidden = views.length === 0;
  updateCameraAvailability();
}

function renderPatrol(): void {
  const scene = currentScene;
  const folders = new Map((scene?.folders ?? []).map((folder) => [folder.folderId, folder]));
  const routes = (scene?.entities ?? []).filter((entity) => {
    if (entity.kind !== 'patrol-route' || !entity.visible) return false;
    let parent = entity.folderId;
    while (parent) {
      const folder = folders.get(parent);
      if (!folder || !folder.visible) return false;
      parent = folder.parentFolderId;
    }
    return true;
  });
  ui.patrolSection.hidden = Boolean(playback) || !active || routes.length === 0;
  const previous = activePatrolId ?? ui.patrolSelect.value;
  ui.patrolSelect.replaceChildren(...routes.map((route) => {
    const option = document.createElement('option');
    option.value = route.entityId;
    option.textContent = route.name;
    return option;
  }));
  const selected = routes.find((route) => route.entityId === previous) ?? routes[0];
  if (selected) ui.patrolSelect.value = selected.entityId;
  const route = selected ? PatrolRouteParametersSchema.safeParse(selected.parameters) : null;
  const ready = route?.success === true && route.data.waypoints.length >= 2;
  ui.patrolSelect.disabled = navigating || Boolean(activePatrolId);
  ui.patrolToggle.disabled = navigating || (!ready && !activePatrolId);
  ui.patrolToggle.textContent = activePatrolId ? '停止巡检' : '开始巡检';
  ui.patrolHint.textContent = ready ? '巡检只移动查看视角，不控制设备。' : '巡检路线至少需要两个视点。';
}

function packageResolver(asset: ProjectAsset, file = asset.entry): string {
  if (!manifest) throw new Error('Viewer 清单尚未加载');
  const entry = manifest.assets.find((candidate) => candidate.assetId === asset.assetId);
  const target = manifest.files[asset.assetId]?.[file];
  if (!entry || !entry.files.some((item) => item.path === file) || !target) throw new Error('资源文件不在 Viewer 清单中');
  return packageUrl(base, target);
}
async function fetchJson(path: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(packageUrl(base, path), { redirect: 'error', credentials: 'same-origin', signal });
  if (!response.ok) throw new Error(`读取 ${path} 失败（HTTP ${response.status}）`);
  const length = Number(response.headers.get('content-length') || 0);
  const limit = 64 * 1024 * 1024;
  if (length > limit) throw new Error(`${path} 超过大小限制`);
  if (!response.body) throw new Error(`${path} 没有可读取的响应内容`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const chunks: string[] = [];
  let received = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      received += part.value.byteLength;
      if (received > limit) { await reader.cancel(); throw new Error(`${path} 超过大小限制`); }
      chunks.push(decoder.decode(part.value, { stream: true }));
    }
    chunks.push(decoder.decode());
  } finally { reader.releaseLock(); }
  let parsed: unknown;
  try { parsed = JSON.parse(chunks.join('')) as unknown; } catch { throw new Error(`${path} 不是有效 JSON`); }
  const pending: { value: unknown; depth: number }[] = [{ value: parsed, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (++count > 2_000_000 || item.depth > 64) throw new Error(`${path} 的结构过大或嵌套过深`);
    if (!item.value || typeof item.value !== 'object') continue;
    for (const [key, child] of Object.entries(item.value)) {
      if (!Array.isArray(item.value) && ['__proto__', 'prototype', 'constructor'].includes(key.toLowerCase())) {
        throw new Error(`${path} 包含不安全的对象键`);
      }
      pending.push({ value: child, depth: item.depth + 1 });
    }
  }
  return parsed;
}
async function fetchScene(sceneId: string, signal?: AbortSignal): Promise<SceneDocument> {
  if (!manifest) throw new Error('Viewer 清单尚未加载');
  const summary = manifest.scenes.find((item) => item.sceneId === sceneId);
  if (!summary) throw new Error('所选场景不在 Viewer 包中');
  const result = SceneDocumentSchema.safeParse(await fetchJson(summary.path, signal));
  if (!result.success) throw new Error(`场景文件校验失败：${result.error.issues.slice(0, 3).map((item) => item.message).join('；')}`);
  if (result.data.projectId !== manifest.projectId || result.data.sceneId !== sceneId || result.data.revision !== summary.revision) {
    throw new Error('场景文件与 Viewer 清单的项目、场景或版本不一致');
  }
  return result.data;
}

async function mount(
  scene: SceneDocument, assets: ProjectAsset[], resolve: (asset: ProjectAsset, file?: string) => string,
  key: string, stillCurrent: () => boolean, release: () => void = () => {}, signal?: AbortSignal
): Promise<boolean> {
  const previous = active;
  const layer = previous?.layer ?? document.createElement('div');
  if (!previous) {
    layer.className = 'runtime-layer';
    ui.viewport.append(layer);
  }
  let runtime: SceneRuntime | null = previous?.runtime ?? null;
  const cancelRuntime = () => runtime?.cancelPendingLoad();
  try {
    signal?.throwIfAborted();
    if (!runtime) {
      runtime = new SceneRuntime(layer, {
        projectId: scene.projectId, presentationMode: 'viewer', resolveAssetUrl: resolve,
        onSelectionChange: (ids) => {
          selectedEntityId = ids[0] ?? null;
          syncDashboardBridge();
        },
        onTransformPreview: () => {}, onTransformCommit: () => {},
        onOrbitChange: clearCameraSelection,
        onPatrolChanged: (entityId) => {
          activePatrolId = entityId;
          if (entityId) clearCameraSelection();
          renderPatrol();
        },
        onBakeStatus: () => {
          if (active?.runtime === runtime && !playback) notice(sceneNotices(active));
        },
        onContextStateChange: (state) => {
          if (!runtime || (active && active.runtime !== runtime) || (!active && !stillCurrent())) return;
          contextRuntime = runtime;
          if (state === 'ready' && !runtime.isRenderStopped()) renderFailed = false;
          setContextState(state);
        },
        onError: (error) => {
          if (!runtime || (active && active.runtime !== runtime) || (!active && !stillCurrent())) return;
          status(`${error.message}${error.detail ? `：${error.detail}` : ''}`, true, error.code === 'CAMERA_VIEW_INVALID' ? 'camera' : 'general');
          if (error.code === 'RENDER_FAILED') {
            contextRuntime = runtime;
            renderFailed = true;
            live?.suspendScripts();
            setContextState(contextState, false);
          }
        }
      });
      runtime.setTool('select');
    }
    // SceneRuntime 在同一 WebGLRenderer 中准备新资源，仅在全部成功时原子替换旧场景。
    signal?.addEventListener('abort', cancelRuntime, { once: true });
    await runtime.load(scene, assets, { resolveAssetUrl: resolve });
    signal?.throwIfAborted();
    if (!stillCurrent() || (previous && active !== previous)) {
      if (!previous) { runtime.dispose(); layer.remove(); }
      release();
      return false;
    }
    const visibility = new Map<string, boolean>();
    for (const entity of scene.entities) visibility.set(entity.entityId, runtime.getObject3D(entity.entityId)?.visible ?? entity.visible);
    active = { runtime, layer, scene, key, release, visibility, touched: new Set() };
    renderRegionViews(scene);
    ui.empty.hidden = true;
    previous?.release();
    return true;
  } catch (error) {
    if (!previous) {
      if (contextRuntime === runtime) { contextRuntime = null; setContextState('ready', false); }
      runtime?.dispose();
      layer.remove();
    }
    release();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancelRuntime);
  }
}

function pause(): void {
  if (playback) playback.playing = false;
  if (animation) cancelAnimationFrame(animation);
  animation = 0;
  lastFrame = 0;
  ui.play.textContent = '播放';
  ui.playState.textContent = '已暂停';
}
function updateMode(): void {
  const historical = !!playback;
  ui.noHistory.hidden = historical;
  ui.liveSection.hidden = historical;
  ui.openLive.disabled = !active || navigating || historical;
  ui.historyDetails.hidden = !historical;
  ui.eventsSection.hidden = !historical;
  ui.playback.hidden = !historical;
  ui.back.hidden = !historical;
  const simulation = playback?.hasSimulation ? '（含模拟历史）' : '';
  ui.mode.textContent = historical ? (playback?.degraded ? `当前场景 + 历史数据${simulation} · 只读` : `历史回放${simulation} · 只读`) : '只读查看';
  ui.mode.classList.toggle('history', historical);
  ui.sidebarTitle.textContent = historical ? '回放信息' : '场景信息';
  ui.detailSource.textContent = historical ? '用户选择的离线历史包' : '未选择';
  renderPatrol();
  ui.footer.textContent = historical ? '历史回放只读；不会向设备发送消息' : liveState?.state === 'connected' ? 'MQTT 已连接 · 来源未验证' : '未连接实时设备';
}

async function openScene(sceneId: string, options?: { preserveInitialRegion?: boolean }): Promise<void> {
  if (!manifest || contextState !== 'ready' || renderFailed) return;
  const id = ++navigation;
  sceneLoadController?.abort();
  const controller = new AbortController();
  sceneLoadController = controller;
  navigating = true;
  ++seekGeneration;
  pause();
  ui.select.disabled = true;
  ui.choose.disabled = true;
  loading(true, '正在准备场景', true);
  status('');
  try {
    const scene = await fetchScene(sceneId, controller.signal);
    if (id !== navigation) return;
    if (!await mount(scene, manifest.assets, packageResolver, `current:${sceneId}`, () => id === navigation, undefined, controller.signal)) return;
    if (currentSceneId && currentSceneId !== sceneId) {
      live?.dispose(false);
      live = null;
      liveState = null;
      ui.liveUrl.value = '';
      ui.liveUsername.value = '';
      ui.livePassword.value = '';
      renderLive({ state: 'disconnected', message: '已切换场景，请重新连接实时数据。', devices: [], scripts: [] });
    }
    active?.runtime.setPresentationMode('viewer');
    active?.runtime.scrubAnimations(null);
    if (active) {
      for (const entity of active.scene.entities) active.runtime.applyReplayVisualState(entity.entityId, null);
    }
    playback = null;
    latestReplayState = null;
    selectedEntityId = null;
    activeRegionId = null;
    if (!options?.preserveInitialRegion) {
      activeInitialRegionId = null;
    }
    layerOverrides = {};
    liveSessionId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `viewer-${Date.now()}`;
    currentScene = scene;
    currentSceneId = sceneId;
    ui.select.value = sceneId;
    const summary = manifest.scenes.find((item) => item.sceneId === sceneId)!;
    ui.detailScene.textContent = summary.name;
    ui.detailVersion.textContent = `当前场景 r${scene.revision}`;
    notice(sceneNotices(active));
    updateMode();
    if (manifest.dashboards?.length) {
      const currentDash = manifest.dashboards.find((item) => item.dashboardId === activeDashboardId);
      if (currentDash?.sceneId && currentDash.sceneId.toLowerCase() !== sceneId.toLowerCase()) {
        const sceneMatch = manifest.dashboards.find((item) => item.sceneId?.toLowerCase() === sceneId.toLowerCase());
        if (sceneMatch) {
          void selectViewerDashboard(sceneMatch.dashboardId);
        }
      }
      syncViewerUrl();
      syncDashboardBridge();
    }
  } catch (error) {
    if (id === navigation) {
      ui.select.value = currentSceneId;
      if (controller.signal.aborted) {
        status(active ? '已取消场景加载，原场景保持不变。' : '已取消场景加载，请选择场景重试。');
        if (!active) ui.empty.textContent = '加载已取消，请选择场景重试。';
      } else {
        status(`场景加载失败，已保留原场景：${error instanceof Error ? error.message : String(error)}`, true);
        if (!active) ui.empty.textContent = '场景无法加载，请检查 Viewer 文件和资源。';
      }
    }
  } finally {
    if (sceneLoadController === controller) sceneLoadController = null;
    if (id === navigation) {
      navigating = false;
      loading(false);
      ui.select.disabled = false;
      ui.choose.disabled = !active;
      ui.openLive.disabled = !active || Boolean(playback);
      if (playback) requestSeek(playback.time);
      else live?.refresh();
    }
  }
}

function rangeFraction(time: number, history: Playback): number {
  const { startUtcMs, endUtcMsExclusive } = history.bundle.archive.manifest;
  return Math.max(0, Math.min(1, (time - startUtcMs) / (endUtcMsExclusive - startUtcMs)));
}
function sourceSelected(history: Playback, kind: string, sourceId: string | null): boolean {
  if (history.source !== 'all' && kind !== history.source) return false;
  const filter = history.sourceId;
  if (!filter) return true;
  if (filter === ':snapshot') return sourceId === null;
  return sourceId === (filter.startsWith('id:') ? filter.slice(3) : filter);
}
function visibleEvents(history: Playback) {
  const { startUtcMs, endUtcMsExclusive } = history.bundle.archive.manifest;
  return history.bundle.events.filter((event) => event.eventTimeUtcMs >= startUtcMs && event.eventTimeUtcMs < endUtcMsExclusive &&
    sourceSelected(history, event.sourceKind, event.sourceId));
}
function renderTimeline(history: Playback): void {
  const { startUtcMs, endUtcMsExclusive, coverage, gaps, coverageStatus } = history.bundle.archive.manifest;
  const duration = endUtcMsExclusive - startUtcMs;
  ui.rangeLabel.textContent = `${iso(startUtcMs)} — ${iso(endUtcMsExclusive)}（结束不含）`;
  ui.rangeStart.textContent = iso(startUtcMs);
  ui.rangeEnd.textContent = iso(endUtcMsExclusive);
  const fill = (target: HTMLElement, ranges: typeof coverage, className: string): void => {
    target.replaceChildren();
    for (const range of ranges) {
      const segment = document.createElement('span');
      segment.className = className;
      segment.style.left = `${(range.startUtcMs - startUtcMs) / duration * 100}%`;
      segment.style.width = `${(range.endUtcMsExclusive - range.startUtcMs) / duration * 100}%`;
      target.append(segment);
    }
  };
  fill(ui.coverageTrack, coverageStatus === 'unknown' ? [] : coverage, 'coverage-segment');
  fill(ui.gapTrack, gaps, 'gap-segment');
  ui.markers.replaceChildren();
  const events = visibleEvents(history);
  const aggregated = events.length > 300;
  const bins = new Map<number, HistoryEvent>();
  if (aggregated) {
    for (const event of events) {
      const bin = Math.min(299, Math.floor(rangeFraction(event.eventTimeUtcMs, history) * 300));
      const previous = bins.get(bin);
      if (!previous || (event.kind === 'alarm' && previous.kind !== 'alarm')) bins.set(bin, event);
    }
  }
  ui.markerNote.hidden = !aggregated;
  ui.markerNote.textContent = aggregated ? '事件密集时按时间区间合并标记；区间内有告警时优先显示一个实际告警时点，完整事件可在列表查看。' : '';
  for (const event of aggregated ? bins.values() : events) {
    const marker = document.createElement('span');
    marker.className = `marker${event.kind === 'alarm' ? ' alarm' : ''}`;
    marker.style.left = `${rangeFraction(event.eventTimeUtcMs, history) * 100}%`;
    ui.markers.append(marker);
  }
  renderEvents(history);
}
function renderEvents(history: Playback): void {
  const events = visibleEvents(history);
  const gaps = [...history.bundle.archive.manifest.gaps].sort((a, b) => a.startUtcMs - b.startUtcMs || a.endUtcMsExclusive - b.endUtcMsExclusive);
  const pageSize = 30;
  const total = events.length + gaps.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  eventPage = Math.max(0, Math.min(pages - 1, eventPage));
  ui.eventCount.textContent = `${events.length} 条事件，${gaps.length} 个缺口`;
  ui.eventPage.textContent = `${eventPage + 1} / ${pages}`;
  ui.eventPrevPage.disabled = eventPage === 0;
  ui.eventNextPage.disabled = eventPage >= pages - 1;
  ui.eventList.replaceChildren();
  if (!total) ui.eventList.append(textElement('p', 'muted', '此范围内没有事件或已知缺口；无事件不代表设备正常。'));
  let eventIndex = 0;
  let gapIndex = 0;
  let index = 0;
  const start = eventPage * pageSize;
  const end = Math.min(total, start + pageSize);
  while (index < end) {
    const event = events[eventIndex];
    const gap = gaps[gapIndex];
    const isGap = gap && (!event || gap.startUtcMs <= event.eventTimeUtcMs);
    if (isGap) {
      gapIndex += 1;
      if (index >= start) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'event-item gap';
        button.append(textElement('strong', '', '数据缺口'));
        button.append(textElement('span', '', `${iso(gap.startUtcMs)} 至 ${iso(gap.endUtcMsExclusive)}（结束不含）`));
        button.append(textElement('span', '', '此区间状态可能未知；记录缺口不随来源筛选隐藏。'));
        button.addEventListener('click', () => { if (!ui.loading.hidden) return; pause(); requestSeek(gap.startUtcMs); });
        ui.eventList.append(button);
      }
    } else {
      eventIndex += 1;
      if (index >= start) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `event-item${event.kind === 'alarm' ? ' alarm' : ''}`;
        button.append(textElement('strong', '', `${eventKind(event.kind)} · ${event.deviceId}`));
        button.append(textElement('span', '', `${event.timeBasis === 'received' ? '接收时点（发生时间未知）' : '源事件时点'} ${iso(event.eventTimeUtcMs)} · ${sourceLabel(event.sourceKind)} · 来源 ${event.sourceId} · ${event.quality === 'recorded' ? '已记录' : '未知或无效'}`));
        button.append(textElement('span', '', `接收时间 ${iso(event.receivedTimeUtcMs)}；${displayValue(event.payload)}`));
        button.addEventListener('click', () => { if (!ui.loading.hidden) return; pause(); requestSeek(event.eventTimeUtcMs); });
        ui.eventList.append(button);
      }
    }
    index += 1;
  }
}
function updateClock(history: Playback): void {
  ui.detailTime.textContent = iso(history.time);
  ui.timeInput.value = iso(history.time);
  const percentage = rangeFraction(history.time, history) * 100;
  ui.slider.value = String(Math.round(percentage * 1000));
  ui.slider.setAttribute('aria-valuetext', `${iso(history.time)} UTC`);
  ui.playhead.style.left = `${percentage}%`;
}
function fieldLabel(field: ReplayField<unknown> | undefined, history: Playback, time: number, deviceId: string, deviceQuality?: ReplayDevice['dataQuality']): string {
  if (field?.timeBasis === 'received') return '未知（仅记录接收时刻）';
  if (!field) return '未知（没有记录）';
  const qualityBlocked = !!deviceQuality && (deviceQuality.value !== 'recorded' || !fieldIsCurrent(history.input, deviceQuality, time, deviceId));
  const current = !qualityBlocked && fieldIsCurrent(history.input, field, time, deviceId) && field.coordinateSpace !== 'unknown';
  const label = current ? (field.interpolated ? '已记录（插值）' : '已记录') : field.quality === 'conflict' ? '冲突 / 未知' : '未知（仅显示最后记录）';
  return `${displayValue(field.value)} — ${label}，${sourceLabel(field.sourceKind)}，${iso(field.eventTimeUtcMs)}`;
}
function currentReplayDeviceForVisual(history: Playback, device: ReplayDevice, time: number) {
  return {
    sourceKind: device.sourceKind,
    dataQuality: device.dataQuality && fieldIsCurrent(history.input, device.dataQuality, time, device.deviceId)
      ? device.dataQuality
      : device.dataQuality ? { ...device.dataQuality, quality: 'unknown' as const } : undefined,
    alarm: device.alarm && fieldIsCurrent(history.input, device.alarm, time, device.deviceId)
      ? device.alarm
      : device.alarm ? { ...device.alarm, quality: 'unknown' as const } : undefined,
    state: device.state && fieldIsCurrent(history.input, device.state, time, device.deviceId)
      ? device.state
      : device.state ? { ...device.state, quality: 'unknown' as const } : undefined
  };
}
function renderDevices(history: Playback, state: ReplayState): void {
  ui.deviceList.replaceChildren();
  const devices = state.devices.filter((device) => sourceSelected(history, device.sourceKind, device.sourceId));
  const pageSize = 50;
  const pages = Math.max(1, Math.ceil(devices.length / pageSize));
  devicePage = Math.max(0, Math.min(pages - 1, devicePage));
  ui.devicePage.textContent = `${devicePage + 1} / ${pages}（${devices.length} 个设备来源）`;
  ui.devicePage.dataset.pages = String(pages);
  ui.devicePrevPage.disabled = devicePage === 0;
  ui.deviceNextPage.disabled = devicePage >= pages - 1;
  if (!devices.length) {
    ui.deviceList.append(textElement('p', 'muted', '此来源和时点没有可用设备基准或事件，设备状态未知。'));
    return;
  }
  for (const device of devices.slice(devicePage * pageSize, (devicePage + 1) * pageSize)) {
    const block = document.createElement('div');
    block.className = 'device-item';
    const visual = resolveReplayVisualState(currentReplayDeviceForVisual(history, device, history.time));
    block.append(textElement('h3', '', `${device.deviceId} · ${sourceLabel(device.sourceKind)}`));
    block.append(textElement('p', 'muted', `来源标识：${device.sourceId ?? '未标识的快照'} · 判定状态：${visual.label}`));
    block.append(textElement('p', '', `状态：${fieldLabel(device.state, history, history.time, device.deviceId, device.dataQuality)}`));
    block.append(textElement('p', '', `位置：${fieldLabel(device.position, history, history.time, device.deviceId, device.dataQuality)}${device.position?.coordinateSpace === 'unknown' ? '；坐标系未知' : ''}`));
    if (device.rotation) block.append(textElement('p', '', `旋转：${fieldLabel(device.rotation, history, history.time, device.deviceId, device.dataQuality)}${device.rotation.coordinateSpace === 'unknown' ? '；坐标系未知' : ''}`));
    if (device.alarm) block.append(textElement('p', '', `告警：${fieldLabel(device.alarm, history, history.time, device.deviceId, device.dataQuality)}`));
    if (device.presence) block.append(textElement('p', '', `出现状态：${fieldLabel(device.presence, history, history.time, device.deviceId, device.dataQuality)}`));
    if (device.dataQuality) block.append(textElement('p', '', `数据质量：${fieldLabel(device.dataQuality, history, history.time, device.deviceId)}`));
    if (!device.entityId) block.append(textElement('p', 'muted', '设备与场景对象的历史绑定未知。'));
    ui.deviceList.append(block);
  }
}
async function applyHistoricalTransforms(history: Playback, state: ReplayState): Promise<void> {
  const mounted = active;
  if (!mounted) return;
  const previous = new Set(mounted.touched);
  mounted.touched.clear();
  const candidates = new Map<string, ReplayDevice[]>();
  const allCandidates = new Map<string, ReplayDevice[]>();
  if (!history.degraded && state.version && mounted.key === `version:${history.id}:${state.version.sceneVersionId}`) {
    for (const device of state.devices) {
      if (!device.entityId) continue;
      const all = allCandidates.get(device.entityId) ?? [];
      all.push(device);
      allCandidates.set(device.entityId, all);
      if (!sourceSelected(history, device.sourceKind, device.sourceId)) continue;
      const list = candidates.get(device.entityId) ?? [];
      list.push(device);
      candidates.set(device.entityId, list);
    }
  }
  for (const id of candidates.keys()) previous.add(id);
  for (const entity of mounted.scene.entities) if (entity.kind === 'model-generator') previous.add(entity.entityId);
  const entities = new Map(mounted.scene.entities.map((entity) => [entity.entityId, entity]));
  const generatedUpdates: Promise<void>[] = [];
  for (const id of previous) {
    const entity = entities.get(id);
    if (!entity) continue;
    const devices = candidates.get(id) ?? [];
    const allDevices = allCandidates.get(id) ?? [];
    const hasHiddenDevices = allDevices.length !== devices.length;
    const provenanceConflict = new Set(allDevices.map((device) => JSON.stringify([device.sourceKind, device.sourceId]))).size > 1;
    if (entity.kind === 'model-generator') {
      let models: ReturnType<typeof historicalGeneratorModels> = [];
      if (!history.degraded && state.version && !hasHiddenDevices && !provenanceConflict) {
        try { models = historicalGeneratorModels(history.input, state.version, entity, devices, history.time); }
        catch { status(`${entity.name}：历史生成器快照无效，未显示生成模型。`, true); }
      }
      generatedUpdates.push(mounted.runtime.setGeneratedModels(id, models));
      mounted.runtime.applyReplayVisualState(id, null);
      continue;
    }
    const transform: TransformData = {
      position: [...entity.transform.position], rotationQuaternion: [...entity.transform.rotationQuaternion], scale: [...entity.transform.scale]
    };
    const eligible = <T>(field: ReplayField<T> | undefined, deviceId: string): field is ReplayField<T> => !!field &&
      field.entityId === id && field.sceneVersionId === state.version?.sceneVersionId && field.coordinateSpace !== 'unknown' &&
      fieldIsCurrent(history.input, field, history.time, deviceId);
    const usableDevices = provenanceConflict || hasHiddenDevices ? [] : devices.filter((device) => !device.dataQuality ||
      (device.dataQuality.value === 'recorded' && fieldIsCurrent(history.input, device.dataQuality, history.time, device.deviceId)));
    const positions = usableDevices.flatMap((device) => {
      const field = device.position;
      return eligible(field, device.deviceId) ? [field] : [];
    });
    const rotations = usableDevices.flatMap((device) => {
      const field = device.rotation;
      return eligible(field, device.deviceId) ? [field] : [];
    });
    const presences = usableDevices.flatMap((device) => {
      const field = device.presence;
      return eligible(field, device.deviceId) ? [field] : [];
    });
    const positionCount = devices.filter((device) => device.position).length;
    const rotationCount = devices.filter((device) => device.rotation).length;
    const presenceCount = devices.filter((device) => device.presence).length;
    if (positions.length && positions.length === positionCount && new Set(positions.map((field) => JSON.stringify(field.value))).size === 1) transform.position = [...positions[0].value];
    if (rotations.length && rotations.length === rotationCount && new Set(rotations.map((field) => JSON.stringify(field.value))).size === 1) transform.rotationQuaternion = [...rotations[0].value];
    mounted.runtime.setTransientTransform(id, transform);
    let visualStatus: ReplayVisualStatus | null = null;
    if (history.degraded || !state.version || mounted.key !== `version:${history.id}:${state.version.sceneVersionId}`) {
      if (devices.length > 0 || allDevices.length > 0) visualStatus = 'unknown';
    } else if (hasHiddenDevices || provenanceConflict) {
      visualStatus = 'unknown';
    } else if (usableDevices.length === 1) {
      visualStatus = resolveReplayVisualState(currentReplayDeviceForVisual(history, usableDevices[0], history.time)).status;
    } else if (devices.length > 0 || allDevices.length > 0) {
      visualStatus = 'unknown';
    }
    mounted.runtime.applyReplayVisualState(id, visualStatus);
    const object = mounted.runtime.getObject3D(id);
    if (object) {
      const baseVisible = mounted.visibility.get(id) ?? entity.visible;
      const presenceKnown = presences.length > 0 && presences.length === presenceCount && new Set(presences.map((field) => field.value)).size === 1;
      let folderVisible = true;
      let folderId = entity.folderId;
      while (folderId) {
        const folder = mounted.scene.folders.find((item) => item.folderId === folderId);
        if (!folder || !folder.visible) { folderVisible = false; break; }
        folderId = folder.parentFolderId;
      }
      object.visible = presenceKnown ? presences[0].value && folderVisible : baseVisible;
    }
    if (devices.length) mounted.touched.add(id);
  }
  const elapsedSec = Math.max(0, (history.time - history.bundle.archive.manifest.startUtcMs) / 1000);
  mounted.runtime.scrubAnimations(elapsedSec);
  await Promise.all(generatedUpdates);
}
async function renderReplay(history: Playback, generation: number): Promise<void> {
  const state = reconstruct(history.input, history.time, { interpolate: true });
  const baselineWarning = historyBaselineWarning(state.checkpoint, state.invalidCheckpointEntries);
  const stillCurrent = (): boolean => !navigating && contextState === 'ready' && playback === history && generation === seekGeneration;
  if (!stillCurrent() || renderFailed) return;
  ui.detailCoverage.textContent = state.coverage === 'gap' ? '数据缺口：设备状态未知' : state.coverage === 'recorded' ? '当前时点处于已验证覆盖范围' : '覆盖未知：不能推断未记录状态';
  if (!history.degraded && state.versionMissingReason) {
    pause();
    ui.warning.hidden = false;
    ui.warning.textContent = `${state.versionMissingReason}。当前画面保留为上一个可用场景，不能代表所选时点。${baselineWarning ? ` ${baselineWarning}` : ''}`;
    ui.degraded.hidden = false;
    ui.detailVersion.textContent = '未知 / 版本或资源缺失';
    notice('所选时点的历史场景不可用；当前画面不是该时点的还原。');
    renderDevices(history, state);
    return;
  }
  const version = state.version;
  if (!history.degraded && version && active?.key !== `version:${history.id}:${version.sceneVersionId}`) {
    loading(true, '正在准备历史场景版本');
    const resolver = history.bundle.createResolver(version);
    try {
      const loaded = await mount(sceneForReplay(version), version.assets, resolver.resolve,
        `version:${history.id}:${version.sceneVersionId}`, stillCurrent, resolver.dispose);
      if (!loaded || !stillCurrent()) return;
    } finally {
      if (stillCurrent()) loading(false);
    }
  }
  if (!stillCurrent() || renderFailed) return;
  ui.warning.hidden = true;
  ui.degraded.hidden = true;
  const referenceWarning = sceneNotices(active);
  if (history.degraded) {
    ui.detailVersion.textContent = '当前场景（降级，非历史版本）';
    ui.warning.hidden = false;
    ui.warning.textContent = `当前场景 + 历史设备数据：无法确认历史场景和对象映射，不把当前画面当作历史还原。${baselineWarning ? ` ${baselineWarning}` : ''}`;
    notice(`降级模式：当前场景不代表历史版本，设备状态与位置可能未知；模型动画历史时点未记录，显示静态姿态。${referenceWarning ? ` ${referenceWarning}` : ''}`);
  } else {
    ui.detailVersion.textContent = version ? `历史版本 ${version.sceneVersionId.slice(0, 8)} · r${version.scene.revision}` : '未知';
    if (baselineWarning) { ui.warning.hidden = false; ui.warning.textContent = baselineWarning; }
    const note = state.coverage === 'recorded' ? '历史回放只读；未确认的设备字段仍显示为未知。' : '历史覆盖或设备状态未知；场景默认位置不代表历史事实。';
    const sourceNote = history.hasSimulation ? ' 模拟与设备记录分开显示。' : '';
    notice(`${note}${sourceNote} 同一对象有多个来源时，请筛选来源标识。模型动画历史时点未记录，显示静态姿态。${referenceWarning ? ` ${referenceWarning}` : ''}`);
  }
  await applyHistoricalTransforms(history, state);
  if (!stillCurrent() || renderFailed) return;
  history.displayedTime = history.time;
  history.displayedBaselineWarning = baselineWarning;
  latestReplayState = state;
  renderDevices(history, state);
  syncDashboardBridge();
  if (statusOwner === 'history-load') status('');
}
function requestSeek(time: number): void {
  const history = playback;
  if (!history || contextState !== 'ready' || renderFailed) return;
  const { startUtcMs, endUtcMsExclusive } = history.bundle.archive.manifest;
  history.time = Math.max(startUtcMs, Math.min(endUtcMsExclusive - 1, Math.round(time)));
  updateClock(history);
  seekGeneration += 1;
  void flushSeek();
}
async function flushSeek(): Promise<void> {
  if (seekRunning) return;
  seekRunning = true;
  let handled = -1;
  try {
    while (playback && !navigating && contextState === 'ready' && !renderFailed && handled !== seekGeneration) {
      const history = playback;
      const generation = seekGeneration;
      handled = generation;
      try { await renderReplay(history, generation); } catch (error) {
        if (playback === history && generation === seekGeneration) {
          pause();
          if (history.displayedTime !== null) history.time = history.displayedTime;
          updateClock(history);
          ui.warning.hidden = false;
          ui.warning.textContent = `历史场景或状态加载失败，当前画面不能作为所选时点的历史还原。${history.displayedBaselineWarning ? ` ${history.displayedBaselineWarning}` : ' 设备状态无法确认。'}`;
          notice('历史加载失败；当前画面不能作为所选时点的历史还原。');
          status(`历史加载失败：${error instanceof Error ? error.message : String(error)}`, true, 'history-load');
          loading(false);
        }
      }
    }
  } finally {
    seekRunning = false;
    if (!navigating) loading(false);
  }
}
function playbackFrame(now: number): void {
  const history = playback;
  if (!history || !history.playing) { animation = 0; return; }
  if (!lastFrame) lastFrame = now;
  if (now - lastFrame < 100) { animation = requestAnimationFrame(playbackFrame); return; }
  const elapsed = Math.min(now - lastFrame, 1000);
  lastFrame = now;
  if (!seekRunning) {
    const target = history.time + elapsed * Number(ui.speed.value) * (history.reverse ? -1 : 1);
    const { startUtcMs, endUtcMsExclusive } = history.bundle.archive.manifest;
    if (target < startUtcMs || target >= endUtcMsExclusive - 1) { requestSeek(history.reverse ? startUtcMs : endUtcMsExclusive - 1); pause(); return; }
    requestSeek(target);
  }
  animation = requestAnimationFrame(playbackFrame);
}

const standardViews = [
  ['front', '前视图'], ['back', '后视图'], ['left', '左视图'], ['right', '右视图'],
  ['isometric', '等轴测视图'], ['top', '俯视图'], ['bottom', '仰视图']
] as const satisfies ReadonlyArray<readonly [CameraViewPreset, string]>;
ui.standardView.append(...standardViews.map(([id, name]) => new Option(name, id)));
ui.standardView.addEventListener('change', () => {
  if (!active || ui.standardView.disabled) return;
  const view = standardViews.find(([id]) => id === ui.standardView.value);
  if (!view || !active.runtime.setViewPreset(view[0])) {
    ui.standardView.value = '';
    return;
  }
  // 即使书签恰好也是这个方向，显式切换标准视角也释放书签选中。
  ui.regionSelect.value = '';
  if (statusOwner === 'camera') status('');
});
ui.regionSelect.addEventListener('change', () => {
  if (!active || ui.regionSelect.disabled) return;
  const view = active.scene.regionViews.find((item) => item.id === ui.regionSelect.value);
  if (!view) return;
  try {
    active.runtime.restoreRegionCamera(view.camera);
    ui.standardView.value = '';
    ui.regionSelect.value = view.id;
    activeRegionId = view.id;
    syncDashboardBridge();
    if (statusOwner === 'camera') status('');
  } catch (error) {
    ui.regionSelect.value = '';
    status(error instanceof Error ? error.message : '区域视角定位失败。', true, 'camera');
  }
});
ui.patrolSelect.addEventListener('change', renderPatrol);
ui.patrolToggle.addEventListener('click', () => {
  if (!active || navigating || playback) return;
  try {
    if (activePatrolId) active.runtime.stopPatrol();
    else active.runtime.startPatrol(ui.patrolSelect.value);
    status('');
  } catch (error) {
    status(error instanceof Error ? error.message : '无法开始巡检。', true);
  }
});

ui.scriptCancel.addEventListener('click', () => ui.scriptDialog.close());
ui.scriptDialog.addEventListener('close', () => { pendingScript = null; });
ui.scriptAccept.addEventListener('click', () => {
  const request = pendingScript;
  const current = liveState?.scripts.find((script) => script.entityId === request?.entityId);
  if (!request || request.live !== live || playback || navigating || !current || current.sha256 !== request.sha256) {
    ui.scriptError.textContent = '脚本或场景已变化，请重新确认授权。';
    ui.scriptError.hidden = false;
    return;
  }
  ui.scriptAccept.disabled = true;
  void request.live.enableScript(request.entityId).then(() => {
    if (pendingScript === request) ui.scriptDialog.close();
  }).catch((error: unknown) => {
    if (pendingScript !== request) return;
    ui.scriptError.textContent = error instanceof Error ? error.message : '脚本授权失败。';
    ui.scriptError.hidden = false;
    ui.scriptAccept.disabled = false;
  });
});

ui.openLive.addEventListener('click', () => {
  if (!currentScene || !active || navigating || playback) return;
  const count = currentScene.mqtt.bindings.length;
  ui.liveBindingSummary.textContent = count ? `当前场景包含 ${count} 个设备绑定。` : '当前场景没有设备映射；请在编辑器导出时明确选择包含设备绑定。';
  ui.liveConnect.disabled = count === 0;
  ui.liveDisconnect.disabled = !live || liveState?.state === 'disconnected';
  ui.liveError.hidden = true;
  ui.liveError.textContent = '';
  ui.liveDialog.showModal();
});
const clearLivePassword = (): void => {
  ui.livePassword.value = '';
};
ui.liveClose.addEventListener('click', () => {
  clearLivePassword();
  ui.liveDialog.close();
});
ui.liveDialog.addEventListener('cancel', clearLivePassword);
ui.liveDialog.addEventListener('close', clearLivePassword);
ui.liveDisconnect.addEventListener('click', () => {
  live?.disconnect();
  clearLivePassword();
  ui.liveDialog.close();
});
ui.liveConnect.addEventListener('click', () => {
  const scene = currentScene;
  const mounted = active;
  if (!scene || !mounted || navigating || playback) return;
  if (!live) {
    const sceneId = scene.sceneId;
    const runtime = mounted.runtime;
    live = new ViewerLive(scene, runtime,
      () => contextState === 'ready' && !renderFailed && !navigating && !playback && currentSceneId === sceneId && active?.runtime === runtime && active.key === `current:${sceneId}`,
      renderLive, manifest!.assets, packageResolver);
  }
  try {
    live.connect(ui.liveUrl.value.trim(), ui.liveUsername.value.trim(), ui.livePassword.value);
    clearLivePassword();
    ui.liveDialog.close();
  } catch (error) {
    ui.liveError.textContent = error instanceof Error ? error.message : '无法启动实时连接。';
    ui.liveError.hidden = false;
  }
});

ui.cancelSceneLoad.addEventListener('click', () => {
  const controller = sceneLoadController;
  if (!controller || controller.signal.aborted) return;
  ui.cancelSceneLoad.disabled = true;
  ui.loadingText.textContent = '正在取消；部分资源加载或解析需结束后才能释放。';
  controller.abort();
});
ui.select.addEventListener('change', () => {
  if (!ui.loading.hidden) { ui.select.value = currentSceneId; return; }
  void openScene(ui.select.value);
});
ui.dashboardModeSelect.addEventListener('change', () => {
  const next = ui.dashboardModeSelect.value;
  if (next === 'off' || next === 'split' || next === 'hud') {
    setDashboardMode(next);
  }
});
ui.dashboardSelect.addEventListener('change', () => {
  if (ui.dashboardSelect.value) {
    void selectViewerDashboard(ui.dashboardSelect.value);
  }
});
ui.choose.addEventListener('click', () => ui.file.click());
ui.file.addEventListener('change', () => {
  const file = ui.file.files?.[0];
  ui.file.value = '';
  if (!file || !manifest || !currentSceneId || !ui.loading.hidden) return;
  const nav = ++navigation;
  navigating = true;
  ++seekGeneration;
  pause();
  ui.select.disabled = true;
  ui.choose.disabled = true;
  loading(true, '正在检查离线历史包');
  status('');
  void (async () => {
    let imported = false;
    try {
      const archive = await readHistoryArchive(file);
      const bundle = parseHistoryBundle(archive, manifest!.projectId, currentSceneId);
      const { startUtcMs, endUtcMsExclusive } = archive.manifest;
      if (!Number.isSafeInteger(endUtcMsExclusive - startUtcMs) || !Number.isFinite(new Date(startUtcMs).getTime()) ||
          !Number.isFinite(new Date(endUtcMsExclusive).getTime())) throw new Error('历史包时间范围无法显示。');
      if (nav !== navigation) return;
      const input: HistoryReplayInput = {
        events: bundle.events, checkpoints: bundle.checkpoints, versions: bundle.versions,
        coverageStatus: archive.manifest.coverageStatus, coverage: archive.manifest.coverage,
        gaps: archive.manifest.gaps, versionAvailable: bundle.versionAvailable
      };
      playback = { id: ++historyCounter, bundle, input, time: startUtcMs, displayedTime: null, displayedBaselineWarning: null, degraded: false,
        source: 'all', sourceId: '', hasSimulation: containsSimulation(bundle), playing: false, reverse: false };
      live?.suspendScripts();
      active?.runtime.setPresentationMode('history');
      ui.sourceFilter.value = 'all';
      ui.sourceIdFilter.value = '';
      imported = true;
      navigating = false;
      eventPage = 0;
      devicePage = 0;
      updateMode();
      renderTimeline(playback);
      ui.direction.textContent = '倒放';
      ui.direction.setAttribute('aria-pressed', 'false');
      requestSeek(startUtcMs);
    } catch (error) {
      if (nav === navigation) status(`无法导入离线历史包：${error instanceof Error ? error.message : String(error)}`, true);
    } finally {
      if (nav === navigation) {
        navigating = false;
        ui.select.disabled = false;
        ui.choose.disabled = !active;
        if (!seekRunning) loading(false);
        if (!imported && playback) requestSeek(playback.time);
      }
    }
  })();
});
ui.back.addEventListener('click', () => { if (currentSceneId) void openScene(currentSceneId); });
ui.degraded.addEventListener('click', () => {
  const history = playback;
  const scene = currentScene;
  if (!history || !scene || !manifest) return;
  const nav = ++navigation;
  navigating = true;
  const generation = ++seekGeneration;
  pause();
  ui.select.disabled = true;
  ui.choose.disabled = true;
  loading(true, '正在准备当前场景');
  void (async () => {
    let switched = false;
    try {
      const loaded = await mount(scene, manifest!.assets, packageResolver, `current:${scene.sceneId}`,
        () => nav === navigation && playback === history && generation === seekGeneration);
      if (loaded && nav === navigation && playback === history && generation === seekGeneration) {
        history.degraded = true;
        switched = true;
        navigating = false;
        updateMode();
        requestSeek(history.time);
      }
    } catch (error) {
      if (nav === navigation) status(`无法加载当前场景：${error instanceof Error ? error.message : String(error)}`, true);
    } finally {
      if (nav === navigation) {
        navigating = false;
        ui.select.disabled = false;
        ui.choose.disabled = !active;
        if (!seekRunning) loading(false);
        if (!switched && playback === history) requestSeek(history.time);
      }
    }
  })();
});
ui.play.addEventListener('click', () => {
  const history = playback;
  if (!history) return;
  if (history.playing) { pause(); return; }
  if (!history.degraded && reconstruct(history.input, history.time).versionMissingReason) {
    status('此时点缺少可用历史场景；请先选择其他时点或明确启用降级模式。');
    return;
  }
  history.playing = true;
  ui.play.textContent = '暂停';
  ui.playState.textContent = history.reverse ? '倒放中' : '播放中';
  lastFrame = 0;
  animation = requestAnimationFrame(playbackFrame);
});
ui.direction.addEventListener('click', () => {
  if (!playback) return;
  playback.reverse = !playback.reverse;
  ui.direction.textContent = playback.reverse ? '正放' : '倒放';
  ui.direction.setAttribute('aria-pressed', String(playback.reverse));
  ui.playState.textContent = playback.playing ? (playback.reverse ? '倒放中' : '播放中') : '已暂停';
});
ui.slider.addEventListener('input', () => {
  if (!ui.loading.hidden) return;
  const history = playback;
  if (!history) return;
  pause();
  const { startUtcMs, endUtcMsExclusive } = history.bundle.archive.manifest;
  requestSeek(startUtcMs + Number(ui.slider.value) / 100000 * (endUtcMsExclusive - startUtcMs - 1));
});
ui.timeGo.addEventListener('click', () => {
  if (!playback || !ui.loading.hidden) return;
  const text = ui.timeInput.value.trim();
  const time = /Z$/i.test(text) ? Date.parse(text) : NaN;
  const { startUtcMs, endUtcMsExclusive } = playback.bundle.archive.manifest;
  if (!Number.isFinite(time) || time < startUtcMs || time >= endUtcMsExclusive) { status('请输入范围内以 Z 结尾的 UTC 时间，结束时间不包含在范围内。', true); return; }
  status(''); pause(); requestSeek(time);
});
ui.timeInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') ui.timeGo.click(); });
function jumpEvent(direction: -1 | 1): void {
  const history = playback;
  if (!history || !ui.loading.hidden) return;
  const events = visibleEvents(history);
  const target = direction < 0 ? [...events].reverse().find((event) => event.eventTimeUtcMs < history.time) :
    events.find((event) => event.eventTimeUtcMs > history.time);
  if (target) { pause(); requestSeek(target.eventTimeUtcMs); }
}
ui.previous.addEventListener('click', () => jumpEvent(-1));
ui.next.addEventListener('click', () => jumpEvent(1));
ui.sourceFilter.addEventListener('change', () => {
  const history = playback;
  if (!history || !ui.loading.hidden) return;
  const source = ui.sourceFilter.value;
  if (source !== 'all' && source !== 'device' && source !== 'simulation' && source !== 'unverified') return;
  history.source = source;
  eventPage = 0;
  devicePage = 0;
  pause();
  renderTimeline(history);
  requestSeek(history.time);
});
function applySourceId(): void {
  const history = playback;
  if (!history || !ui.loading.hidden || history.sourceId === ui.sourceIdFilter.value) return;
  history.sourceId = ui.sourceIdFilter.value;
  eventPage = 0;
  devicePage = 0;
  pause();
  renderTimeline(history);
  requestSeek(history.time);
}
ui.sourceIdFilter.addEventListener('change', applySourceId);
ui.sourceIdFilter.addEventListener('keydown', (event) => { if (event.key === 'Enter') applySourceId(); });
ui.devicePrevPage.addEventListener('click', () => {
  if (playback && ui.loading.hidden) { devicePage -= 1; renderDevices(playback, reconstruct(playback.input, playback.time, { interpolate: true })); }
});
ui.deviceNextPage.addEventListener('click', () => {
  if (playback && ui.loading.hidden) { devicePage += 1; renderDevices(playback, reconstruct(playback.input, playback.time, { interpolate: true })); }
});
ui.eventPrevPage.addEventListener('click', () => { if (playback) { eventPage -= 1; renderEvents(playback); } });
ui.eventNextPage.addEventListener('click', () => { if (playback) { eventPage += 1; renderEvents(playback); } });
ui.theme.addEventListener('click', () => {
  const dark = document.documentElement.dataset.theme !== 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  ui.theme.textContent = dark ? '明亮' : '深色';
});
const disposeFullscreen = bindViewerFullscreen(status);
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });
window.addEventListener('pagehide', () => {
  disposeFullscreen();
  dashboardLoadController?.abort();
  dashboardLoadController = null;
  dashboardBridge?.dispose();
  dashboardBridge = null;
  ++navigation;
  sceneLoadController?.abort();
  sceneLoadController = null;
  ++seekGeneration;
  navigating = true;
  pause();
  playback = null;
  live?.dispose(false);
  live = null;
  ui.liveUrl.value = '';
  ui.liveUsername.value = '';
  ui.livePassword.value = '';
  active?.runtime.dispose();
  active?.release();
  active = null;
});

void (async () => {
  try {
    if (!['http:', 'https:'].includes(location.protocol)) throw new Error('请通过 HTTP 或 HTTPS 部署并打开 Viewer，不能直接双击 HTML 文件。');
    const result = ViewerManifestSchema.safeParse(await fetchJson('viewer-manifest.json'));
    if (!result.success) throw new Error(`Viewer 清单无效：${result.error.issues.slice(0, 3).map((item) => item.message).join('；')}`);
    manifest = result.data;
    document.title = `${manifest.projectName} - Twin Studio Viewer`;
    ui.project.textContent = manifest.projectName;
    ui.detailProject.textContent = manifest.projectName;
    ui.select.replaceChildren();
    for (const scene of manifest.scenes) {
      const option = document.createElement('option');
      option.value = scene.sceneId;
      option.textContent = scene.name;
      ui.select.append(option);
    }
    const urlParams = parseViewerUrlParams();
    urlSyncEnabled = Boolean(
      manifest.dashboards?.length || urlParams.scene || urlParams.dashboard || urlParams.page || urlParams.mode
    );
    const initialSceneId =
      (urlParams.scene && manifest.scenes.find((scene) => scene.sceneId.toLowerCase() === urlParams.scene!.toLowerCase())?.sceneId) ??
      manifest.entrySceneId;

    if (manifest.dashboards && manifest.dashboards.length > 0) {
      ui.dashboardControls.hidden = false;
      ui.dashboardSelect.replaceChildren();
      for (const dash of manifest.dashboards) {
        const option = document.createElement('option');
        option.value = dash.dashboardId;
        option.textContent = dash.groupName ? `[${dash.groupName}] ${dash.name}` : dash.name;
        ui.dashboardSelect.append(option);
      }
      const initialDash = pickInitialDashboard(manifest.dashboards, initialSceneId, urlParams.dashboard);
      activeDashboardId = initialDash.dashboardId;
      activePageId = urlParams.page;
      dashboardMode = urlParams.mode ?? (initialDash.compatibilityMode === 'scene-linked' ? 'hud' : 'off');
      applyDashboardLayoutClasses();
    } else {
      ui.dashboardControls.hidden = true;
      dashboardMode = 'off';
    }

    await openScene(initialSceneId);

    if (manifest.dashboards && manifest.dashboards.length > 0 && dashboardMode !== 'off' && activeDashboardId) {
      await ensureDashboardBridgeMounted();
      await loadActiveDashboardDocument(activeDashboardId);
    }
  } catch (error) {
    ui.empty.textContent = '无法启动 Viewer。';
    status(error instanceof Error ? error.message : String(error), true);
    ui.footer.textContent = 'Viewer 启动失败';
  }
})();
