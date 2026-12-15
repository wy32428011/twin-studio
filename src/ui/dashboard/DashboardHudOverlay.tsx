import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getOrderedDashboardPages,
  resolveInitialDashboardPageId,
  type DashboardDocument,
  type DashboardNavItem,
  type DashboardOverlayNavigationProps,
  type DashboardSwitchTarget,
  type DashboardWidget,
} from '../../shared/dashboard';
import type { ReplayFrame } from '../../shared/replay';
import type { SimulationRuntimeStatus } from '../../shared/simulation';
import type { SceneDocument } from '../../shared/types';
import { DashboardCanvasViewport } from './DashboardCanvasViewport';
import { DashboardNavigationDock } from './DashboardNavigationDock';
import { DashboardWidgetFrame } from './DashboardWidgetFrame';
import { DashboardSurface } from './components';
import { copyJson, readJsonPath } from './data/mapping';
import { DashboardDataRuntime, type DataAdapter, type DataState, type QueryHandle } from './data/runtime';
import type { CommandResult } from './extended-widgets';
import {
  MAX_INTERACTION_BUDGET,
  createInteractionState,
  dispatchInteraction,
  isWidgetVisible,
  switchInteractionPage,
  type Action,
  type InteractionState,
  type InteractionTransaction,
  type InteractionValue,
} from './interaction-runtime';
import { DashboardLinkProvider, TwinSceneHostProvider, type DashboardTwinSceneHostAdapter } from './linkage';
import { TwinSceneCanvas, type TwinChartSeriesPoint, type TwinSceneLinkState } from './TwinSceneCanvas';
import {
  appendHonestSeriesSample,
  applyDashboardEventToTwinState,
  applyDashboardScenePreset,
  buildHostSelectDevicePayload,
  createTwinSceneLinkState,
  executeTwinHostEffects,
  extractLiveNumericSample,
  findHostSelectDeviceRuleSources,
  inferPrimaryTelemetryFieldPath,
  isSelectedDeviceQuery,
  mergeHostAdapterIntoTwinState,
  resolveDynamicQueryParams,
  resolveHistoryBoundWidgetData,
  resolveTwinLinkedWidgetData,
  syncTwinStateFromVariables,
} from './twinSceneBridge';
import { DashboardWidgetRenderer } from './widget-renderer';
import './dashboard-workspace.css';

export type {
  DashboardNavItem,
  DashboardOverlayNavigationProps,
  DashboardSwitchTarget,
  DashboardTwinSceneHostAdapter,
};

export interface DashboardHudOverlayProps extends DashboardOverlayNavigationProps {
  document: DashboardDocument;
  projectId: string;
  sessionId: string;
  adapters?: Readonly<Record<string, DataAdapter>>;
  sceneDocument?: SceneDocument | null;
  hostAdapter?: DashboardTwinSceneHostAdapter | null;
  /** 可选：显式指定入场区域视角（例如 switchDashboard 携带 regionId 时单次原子飞镜）。 */
  initialRegionId?: string | null;
  timeCursorUtcMs?: number | null;
  timeRange?: { startUtcMs: number; endUtcMsExclusive: number } | null;
  simulationStatus?: SimulationRuntimeStatus | null;
  replayFrame?: ReplayFrame | null;
  onCommand?: (payload: { widget: DashboardWidget; value: boolean | number }) => Promise<CommandResult>;
  onTimeCursorChange?: (utcMs: number | null) => void;
  onNotice?: (message: string) => void;
  className?: string;
}

type QueryDisplayState = DataState | { status: 'error'; error: string } | { status: 'empty'; data: null; error: string | null };

function buildInteraction(doc: DashboardDocument, initialPageId?: string | null): InteractionState | null {
  const result = createInteractionState({
    widgets: doc.widgets.map(widget => ({
      id: widget.id,
      initialVisible: widget.visibility.initialVisible,
      ...(widget.groupId ? { groupId: widget.groupId } : {}),
      ...(widget.pageId !== undefined ? { pageId: widget.pageId } : {}),
      ...(widget.visibility.visibleWhen ? { visibleWhen: widget.visibility.visibleWhen } : {}),
    })),
    groups: doc.groups,
    rules: doc.rules,
    ...(doc.pages
      ? {
          pages: doc.pages.map(page => ({
            id: page.id,
            order: page.order,
            ...(page.entryRegionViewId !== undefined ? { entryRegionViewId: page.entryRegionViewId } : {}),
            ...(page.layerVisibility !== undefined ? { layerVisibility: page.layerVisibility } : {}),
          })),
        }
      : {}),
    ...(doc.defaultPageId !== undefined ? { defaultPageId: doc.defaultPageId } : {}),
    ...(initialPageId !== undefined ? { initialPageId } : {}),
    initialVariables: Object.fromEntries(doc.variables.map(variable => [variable.name, variable.defaultValue])),
  });
  return result.state;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const normalizeTimeCursor = (value: number | null | undefined): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return Number.isSafeInteger(rounded) && Math.abs(rounded) <= 8_640_000_000_000_000 ? rounded : null;
};

function matchesSelectionId(
  twin: TwinSceneLinkState,
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return twin.nodes.some(n => (n.id === a || n.entityId === a) && (n.id === b || n.entityId === b));
}

/**
 * 轻量化大屏 HUD 透明叠加层：
 * 直接挂载单个 `DashboardDocument` 到真实三维视口之上（`background="transparent"` + 指针穿透），
 * 自动接入 `DashboardTwinSceneHostAdapter`、`DashboardDataRuntime` 与 `interaction-runtime`。
 */
export function DashboardHudOverlay({
  document: doc,
  projectId,
  sessionId,
  adapters: externalAdapters,
  sceneDocument,
  hostAdapter,
  dashboards,
  initialPageId,
  initialRegionId,
  onActivePageChange,
  onSwitchDashboard,
  showNavigationDock = false,
  timeCursorUtcMs,
  timeRange,
  simulationStatus,
  replayFrame,
  onCommand,
  onTimeCursorChange,
  onNotice,
  className = '',
}: DashboardHudOverlayProps) {
  const [interaction, setInteraction] = useState<InteractionState | null>(() => buildInteraction(doc, initialPageId));
  const [localTwinState, setLocalTwinState] = useState<TwinSceneLinkState>(() =>
    createTwinSceneLinkState(sceneDocument),
  );
  const [localTimeCursor, setLocalTimeCursor] = useState<number | null>(null);
  const [states, setStates] = useState<Record<string, QueryDisplayState>>({});
  const [querySeriesByKey, setQuerySeriesByKey] = useState<Record<string, readonly TwinChartSeriesPoint[]>>({});
  const [autoSeriesByDevice, setAutoSeriesByDevice] = useState<Record<string, readonly TwinChartSeriesPoint[]>>({});
  const [autoTelemetryNotices, setAutoTelemetryNotices] = useState<Record<string, string>>({});
  const [autoHistoryRaw, setAutoHistoryRaw] = useState<{
    deviceKey: string;
    entityId: string | null;
    rawData: unknown;
  } | null>(null);

  const runtimeRef = useRef<DashboardDataRuntime | null>(null);
  const dynamicHandlesRef = useRef<Map<string, { handle: QueryHandle; resolvedKey: string }>>(new Map());
  const autoSeriesHandleRef = useRef<QueryHandle | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const sceneDocRef = useRef(sceneDocument);
  sceneDocRef.current = sceneDocument;
  const hostAdapterRef = useRef(hostAdapter);
  hostAdapterRef.current = hostAdapter;
  const interactionRef = useRef(interaction);
  interactionRef.current = interaction;
  const initialPageIdRef = useRef(initialPageId);
  initialPageIdRef.current = initialPageId;
  const initialRegionIdRef = useRef(initialRegionId);
  initialRegionIdRef.current = initialRegionId;
  const onActivePageChangeRef = useRef(onActivePageChange);
  onActivePageChangeRef.current = onActivePageChange;
  const onSwitchDashboardRef = useRef(onSwitchDashboard);
  onSwitchDashboardRef.current = onSwitchDashboard;
  const prevHostSelectedRef = useRef<string | null>(hostAdapter?.selectedEntityId ?? null);
  const dashboardInitiatedSelectionRef = useRef<{ entityId: string | null; at: number } | null>(null);
  const lastStructureDocIdRef = useRef(doc.dashboardId);
  const lastExternalPageRef = useRef<{ dashboardId: string; pageId: string | null | undefined }>({
    dashboardId: doc.dashboardId,
    pageId: initialPageId,
  });
  const lastEntryPresetKeyRef = useRef<string | null>(null);
  const lastReportedPageRef = useRef<{ dashboardId: string; pageId: string | null } | null>(null);

  const hudStructureKey = useMemo(
    () =>
      JSON.stringify([
        doc.dashboardId,
        doc.pages ?? null,
        doc.defaultPageId ?? null,
        doc.widgets.map(w => [w.id, w.groupId, w.pageId ?? null, w.visibility]),
        doc.groups,
        doc.variables,
        doc.rules,
      ]),
    [doc],
  );

  useEffect(() => {
    const sameDashboard = lastStructureDocIdRef.current === docRef.current.dashboardId;
    lastStructureDocIdRef.current = docRef.current.dashboardId;
    setInteraction(prev => {
      // 同大屏仅结构微调且当前页仍有效时尽量沿用已选页，避免无谓跳回首页
      const requested = sameDashboard
        ? initialPageIdRef.current ?? prev?.activePageId ?? null
        : initialPageIdRef.current;
      return buildInteraction(docRef.current, requested);
    });
  }, [hudStructureKey]);

  // 外部（如 URL 参数或 switchDashboard 指向同屏目标页）变更 initialPageId 时热切页，不重建数据运行时与母版层
  useEffect(() => {
    const prev = lastExternalPageRef.current;
    lastExternalPageRef.current = { dashboardId: doc.dashboardId, pageId: initialPageId };
    if (prev.dashboardId !== doc.dashboardId || prev.pageId === initialPageId || !initialPageId) {
      return;
    }
    const current = interactionRef.current;
    if (!current || current.activePageId === initialPageId) return;
    const result = switchInteractionPage(current, initialPageId, true);
    if (result.changed) {
      setInteraction(result.state);
      applyDashboardScenePreset(
        hostAdapterRef.current,
        docRef.current,
        result.state.activePageId,
        initialRegionIdRef.current,
        setLocalTwinState,
      );
    }
  }, [doc.dashboardId, initialPageId]);

  const orderedPages = useMemo(() => getOrderedDashboardPages(doc), [doc]);
  const activePageId = useMemo(() => {
    if (orderedPages.length === 0) return null;
    const current = interaction?.activePageId ?? null;
    if (current && orderedPages.some(page => page.id === current)) return current;
    return resolveInitialDashboardPageId(doc, initialPageId);
  }, [doc, initialPageId, interaction?.activePageId, orderedPages]);

  // 向宿主同步当前激活子页变化
  useEffect(() => {
    const prev = lastReportedPageRef.current;
    if (prev && prev.dashboardId === doc.dashboardId && prev.pageId === activePageId) {
      return;
    }
    lastReportedPageRef.current = { dashboardId: doc.dashboardId, pageId: activePageId };
    onActivePageChangeRef.current?.(activePageId);
  }, [doc.dashboardId, activePageId]);

  // 大屏或场景入场时执行 3D 预设（explicitRegionId > page.entryRegionViewId > doc.sceneBinding.entryRegionViewId + 图层叠加）
  const entryPresetKey = `${doc.dashboardId}:${sceneDocument?.sceneId ?? ''}:${hostAdapter ? 'host' : 'local'}:${initialRegionId ?? ''}`;
  useEffect(() => {
    if (lastEntryPresetKeyRef.current === entryPresetKey) return;
    lastEntryPresetKeyRef.current = entryPresetKey;
    const pageForEntry = resolveInitialDashboardPageId(docRef.current, initialPageIdRef.current);
    applyDashboardScenePreset(
      hostAdapterRef.current,
      docRef.current,
      pageForEntry,
      initialRegionIdRef.current,
      setLocalTwinState,
    );
  }, [entryPresetKey]);

  const handleSelectPage = useCallback(
    (pageId: string) => {
      const current = interactionRef.current;
      if (!current) return;
      const result = switchInteractionPage(current, pageId, true);
      if (result.diagnostics.length > 0) {
        onNotice?.(`页面切换失败：${result.diagnostics.map(item => item.message).join('；')}`);
        return;
      }
      if (result.changed) {
        setInteraction(result.state);
        applyDashboardScenePreset(
          hostAdapterRef.current,
          docRef.current,
          result.state.activePageId,
          null,
          setLocalTwinState,
        );
      }
    },
    [onNotice],
  );

  useEffect(() => {
    setLocalTwinState(createTwinSceneLinkState(sceneDocument));
    setAutoSeriesByDevice({});
    setAutoTelemetryNotices({});
    setAutoHistoryRaw(null);
  }, [sceneDocument, projectId]);

  const rawTimeCursor =
    timeCursorUtcMs !== undefined
      ? timeCursorUtcMs
      : hostAdapter?.currentTimeUtcMs !== undefined
        ? hostAdapter.currentTimeUtcMs
        : localTimeCursor;
  const effectiveTimeCursor = normalizeTimeCursor(rawTimeCursor);

  const hasHostAdapter = hostAdapter != null;
  const hostSelectedEntityId = hostAdapter?.selectedEntityId ?? null;
  const hostActiveRegionId = hostAdapter?.activeRegionId ?? null;
  const simPlayback = simulationStatus?.playback ?? null;
  const effectiveSelectedId = hasHostAdapter ? hostSelectedEntityId : localTwinState.selectedDeviceId;
  const hasHostDirectSeries = Boolean(
    effectiveSelectedId &&
      (() => {
        try {
          const direct = hostAdapter?.getEntitySeries?.(effectiveSelectedId);
          return Array.isArray(direct) && direct.length > 0;
        } catch {
          return false;
        }
      })(),
  );

  const queriesKey = JSON.stringify([doc.sources, doc.queries]);
  useEffect(() => {
    const sources = doc.sources;
    const queries = doc.queries;
    const adapters: ConstructorParameters<typeof DashboardDataRuntime>[0]['adapters'] = {
      ...externalAdapters,
      static: {
        snapshot(query) {
          const item = queries.find(q => q.id === query.query);
          if (!item || item.staticValue === undefined) throw new Error('静态查询不存在或缺少数据');
          const value = copyJson(item.staticValue);
          return { data: item.fieldPath ? readJsonPath(value, item.fieldPath) : value, origin: 'static' };
        },
      },
    };
    if (!projectId.trim() || !sessionId.trim()) {
      setStates({});
      setQuerySeriesByKey({});
      return;
    }
    const runtime = new DashboardDataRuntime({
      scope: { project: projectId, session: sessionId },
      adapters,
      timeCursorUtcMs: effectiveTimeCursor ?? null,
    });
    runtimeRef.current = runtime;
    const staticHandles: QueryHandle[] = [];
    dynamicHandlesRef.current.clear();
    autoSeriesHandleRef.current = null;
    setStates({});
    setQuerySeriesByKey({});

    for (const query of queries) {
      const source = sources.find(item => item.id === query.sourceId);
      if (!source || !adapters[source.kind]) {
        setStates(current => ({
          ...current,
          [query.id]: {
            status: 'error',
            error: source ? `${source.kind} 未提供数据适配器，不支持连接` : '数据源不存在',
          },
        }));
        continue;
      }
      if (isSelectedDeviceQuery(query)) {
        // 动态跟随选中 3D 设备的查询交由专用联动 effect 按当前选中实体解析并订阅
        continue;
      }
      try {
        staticHandles.push(
          runtime.listen(
            {
              source: source.kind,
              query: query.id,
              ...(query.mode === 'static'
                ? {}
                : { mode: query.mode === 'live' ? ('realtime' as const) : ('history' as const), params: query.params ?? {} }),
            },
            state => {
              setStates(current => ({ ...current, [query.id]: state }));
              if (query.mode === 'live' && state.status === 'ready') {
                const sample = extractLiveNumericSample(state.data);
                if (sample) {
                  setQuerySeriesByKey(prev => ({
                    ...prev,
                    [query.id]: appendHonestSeriesSample(prev[query.id], sample),
                  }));
                }
              }
            },
          ),
        );
      } catch (e) {
        setStates(current => ({ ...current, [query.id]: { status: 'error', error: errorText(e) } }));
      }
    }
    return () => {
      staticHandles.forEach(handle => handle.release());
      dynamicHandlesRef.current.forEach(entry => entry.handle.release());
      dynamicHandlesRef.current.clear();
      autoSeriesHandleRef.current?.release();
      autoSeriesHandleRef.current = null;
      runtime.dispose();
      if (runtimeRef.current === runtime) runtimeRef.current = null;
    };
  }, [projectId, sessionId, queriesKey, externalAdapters]);

  // 动态跟随当前选中 3D 设备的查询解析与重订阅（不重建整个 DashboardDataRuntime）
  const timeRangeStart = timeRange?.startUtcMs ?? null;
  const timeRangeEnd = timeRange?.endUtcMsExclusive ?? null;
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    const currentDoc = docRef.current;
    const effectiveRange =
      timeRangeStart !== null && timeRangeEnd !== null
        ? { startUtcMs: timeRangeStart, endUtcMsExclusive: timeRangeEnd }
        : null;

    const activeDynamicIds = new Set<string>();
    for (const query of currentDoc.queries) {
      if (!isSelectedDeviceQuery(query)) continue;
      const source = currentDoc.sources.find(item => item.id === query.sourceId);
      if (!source || !externalAdapters?.[source.kind]) continue;
      activeDynamicIds.add(query.id);

      const resolved = resolveDynamicQueryParams(query, {
        selectedEntityId: hostSelectedEntityId,
        selectedDeviceId: effectiveSelectedId,
        sceneDocument,
        timeRange: effectiveRange,
      });

      const existing = dynamicHandlesRef.current.get(query.id);
      if (resolved.status !== 'resolved') {
        if (existing) {
          existing.handle.release();
          dynamicHandlesRef.current.delete(query.id);
        }
        setStates(current => ({
          ...current,
          [query.id]: { status: 'empty', data: null, error: resolved.reason },
        }));
        setQuerySeriesByKey(prev => {
          if (!(query.id in prev)) return prev;
          const next = { ...prev };
          delete next[query.id];
          return next;
        });
        continue;
      }

      const resolvedKey = `${resolved.resolvedDeviceId}:${JSON.stringify(resolved.params)}`;
      if (existing && existing.resolvedKey === resolvedKey) {
        continue;
      }
      if (existing) {
        existing.handle.release();
        dynamicHandlesRef.current.delete(query.id);
      }
      setQuerySeriesByKey(prev => {
        if (!(query.id in prev)) return prev;
        const next = { ...prev };
        delete next[query.id];
        return next;
      });
      try {
        const handle = runtime.listen(
          {
            source: source.kind,
            query: query.id,
            mode: query.mode === 'live' ? 'realtime' : 'history',
            params: resolved.params,
          },
          state => {
            setStates(current => ({ ...current, [query.id]: state }));
            if (query.mode === 'live' && state.status === 'ready') {
              const sample = extractLiveNumericSample(state.data);
              if (sample) {
                setQuerySeriesByKey(prev => ({
                  ...prev,
                  [query.id]: appendHonestSeriesSample(prev[query.id], sample),
                }));
              }
            }
          },
        );
        dynamicHandlesRef.current.set(query.id, { handle, resolvedKey });
      } catch (e) {
        setStates(current => ({ ...current, [query.id]: { status: 'error', error: errorText(e) } }));
      }
    }

    for (const [qid, entry] of dynamicHandlesRef.current.entries()) {
      if (!activeDynamicIds.has(qid)) {
        entry.handle.release();
        dynamicHandlesRef.current.delete(qid);
      }
    }
  }, [
    projectId,
    sessionId,
    queriesKey,
    externalAdapters,
    hostSelectedEntityId,
    effectiveSelectedId,
    sceneDocument,
    timeRangeStart,
    timeRangeEnd,
  ]);

  // 为真实场景中未显式绑定 data 槽的 scene-chart-link 自动联动选中设备的真实实时/历史遥测
  const hasAutoSceneChartLink = useMemo(
    () => doc.widgets.some(w => w.type === 'scene-chart-link' && !Object.prototype.hasOwnProperty.call(w.bindings, 'data')),
    [doc.widgets],
  );
  useEffect(() => {
    autoSeriesHandleRef.current?.release();
    autoSeriesHandleRef.current = null;
    setAutoHistoryRaw(null);

    const runtime = runtimeRef.current;
    if (!runtime || !hasAutoSceneChartLink || !sceneDocument || !effectiveSelectedId || hasHostDirectSeries) {
      return;
    }

    const binding =
      sceneDocument.mqtt.bindings.find(b => b.entityId === effectiveSelectedId || b.deviceId === effectiveSelectedId) ?? null;
    const simRule =
      sceneDocument.simulation?.rules.find(r => r.entityId === effectiveSelectedId || r.deviceId === effectiveSelectedId) ?? null;

    if (!binding && !simRule) {
      setAutoTelemetryNotices(prev => ({ ...prev, [effectiveSelectedId]: '当前设备未绑定遥测' }));
      return;
    }

    const deviceKey = binding?.deviceId ?? simRule!.deviceId;
    const entityId = binding?.entityId ?? simRule?.entityId ?? null;

    if (timeRangeStart !== null && timeRangeEnd !== null && timeRangeEnd > timeRangeStart && externalAdapters?.['desktop-history']) {
      try {
        autoSeriesHandleRef.current = runtime.listen(
          {
            source: 'desktop-history',
            query: `__auto_scene_chart_history_${deviceKey}`,
            mode: 'history',
            params: {
              sceneId: sceneDocument.sceneId,
              deviceId: deviceKey,
              startUtcMs: timeRangeStart,
              endUtcMsExclusive: timeRangeEnd,
            },
          },
          state => {
            if (state.status === 'ready') {
              setAutoHistoryRaw({ deviceKey, entityId, rawData: state.data });
              setAutoTelemetryNotices(prev => ({ ...prev, [deviceKey]: '当前历史区间暂无有效记录' }));
            } else if (state.status === 'error') {
              setAutoHistoryRaw(null);
              setAutoTelemetryNotices(prev => ({ ...prev, [deviceKey]: state.error || '本地历史暂不可用' }));
            }
          },
        );
      } catch (e) {
        setAutoTelemetryNotices(prev => ({ ...prev, [deviceKey]: errorText(e) }));
      }
      return;
    }

    if (binding && externalAdapters?.['desktop-mqtt']) {
      const entity = sceneDocument.entities.find(e => e.entityId === binding.entityId) ?? null;
      const fieldPath = inferPrimaryTelemetryFieldPath(entity) || 'value';
      try {
        autoSeriesHandleRef.current = runtime.listen(
          {
            source: 'desktop-mqtt',
            query: `__auto_scene_chart_live_${binding.bindingId}`,
            mode: 'realtime',
            params: {
              sceneId: sceneDocument.sceneId,
              bindingId: binding.bindingId,
              deviceId: binding.deviceId,
              fieldPath,
            },
          },
          state => {
            if (state.status === 'ready') {
              const sample = extractLiveNumericSample(state.data);
              if (sample) {
                setAutoSeriesByDevice(prev => {
                  const updated = appendHonestSeriesSample(prev[binding.deviceId], sample);
                  return {
                    ...prev,
                    [binding.deviceId]: updated,
                    [binding.entityId]: updated,
                  };
                });
              }
            } else if (state.status === 'empty') {
              setAutoTelemetryNotices(prev => ({
                ...prev,
                [binding.deviceId]: '等待实时遥测观测到达',
                [binding.entityId]: '等待实时遥测观测到达',
              }));
            }
          },
        );
      } catch (e) {
        setAutoTelemetryNotices(prev => ({ ...prev, [binding.deviceId]: errorText(e) }));
      }
    }
  }, [
    projectId,
    sessionId,
    queriesKey,
    hasAutoSceneChartLink,
    sceneDocument,
    effectiveSelectedId,
    hasHostDirectSeries,
    externalAdapters,
    timeRangeStart,
    timeRangeEnd,
  ]);

  useEffect(() => {
    try {
      runtimeRef.current?.setTimeCursor(effectiveTimeCursor);
    } catch (error) {
      onNotice?.(`时间游标同步失败：${errorText(error)}`);
    }
  }, [effectiveTimeCursor, onNotice]);

  const combinedDynamicSeries = useMemo(() => {
    const merged: Record<string, readonly TwinChartSeriesPoint[]> = { ...autoSeriesByDevice };
    if (autoHistoryRaw) {
      const sliced = resolveHistoryBoundWidgetData(
        { type: 'scene-chart-link', variant: 'default', bindings: { data: { queryId: '__auto' } } },
        { data: autoHistoryRaw.rawData },
        effectiveTimeCursor,
      );
      if (Array.isArray(sliced.data)) {
        const points = sliced.data as TwinChartSeriesPoint[];
        merged[autoHistoryRaw.deviceKey] = points;
        if (autoHistoryRaw.entityId) merged[autoHistoryRaw.entityId] = points;
      }
    }
    return merged;
  }, [autoSeriesByDevice, autoHistoryRaw, effectiveTimeCursor]);

  const mergedTwinState = useMemo(
    () =>
      mergeHostAdapterIntoTwinState(localTwinState, hostAdapter, {
        sceneDocument,
        timeCursorUtcMs: effectiveTimeCursor,
        timeRange,
        simulationStatus,
        replayFrame,
        dynamicSeriesByDevice: combinedDynamicSeries,
        telemetryNoticeByDevice: autoTelemetryNotices,
      }),
    [
      localTwinState,
      hostAdapter,
      sceneDocument,
      effectiveTimeCursor,
      timeRange,
      simulationStatus,
      replayFrame,
      combinedDynamicSeries,
      autoTelemetryNotices,
    ],
  );
  const mergedTwinStateRef = useRef(mergedTwinState);
  mergedTwinStateRef.current = mergedTwinState;

  // 同步宿主三维状态到大屏变量，并在外部直接点击 3D 网格时派发 selectDevice 联动规则（含防循环守卫）
  useEffect(() => {
    const activeHost = hostAdapterRef.current;
    const selectionChanged = hasHostAdapter && hostSelectedEntityId !== prevHostSelectedRef.current;
    if (hasHostAdapter) {
      prevHostSelectedRef.current = hostSelectedEntityId;
    }

    let isExternal3DSelection = false;
    if (selectionChanged) {
      const initiated = dashboardInitiatedSelectionRef.current;
      const echoedFromDashboard =
        initiated !== null &&
        Date.now() - initiated.at < 1500 &&
        matchesSelectionId(mergedTwinStateRef.current, initiated.entityId, hostSelectedEntityId);
      dashboardInitiatedSelectionRef.current = null;
      isExternal3DSelection = !echoedFromDashboard;
    }

    if (!hasHostAdapter && simPlayback === null && effectiveTimeCursor == null) return;

    const currentInteraction = interactionRef.current;
    if (!currentInteraction) {
      if (isExternal3DSelection && hostSelectedEntityId === null) {
        setLocalTwinState(prev => (prev.selectedDeviceId === null ? prev : { ...prev, selectedDeviceId: null }));
      }
      return;
    }

    const nextVars = { ...currentInteraction.variables };
    let varsChanged = false;
    const setIfDeclared = (name: string, value: InteractionValue) => {
      if (Object.prototype.hasOwnProperty.call(nextVars, name) && nextVars[name] !== value) {
        nextVars[name] = value;
        varsChanged = true;
      }
    };
    if (hasHostAdapter) {
      setIfDeclared('selectedDeviceId', hostSelectedEntityId);
      setIfDeclared('selectedDevice', hostSelectedEntityId);
      setIfDeclared('deviceId', hostSelectedEntityId);
      setIfDeclared('activeRegionId', hostActiveRegionId);
      setIfDeclared('regionId', hostActiveRegionId);
    }
    if (effectiveTimeCursor !== undefined) {
      setIfDeclared('currentTimeUtcMs', effectiveTimeCursor ?? null);
      setIfDeclared('timeCursorUtcMs', effectiveTimeCursor ?? null);
    }
    if (simPlayback !== null) {
      setIfDeclared('simulationPlayback', simPlayback);
    }

    let nextState = varsChanged ? { ...currentInteraction, variables: nextVars } : currentInteraction;

    if (isExternal3DSelection) {
      if (hostSelectedEntityId === null) {
        if (varsChanged) setInteraction(nextState);
        setLocalTwinState(prev => (prev.selectedDeviceId === null ? prev : { ...prev, selectedDeviceId: null }));
        return;
      }

      const sources = findHostSelectDeviceRuleSources(docRef.current, nextState);
      if (sources.length > 0) {
        const payload = buildHostSelectDevicePayload(
          mergedTwinStateRef.current,
          sceneDocRef.current,
          hostSelectedEntityId,
        );
        let transaction: InteractionTransaction = {
          id: crypto.randomUUID(),
          remaining: MAX_INTERACTION_BUDGET,
          visitedRuleIds: [],
        };
        const collectedHostEffects: Action[] = [];
        let dispatchedAny = false;

        for (const sourceWidgetId of sources) {
          if (transaction.remaining <= 0) break;
          const result = dispatchInteraction(nextState, {
            sourceWidgetId,
            event: 'selectDevice',
            fields: { value: payload as InteractionValue },
            transaction,
          });
          transaction = result.transaction;
          if (result.committed) {
            nextState = result.state;
            dispatchedAny = true;
            if (result.hostEffects?.length) {
              collectedHostEffects.push(...result.hostEffects);
            }
          } else if (result.diagnostics.length > 0) {
            onNotice?.(`三维联动规则执行失败：${result.diagnostics.map(item => item.message).join('；')}`);
          }
        }

        if (dispatchedAny || varsChanged) {
          setInteraction(nextState);
        }
        if (dispatchedAny) {
          setLocalTwinState(prev => syncTwinStateFromVariables(prev, nextState));
          if (collectedHostEffects.length > 0) {
            executeTwinHostEffects(collectedHostEffects, {
              hostAdapter: activeHost,
              twinState: mergedTwinStateRef.current,
              setTwinState: setLocalTwinState,
              onTimeSeek: utcMs => {
                setLocalTimeCursor(utcMs);
                onTimeCursorChange?.(utcMs);
              },
              onSwitchDashboard: target => onSwitchDashboardRef.current?.(target),
            });
          }
        }
        return;
      }
    }

    if (varsChanged) {
      setInteraction(nextState);
    }
  }, [
    hasHostAdapter,
    hostSelectedEntityId,
    hostActiveRegionId,
    effectiveTimeCursor,
    simPlayback,
    onNotice,
    onTimeCursorChange,
  ]);

  const handleEvent = useCallback(
    (widget: DashboardWidget, event: string, payload: unknown) => {
      if (widget.type === 'patrol-timeline' && widget.variant === 'history') {
        if (event === 'change' && typeof payload === 'number' && Number.isFinite(payload)) {
          const rounded = Math.round(payload);
          setLocalTimeCursor(rounded);
          onTimeCursorChange?.(rounded);
          hostAdapter?.seekTime(rounded, false);
        } else if (event === 'playingChange' && typeof payload === 'boolean') {
          const cursor = effectiveTimeCursor ?? timeRange?.startUtcMs ?? 0;
          if (Number.isFinite(cursor)) {
            hostAdapter?.seekTime(Math.round(cursor), payload);
          }
        }
      } else if (widget.type === 'patrol-timeline' && hostAdapter) {
        if (event === 'playingChange' && typeof payload === 'boolean') {
          hostAdapter.controlPatrol(payload ? 'start' : 'pause');
        } else if (event === 'change' && typeof payload === 'number' && Number.isFinite(payload)) {
          const progress = Math.max(0, Math.min(1, payload / 10000));
          hostAdapter.controlPatrol('seek', { progress });
        }
      } else if (event === 'selectDevice' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
        const rawId = (payload as { id?: unknown }).id;
        if (typeof rawId === 'string' && rawId.trim()) {
          const matched = mergedTwinState.nodes.find(n => n.id === rawId || n.entityId === rawId);
          const targetEntityId = matched?.entityId ?? rawId;
          dashboardInitiatedSelectionRef.current = { entityId: targetEntityId, at: Date.now() };
          hostAdapter?.selectEntity(targetEntityId);
        }
      } else if (event === 'select' && payload && typeof payload === 'object' && !Array.isArray(payload) && hostAdapter) {
        const record = payload as Record<string, unknown>;
        const rawId = typeof record.deviceId === 'string' ? record.deviceId : typeof record.id === 'string' ? record.id : '';
        const sourceName = typeof record.source === 'string' ? record.source : '';
        const matchedAlarm = mergedTwinState.alarms?.find(a => a.id === rawId);
        const candidateId = matchedAlarm?.deviceId ?? rawId;
        const matched = mergedTwinState.nodes.find(
          n => n.id === candidateId || n.entityId === candidateId || (sourceName && n.name === sourceName),
        );
        if (matched) {
          const targetEntityId = matched.entityId ?? matched.id;
          dashboardInitiatedSelectionRef.current = { entityId: targetEntityId, at: Date.now() };
          hostAdapter.selectEntity(targetEntityId);
        }
      } else if (event === 'close' && widget.type === 'device-property-card' && hostAdapter) {
        dashboardInitiatedSelectionRef.current = { entityId: null, at: Date.now() };
        hostAdapter.selectEntity(null);
      } else if (event === 'layerChange' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
        const { id: folderId, visible } = payload as { id?: unknown; visible?: unknown };
        if (typeof folderId === 'string' && typeof visible === 'boolean') {
          hostAdapter?.setLayerVisibility(folderId, visible);
        }
      }

      if (!interaction || event === 'command') {
        setLocalTwinState(prev => applyDashboardEventToTwinState(prev, widget, event, payload));
        return;
      }

      try {
        const value = payload === undefined ? null : copyJson(payload, { maxBytes: 65536, maxNodes: 10000, maxDepth: 32 });
        const result = dispatchInteraction(interaction, {
          sourceWidgetId: widget.id,
          event,
          fields: { value: value as InteractionValue },
          transaction: { id: crypto.randomUUID(), remaining: MAX_INTERACTION_BUDGET, visitedRuleIds: [] },
        });
        if (result.committed) {
          const finalState =
            event === 'close' && widget.type === 'dashboard-overlay'
              ? { ...result.state, widgetVisibility: { ...result.state.widgetVisibility, [widget.id]: false } }
              : result.state;
          const variableChanged =
            finalState.variables.selectedDeviceId !== interaction.variables.selectedDeviceId ||
            finalState.variables.selectedDevice !== interaction.variables.selectedDevice ||
            finalState.variables.deviceId !== interaction.variables.deviceId ||
            finalState.variables.activeRegionId !== interaction.variables.activeRegionId ||
            finalState.variables.regionId !== interaction.variables.regionId;
          setInteraction(finalState);
          setLocalTwinState(prev => {
            const direct = applyDashboardEventToTwinState(prev, widget, event, payload);
            return variableChanged ? syncTwinStateFromVariables(direct, finalState) : direct;
          });
          executeTwinHostEffects(result.hostEffects, {
            hostAdapter,
            twinState: mergedTwinState,
            setTwinState: setLocalTwinState,
            onTimeSeek: utcMs => {
              setLocalTimeCursor(utcMs);
              onTimeCursorChange?.(utcMs);
            },
            onSwitchDashboard: target => onSwitchDashboardRef.current?.(target),
          });
        } else {
          setLocalTwinState(prev => applyDashboardEventToTwinState(prev, widget, event, payload));
          onNotice?.(`联动失败：${result.diagnostics.map(item => item.message).join('；')}`);
        }
      } catch (e) {
        onNotice?.(`事件数据无效：${errorText(e)}`);
      }
    },
    [
      effectiveTimeCursor,
      hostAdapter,
      interaction,
      mergedTwinState,
      onNotice,
      onTimeCursorChange,
      timeRange?.startUtcMs,
    ],
  );

  return (
    <TwinSceneHostProvider adapter={hostAdapter}>
      <DashboardLinkProvider hostAdapter={hostAdapter}>
        <div className={`dw-hud-overlay ${className}`.trim()} data-testid="dashboard-hud-overlay">
          <DashboardSurface
            background="transparent"
            widgetUsesDroplet={doc.widgets.some(widget => widget.styleOverrides.themeId === 'droplet')}
            theme={doc.appearance.themeId}
            motion={doc.appearance.motion}
            transparency={doc.appearance.transparency}
            className="dw-surface"
          >
            <DashboardCanvasViewport
              canvas={doc.canvas}
              mode={doc.canvas.fit}
              label={`${doc.name} 透明 HUD 叠加层`}
              transparentCanvas
              passthrough
            >
              {doc.widgets.map(widget => {
                const visible = !!interaction && isWidgetVisible(interaction, widget.id);
                const data: Record<string, unknown> = {};
                let issue = '';
                for (const [slot, binding] of Object.entries(widget.bindings)) {
                  const state = states[binding.queryId];
                  const boundQuery = doc.queries.find(q => q.id === binding.queryId);
                  if (!state || state.status === 'loading') {
                    issue ||= '数据加载中';
                    continue;
                  }
                  if (state.status === 'error') {
                    issue ||= state.error || '查询失败';
                    continue;
                  }
                  if (state.status === 'empty' && state.data === null) {
                    if (slot === 'data' && (widget.type === 'scene-chart-link' || widget.type === 'trend-chart')) {
                      data[slot] = [];
                      if (state.error) data.__emptyText = state.error;
                    } else if (
                      slot === 'value' &&
                      (widget.type === 'metric-card' ||
                        widget.type === 'meter' ||
                        widget.type === 'progress-gauge' ||
                        widget.type === 'flip-number')
                    ) {
                      data[slot] = null;
                      if (state.error) data.__emptyText = state.error;
                    } else if (state.error) {
                      issue ||= state.error;
                    } else {
                      data[slot] = null;
                    }
                    continue;
                  }
                  try {
                    if (
                      slot === 'data' &&
                      (widget.type === 'scene-chart-link' || widget.type === 'trend-chart') &&
                      boundQuery?.mode === 'live' &&
                      !binding.fieldPath &&
                      querySeriesByKey[binding.queryId]?.length
                    ) {
                      data[slot] = querySeriesByKey[binding.queryId];
                    } else {
                      data[slot] = binding.fieldPath ? readJsonPath(state.data, binding.fieldPath) : state.data;
                    }
                  } catch (e) {
                    issue ||= errorText(e);
                  }
                }

                return (
                  <DashboardWidgetFrame
                    key={widget.id}
                    widget={widget}
                    appearance={doc.appearance}
                    hidden={!visible}
                    editable={false}
                    hostPassthrough={Boolean(hostAdapter) && widget.type === 'scene-viewport' && !issue}
                    onClick={event => {
                      if (
                        event.target instanceof Element &&
                        !event.target.closest('button, a, input, select, textarea, [role="button"], [tabindex]')
                      ) {
                        handleEvent(widget, 'click', undefined);
                      }
                    }}
                  >
                    <div className="dw-widget-body">
                      {issue ? (
                        <div className="dw-data-issue" role="status">
                          {issue}
                        </div>
                      ) : (
                        <DashboardWidgetRenderer
                          widget={widget}
                          data={resolveTwinLinkedWidgetData(widget, data, mergedTwinState)}
                          hostPassthrough={Boolean(hostAdapter)}
                          scene={
                            widget.type === 'scene-viewport' && !hostAdapter ? (
                              <TwinSceneCanvas
                                state={mergedTwinState}
                                interactive
                                onSelectNode={(_node, marker) => handleEvent(widget, 'selectDevice', marker)}
                                onSelectRegion={region => {
                                  handleEvent(widget, 'change', region.id);
                                }}
                                onLayerChange={(layerId, isLayerVisible) => {
                                  handleEvent(widget, 'layerChange', { id: layerId, visible: isLayerVisible });
                                }}
                                onPatrolPlayingChange={playing => {
                                  handleEvent(widget, 'playingChange', playing);
                                }}
                              />
                            ) : undefined
                          }
                          controlValues={interaction?.controlValues[widget.id]}
                          onEvent={(event, payload) => handleEvent(widget, event, payload)}
                          onCommand={onCommand ? (w, value) => onCommand({ widget: w, value }) : undefined}
                        />
                      )}
                    </div>
                  </DashboardWidgetFrame>
                );
              })}
            </DashboardCanvasViewport>
            {showNavigationDock && (orderedPages.length > 0 || (dashboards?.length ?? 0) > 1) && (
              <DashboardNavigationDock
                pages={orderedPages}
                activePageId={activePageId}
                onSelectPage={handleSelectPage}
                dashboards={dashboards}
                activeDashboardId={doc.dashboardId}
                activeDashboardName={doc.name}
                currentSceneId={sceneDocument?.sceneId ?? doc.sceneBinding?.sceneId ?? null}
                onSwitchDashboard={onSwitchDashboard}
              />
            )}
          </DashboardSurface>
        </div>
      </DashboardLinkProvider>
    </TwinSceneHostProvider>
  );
}

