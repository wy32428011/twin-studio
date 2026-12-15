import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import type { SceneRuntime } from '../engine/SceneRuntime';
import {
  DashboardDocumentSchema,
  type DashboardDocument,
  type DashboardNavItem,
  type DashboardSwitchTarget,
} from '../shared/dashboard';
import type { ReplayFrame } from '../shared/replay';
import type {
  HistoryEvent,
  Id,
  JsonValue,
  SceneDocument,
  TwinHighlightLevel,
  TwinPatrolCommand,
  TwinProjectedMarker,
  TwinSimulationControlCommand,
} from '../shared/types';
import { DashboardHudOverlay } from '../ui/dashboard/DashboardHudOverlay';
import { copyJson, readJsonPath } from '../ui/dashboard/data/mapping';
import type {
  AdapterContext,
  AdapterResult,
  ConnectionStatus,
  DataAdapter,
  QueryDefinition,
} from '../ui/dashboard/data/runtime';
import type { DashboardTwinSceneHostAdapter } from '../ui/dashboard/linkage';
import type { ViewerLiveState } from './live';
import type { ViewerDashboardItem } from './manifest';

export type ViewerDashboardMode = 'off' | 'split' | 'hud';

export interface ViewerHistoryDashboardState {
  sceneId: string;
  timeUtcMs: number;
  timeRange: { startUtcMs: number; endUtcMsExclusive: number };
  events: readonly HistoryEvent[];
  coverageStatus: 'verified' | 'partial' | 'unknown';
  coverage: readonly { startUtcMs: number; endUtcMsExclusive: number }[];
  gaps: readonly { startUtcMs: number; endUtcMsExclusive: number }[];
  replayFrame: ReplayFrame | null;
}

export interface ViewerDashboardSnapshot {
  projectId: string;
  mode: ViewerDashboardMode;
  dashboards: readonly ViewerDashboardItem[];
  activeDashboardId: string | null;
  activeDocument: DashboardDocument | null;
  loading: boolean;
  error: string | null;
  initialPageId: string | null;
  initialRegionId: string | null;
  sceneDocument: SceneDocument | null;
  runtime: SceneRuntime | null;
  viewportElement: HTMLElement | null;
  selectedEntityId: string | null;
  activeRegionId: string | null;
  layerOverrides: Readonly<Record<string, boolean>>;
  liveState: ViewerLiveState | null;
  liveSessionId: string;
  historyState: ViewerHistoryDashboardState | null;
}

export interface ViewerDashboardCallbacks {
  onSelectEntity(entityId: string | null): void;
  onActiveRegionChange(regionId: string | null): void;
  onLayerOverride(folderId: string, visible: boolean): void;
  onPatrolRouteHint(routeId: string): void;
  onSeekTime(utcMs: number, play?: boolean): void;
  onActivePageChange(pageId: string | null): void;
  onSwitchDashboard(target: DashboardSwitchTarget): void;
  onCloseMode(): void;
  onNotice(message: string): void;
}

export interface ViewerDashboardBridgeHandle {
  update(snapshot: ViewerDashboardSnapshot): void;
  dispose(): void;
}

class SnapshotChannel {
  private current: ViewerDashboardSnapshot;
  private listeners = new Set<() => void>();
  private liveListeners = new Set<() => void>();

  constructor(initial: ViewerDashboardSnapshot) {
    this.current = initial;
  }

  getSnapshot = (): ViewerDashboardSnapshot => this.current;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  subscribeLive = (listener: () => void): (() => void) => {
    this.liveListeners.add(listener);
    return () => {
      this.liveListeners.delete(listener);
    };
  };

  publish(next: ViewerDashboardSnapshot): void {
    const prev = this.current;
    this.current = next;
    for (const listener of [...this.listeners]) {
      if (this.listeners.has(listener)) listener();
    }
    if (
      prev.liveState !== next.liveState ||
      prev.sceneDocument?.sceneId !== next.sceneDocument?.sceneId ||
      prev.liveSessionId !== next.liveSessionId
    ) {
      for (const listener of [...this.liveListeners]) {
        if (this.liveListeners.has(listener)) listener();
      }
    }
  }
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 1024) {
    throw new Error(`${label} 必须是非空字符串。`);
  }
  return value;
}

function validUtcInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || Math.abs(value) > 8_640_000_000_000_000) {
    throw new Error(`${label} 必须是有效 UTC 毫秒整数。`);
  }
  return value;
}

function validateQueryParams(
  query: QueryDefinition,
  expectedMode: 'realtime' | 'history',
  allowedKeys: readonly string[],
): Record<string, JsonValue> {
  if (query.mode !== undefined && query.mode !== expectedMode) {
    throw new Error(`查询模式必须为 ${expectedMode}。`);
  }
  const params = query.params;
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('query.params 必须是对象。');
  }
  if (Object.keys(params).some(key => !allowedKeys.includes(key))) {
    throw new Error('query.params 包含不支持的参数。');
  }
  return params;
}

function viewerLiveConnection(state: ViewerLiveState | null): ConnectionStatus {
  if (!state) return 'disconnected';
  return state.state === 'reconnecting' ? 'connecting' : state.state;
}

function readViewerLiveResult(
  channel: SnapshotChannel,
  query: QueryDefinition,
  context: AdapterContext,
): AdapterResult {
  if (context.signal.aborted) throw new Error('请求已取消。');
  const params = validateQueryParams(query, 'realtime', ['sceneId', 'bindingId', 'deviceId', 'fieldPath']);
  const sceneId = requiredString(params.sceneId, 'sceneId');
  const bindingId = requiredString(params.bindingId, 'bindingId');
  const deviceId = requiredString(params.deviceId, 'deviceId');
  const fieldPath = requiredString(params.fieldPath, 'fieldPath');

  const snap = channel.getSnapshot();
  if (snap.projectId.toLowerCase() !== context.scope.project.toLowerCase()) {
    throw new Error('实时查询项目范围不匹配。');
  }
  if (!snap.sceneDocument || snap.sceneDocument.sceneId.toLowerCase() !== sceneId.toLowerCase()) {
    return {
      data: null,
      origin: 'unverified',
      validity: 'unknown',
      connection: 'disconnected',
      timeBasis: 'unknown',
    };
  }
  const live = snap.liveState;
  const connection = viewerLiveConnection(live);
  if (!live || live.state === 'disconnected') {
    return {
      data: null,
      origin: 'unverified',
      validity: 'unknown',
      connection,
      timeBasis: 'unknown',
    };
  }
  const candidates = live.devices.filter(
    item => item.observation.bindingId === bindingId && item.observation.deviceId === deviceId,
  );
  if (candidates.length > 1) {
    throw new Error('实时设备存在多个候选，无法确定数据来源。');
  }
  if (candidates.length === 0) {
    return {
      data: null,
      origin: 'unverified',
      validity: 'unknown',
      connection,
      timeBasis: 'unknown',
    };
  }
  const matched = candidates[0];
  if (matched.conflicting) {
    throw new Error('实时设备来源冲突，不能选择可信数据。');
  }
  const obs = matched.observation;
  const value = obs.state === undefined || obs.state === null ? null : readJsonPath(obs.state, fieldPath);
  const eventTimeUtcMs = obs.eventTimeUtcMs;
  const receivedTimeUtcMs = obs.receivedTimeUtcMs;
  return {
    data: {
      value,
      sourceKind: 'unverified',
      eventTimeUtcMs,
      receivedTimeUtcMs,
      expired: !matched.current,
      conflicting: matched.conflicting,
      status: { state: live.state, message: live.message },
    },
    origin: 'unverified',
    eventTimeUtcMs,
    receivedTimeUtcMs,
    timeBasis: eventTimeUtcMs !== null && eventTimeUtcMs <= receivedTimeUtcMs ? 'event' : 'received',
    validity: 'unknown',
    connection,
  };
}

function createViewerAdapters(channel: SnapshotChannel): Readonly<Record<string, DataAdapter>> {
  const mqttAdapter: DataAdapter = {
    snapshot: (query, context) => readViewerLiveResult(channel, query, context),
    subscribe(query, context, observer) {
      validateQueryParams(query, 'realtime', ['sceneId', 'bindingId', 'deviceId', 'fieldPath']);
      requiredString((query.params as Record<string, JsonValue>).sceneId, 'sceneId');
      requiredString((query.params as Record<string, JsonValue>).bindingId, 'bindingId');
      requiredString((query.params as Record<string, JsonValue>).deviceId, 'deviceId');
      requiredString((query.params as Record<string, JsonValue>).fieldPath, 'fieldPath');
      let alive = true;
      const push = () => {
        if (!alive || context.signal.aborted) return;
        try {
          observer.next(readViewerLiveResult(channel, query, context));
        } catch (error) {
          observer.next({
            data: null,
            origin: 'unverified',
            validity: 'unknown',
            connection: 'unknown',
            timeBasis: 'unknown',
          });
          observer.error(error);
        }
      };
      const unsubscribe = channel.subscribeLive(push);
      const cleanup = () => {
        if (!alive) return;
        alive = false;
        unsubscribe();
        context.signal.removeEventListener('abort', cleanup);
      };
      context.signal.addEventListener('abort', cleanup, { once: true });
      if (context.signal.aborted) cleanup();
      return cleanup;
    },
  };

  const historyAdapter: DataAdapter = {
    snapshot(query, context) {
      if (context.signal.aborted) throw new Error('请求已取消。');
      const params = validateQueryParams(query, 'history', ['sceneId', 'deviceId', 'startUtcMs', 'endUtcMsExclusive']);
      const sceneId = requiredString(params.sceneId, 'sceneId');
      const deviceId = requiredString(params.deviceId, 'deviceId');
      const startUtcMs = validUtcInt(params.startUtcMs, 'startUtcMs');
      const endUtcMsExclusive = validUtcInt(params.endUtcMsExclusive, 'endUtcMsExclusive');
      if (startUtcMs >= endUtcMsExclusive) {
        throw new Error('历史范围必须为非空半开区间。');
      }
      const snap = channel.getSnapshot();
      const history = snap.historyState;
      if (!history) {
        // 离线 Viewer 尚未加载历史包时诚实返回空数据，严禁伪造 0 或虚构曲线。
        return {
          data: null,
          origin: 'unverified',
          validity: 'unknown',
          connection: 'disconnected',
          timeBasis: 'unknown',
        };
      }
      if (history.sceneId.toLowerCase() !== sceneId.toLowerCase()) {
        return {
          data: null,
          origin: 'unverified',
          validity: 'unknown',
          connection: 'unknown',
          timeBasis: 'unknown',
        };
      }
      const matched: JsonValue[] = [];
      let truncated = false;
      for (const event of history.events) {
        if (
          event.deviceId !== deviceId ||
          event.eventTimeUtcMs < startUtcMs ||
          event.eventTimeUtcMs >= endUtcMsExclusive
        ) {
          continue;
        }
        if (matched.length >= 1000) {
          truncated = true;
          break;
        }
        matched.push(copyJson(event));
      }
      return {
        data: copyJson({
          events: matched,
          metadata: {
            query: {
              projectId: snap.projectId,
              sceneId,
              deviceIds: [deviceId],
              startUtcMs,
              endUtcMsExclusive,
            },
            page: {
              coverageStatus: history.coverageStatus,
              coverage: history.coverage,
              gaps: history.gaps,
            },
            pagesRead: 1,
            truncated,
            truncationReason: truncated ? '达到事件数量上限，返回的事件不完整。' : null,
          },
        }),
        origin: 'unverified',
        validity: 'unknown',
        connection: 'connected',
        timeBasis: 'unknown',
      };
    },
  };

  return {
    'desktop-mqtt': mqttAdapter,
    'desktop-history': historyAdapter,
  };
}

function markerSignature(markers: readonly TwinProjectedMarker[]): string {
  return markers
    .map(marker =>
      [
        marker.entityId,
        marker.deviceId ?? '',
        marker.label,
        marker.visible ? '1' : '0',
        Math.round(marker.screenX * 10),
        Math.round(marker.screenY * 10),
        marker.status ?? '',
        marker.alarmLevel ?? '',
      ].join('\0'),
    )
    .join('\n');
}

function resolveViewerEntityTarget(scene: SceneDocument | null, targetId: Id | null): Id | null {
  if (!targetId || !scene) return null;
  if (scene.entities.some(entity => entity.entityId === targetId)) return targetId;
  return scene.mqtt.bindings.find(binding => binding.deviceId === targetId)?.entityId ?? null;
}

function ViewerDashboardHost({
  channel,
  callbacks,
  hudContainer,
  splitContainer,
}: {
  channel: SnapshotChannel;
  callbacks: ViewerDashboardCallbacks;
  hudContainer: HTMLElement;
  splitContainer: HTMLElement;
}) {
  const snapshot = useSyncExternalStore(channel.subscribe, channel.getSnapshot, channel.getSnapshot);
  const [projectedMarkers, setProjectedMarkers] = useState<TwinProjectedMarker[]>([]);
  const prevMarkerSigRef = useRef('');
  const focusTimerRef = useRef<number | null>(null);
  const lastSelectedHighlightRef = useRef<Id | null>(null);

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const adapters = useMemo(() => createViewerAdapters(channel), [channel]);

  const refreshMarkersNow = useCallback(() => {
    const snap = snapshotRef.current;
    if (snap.mode === 'off' || !snap.runtime || !snap.sceneDocument) {
      if (prevMarkerSigRef.current !== '') {
        prevMarkerSigRef.current = '';
        setProjectedMarkers([]);
      }
      return;
    }
    try {
      const next = snap.runtime.projectEntitiesToViewport();
      const sig = markerSignature(next);
      if (sig !== prevMarkerSigRef.current) {
        prevMarkerSigRef.current = sig;
        setProjectedMarkers(next);
      }
    } catch {
      // 渲染器销毁或场景切换间隙跳过本帧投影。
    }
  }, []);

  useEffect(() => {
    if (snapshot.mode === 'off' || !snapshot.runtime || !snapshot.sceneDocument) {
      if (prevMarkerSigRef.current !== '') {
        prevMarkerSigRef.current = '';
        setProjectedMarkers([]);
      }
      return undefined;
    }
    refreshMarkersNow();
    const timer = window.setInterval(refreshMarkersNow, 120);
    return () => {
      window.clearInterval(timer);
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
    };
  }, [snapshot.mode, snapshot.runtime, snapshot.sceneDocument, refreshMarkersNow]);

  useEffect(() => {
    lastSelectedHighlightRef.current = null;
  }, [snapshot.sceneDocument?.sceneId]);

  const layers = useMemo(
    () =>
      (snapshot.sceneDocument?.folders ?? []).map(folder => ({
        id: folder.folderId,
        label: folder.name,
        visible: snapshot.layerOverrides[folder.folderId] ?? folder.visible,
      })),
    [snapshot.sceneDocument?.folders, snapshot.layerOverrides],
  );

  const hostAdapter = useMemo<DashboardTwinSceneHostAdapter>(() => {
    const scheduleFocusRefresh = (delayMs: number) => {
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
      focusTimerRef.current = window.setTimeout(() => {
        focusTimerRef.current = null;
        refreshMarkersNow();
      }, delayMs);
    };
    return {
      selectedEntityId: snapshot.selectedEntityId,
      activeRegionId: snapshot.activeRegionId,
      currentTimeUtcMs: snapshot.historyState?.timeUtcMs ?? null,
      projectedMarkers,
      layers,
      getViewportRect: () => {
        const snap = snapshotRef.current;
        if (snap.mode !== 'hud' || !snap.viewportElement) return null;
        const rect = snap.viewportElement.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 ? rect : null;
      },
      getEntitySeries: () => null,
      selectEntity: entityId => {
        const snap = snapshotRef.current;
        if (entityId === null) {
          callbacksRef.current.onSelectEntity(null);
          snap.runtime?.setSelection([]);
          refreshMarkersNow();
          return;
        }
        const resolved = resolveViewerEntityTarget(snap.sceneDocument, entityId);
        callbacksRef.current.onSelectEntity(resolved);
        snap.runtime?.setSelection(resolved ? [resolved] : []);
        refreshMarkersNow();
      },
      focusEntity: (entityId, durationMs = 500) => {
        const snap = snapshotRef.current;
        if (!snap.runtime) return;
        const resolved = resolveViewerEntityTarget(snap.sceneDocument, entityId) ?? entityId;
        snap.runtime.focusEntity(resolved, durationMs);
        if (durationMs <= 0) refreshMarkersNow();
        else scheduleFocusRefresh(durationMs + 50);
      },
      highlightEntity: (entityId, level: TwinHighlightLevel = 'selected') => {
        const snap = snapshotRef.current;
        if (!snap.runtime) return;
        if (entityId === null) {
          lastSelectedHighlightRef.current = null;
          snap.runtime.setEntityHighlight(null);
          refreshMarkersNow();
          return;
        }
        const resolved = resolveViewerEntityTarget(snap.sceneDocument, entityId) ?? entityId;
        if (level === 'selected' && lastSelectedHighlightRef.current && lastSelectedHighlightRef.current !== resolved) {
          snap.runtime.setEntityHighlight(lastSelectedHighlightRef.current, 'none');
        }
        snap.runtime.setEntityHighlight(resolved, level);
        if (level === 'selected') lastSelectedHighlightRef.current = resolved;
        else if (lastSelectedHighlightRef.current === resolved) lastSelectedHighlightRef.current = null;
        refreshMarkersNow();
      },
      switchRegionView: regionId => {
        const snap = snapshotRef.current;
        const region = snap.sceneDocument?.regionViews.find(view => view.id === regionId);
        if (!snap.runtime || !region) return;
        try {
          snap.runtime.restoreRegionCamera(region.camera);
          callbacksRef.current.onActiveRegionChange(regionId);
          refreshMarkersNow();
        } catch (error) {
          callbacksRef.current.onNotice(error instanceof Error ? error.message : '区域视角切换失败');
        }
      },
      setLayerVisibility: (folderId, visible) => {
        const snap = snapshotRef.current;
        if (!snap.runtime) return;
        if (snap.runtime.setFolderVisibility(folderId, visible)) {
          callbacksRef.current.onLayerOverride(folderId, visible);
          refreshMarkersNow();
        }
      },
      controlPatrol: (command: TwinPatrolCommand, options?: { routeId?: Id; progress?: number }) => {
        const snap = snapshotRef.current;
        if (!snap.runtime) return;
        if (options?.routeId) callbacksRef.current.onPatrolRouteHint(options.routeId);
        snap.runtime.controlPatrol(command, options);
        refreshMarkersNow();
      },
      seekTime: (utcMs, play) => {
        if (!snapshotRef.current.historyState) {
          callbacksRef.current.onNotice('尚未加载离线历史包，无法定位历史时间点。');
          return;
        }
        callbacksRef.current.onSeekTime(utcMs, play);
      },
      controlSimulation: (_command: TwinSimulationControlCommand) => {
        callbacksRef.current.onNotice('离线只读 Viewer 不支持仿真控制写入。');
      },
    };
  }, [
    snapshot.selectedEntityId,
    snapshot.activeRegionId,
    snapshot.historyState?.timeUtcMs,
    projectedMarkers,
    layers,
    refreshMarkersNow,
  ]);

  const navItems = useMemo<DashboardNavItem[]>(
    () =>
      snapshot.dashboards.map(item => ({
        dashboardId: item.dashboardId,
        name: item.name,
        revision: item.revision,
        themeId: item.themeId,
        compatibilityMode: item.compatibilityMode,
        ...(item.role ? { role: item.role } : {}),
        ...(item.sceneId ? { sceneId: item.sceneId } : {}),
        ...(item.groupName ? { groupName: item.groupName } : {}),
        ...(item.displayOrder !== undefined ? { displayOrder: item.displayOrder } : {}),
      })),
    [snapshot.dashboards],
  );

  if (snapshot.mode === 'off') return null;

  const activeSummary = snapshot.dashboards.find(item => item.dashboardId === snapshot.activeDashboardId) ?? null;

  const overlayContent = snapshot.loading ? (
    <div className="viewer-dash-status" role="status">
      <span className="spinner" aria-hidden="true" />
      <span>正在加载大屏配置…</span>
    </div>
  ) : snapshot.error ? (
    <div className="viewer-dash-status is-error" role="alert">
      <span>{snapshot.error}</span>
    </div>
  ) : snapshot.activeDocument ? (
    <DashboardHudOverlay
      document={snapshot.activeDocument}
      projectId={snapshot.projectId}
      sessionId={snapshot.liveSessionId}
      adapters={adapters}
      sceneDocument={snapshot.sceneDocument}
      hostAdapter={hostAdapter}
      timeCursorUtcMs={snapshot.historyState?.timeUtcMs ?? null}
      timeRange={snapshot.historyState?.timeRange ?? null}
      replayFrame={snapshot.historyState?.replayFrame ?? null}
      dashboards={navItems}
      initialPageId={snapshot.initialPageId}
      initialRegionId={snapshot.initialRegionId}
      onActivePageChange={callbacks.onActivePageChange}
      onSwitchDashboard={callbacks.onSwitchDashboard}
      showNavigationDock={snapshot.mode === 'hud'}
      onTimeCursorChange={utcMs => {
        if (utcMs !== null) callbacks.onSeekTime(utcMs);
      }}
      onNotice={callbacks.onNotice}
      className={snapshot.mode === 'hud' ? 'viewer-hud-overlay' : 'viewer-split-overlay'}
    />
  ) : null;

  if (snapshot.mode === 'hud') {
    return createPortal(overlayContent, hudContainer);
  }

  return createPortal(
    <div
      className="viewer-split-shell"
      data-dashboard-theme={snapshot.activeDocument?.appearance.themeId ?? activeSummary?.themeId ?? 'azure'}
    >
      <div className="viewer-split-head">
        <div className="viewer-split-title">
          <strong>{snapshot.activeDocument?.name ?? activeSummary?.name ?? '只读大屏'}</strong>
          <span className="small-badge">
            {activeSummary?.compatibilityMode === 'scene-linked' ? '三维联动 · 只读' : '静态快照 · 只读'}
          </span>
        </div>
        <button type="button" className="viewer-split-close" onClick={callbacks.onCloseMode}>
          关闭分屏
        </button>
      </div>
      <div className="viewer-split-body">{overlayContent}</div>
    </div>,
    splitContainer,
  );
}

export function parseViewerDashboardDocument(
  raw: unknown,
  expectedProjectId: string,
  expectedDashboardId: string,
  expectedRevision: number,
): DashboardDocument {
  const result = DashboardDocumentSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(`大屏文件校验失败：${result.error.issues.slice(0, 3).map(item => item.message).join('；')}`);
  }
  if (
    result.data.projectId.toLowerCase() !== expectedProjectId.toLowerCase() ||
    result.data.dashboardId.toLowerCase() !== expectedDashboardId.toLowerCase() ||
    result.data.revision !== expectedRevision
  ) {
    throw new Error('大屏文件与 Viewer 清单的项目、大屏或版本不一致');
  }
  return result.data;
}

/**
 * 仅在导出包包含 `manifest.dashboards` 时按需动态挂载，纯 3D / v10 导出包零 React 开销。
 */
export function mountViewerDashboardBridge(options: {
  hudContainer: HTMLElement;
  splitContainer: HTMLElement;
  initial: ViewerDashboardSnapshot;
  callbacks: ViewerDashboardCallbacks;
}): ViewerDashboardBridgeHandle {
  const channel = new SnapshotChannel(options.initial);
  const anchor = document.createElement('div');
  anchor.hidden = true;
  anchor.setAttribute('data-viewer-dashboard-anchor', 'true');
  document.body.append(anchor);
  const root: Root = createRoot(anchor);
  root.render(
    <ViewerDashboardHost
      channel={channel}
      callbacks={options.callbacks}
      hudContainer={options.hudContainer}
      splitContainer={options.splitContainer}
    />,
  );
  return {
    update(snapshot: ViewerDashboardSnapshot) {
      channel.publish(snapshot);
    },
    dispose() {
      root.unmount();
      anchor.remove();
    },
  };
}
