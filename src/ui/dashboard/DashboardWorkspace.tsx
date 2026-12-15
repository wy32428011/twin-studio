import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  DashboardDocumentSchema,
  DashboardVariableSchema,
  MAX_DASHBOARD_PAGES,
  getOrderedDashboardPages,
  isMasterWidget,
  isWidgetOnPage,
  resolveInitialDashboardPageId,
  type DashboardCondition,
  type DashboardDocument,
  type DashboardPage,
  type DashboardSummary,
  type DashboardSwitchTarget,
  type DashboardWidget,
} from '../../shared/dashboard';
import type { ReplayFrame } from '../../shared/replay';
import type { SimulationRuntimeStatus } from '../../shared/simulation';
import type { SceneDocument } from '../../shared/types';
import { WarehouseProfileSchema, type WarehouseProfile } from '../../shared/warehouse';
import { DashboardSurface, DashboardThemeSwitcher } from './components';
import { DASHBOARD_REGISTRY, createDashboardDefaultProps, type DashboardDefinition } from './registry';
import { DASHBOARD_THEMES, dashboardThemeAttributes, isDashboardTheme, type DashboardThemeId } from './themes';
import { DashboardInspector } from './DashboardInspector';
import { DashboardCatalogPanel } from './DashboardLibraryPreview';
import { DashboardWidgetFrame } from './DashboardWidgetFrame';
import { DashboardCanvasViewport, type DashboardViewportScaleMetrics } from './DashboardCanvasViewport';
import { DashboardWidgetRenderer } from './widget-renderer';
import type { CommandResult } from './extended-widgets';
import { DashboardLinkProvider, TwinSceneHostProvider, type DashboardTwinSceneHostAdapter } from './linkage';
import { TwinSceneCanvas, type TwinChartSeriesPoint, type TwinSceneLinkState } from './TwinSceneCanvas';
import {
  SELECTED_DEVICE_SENTINEL,
  appendHonestSeriesSample,
  applyDashboardEventToTwinState,
  applyDashboardScenePreset,
  buildHostSelectDevicePayload,
  buildTwinLinkedSuiteDocument,
  buildWarehouseTwinPresetDocument,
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
import { DashboardDataRuntime, type DataAdapter, type DataState, type QueryHandle } from './data/runtime';
import { copyJson, readJsonPath } from './data/mapping';
import {
  clampNumber,
  clientToCanvasPoint,
  computeDropRect,
  computeMoveLayout,
  computeResizeLayout,
  computeUpdatedZIndex,
  DASHBOARD_WIDGET_DRAG_MIME,
  DEFAULT_GRID_SIZE,
  defaultWidgetSize,
  RESIZE_HANDLES,
  type AlignGuide,
  type ResizeHandle,
  type WidgetRect,
} from './dashboardLayout';
import './dashboard-workspace.css';

export type DashboardPresentationMode = 'studio' | 'hud' | 'split';
export type { DashboardTwinSceneHostAdapter };

export interface DashboardStorage {
  list(projectId: string): Promise<DashboardSummary[]>;
  load(projectId: string, id: string): Promise<DashboardDocument>;
  create(projectId: string, name: string): Promise<DashboardDocument>;
  save(projectId: string, document: DashboardDocument, expectedRevision: number): Promise<DashboardDocument>;
}

export interface DashboardWorkspaceProps {
  projectId: string;
  sessionId: string;
  readOnly: boolean;
  storage: DashboardStorage;
  adapters?: Readonly<Record<string, DataAdapter>>;
  sceneDocument?: SceneDocument | null;
  onDirtyChange?: (dirty: boolean) => void;
  presentationMode?: DashboardPresentationMode;
  hostAdapter?: DashboardTwinSceneHostAdapter | null;
  timeCursorUtcMs?: number | null;
  timeRange?: { startUtcMs: number; endUtcMsExclusive: number } | null;
  simulationStatus?: SimulationRuntimeStatus | null;
  replayFrame?: ReplayFrame | null;
  activeDashboardId?: string | null;
  onActiveDashboardChange?: (dashboardId: string | null) => void;
  onCommand?: (payload: { widget: DashboardWidget; value: boolean | number }) => Promise<CommandResult>;
  onExitPresentation?: () => void;
  /** 透明 3D 背景直编模式（Live HUD Edit）：底层 3D 视口直接透出，侧板折叠悬浮为液态玻璃。 */
  liveBackdrop?: boolean;
  /** 退出透明 3D 背景直编模式回调（未提供时回退至 onExitPresentation）。 */
  onExitLiveEdit?: () => void;
  /** 受控：Live HUD Edit 下是否处于「操作 3D 背景」（整层画布 pointer-events: none）态。 */
  interactionPassthrough?: boolean;
  /** Live HUD Edit 下切换「编排卡片 / 操作 3D 背景」时的状态通知。 */
  onInteractionPassthroughChange?: (passthrough: boolean) => void;
}

type WorkspaceQueryState = DataState | { status: 'error'; error: string } | { status: 'empty'; data: null; error: string | null };

function matchesWorkspaceSelectionId(
  twin: TwinSceneLinkState,
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return twin.nodes.some(n => (n.id === a || n.entityId === a) && (n.id === b || n.entityId === b));
}

type Draft = {
  document: DashboardDocument;
  saved: string;
  revision: number;
  undo: DashboardDocument[];
  redo: DashboardDocument[];
  uncertain: boolean;
};

type ActiveTransform = {
  widgetId: string;
  mode: 'move' | 'resize';
  handle?: ResizeHandle;
  rect: WidgetRect;
};

type DropPreviewState = {
  definition: DashboardDefinition;
  rect: WidgetRect;
};

const serialize = (doc: DashboardDocument) => JSON.stringify(doc);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const normalizeTimeCursor = (value: number | null | undefined): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return Number.isSafeInteger(rounded) && Math.abs(rounded) <= 8_640_000_000_000_000 ? rounded : null;
};
const id = () => crypto.randomUUID();
const shapes = ['scalar', 'rows', 'series', 'graph', 'tree', 'geo', 'sceneRef', 'mediaRef'] as const;
const MAX_JSON_BYTES = 1024 * 1024;
const CANVAS_PRESETS = [
  { label: '1920 × 1080（标准大屏）', width: 1920, height: 1080 },
  { label: '2560 × 1440（2K 宽屏）', width: 2560, height: 1440 },
  { label: '1440 × 900（桌面演示）', width: 1440, height: 900 },
  { label: '1280 × 720（紧凑视口）', width: 1280, height: 720 },
] as const;

const ZOOM_OPTIONS: ReadonlyArray<{ label: string; value: number | null }> = [
  { label: '适配', value: null },
  { label: '50%', value: 0.5 },
  { label: '75%', value: 0.75 },
  { label: '100%', value: 1 },
  { label: '125%', value: 1.25 },
  { label: '150%', value: 1.5 },
];

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;

function makeInteraction(doc: DashboardDocument, initialPageId?: string | null) {
  const orderedPages = getOrderedDashboardPages(doc);
  return createInteractionState({
    widgets: doc.widgets.map(widget => ({
      id: widget.id,
      initialVisible: widget.visibility.initialVisible,
      ...(widget.groupId ? { groupId: widget.groupId } : {}),
      ...(widget.pageId !== undefined ? { pageId: widget.pageId } : {}),
      ...(widget.visibility.visibleWhen ? { visibleWhen: widget.visibility.visibleWhen } : {}),
    })),
    groups: doc.groups,
    rules: doc.rules,
    ...(orderedPages.length > 0
      ? {
          pages: orderedPages.map(page => ({
            id: page.id,
            order: page.order,
            ...(page.entryRegionViewId ? { entryRegionViewId: page.entryRegionViewId } : {}),
            ...(page.layerVisibility ? { layerVisibility: page.layerVisibility } : {}),
          })),
          ...(doc.defaultPageId ? { defaultPageId: doc.defaultPageId } : {}),
          ...(initialPageId ? { initialPageId } : {}),
        }
      : {}),
    initialVariables: Object.fromEntries(doc.variables.map(variable => [variable.name, variable.defaultValue])),
  });
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

function QueryEditor({
  query,
  onSave,
  disabled,
}: {
  query: DashboardDocument['queries'][number];
  onSave: (query: DashboardDocument['queries'][number]) => void;
  disabled: boolean;
}) {
  const [text, setText] = useState(() => JSON.stringify(query.staticValue, null, 2));
  const [error, setError] = useState('');
  useEffect(() => {
    setText(JSON.stringify(query.staticValue, null, 2));
    setError('');
  }, [query.id, query.staticValue]);
  return (
    <div className="dw-query">
      <label>
        查询名称
        <input
          disabled={disabled}
          defaultValue={query.name}
          key={`${query.id}-${query.name}`}
          onBlur={event => {
            const name = event.target.value.trim();
            if (name && name.length <= 200 && name !== query.name) onSave({ ...query, name });
            else event.target.value = query.name;
          }}
        />
      </label>
      <label>
        数据形状
        <select
          disabled={disabled}
          value={query.shape}
          onChange={event => onSave({ ...query, shape: event.target.value as typeof query.shape })}
        >
          {shapes.map(shape => (
            <option key={shape}>{shape}</option>
          ))}
        </select>
      </label>
      <label>
        静态 JSON（最大 1 MiB）
        <textarea disabled={disabled} value={text} rows={5} onChange={event => setText(event.target.value)} />
      </label>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          try {
            if (new TextEncoder().encode(text).byteLength > MAX_JSON_BYTES) throw new Error('JSON 超过 1 MiB');
            const value = copyJson(JSON.parse(text), { maxBytes: MAX_JSON_BYTES });
            onSave({ ...query, staticValue: value });
            setError('');
          } catch (e) {
            setError(errorText(e));
          }
        }}
      >
        应用 JSON
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

function suggestFieldPathsForEntity(profile: WarehouseProfile | null): string[] {
  const base = ['status', 'state'];
  if (!profile) return [...base, 'value', 'temperature', 'occupancyPct', 'speedMps'];
  switch (profile.category) {
    case 'rack-storage':
      return ['occupancyPct', 'occupiedSlots', 'status', 'tempZone'];
    case 'conveyor-sorter':
      return ['speedMps', 'loadPct', 'activeItems', 'status'];
    case 'robot-agv':
      return ['batteryPct', 'speedMps', 'payloadKg', 'status', 'stationCode'];
    case 'sensor-gate':
      return ['throughputPerMin', 'passCount', 'rejectCount', 'status'];
    case 'cargo-unit':
      return ['quantity', 'weightKg', 'flowStatus'];
    case 'facility-infra':
      if (profile.subType === 'tank') return ['levelPct', 'pressure', 'status'];
      if (profile.subType === 'server-rack') return ['powerKw', 'cpuPct', 'temperatureC', 'doorOpenDeg', 'usedU', 'status'];
      if (profile.subType === 'chimney') return ['temperatureC', 'flowRate', 'status'];
      return ['targetTemp', 'status'];
  }
}

function toDatetimeLocalValue(utcMs: number | undefined): string {
  if (utcMs === undefined || !Number.isFinite(utcMs)) return '';
  const date = new Date(utcMs);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromDatetimeLocalValue(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const ms = new Date(value).getTime();
  return Number.isSafeInteger(ms) ? ms : undefined;
}

function ExternalQueryEditor({
  query,
  onSave,
  disabled,
  sceneDocument,
  timeRange,
}: {
  query: DashboardDocument['queries'][number];
  onSave: (query: DashboardDocument['queries'][number]) => void;
  disabled: boolean;
  sceneDocument?: SceneDocument | null;
  timeRange?: { startUtcMs: number; endUtcMsExclusive: number } | null;
}) {
  const initialParams = query.params ?? {};
  const [sceneId, setSceneId] = useState<string>(() => initialParams.sceneId ?? sceneDocument?.sceneId ?? '');
  const [bindingId, setBindingId] = useState<string>(() => initialParams.bindingId ?? '');
  const [deviceId, setDeviceId] = useState<string>(() => initialParams.deviceId ?? '');
  const [fieldPath, setFieldPath] = useState<string>(() => initialParams.fieldPath ?? '');
  const [startUtcMs, setStartUtcMs] = useState<number | undefined>(() => initialParams.startUtcMs);
  const [endUtcMsExclusive, setEndUtcMsExclusive] = useState<number | undefined>(() => initialParams.endUtcMsExclusive);
  const [text, setText] = useState(() => JSON.stringify(query.params ?? {}, null, 2));
  const [error, setError] = useState('');

  useEffect(() => {
    const p = query.params ?? {};
    setSceneId(p.sceneId ?? sceneDocument?.sceneId ?? '');
    setBindingId(p.bindingId ?? '');
    setDeviceId(p.deviceId ?? '');
    setFieldPath(p.fieldPath ?? '');
    setStartUtcMs(p.startUtcMs);
    setEndUtcMsExclusive(p.endUtcMsExclusive);
    setText(JSON.stringify(query.params ?? {}, null, 2));
    setError('');
  }, [query.id, query.params, sceneDocument?.sceneId]);

  const bindings = sceneDocument?.mqtt.bindings ?? [];
  const entityMap = useMemo(
    () => new Map((sceneDocument?.entities ?? []).map(entity => [entity.entityId, entity])),
    [sceneDocument?.entities],
  );
  const selectedBinding = useMemo(
    () => bindings.find(b => b.bindingId === bindingId || (deviceId && b.deviceId === deviceId)),
    [bindings, bindingId, deviceId],
  );
  const followSelected = deviceId === SELECTED_DEVICE_SENTINEL;
  const suggestedPaths = useMemo(() => {
    if (followSelected) {
      const all = new Set<string>();
      for (const b of bindings) {
        const entity = entityMap.get(b.entityId);
        const parsed = entity?.parameters?.warehouse ? WarehouseProfileSchema.safeParse(entity.parameters.warehouse) : null;
        for (const p of suggestFieldPathsForEntity(parsed?.success ? parsed.data : null)) all.add(p);
      }
      return all.size > 0 ? Array.from(all) : suggestFieldPathsForEntity(null);
    }
    const entity = selectedBinding ? entityMap.get(selectedBinding.entityId) : undefined;
    const parsed = entity?.parameters?.warehouse ? WarehouseProfileSchema.safeParse(entity.parameters.warehouse) : null;
    return suggestFieldPathsForEntity(parsed?.success ? parsed.data : null);
  }, [bindings, entityMap, followSelected, selectedBinding]);

  const historyDevices = useMemo(() => {
    const items = new Map<string, string>();
    for (const b of bindings) {
      const entity = entityMap.get(b.entityId);
      items.set(b.deviceId, `${entity?.name ?? b.entityId} · ${b.deviceId}`);
    }
    for (const r of sceneDocument?.simulation?.rules ?? []) {
      if (!items.has(r.deviceId)) {
        const entity = entityMap.get(r.entityId);
        items.set(r.deviceId, `${entity?.name ?? r.name} · ${r.deviceId}`);
      }
    }
    return Array.from(items.entries()).map(([idValue, labelText]) => ({ id: idValue, label: labelText }));
  }, [bindings, entityMap, sceneDocument?.simulation?.rules]);

  const commitStructuredParams = (override?: {
    sceneId?: string;
    bindingId?: string;
    deviceId?: string;
    fieldPath?: string;
    startUtcMs?: number | undefined;
    endUtcMsExclusive?: number | undefined;
  }) => {
    const nextSceneId = (override?.sceneId ?? sceneId).trim();
    const nextBindingId = (override?.bindingId ?? bindingId).trim();
    const nextDeviceId = (override?.deviceId ?? deviceId).trim();
    const nextFieldPath = (override?.fieldPath ?? fieldPath).trim();
    const nextStart = override && 'startUtcMs' in override ? override.startUtcMs : startUtcMs;
    const nextEnd = override && 'endUtcMsExclusive' in override ? override.endUtcMsExclusive : endUtcMsExclusive;

    const params: Record<string, unknown> = {};
    if (nextSceneId) params.sceneId = nextSceneId;
    if (query.mode === 'live') {
      if (nextDeviceId !== SELECTED_DEVICE_SENTINEL && nextBindingId) params.bindingId = nextBindingId;
      if (nextDeviceId) params.deviceId = nextDeviceId;
      if (nextFieldPath) params.fieldPath = nextFieldPath;
    } else {
      if (nextDeviceId) params.deviceId = nextDeviceId;
      if (nextStart !== undefined) params.startUtcMs = nextStart;
      if (nextEnd !== undefined) params.endUtcMsExclusive = nextEnd;
      if (nextStart !== undefined && nextEnd !== undefined && nextStart >= nextEnd) {
        setError('结束时间必须晚于开始时间');
        return;
      }
    }

    const result = DashboardDocumentSchema.shape.queries.element.safeParse({ ...query, params });
    if (!result.success) {
      setError(result.error.issues.map(issue => issue.message).join('；'));
      return;
    }
    setText(JSON.stringify(params, null, 2));
    setError('');
    onSave(result.data);
  };

  return (
    <div className="dw-query">
      <label>
        查询名称
        <input
          disabled={disabled}
          defaultValue={query.name}
          key={`${query.id}-${query.name}`}
          onBlur={event => {
            const name = event.target.value.trim();
            if (name && name.length <= 200 && name !== query.name) onSave({ ...query, name });
            else event.target.value = query.name;
          }}
        />
      </label>

      <label>
        场景 ID（sceneId）
        <input
          disabled={disabled}
          value={sceneId}
          placeholder="场景 UUID"
          onChange={event => setSceneId(event.target.value)}
        />
      </label>

      {query.mode === 'live' ? (
        <>
          <label className="dw-inline-check">
            <input
              type="checkbox"
              disabled={disabled}
              checked={followSelected}
              onChange={event => {
                const nextScene = sceneDocument?.sceneId ?? sceneId;
                if (event.target.checked) {
                  setSceneId(nextScene);
                  setBindingId('');
                  setDeviceId(SELECTED_DEVICE_SENTINEL);
                  commitStructuredParams({
                    sceneId: nextScene,
                    bindingId: '',
                    deviceId: SELECTED_DEVICE_SENTINEL,
                  });
                } else {
                  setDeviceId('');
                }
              }}
            />
            <span>跟随当前选中 3D 设备（$selectedDeviceId）</span>
          </label>
          <label>
            选择 MQTT 设备绑定
            <select
              disabled={disabled}
              value={followSelected ? SELECTED_DEVICE_SENTINEL : selectedBinding?.bindingId ?? ''}
              onChange={event => {
                const val = event.target.value;
                const nextScene = sceneDocument?.sceneId ?? sceneId;
                if (val === SELECTED_DEVICE_SENTINEL) {
                  setSceneId(nextScene);
                  setBindingId('');
                  setDeviceId(SELECTED_DEVICE_SENTINEL);
                  commitStructuredParams({
                    sceneId: nextScene,
                    bindingId: '',
                    deviceId: SELECTED_DEVICE_SENTINEL,
                  });
                  return;
                }
                const found = bindings.find(b => b.bindingId === val);
                if (!found) return;
                setSceneId(nextScene);
                setBindingId(found.bindingId);
                setDeviceId(found.deviceId);
                commitStructuredParams({
                  sceneId: nextScene,
                  bindingId: found.bindingId,
                  deviceId: found.deviceId,
                });
              }}
            >
              <option value="">请选择场景绑定…</option>
              <option value={SELECTED_DEVICE_SENTINEL}>跟随当前选中 3D 设备（$selectedDeviceId）</option>
              {bindings.map(b => {
                const entity = entityMap.get(b.entityId);
                return (
                  <option key={b.bindingId} value={b.bindingId}>
                    {entity?.name ?? b.entityId} · {b.deviceId}（{b.topic}）
                  </option>
                );
              })}
            </select>
          </label>
          {followSelected ? (
            <small className="dw-muted-hint">
              运行时自动按当前选中 3D 实体查找真实场景 MQTT 绑定；未选中或无绑定时诚实显示空状态。
            </small>
          ) : (
            <>
              <label>
                绑定 ID（bindingId）
                <input
                  disabled={disabled}
                  value={bindingId}
                  placeholder="MQTT 绑定 UUID"
                  onChange={event => setBindingId(event.target.value)}
                />
              </label>
              <label>
                设备标识（deviceId）
                <input
                  disabled={disabled}
                  value={deviceId}
                  placeholder="如 DEV-AGV-01"
                  onChange={event => setDeviceId(event.target.value)}
                />
              </label>
            </>
          )}
          <label>
            状态字段路径（fieldPath）
            <input
              disabled={disabled}
              value={fieldPath}
              list={`dw-fields-${query.id}`}
              placeholder="如 occupancyPct 或 batteryPct"
              onChange={event => setFieldPath(event.target.value)}
            />
            <datalist id={`dw-fields-${query.id}`}>
              {suggestedPaths.map(path => (
                <option key={path} value={path} />
              ))}
            </datalist>
          </label>
          <div className="dw-query-presets">
            {suggestedPaths.slice(0, 4).map(path => (
              <button
                key={path}
                type="button"
                disabled={disabled}
                onClick={() => {
                  setFieldPath(path);
                  commitStructuredParams({ fieldPath: path });
                }}
              >
                {path}
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <label className="dw-inline-check">
            <input
              type="checkbox"
              disabled={disabled}
              checked={followSelected}
              onChange={event => {
                const nextScene = sceneDocument?.sceneId ?? sceneId;
                if (event.target.checked) {
                  setSceneId(nextScene);
                  setDeviceId(SELECTED_DEVICE_SENTINEL);
                  commitStructuredParams({
                    sceneId: nextScene,
                    deviceId: SELECTED_DEVICE_SENTINEL,
                  });
                } else {
                  setDeviceId('');
                }
              }}
            />
            <span>跟随当前选中 3D 设备（$selectedDeviceId）</span>
          </label>
          <label>
            选择历史设备
            <select
              disabled={disabled}
              value={followSelected ? SELECTED_DEVICE_SENTINEL : historyDevices.some(item => item.id === deviceId) ? deviceId : ''}
              onChange={event => {
                if (!event.target.value) return;
                const nextScene = sceneDocument?.sceneId ?? sceneId;
                setSceneId(nextScene);
                setDeviceId(event.target.value);
                if (event.target.value === SELECTED_DEVICE_SENTINEL) {
                  commitStructuredParams({ sceneId: nextScene, deviceId: SELECTED_DEVICE_SENTINEL });
                }
              }}
            >
              <option value="">请选择场景设备…</option>
              <option value={SELECTED_DEVICE_SENTINEL}>跟随当前选中 3D 设备（$selectedDeviceId）</option>
              {historyDevices.map(item => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          {followSelected ? (
            <small className="dw-muted-hint">
              运行时自动按当前选中 3D 实体查询 SQLite 历史记录；未绑定设备时诚实展示空状态。
            </small>
          ) : (
            <label>
              设备标识（deviceId）
              <input
                disabled={disabled}
                value={deviceId}
                placeholder="如 DEV-AGV-01"
                onChange={event => setDeviceId(event.target.value)}
              />
            </label>
          )}
          <div className="dw-query-presets">
            {[
              { label: '最近 15 分钟', ms: 15 * 60 * 1000 },
              { label: '最近 1 小时', ms: 60 * 60 * 1000 },
              { label: '最近 24 小时', ms: 24 * 60 * 60 * 1000 },
            ].map(preset => (
              <button
                key={preset.label}
                type="button"
                disabled={disabled}
                onClick={() => {
                  const end = Date.now();
                  const start = end - preset.ms;
                  setStartUtcMs(start);
                  setEndUtcMsExclusive(end);
                  commitStructuredParams({ startUtcMs: start, endUtcMsExclusive: end });
                }}
              >
                {preset.label}
              </button>
            ))}
            {timeRange && timeRange.endUtcMsExclusive > timeRange.startUtcMs && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setStartUtcMs(timeRange.startUtcMs);
                  setEndUtcMsExclusive(timeRange.endUtcMsExclusive);
                  commitStructuredParams({
                    startUtcMs: timeRange.startUtcMs,
                    endUtcMsExclusive: timeRange.endUtcMsExclusive,
                  });
                }}
              >
                使用当前回溯范围
              </button>
            )}
          </div>
          <label>
            开始时间（UTC 毫秒）
            <input
              type="datetime-local"
              disabled={disabled}
              value={toDatetimeLocalValue(startUtcMs)}
              onChange={event => setStartUtcMs(fromDatetimeLocalValue(event.target.value))}
            />
          </label>
          <label>
            结束时间（UTC 毫秒）
            <input
              type="datetime-local"
              disabled={disabled}
              value={toDatetimeLocalValue(endUtcMsExclusive)}
              onChange={event => setEndUtcMsExclusive(fromDatetimeLocalValue(event.target.value))}
            />
          </label>
        </>
      )}

      <button type="button" disabled={disabled} onClick={() => commitStructuredParams()}>
        应用查询参数
      </button>

      <details className="dw-query-advanced">
        <summary>高级：原始参数 JSON</summary>
        <textarea disabled={disabled} value={text} rows={4} onChange={event => setText(event.target.value)} />
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            try {
              const params = JSON.parse(text);
              const result = DashboardDocumentSchema.shape.queries.element.safeParse({ ...query, params });
              if (!result.success) throw new Error(result.error.issues.map(issue => issue.message).join('；'));
              onSave(result.data);
              setError('');
            } catch (e) {
              setError(errorText(e));
            }
          }}
        >
          应用原始 JSON
        </button>
      </details>

      {error && <p role="alert">{error}</p>}
    </div>
  );
}

function conditionUsesVariable(condition: DashboardCondition | undefined, name: string): boolean {
  if (!condition) return false;
  if (condition.type === 'and' || condition.type === 'or') {
    return condition.conditions.some(item => conditionUsesVariable(item, name));
  }
  if (condition.type === 'not') return conditionUsesVariable(condition.condition, name);
  const uses = (source: { source: string; path?: string } | undefined) =>
    source?.source === 'variable' &&
    (source.path === name ||
      source.path?.startsWith(`${name}.`) ||
      source.path?.startsWith(`$.${name}`) ||
      source.path?.startsWith(`/${name}`));
  return !!(uses(condition.left) || uses(condition.right));
}

function OrganizationEditor({
  doc,
  disabled,
  onChange,
  onError,
}: {
  doc: DashboardDocument;
  disabled: boolean;
  onChange: (doc: DashboardDocument) => void;
  onError: (message: string) => void;
}) {
  const [groupName, setGroupName] = useState('');
  const [groupMode, setGroupMode] = useState<'normal' | 'exclusive'>('normal');
  const [variableName, setVariableName] = useState('');
  const [variableLabel, setVariableLabel] = useState('');
  const [variableType, setVariableType] = useState<'string' | 'number' | 'boolean'>('string');
  const [variableValue, setVariableValue] = useState('');
  const updateGroup = (group: DashboardDocument['groups'][number]) =>
    onChange({ ...doc, groups: doc.groups.map(item => (item.id === group.id ? group : item)) });

  function deleteGroup(group: DashboardDocument['groups'][number]) {
    const children = doc.groups.filter(item => item.parentId === group.id);
    const widgets = doc.widgets.filter(item => item.groupId === group.id);
    const rules = doc.rules.filter(rule => rule.actions.some(action => 'groupId' in action && action.groupId === group.id));
    if (children.length || widgets.length || rules.length) {
      onError(
        `不能删除组“${group.name}”：子组 ${children.map(item => item.name).join('、') || '无'}；组件 ${widgets.map(item => item.name).join('、') || '无'}；引用规则 ${rules.map(item => item.id).join('、') || '无'}。请先移除引用。`,
      );
      return;
    }
    if (window.confirm(`删除空组“${group.name}”？此操作可撤销。`)) {
      onChange({ ...doc, groups: doc.groups.filter(item => item.id !== group.id) });
    }
  }

  function deleteVariable(variable: DashboardDocument['variables'][number]) {
    const widgets = doc.widgets.filter(widget => conditionUsesVariable(widget.visibility.visibleWhen, variable.name));
    const rules = doc.rules.filter(
      rule =>
        conditionUsesVariable(rule.when, variable.name) ||
        rule.actions.some(
          action =>
            action.type === 'setVariable' &&
            (action.name === variable.name ||
              (action.value.source === 'variable' &&
                (action.value.path === variable.name ||
                  action.value.path.startsWith(`${variable.name}.`) ||
                  action.value.path.startsWith(`$.${variable.name}`) ||
                  action.value.path.startsWith(`/${variable.name}`)))),
        ),
    );
    if (widgets.length || rules.length) {
      onError(
        `不能删除变量“${variable.label}”：组件条件 ${widgets.map(item => item.name).join('、') || '无'}；引用规则 ${rules.map(item => item.id).join('、') || '无'}。请先移除引用。`,
      );
      return;
    }
    if (window.confirm(`删除变量“${variable.label}”？此操作可撤销。`)) {
      onChange({ ...doc, variables: doc.variables.filter(item => item.name !== variable.name) });
    }
  }

  function addVariable() {
    const raw =
      variableType === 'number'
        ? variableValue.trim()
          ? Number(variableValue)
          : Number.NaN
        : variableType === 'boolean'
          ? variableValue === 'true'
          : variableValue;
    const candidate = {
      name: variableName.trim(),
      label: variableLabel.trim(),
      valueType: variableType,
      defaultValue: raw,
    };
    const parsed = DashboardVariableSchema.safeParse(candidate);
    if (!parsed.success) {
      onError(parsed.error.issues.map(issue => issue.message).join('；'));
      return;
    }
    if (doc.variables.some(item => item.name === parsed.data.name)) {
      onError(`变量 ${parsed.data.name} 已存在。`);
      return;
    }
    onChange({ ...doc, variables: [...doc.variables, parsed.data] });
    setVariableName('');
    setVariableLabel('');
    setVariableValue('');
  }

  return (
    <details className="dw-collapsible">
      <summary className="dw-section-title">
        <h2>组件组与变量</h2>
        <span>{doc.groups.length + doc.variables.length}</span>
      </summary>
      <div className="dw-organize">
        <label>
          新组名称
          <input value={groupName} maxLength={200} disabled={disabled} onChange={event => setGroupName(event.target.value)} />
        </label>
        <label>
          组模式
          <select value={groupMode} disabled={disabled} onChange={event => setGroupMode(event.target.value as 'normal' | 'exclusive')}>
            <option value="normal">普通组</option>
            <option value="exclusive">互斥组</option>
          </select>
        </label>
        <button
          type="button"
          disabled={disabled || !groupName.trim() || doc.groups.length >= 200}
          onClick={() => {
            onChange({
              ...doc,
              groups: [...doc.groups, { id: id(), name: groupName.trim(), initialVisible: true, mode: groupMode }],
            });
            setGroupName('');
          }}
        >
          添加组
        </button>
        {doc.groups.map(group => (
          <div className="dw-query" key={group.id}>
            <strong>
              {group.name} · {group.mode === 'exclusive' ? '互斥' : '普通'}
            </strong>
            <label className="dw-inline">
              <input
                type="checkbox"
                checked={group.initialVisible}
                disabled={disabled}
                onChange={event => updateGroup({ ...group, initialVisible: event.target.checked })}
              />
              初始显示
            </label>
            {group.mode === 'exclusive' && (
              <label>
                默认组件
                <select
                  disabled={disabled}
                  value={group.defaultActiveWidgetId ?? ''}
                  onChange={event => {
                    const { defaultActiveWidgetId: _old, ...rest } = group;
                    updateGroup(event.target.value ? { ...rest, defaultActiveWidgetId: event.target.value } : rest);
                  }}
                >
                  <option value="">自动选择初始可见组件</option>
                  {doc.widgets
                    .filter(widget => widget.groupId === group.id)
                    .map(widget => (
                      <option value={widget.id} key={widget.id}>
                        {widget.name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <small>在组件属性检查器中设置所属分组。</small>
            <button type="button" disabled={disabled} onClick={() => deleteGroup(group)}>
              删除组
            </button>
          </div>
        ))}
        <hr />
        <label>
          变量标识
          <input
            value={variableName}
            maxLength={64}
            disabled={disabled}
            placeholder="如 selectedDevice"
            onChange={event => setVariableName(event.target.value)}
          />
        </label>
        <label>
          变量标签
          <input value={variableLabel} maxLength={200} disabled={disabled} onChange={event => setVariableLabel(event.target.value)} />
        </label>
        <label>
          变量类型
          <select
            disabled={disabled}
            value={variableType}
            onChange={event => {
              setVariableType(event.target.value as typeof variableType);
              setVariableValue('');
            }}
          >
            <option value="string">文本</option>
            <option value="number">数字</option>
            <option value="boolean">布尔值</option>
          </select>
        </label>
        <label>
          默认值
          {variableType === 'boolean' ? (
            <select disabled={disabled} value={variableValue || 'false'} onChange={event => setVariableValue(event.target.value)}>
              <option value="false">否</option>
              <option value="true">是</option>
            </select>
          ) : (
            <input
              disabled={disabled}
              type={variableType === 'number' ? 'number' : 'text'}
              value={variableValue}
              onChange={event => setVariableValue(event.target.value)}
            />
          )}
        </label>
        <button type="button" disabled={disabled || doc.variables.length >= 100} onClick={addVariable}>
          添加变量
        </button>
        {doc.variables.map(variable => (
          <div className="dw-query" key={variable.name}>
            <strong>
              {variable.label}（{variable.name}）
            </strong>
            <small>
              {variable.valueType} · 默认值 {JSON.stringify(variable.defaultValue)}
            </small>
            <button type="button" disabled={disabled} onClick={() => deleteVariable(variable)}>
              删除变量
            </button>
          </div>
        ))}
      </div>
    </details>
  );
}

interface CanvasProps {
  doc: DashboardDocument;
  preview: boolean;
  editable: boolean;
  isMultiPage?: boolean;
  activePageId?: 'master' | string | null;
  transparentCanvas?: boolean;
  passthrough?: boolean;
  catalogDragging?: boolean;
  hostAdapter?: DashboardTwinSceneHostAdapter | null;
  interaction: InteractionState | null;
  twinState: TwinSceneLinkState;
  selected: string | null;
  showGrid: boolean;
  snapToGrid: boolean;
  manualScale: number | null;
  interactiveViewport?: boolean;
  onManualScaleChange?: (nextScale: number | null) => void;
  onScaleMetricsChange?: (metrics: DashboardViewportScaleMetrics) => void;
  resetViewTick?: number;
  draggingCatalogRef: React.MutableRefObject<DashboardDefinition | null>;
  onSelect: (id: string | null) => void;
  onCommitLayout: (widgetId: string, rect: WidgetRect) => void;
  onDropWidget: (definition: DashboardDefinition, rect: WidgetRect) => void;
  onEvent: (widget: DashboardWidget, event: string, payload: unknown) => void;
  onCommand?: (payload: { widget: DashboardWidget; value: boolean | number }) => Promise<CommandResult>;
  onTwinStateChange: (updater: (prev: TwinSceneLinkState) => TwinSceneLinkState) => void;
  onNotice: (text: string) => void;
  states: Record<string, WorkspaceQueryState>;
  querySeriesByKey?: Readonly<Record<string, readonly TwinChartSeriesPoint[]>>;
}

function Canvas({
  doc,
  preview,
  editable,
  isMultiPage = false,
  activePageId = null,
  transparentCanvas = false,
  passthrough = false,
  catalogDragging = false,
  hostAdapter,
  interaction,
  twinState,
  selected,
  showGrid,
  snapToGrid,
  manualScale,
  interactiveViewport = false,
  onManualScaleChange,
  onScaleMetricsChange,
  resetViewTick = 0,
  draggingCatalogRef,
  onSelect,
  onCommitLayout,
  onDropWidget,
  onEvent,
  onCommand,
  onTwinStateChange,
  onNotice,
  states,
  querySeriesByKey,
}: CanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [activeTransform, setActiveTransform] = useState<ActiveTransform | null>(null);
  const [guides, setGuides] = useState<AlignGuide[]>([]);
  const [dropPreview, setDropPreview] = useState<DropPreviewState | null>(null);

  const visibleEditWidgets = useMemo(() => {
    if (!isMultiPage) return doc.widgets;
    if (activePageId === 'master') return doc.widgets.filter(widget => isMasterWidget(widget));
    return doc.widgets.filter(widget => isWidgetOnPage(widget, activePageId));
  }, [activePageId, doc.widgets, isMultiPage]);

  const docRef = useRef(doc);
  docRef.current = doc;
  const visibleEditWidgetsRef = useRef(visibleEditWidgets);
  visibleEditWidgetsRef.current = visibleEditWidgets;
  const snapToGridRef = useRef(snapToGrid);
  snapToGridRef.current = snapToGrid;

  useEffect(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && hostRef.current?.contains(focused) && focused.closest('[inert]')) {
      focused.blur();
      hostRef.current.focus();
    }
  }, [interaction]);

  // 切换预览或大屏文档时清理瞬态拖拽状态
  useEffect(() => {
    setActiveTransform(null);
    setGuides([]);
    setDropPreview(null);
  }, [preview, doc.dashboardId]);

  const startPointerInteraction = useCallback(
    (
      event: ReactPointerEvent<HTMLElement>,
      widget: DashboardWidget,
      mode: 'move' | 'resize',
      handle?: ResizeHandle,
    ) => {
      if (!editable || event.button !== 0) return;
      event.stopPropagation();
      onSelect(widget.id);

      if (widget.layout.locked) {
        if (mode === 'resize') onNotice(`组件「${widget.name}」已锁定，解锁后可调整尺寸。`);
        return;
      }

      const canvasEl = canvasRef.current;
      if (!canvasEl) return;
      const startCanvasRect = canvasEl.getBoundingClientRect();
      if (startCanvasRect.width <= 0 || startCanvasRect.height <= 0) return;

      const startPoint = clientToCanvasPoint(event.clientX, event.clientY, startCanvasRect, docRef.current.canvas);
      const initialRect: WidgetRect = {
        x: widget.layout.x,
        y: widget.layout.y,
        width: widget.layout.width,
        height: widget.layout.height,
      };
      let moved = false;
      let latestRect = initialRect;

      const handleMove = (moveEvent: PointerEvent) => {
        const liveCanvasEl = canvasRef.current;
        if (!liveCanvasEl) return;
        const rect = liveCanvasEl.getBoundingClientRect();
        const currentPoint = clientToCanvasPoint(moveEvent.clientX, moveEvent.clientY, rect, docRef.current.canvas);
        const deltaX = currentPoint.x - startPoint.x;
        const deltaY = currentPoint.y - startPoint.y;

        if (!moved && Math.hypot(deltaX, deltaY) < 2) {
          return;
        }
        moved = true;
        moveEvent.preventDefault();

        const disableSnap = moveEvent.altKey;
        if (mode === 'move') {
          const result = computeMoveLayout(
            initialRect,
            deltaX,
            deltaY,
            docRef.current.canvas,
            visibleEditWidgetsRef.current,
            widget.id,
            {
              gridSize: DEFAULT_GRID_SIZE,
              snapToGrid: !disableSnap && snapToGridRef.current,
              snapToGuides: !disableSnap,
            },
          );
          latestRect = result.rect;
          setActiveTransform({ widgetId: widget.id, mode: 'move', rect: result.rect });
          setGuides(result.guides);
        } else if (handle) {
          const nextRect = computeResizeLayout(initialRect, handle, deltaX, deltaY, docRef.current.canvas, {
            gridSize: DEFAULT_GRID_SIZE,
            snapToGrid: !disableSnap && snapToGridRef.current,
          });
          latestRect = nextRect;
          setActiveTransform({ widgetId: widget.id, mode: 'resize', handle, rect: nextRect });
          setGuides([]);
        }
      };

      const finish = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        setActiveTransform(null);
        setGuides([]);
        if (
          moved &&
          (latestRect.x !== initialRect.x ||
            latestRect.y !== initialRect.y ||
            latestRect.width !== initialRect.width ||
            latestRect.height !== initialRect.height)
        ) {
          onCommitLayout(widget.id, latestRect);
        }
      };

      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    },
    [editable, onCommitLayout, onNotice, onSelect],
  );

  const resolveDraggedDefinition = useCallback(
    (event: DragEvent<HTMLDivElement>): DashboardDefinition | null => {
      if (draggingCatalogRef.current) return draggingCatalogRef.current;
      const raw = event.dataTransfer.getData(DASHBOARD_WIDGET_DRAG_MIME);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw) as { type?: string; variant?: string };
        return DASHBOARD_REGISTRY.find(item => item.type === parsed.type && item.variant === parsed.variant) ?? null;
      } catch {
        return null;
      }
    },
    [draggingCatalogRef],
  );

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!editable) return;
      const hasMime =
        draggingCatalogRef.current !== null ||
        Array.from(event.dataTransfer.types).includes(DASHBOARD_WIDGET_DRAG_MIME);
      if (!hasMime) return;

      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';

      const canvasEl = canvasRef.current;
      const definition = resolveDraggedDefinition(event);
      if (!canvasEl || !definition) return;

      const point = clientToCanvasPoint(event.clientX, event.clientY, canvasEl.getBoundingClientRect(), doc.canvas);
      const size = defaultWidgetSize(definition.type, definition.variant, doc.canvas);
      const rect = computeDropRect(point, size, doc.canvas, {
        gridSize: DEFAULT_GRID_SIZE,
        snapToGrid: !event.altKey && snapToGrid,
      });
      setDropPreview({ definition, rect });
    },
    [doc.canvas, draggingCatalogRef, editable, resolveDraggedDefinition, snapToGrid],
  );

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDropPreview(null);
    }
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!editable) return;
      const definition = resolveDraggedDefinition(event);
      setDropPreview(null);
      draggingCatalogRef.current = null;
      if (!definition) return;

      event.preventDefault();
      const canvasEl = canvasRef.current;
      if (!canvasEl) return;

      const point = clientToCanvasPoint(event.clientX, event.clientY, canvasEl.getBoundingClientRect(), doc.canvas);
      const size = defaultWidgetSize(definition.type, definition.variant, doc.canvas);
      const rect = computeDropRect(point, size, doc.canvas, {
        gridSize: DEFAULT_GRID_SIZE,
        snapToGrid: !event.altKey && snapToGrid,
      });
      onDropWidget(definition, rect);
    },
    [doc.canvas, draggingCatalogRef, editable, onDropWidget, resolveDraggedDefinition, snapToGrid],
  );

  return (
    <DashboardCanvasViewport
      canvas={doc.canvas}
      mode={preview ? doc.canvas.fit : 'contain'}
      manualScale={preview ? null : manualScale}
      interactiveViewport={!preview && interactiveViewport}
      onManualScaleChange={onManualScaleChange}
      onScaleMetricsChange={onScaleMetricsChange}
      resetViewTick={resetViewTick}
      showGrid={!preview && showGrid}
      gridSize={DEFAULT_GRID_SIZE}
      dropActive={Boolean(dropPreview)}
      transparentCanvas={transparentCanvas}
      passthrough={passthrough}
      catalogDragging={catalogDragging}
      viewportRef={hostRef}
      canvasRef={canvasRef}
      label={preview ? '大屏预览画布' : '大屏编辑画布'}
      onCanvasPointerDown={event => {
        if (!preview && event.target === event.currentTarget) {
          onSelect(null);
        }
      }}
      onCanvasDragOver={handleDragOver}
      onCanvasDragLeave={handleDragLeave}
      onCanvasDrop={handleDrop}
    >
      {(preview ? doc.widgets : visibleEditWidgets).map(widget => {
        const visible = !preview || (!!interaction && isWidgetVisible(interaction, widget.id));
        const isMaster = isMultiPage && isMasterWidget(widget);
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
              querySeriesByKey?.[binding.queryId]?.length
            ) {
              data[slot] = querySeriesByKey[binding.queryId];
            } else {
              data[slot] = binding.fieldPath ? readJsonPath(state.data, binding.fieldPath) : state.data;
            }
          } catch (e) {
            issue ||= errorText(e);
          }
        }

        const isSelected = selected === widget.id && !preview;
        const isTransforming = activeTransform?.widgetId === widget.id;
        const liveRect = isTransforming ? activeTransform.rect : null;
        const displayRect = liveRect ?? widget.layout;
        const useHostPassthrough = Boolean(hostAdapter) && (transparentCanvas || passthrough);

        return (
          <DashboardWidgetFrame
            key={widget.id}
            widget={widget}
            appearance={doc.appearance}
            layoutOverride={liveRect}
            selected={isSelected}
            hidden={!visible}
            editable={editable}
            dragging={isTransforming}
            hostPassthrough={useHostPassthrough && widget.type === 'scene-viewport' && !issue}
            onPointerDown={event => startPointerInteraction(event, widget, 'move')}
            onClick={event => {
              if (!preview) {
                event.stopPropagation();
                onSelect(widget.id);
              } else if (
                event.target instanceof Element &&
                !event.target.closest('button, a, input, select, textarea, [role="button"], [tabindex]')
              ) {
                onEvent(widget, 'click', undefined);
              }
            }}
          >
            {!preview && (
              <div className="dw-widget-chrome">
                  <button
                  type="button"
                  className={`dw-widget-select${isMaster ? ' is-master' : ''}`}
                  onPointerDown={event => startPointerInteraction(event, widget, 'move')}
                  onClick={event => {
                    event.stopPropagation();
                    onSelect(widget.id);
                  }}
                  aria-label={`选择并拖拽 ${widget.name}${isMaster ? '（公共母版）' : ''}`}
                >
                  {isMaster && (
                    <span className="dw-master-badge" title="公共母版组件（全页常驻）">
                      母版
                    </span>
                  )}
                  {widget.layout.locked ? '🔒 ' : '⠿ '}
                  {widget.name}
                </button>
                {(isSelected || isTransforming) && (
                  <span className="dw-widget-coords" aria-hidden="true">
                    {Math.round(displayRect.x)}, {Math.round(displayRect.y)} · {Math.round(displayRect.width)}×
                    {Math.round(displayRect.height)}
                  </span>
                )}
              </div>
            )}
            {preview &&
              doc.rules.some(rule => rule.enabled && rule.sourceWidgetId === widget.id && rule.event === 'click') && (
                <button
                  type="button"
                  className="dw-widget-select"
                  onClick={event => {
                    event.stopPropagation();
                    onEvent(widget, 'click', undefined);
                  }}
                >
                  触发 {widget.name}
                </button>
              )}
            <div className="dw-widget-body">
              {issue ? (
                <div className="dw-data-issue" role="status">
                  {issue}
                </div>
              ) : (
                <DashboardWidgetRenderer
                  widget={widget}
                  data={resolveTwinLinkedWidgetData(widget, data, twinState)}
                  hostPassthrough={useHostPassthrough}
                  scene={
                    widget.type === 'scene-viewport' && !useHostPassthrough ? (
                      <TwinSceneCanvas
                        state={twinState}
                        interactive={preview}
                        onSelectNode={(_node, marker) => {
                          if (preview) {
                            onEvent(widget, 'selectDevice', marker);
                          }
                        }}
                        onSelectRegion={region => {
                          if (preview) {
                            onEvent(widget, 'change', region.id);
                          } else {
                            onTwinStateChange(prev => ({ ...prev, activeRegionId: region.id, patrolPlaying: false }));
                          }
                        }}
                        onLayerChange={(layerId, isLayerVisible) => {
                          if (preview) {
                            onEvent(widget, 'layerChange', { id: layerId, visible: isLayerVisible });
                          }
                        }}
                        onPatrolPlayingChange={playing => {
                          if (preview) {
                            onEvent(widget, 'playingChange', playing);
                          } else {
                            onTwinStateChange(prev => ({ ...prev, patrolPlaying: playing }));
                          }
                        }}
                      />
                    ) : undefined
                  }
                  controlValues={preview ? interaction?.controlValues[widget.id] : undefined}
                  onEvent={preview ? (event, payload) => onEvent(widget, event, payload) : undefined}
                  onCommand={preview && onCommand ? (w, value) => onCommand({ widget: w, value }) : undefined}
                />
              )}
            </div>
            {editable && isSelected && !widget.layout.locked && (
              <div className="dw-resize-layer">
                {RESIZE_HANDLES.map(handle => (
                  <span
                    key={handle}
                    role="presentation"
                    className={`dw-resize-handle is-${handle}`}
                    data-resize-handle={handle}
                    onPointerDown={event => startPointerInteraction(event, widget, 'resize', handle)}
                  />
                ))}
              </div>
            )}
          </DashboardWidgetFrame>
        );
      })}

      {/* 智能对齐参考线 */}
      {!preview &&
        guides.map((guide, idx) => (
          <div
            key={`${guide.orientation}-${guide.position}-${idx}`}
            className={`dw-align-guide is-${guide.orientation}`}
            style={
              guide.orientation === 'vertical'
                ? { left: guide.position, top: guide.start, height: Math.max(1, guide.end - guide.start) }
                : { top: guide.position, left: guide.start, width: Math.max(1, guide.end - guide.start) }
            }
          />
        ))}

      {/* 组件库拖入实时落点框 */}
      {!preview && dropPreview && (
        <div
          className="dw-drop-ghost"
          style={{
            left: dropPreview.rect.x,
            top: dropPreview.rect.y,
            width: dropPreview.rect.width,
            height: dropPreview.rect.height,
          }}
        >
          <strong>{dropPreview.definition.name}</strong>
          <span>
            {dropPreview.rect.x}, {dropPreview.rect.y} · {dropPreview.rect.width} × {dropPreview.rect.height}
          </span>
        </div>
      )}

      {/* 空画布拖放引导 */}
      {!preview && visibleEditWidgets.length === 0 && !dropPreview && (
        <div className="dw-canvas-empty-hint" aria-hidden="true">
          <strong>
            {isMultiPage && activePageId === 'master'
              ? '公共母版层：拖入全页常驻顶栏、标题或导航按钮'
              : isMultiPage
                ? '当前子页暂无组件，可从左侧组件库拖入或点击添加'
                : '从左侧组件库拖拽任意组件到此处'}
          </strong>
          <span>
            {isMultiPage && activePageId === 'master'
              ? '公共母版组件在所有子页保持常驻、切页零卸载'
              : '支持自由拖拽定位、八方向边角缩放、智能吸附对齐与键盘微调'}
          </span>
        </div>
      )}
    </DashboardCanvasViewport>
  );
}

export default function DashboardWorkspace({
  projectId,
  sessionId,
  readOnly,
  storage,
  adapters: externalAdapters,
  sceneDocument,
  onDirtyChange,
  presentationMode = 'studio',
  hostAdapter,
  timeCursorUtcMs,
  timeRange,
  simulationStatus,
  replayFrame,
  activeDashboardId,
  onActiveDashboardChange,
  onCommand,
  onExitPresentation,
  liveBackdrop = false,
  onExitLiveEdit,
  interactionPassthrough,
  onInteractionPassthroughChange,
}: DashboardWorkspaceProps) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [active, setActive] = useState<Record<string, string>>({});
  const [localPresentationMode, setLocalPresentationMode] = useState<DashboardPresentationMode>(presentationMode);
  const [localLiveBackdrop, setLocalLiveBackdrop] = useState<boolean>(Boolean(liveBackdrop));
  const [localPassthrough, setLocalPassthrough] = useState<boolean>(Boolean(interactionPassthrough));
  const [liveLeftOpen, setLiveLeftOpen] = useState<boolean>(false);
  const [liveRightOpen, setLiveRightOpen] = useState<boolean>(false);
  const [catalogDragging, setCatalogDragging] = useState<boolean>(false);

  useEffect(() => {
    setLocalPresentationMode(presentationMode);
  }, [presentationMode]);

  useEffect(() => {
    setLocalLiveBackdrop(Boolean(liveBackdrop));
  }, [liveBackdrop]);

  useEffect(() => {
    if (interactionPassthrough !== undefined) {
      setLocalPassthrough(Boolean(interactionPassthrough));
    }
  }, [interactionPassthrough]);

  const isLiveBackdrop = Boolean(liveBackdrop) || localLiveBackdrop;
  const effectivePassthrough = interactionPassthrough !== undefined ? Boolean(interactionPassthrough) : localPassthrough;

  const key = `${projectId}:${sessionId}`;
  const activeId = activeDashboardId !== undefined ? (activeDashboardId ?? undefined) : active[key];
  const draftKey = `${key}:${activeId ?? ''}`;
  const draft = drafts[draftKey];
  const doc = draft?.document;
  const dirty = !!draft && serialize(draft.document) !== draft.saved;

  const [list, setList] = useState<DashboardSummary[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [inspectorInvalid, setInspectorInvalid] = useState(false);
  const [preview, setPreview] = useState(() => !liveBackdrop && presentationMode === 'hud');
  const [interaction, setInteraction] = useState<InteractionState | null>(null);
  const [twinState, setTwinState] = useState<TwinSceneLinkState>(() => createTwinSceneLinkState(sceneDocument));
  const [localTimeCursor, setLocalTimeCursor] = useState<number | null>(null);
  const [states, setStates] = useState<Record<string, WorkspaceQueryState>>({});
  const [querySeriesByKey, setQuerySeriesByKey] = useState<Record<string, readonly TwinChartSeriesPoint[]>>({});
  const [autoSeriesByDevice, setAutoSeriesByDevice] = useState<Record<string, readonly TwinChartSeriesPoint[]>>({});
  const [autoTelemetryNotices, setAutoTelemetryNotices] = useState<Record<string, string>>({});
  const [autoHistoryRaw, setAutoHistoryRaw] = useState<{
    deviceKey: string;
    entityId: string | null;
    rawData: unknown;
  } | null>(null);
  const [newName, setNewName] = useState('');
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('全部');
  const [showGrid, setShowGrid] = useState(true);
  const [snapToGrid, setSnapToGrid] = useState(true);
  const [manualScale, setManualScale] = useState<number | null>(null);
  const [viewportMetrics, setViewportMetrics] = useState<DashboardViewportScaleMetrics>({
    effectiveScale: 1,
    fitScale: 1,
    isFit: true,
  });
  const [resetViewTick, setResetViewTick] = useState(0);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true);
  const [rightInspectorOpen, setRightInspectorOpen] = useState(true);
  const [directoryOpen, setDirectoryOpen] = useState(true);
  const [themePopoverOpen, setThemePopoverOpen] = useState(false);
  const [editPageTarget, setEditPageTarget] = useState<'master' | string | null>(null);
  const [renamingPageId, setRenamingPageId] = useState<string | null>(null);
  const [renamePageDraft, setRenamePageDraft] = useState('');
  const [deletingPageId, setDeletingPageId] = useState<string | null>(null);
  const preFocusSidebarsRef = useRef<{ left: boolean; right: boolean }>({ left: true, right: true });
  const themePopoverRef = useRef<HTMLDivElement | null>(null);
  const hadDocRef = useRef(false);
  const pendingSwitchPageIdRef = useRef<string | null>(null);

  const effectivePreview = isLiveBackdrop ? effectivePassthrough : preview;
  const disabled = readOnly || effectivePreview || busy;
  const editable = !disabled && !inspectorInvalid;

  const orderedPages = useMemo(() => (doc ? getOrderedDashboardPages(doc) : []), [doc]);
  const isMultiPage = orderedPages.length > 0;
  const activeEditPageId: 'master' | string | null = !isMultiPage
    ? null
    : editPageTarget === 'master'
      ? 'master'
      : editPageTarget && orderedPages.some(page => page.id === editPageTarget)
        ? editPageTarget
        : resolveInitialDashboardPageId(doc!);
  const activePreviewPageId = isMultiPage
    ? interaction?.activePageId ?? resolveInitialDashboardPageId(doc!)
    : null;
  const currentActivePageId: 'master' | string | null = effectivePreview ? activePreviewPageId : activeEditPageId;

  // 文档切换或撤销重做导致页面列表变化时，同步有效当前编辑页
  useEffect(() => {
    if (!doc || orderedPages.length === 0) {
      setEditPageTarget(null);
      setRenamingPageId(null);
      setDeletingPageId(null);
      pendingSwitchPageIdRef.current = null;
      return;
    }
    const pending = pendingSwitchPageIdRef.current;
    if (pending && orderedPages.some(page => page.id === pending)) {
      pendingSwitchPageIdRef.current = null;
      setEditPageTarget(pending);
      return;
    }
    setEditPageTarget(current => {
      if (current === 'master') return current;
      if (current && orderedPages.some(page => page.id === current)) return current;
      return resolveInitialDashboardPageId(doc);
    });
  }, [doc?.dashboardId, orderedPages]);

  // 无大屏时自动展开目录以便新建；首次打开大屏后自动收起目录把侧栏空间留给组件库
  useEffect(() => {
    const hasDoc = Boolean(doc);
    if (!hasDoc) {
      setDirectoryOpen(true);
    } else if (!hadDocRef.current) {
      setDirectoryOpen(false);
    }
    hadDocRef.current = hasDoc;
  }, [doc]);

  const isFocusCanvas = !leftSidebarOpen && !rightInspectorOpen;

  const toggleFocusCanvas = useCallback(() => {
    if (!isFocusCanvas) {
      preFocusSidebarsRef.current = { left: leftSidebarOpen, right: rightInspectorOpen };
      setLeftSidebarOpen(false);
      setRightInspectorOpen(false);
    } else {
      const prev = preFocusSidebarsRef.current;
      const restoreLeft = prev.left || !prev.right;
      const restoreRight = prev.right || !prev.left;
      setLeftSidebarOpen(restoreLeft);
      setRightInspectorOpen(restoreRight);
    }
  }, [isFocusCanvas, leftSidebarOpen, rightInspectorOpen]);

  const resetViewportFit = useCallback(() => {
    setManualScale(null);
    setResetViewTick(tick => tick + 1);
  }, []);

  const stepZoom = useCallback(
    (direction: 1 | -1) => {
      const current = manualScale ?? viewportMetrics.effectiveScale;
      if (direction > 0) {
        const next = ZOOM_STEPS.find(step => step > current + 0.015) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
        setManualScale(next);
      } else {
        let prev: number = ZOOM_STEPS[0];
        for (const step of ZOOM_STEPS) {
          if (step < current - 0.015) prev = step;
        }
        setManualScale(prev);
      }
    },
    [manualScale, viewportMetrics.effectiveScale],
  );

  // 点击主题画廊外部自动关闭
  useEffect(() => {
    if (!themePopoverOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (themePopoverRef.current && !themePopoverRef.current.contains(event.target as Node)) {
        setThemePopoverOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [themePopoverOpen]);

  useEffect(() => {
    if (!doc || preview) setThemePopoverOpen(false);
  }, [doc, preview]);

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
  const autoLoadAttemptedRef = useRef<Set<string>>(new Set());
  const prevHostSelectedRef = useRef<string | null>(hostAdapter?.selectedEntityId ?? null);
  const dashboardInitiatedSelectionRef = useRef<{ entityId: string | null; at: number } | null>(null);
  const presentationModeRef = useRef(localPresentationMode);
  presentationModeRef.current = localPresentationMode;
  const isLiveBackdropRef = useRef(isLiveBackdrop);
  isLiveBackdropRef.current = isLiveBackdrop;

  const setLivePassthrough = useCallback(
    (next: boolean) => {
      if (next && inspectorInvalid) {
        setMessage('请先应用、修正或取消属性面板草稿后再切换至 3D 操作模式。');
        return;
      }
      setLocalPassthrough(next);
      onInteractionPassthroughChange?.(next);
      if (next) {
        setSelected(null);
        const currentDoc = docRef.current;
        if (currentDoc) {
          const res = makeInteraction(currentDoc);
          if (res.state) setInteraction(res.state);
        }
      }
    },
    [inspectorInvalid, onInteractionPassthroughChange],
  );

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
  const effectiveSelectedId = hasHostAdapter ? hostSelectedEntityId : twinState.selectedDeviceId;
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
      mergeHostAdapterIntoTwinState(twinState, hostAdapter, {
        sceneDocument,
        timeCursorUtcMs: effectiveTimeCursor,
        timeRange,
        simulationStatus,
        replayFrame,
        dynamicSeriesByDevice: combinedDynamicSeries,
        telemetryNoticeByDevice: autoTelemetryNotices,
      }),
    [
      twinState,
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

  useEffect(() => {
    setTwinState(createTwinSceneLinkState(sceneDocument));
    setAutoSeriesByDevice({});
    setAutoTelemetryNotices({});
    setAutoHistoryRaw(null);
  }, [sceneDocument, projectId]);

  const hudStructureKey = useMemo(
    () =>
      doc
        ? JSON.stringify([
            doc.dashboardId,
            doc.widgets.map(w => [w.id, w.groupId, w.visibility]),
            doc.groups,
            doc.variables,
            doc.rules,
          ])
        : '',
    [doc],
  );

  useEffect(() => {
    if (!isLiveBackdrop && localPresentationMode === 'hud') {
      setPreview(true);
      const currentDoc = docRef.current;
      if (currentDoc) {
        const res = makeInteraction(currentDoc);
        if (res.state) setInteraction(res.state);
      }
    } else if (isLiveBackdrop && effectivePassthrough) {
      const currentDoc = docRef.current;
      if (currentDoc) {
        const res = makeInteraction(currentDoc);
        if (res.state) setInteraction(res.state);
      }
    }
  }, [isLiveBackdrop, effectivePassthrough, localPresentationMode, hudStructureKey]);

  useEffect(() => {
    if (!effectivePreview || !twinState.patrolPlaying || hasHostAdapter) return;
    const timer = window.setInterval(() => {
      setTwinState(prev => {
        if (!prev.patrolPlaying) return prev;
        const nextProgress = prev.patrolProgress + 0.025;
        return {
          ...prev,
          patrolProgress: nextProgress > 1 ? 0 : Number(nextProgress.toFixed(4)),
        };
      });
    }, 180);
    return () => window.clearInterval(timer);
  }, [effectivePreview, twinState.patrolPlaying, hasHostAdapter]);

  const draggingCatalogRef = useRef<DashboardDefinition | null>(null);
  const requestGeneration = useRef(0);
  const currentKey = useRef(key);
  currentKey.current = key;

  const hasDirty =
    inspectorInvalid || Object.values(drafts).some(item => serialize(item.document) !== item.saved || item.uncertain);
  useEffect(() => {
    onDirtyChange?.(hasDirty);
  }, [hasDirty, onDirtyChange]);
  useEffect(() => () => {
    onDirtyChange?.(false);
  }, [onDirtyChange]);
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (hasDirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [hasDirty]);

  useEffect(() => {
    autoLoadAttemptedRef.current.clear();
    setList([]);
    setSelected(null);
    setPreview(!isLiveBackdropRef.current && presentationModeRef.current === 'hud');
    setInteraction(null);
    setMessage('');
    const generation = ++requestGeneration.current;
    storage.list(projectId).then(
      items => {
        if (generation === requestGeneration.current) {
          autoLoadAttemptedRef.current.clear();
          setList(items);
        }
      },
      error => {
        if (generation === requestGeneration.current) setMessage(`目录加载失败：${errorText(error)}`);
      },
    );
    return () => {
      requestGeneration.current++;
    };
  }, [projectId, sessionId, storage]);

  const queriesKey = JSON.stringify(doc ? [doc.sources, doc.queries] : []);
  useEffect(() => {
    if (!doc) {
      setStates({});
      setQuerySeriesByKey({});
      return;
    }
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
    // 主题和交互状态变化不会重建查询。
  }, [projectId, sessionId, queriesKey, externalAdapters]);

  // 动态跟随当前选中 3D 设备的查询解析与重订阅
  const timeRangeStart = timeRange?.startUtcMs ?? null;
  const timeRangeEnd = timeRange?.endUtcMsExclusive ?? null;
  useEffect(() => {
    const runtime = runtimeRef.current;
    const currentDoc = docRef.current;
    if (!runtime || !currentDoc) return;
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
      if (existing && existing.resolvedKey === resolvedKey) continue;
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

  const hasAutoSceneChartLink = useMemo(
    () => Boolean(doc?.widgets.some(w => w.type === 'scene-chart-link' && !Object.prototype.hasOwnProperty.call(w.bindings, 'data'))),
    [doc?.widgets],
  );
  useEffect(() => {
    autoSeriesHandleRef.current?.release();
    autoSeriesHandleRef.current = null;
    setAutoHistoryRaw(null);

    const runtime = runtimeRef.current;
    if (!runtime || !hasAutoSceneChartLink || !sceneDocument || !effectiveSelectedId || hasHostDirectSeries) return;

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
            query: `__auto_ws_chart_history_${deviceKey}`,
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
            query: `__auto_ws_chart_live_${binding.bindingId}`,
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
                  return { ...prev, [binding.deviceId]: updated, [binding.entityId]: updated };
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
      setMessage(`时间游标同步失败：${errorText(error)}`);
    }
  }, [effectiveTimeCursor]);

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
        matchesWorkspaceSelectionId(mergedTwinStateRef.current, initiated.entityId, hostSelectedEntityId);
      dashboardInitiatedSelectionRef.current = null;
      isExternal3DSelection = !echoedFromDashboard;
    }

    if (!effectivePreview || (!hasHostAdapter && simPlayback === null && effectiveTimeCursor == null)) return;
    const currentInteraction = interactionRef.current;
    if (!currentInteraction) {
      if (isExternal3DSelection && hostSelectedEntityId === null) {
        setTwinState(prev => (prev.selectedDeviceId === null ? prev : { ...prev, selectedDeviceId: null }));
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
        setTwinState(prev => (prev.selectedDeviceId === null ? prev : { ...prev, selectedDeviceId: null }));
        return;
      }

      const currentDoc = docRef.current;
      const sources = currentDoc ? findHostSelectDeviceRuleSources(currentDoc, nextState) : [];
      if (sources.length > 0) {
        const payload = buildHostSelectDevicePayload(
          mergedTwinStateRef.current,
          sceneDocRef.current,
          hostSelectedEntityId,
        );
        let transaction: InteractionTransaction = {
          id: id(),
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
            if (result.hostEffects?.length) collectedHostEffects.push(...result.hostEffects);
          } else if (result.diagnostics.length > 0) {
            setMessage(`三维联动规则执行失败：${result.diagnostics.map(item => item.message).join('；')}`);
          }
        }
        if (dispatchedAny || varsChanged) setInteraction(nextState);
        if (dispatchedAny) {
          setTwinState(prev => syncTwinStateFromVariables(prev, nextState));
          if (collectedHostEffects.length > 0) {
            executeTwinHostEffects(collectedHostEffects, {
              hostAdapter: activeHost,
              twinState: mergedTwinStateRef.current,
              setTwinState,
              onTimeSeek: utcMs => setLocalTimeCursor(utcMs),
            });
          }
        }
        return;
      }
    }

    if (varsChanged) setInteraction(nextState);
  }, [effectivePreview, hasHostAdapter, hostSelectedEntityId, hostActiveRegionId, effectiveTimeCursor, simPlayback]);

  const catalogGroups = useMemo(() => {
    const unique = new Set<string>(['全部']);
    for (const item of DASHBOARD_REGISTRY) unique.add(item.group);
    return Array.from(unique);
  }, []);

  const definitions = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return DASHBOARD_REGISTRY.filter(item => {
      if (groupFilter !== '全部' && item.group !== groupFilter) return false;
      if (!keyword) return true;
      return `${item.name} ${item.group} ${item.type} ${item.variant}`.toLowerCase().includes(keyword);
    });
  }, [groupFilter, search]);

  const commit = useCallback(
    (next: DashboardDocument) => {
      if (!draft || readOnly || effectivePreview || busy || serialize(next) === serialize(draft.document)) return;
      setDrafts(current => ({
        ...current,
        [draftKey]: {
          ...current[draftKey],
          document: next,
          undo: [...current[draftKey].undo, current[draftKey].document].slice(-100),
          redo: [],
        },
      }));
    },
    [busy, draft, draftKey, effectivePreview, readOnly],
  );

  const commitTheme = useCallback(
    (themeId: DashboardThemeId) => {
      if (!draft || readOnly || busy || draft.document.appearance.themeId === themeId) return;
      const next: DashboardDocument = {
        ...draft.document,
        appearance: { ...draft.document.appearance, themeId },
      };
      setDrafts(current => {
        const activeDraft = current[draftKey];
        if (!activeDraft || activeDraft.document.appearance.themeId === themeId) return current;
        return {
          ...current,
          [draftKey]: {
            ...activeDraft,
            document: next,
            undo: [...activeDraft.undo, activeDraft.document].slice(-100),
            redo: [],
          },
        };
      });
    },
    [busy, draft, draftKey, readOnly],
  );

  const travel = useCallback(
    (direction: 'undo' | 'redo') => {
      if (!draft || readOnly || effectivePreview || busy || inspectorInvalid) return;
      const history = draft[direction];
      if (!history.length) return;
      const other = direction === 'undo' ? 'redo' : 'undo';
      setDrafts(current => ({
        ...current,
        [draftKey]: {
          ...draft,
          document: history[history.length - 1],
          [direction]: history.slice(0, -1),
          [other]: [...draft[other], draft.document],
        },
      }));
    },
    [busy, draft, draftKey, effectivePreview, inspectorInvalid, readOnly],
  );

  function mayLeave() {
    if (inspectorInvalid) {
      setMessage('属性面板存在未应用或无效草稿，请先应用、修正或取消。');
      return false;
    }
    return (
      (!dirty && !draft?.uncertain) ||
      window.confirm('当前大屏有未保存或待核对的草稿。离开后草稿仍保留在本工作区内，是否继续？')
    );
  }

  function accept(loaded: DashboardDocument, owner: string) {
    const parsed = DashboardDocumentSchema.safeParse(loaded);
    if (!parsed.success || loaded.projectId !== owner) throw new Error('返回的大屏文档无效或不属于当前项目');
    return parsed.data;
  }

  const openById = useCallback(async (dashboardId: string) => {
    const target = `${key}:${dashboardId}`;
    if (drafts[target]) {
      setActive(current => ({ ...current, [key]: dashboardId }));
      onActiveDashboardChange?.(dashboardId);
      setSelected(null);
      setPreview(localPresentationMode === 'hud');
      return;
    }
    setBusy(true);
    try {
      const loaded = accept(await storage.load(projectId, dashboardId), projectId);
      if (currentKey.current !== key) return;
      if (loaded.dashboardId !== dashboardId) throw new Error('返回的大屏 ID 不匹配');
      setDrafts(current => ({
        ...current,
        [target]: {
          document: loaded,
          saved: serialize(loaded),
          revision: loaded.revision,
          undo: [],
          redo: [],
          uncertain: false,
        },
      }));
      setActive(current => ({ ...current, [key]: dashboardId }));
      onActiveDashboardChange?.(dashboardId);
      setSelected(null);
      setPreview(localPresentationMode === 'hud');
      setMessage('');
    } catch (e) {
      setMessage(`打开失败：${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  }, [drafts, key, localPresentationMode, onActiveDashboardChange, projectId, storage]);

  useEffect(() => {
    if (!activeDashboardId || busy) return;
    const target = `${key}:${activeDashboardId}`;
    if (drafts[target] || autoLoadAttemptedRef.current.has(target)) return;
    autoLoadAttemptedRef.current.add(target);
    void openById(activeDashboardId);
  }, [activeDashboardId, busy, drafts, key, openById]);

  useEffect(() => {
    if (!isLiveBackdrop || busy || activeId || list.length === 0) return;
    const firstId = list[0].dashboardId;
    const target = `${key}:${firstId}`;
    if (drafts[target] || autoLoadAttemptedRef.current.has(target)) return;
    autoLoadAttemptedRef.current.add(target);
    void openById(firstId);
  }, [activeId, busy, drafts, isLiveBackdrop, key, list, openById]);

  async function open(item: DashboardSummary) {
    if (busy || !mayLeave()) return;
    autoLoadAttemptedRef.current.delete(`${key}:${item.dashboardId}`);
    await openById(item.dashboardId);
  }

  async function create() {
    const name = newName.trim();
    if (!name || name.length > 200 || readOnly || busy || !mayLeave()) return;
    setBusy(true);
    try {
      const loaded = accept(await storage.create(projectId, name), projectId);
      if (currentKey.current !== key) return;
      setDrafts(current => ({
        ...current,
        [`${key}:${loaded.dashboardId}`]: {
          document: loaded,
          saved: serialize(loaded),
          revision: loaded.revision,
          undo: [],
          redo: [],
          uncertain: false,
        },
      }));
      setActive(current => ({ ...current, [key]: loaded.dashboardId }));
      onActiveDashboardChange?.(loaded.dashboardId);
      setList(current => [...current, { dashboardId: loaded.dashboardId, name: loaded.name, revision: loaded.revision }]);
      setNewName('');
      setSelected(null);
      setPreview(localPresentationMode === 'hud');
      setMessage('');
    } catch (e) {
      setMessage(`新建失败或结果未知，请刷新目录核对：${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  const save = useCallback(async () => {
    if (!draft || !doc || readOnly || busy || draft.uncertain || inspectorInvalid) return;
    const parsed = DashboardDocumentSchema.safeParse(doc);
    if (!parsed.success) {
      setMessage(`保存前校验失败：${parsed.error.issues.map(issue => issue.message).join('；')}`);
      return;
    }
    setBusy(true);
    try {
      const result = accept(await storage.save(projectId, parsed.data, draft.revision), projectId);
      if (result.dashboardId !== doc.dashboardId || result.revision <= draft.revision) {
        throw new Error('保存结果的标识或版本无效');
      }
      setDrafts(current => ({
        ...current,
        [draftKey]: {
          ...current[draftKey],
          document: result,
          saved: serialize(result),
          revision: result.revision,
          uncertain: false,
        },
      }));
      if (currentKey.current === key) {
        setList(current =>
          current.map(item =>
            item.dashboardId === result.dashboardId
              ? { dashboardId: result.dashboardId, name: result.name, revision: result.revision }
              : item,
          ),
        );
        setMessage('已保存');
      }
    } catch (e) {
      setDrafts(current => ({ ...current, [draftKey]: { ...current[draftKey], uncertain: true } }));
      if (currentKey.current === key) {
        setMessage(`保存失败或结果未知：${errorText(e)}。草稿已保留，请重新读取核对后再保存。`);
      }
    } finally {
      setBusy(false);
    }
  }, [busy, doc, draft, draftKey, inspectorInvalid, key, projectId, readOnly, storage]);

  async function reconcile() {
    if (!draft || !doc || busy) return;
    setBusy(true);
    try {
      const remote = accept(await storage.load(projectId, doc.dashboardId), projectId);
      if (remote.dashboardId !== doc.dashboardId) throw new Error('返回的大屏 ID 不匹配');
      const same = serialize({ ...remote, revision: doc.revision }) === serialize(doc);
      if (same) {
        setDrafts(current => ({
          ...current,
          [draftKey]: {
            ...current[draftKey],
            document: remote,
            saved: serialize(remote),
            revision: remote.revision,
            uncertain: false,
          },
        }));
        setMessage('重读核对：远端内容与草稿一致。');
      } else {
        setMessage(`重读核对：远端版本 ${remote.revision} 与草稿不同。草稿保留，不能直接覆盖；可在确认后加载远端。`);
        if (window.confirm('远端内容与草稿不同。是否放弃当前草稿并加载远端版本？')) {
          setDrafts(current => ({
            ...current,
            [draftKey]: {
              document: remote,
              saved: serialize(remote),
              revision: remote.revision,
              undo: [],
              redo: [],
              uncertain: false,
            },
          }));
        }
      }
    } catch (e) {
      setMessage(`重读失败：${errorText(e)}。草稿仍保留。`);
    } finally {
      setBusy(false);
    }
  }

  const addWidget = useCallback(
    (definition: DashboardDefinition, customRect?: WidgetRect) => {
      if (inspectorInvalid) {
        setMessage('请先应用、修正或取消属性面板草稿。');
        return;
      }
      if (!doc || doc.widgets.length >= 1000) return;
      const props = createDashboardDefaultProps(definition.type, definition.variant);
      if (definition.type !== 'widget-state' && props.state === 'empty') delete props.state;
      const fallbackSize = defaultWidgetSize(definition.type, definition.variant, doc.canvas);
      const offset = (doc.widgets.length % 6) * 32;
      const rect: WidgetRect = customRect ?? {
        x: clampNumber(40 + offset, 0, Math.max(0, doc.canvas.width - fallbackSize.width)),
        y: clampNumber(40 + offset, 0, Math.max(0, doc.canvas.height - fallbackSize.height)),
        width: fallbackSize.width,
        height: fallbackSize.height,
      };
      const maxZ = doc.widgets.length ? Math.max(...doc.widgets.map(w => w.layout.zIndex)) : -1;
      const pageAssignment =
        isMultiPage && activeEditPageId && activeEditPageId !== 'master' ? { pageId: activeEditPageId } : {};
      const widget: DashboardWidget = {
        id: id(),
        type: definition.type,
        variant: definition.variant,
        componentVersion: 1,
        name: definition.name,
        ...pageAssignment,
        layout: {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          zIndex: clampNumber(maxZ + 1, -10000, 10000),
          locked: false,
        },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props,
        styleOverrides: {},
        bindings: {},
      };
      commit({ ...doc, widgets: [...doc.widgets, widget] });
      setSelected(widget.id);
    },
    [activeEditPageId, commit, doc, inspectorInvalid, isMultiPage],
  );

  const commitWidgetLayout = useCallback(
    (widgetId: string, rect: WidgetRect) => {
      if (!doc) return;
      commit({
        ...doc,
        widgets: doc.widgets.map(widget =>
          widget.id === widgetId
            ? {
                ...widget,
                layout: {
                  ...widget.layout,
                  x: rect.x,
                  y: rect.y,
                  width: rect.width,
                  height: rect.height,
                },
              }
            : widget,
        ),
      });
    },
    [commit, doc],
  );

  const duplicateSelected = useCallback(() => {
    if (inspectorInvalid) {
      setMessage('请先应用、修正或取消属性面板草稿。');
      return;
    }
    if (!doc || !selected || doc.widgets.length >= 1000) return;
    const source = doc.widgets.find(item => item.id === selected);
    if (!source) return;
    const maxZ = Math.max(...doc.widgets.map(w => w.layout.zIndex));
    const cloned: DashboardWidget = {
      ...structuredClone(source),
      id: id(),
      name: `${source.name} 副本`.slice(0, 200).trim(),
      layout: {
        ...source.layout,
        x: clampNumber(source.layout.x + 20, 0, Math.max(0, doc.canvas.width - source.layout.width)),
        y: clampNumber(source.layout.y + 20, 0, Math.max(0, doc.canvas.height - source.layout.height)),
        zIndex: clampNumber(maxZ + 1, -10000, 10000),
        locked: false,
      },
    };
    commit({ ...doc, widgets: [...doc.widgets, cloned] });
    setSelected(cloned.id);
  }, [commit, doc, inspectorInvalid, selected]);

  const removeWidget = useCallback(
    (targetId?: string) => {
      const removeId = targetId ?? selected;
      if (inspectorInvalid) {
        setMessage('请先应用、修正或取消属性面板草稿。');
        return;
      }
      if (!doc || !removeId) return;
      const widget = doc.widgets.find(item => item.id === removeId);
      if (!widget) return;
      const rules = doc.rules.filter(
        rule => rule.sourceWidgetId === removeId || rule.actions.some(action => 'widgetId' in action && action.widgetId === removeId),
      );
      const groups = doc.groups.filter(group => group.defaultActiveWidgetId === removeId);
      if (rules.length || groups.length) {
        setMessage(
          `不能删除“${widget.name}”：相关规则 ${rules.map(rule => `${rule.event}（${rule.id}）`).join('、') || '无'}；默认组件组 ${groups.map(group => group.name).join('、') || '无'}。请先移除这些引用。`,
        );
        return;
      }
      if (window.confirm(`删除组件“${widget.name}”？此操作可撤销。`)) {
        commit({ ...doc, widgets: doc.widgets.filter(item => item.id !== removeId) });
        if (selected === removeId) setSelected(null);
      }
    },
    [commit, doc, inspectorInvalid, selected],
  );

  const adjustLayer = useCallback(
    (widgetId: string, action: 'front' | 'back' | 'forward' | 'backward') => {
      if (!doc) return;
      const nextZ = computeUpdatedZIndex(doc.widgets, widgetId, action);
      if (nextZ === null) return;
      commit({
        ...doc,
        widgets: doc.widgets.map(w => (w.id === widgetId ? { ...w, layout: { ...w.layout, zIndex: nextZ } } : w)),
      });
    },
    [commit, doc],
  );

  const toggleLock = useCallback(
    (widgetId: string) => {
      if (!doc) return;
      commit({
        ...doc,
        widgets: doc.widgets.map(w =>
          w.id === widgetId ? { ...w, layout: { ...w.layout, locked: !w.layout.locked } } : w,
        ),
      });
    },
    [commit, doc],
  );

  const alignSelected = useCallback(
    (axis: 'center-x' | 'center-y') => {
      if (!doc || !selected) return;
      const target = doc.widgets.find(w => w.id === selected);
      if (!target || target.layout.locked) return;
      const rect: WidgetRect = {
        x:
          axis === 'center-x'
            ? Math.round(clampNumber((doc.canvas.width - target.layout.width) / 2, 0, doc.canvas.width))
            : target.layout.x,
        y:
          axis === 'center-y'
            ? Math.round(clampNumber((doc.canvas.height - target.layout.height) / 2, 0, doc.canvas.height))
            : target.layout.y,
        width: target.layout.width,
        height: target.layout.height,
      };
      commitWidgetLayout(target.id, rect);
    },
    [commitWidgetLayout, doc, selected],
  );

  const handleSelectPage = useCallback(
    (target: 'master' | string) => {
      if (!doc) return;
      if (effectivePreview) {
        if (target === 'master' || !interaction) return;
        const switched = switchInteractionPage(interaction, target, false);
        if (switched.diagnostics.length > 0) {
          setMessage(switched.diagnostics.map(item => item.message).join('；'));
          return;
        }
        setInteraction(switched.state);
        applyDashboardScenePreset(hostAdapter, doc, switched.state.activePageId, null, setTwinState);
        return;
      }
      if (inspectorInvalid) {
        setMessage('请先应用、修正或取消属性面板草稿。');
        return;
      }
      setEditPageTarget(target);
      setRenamingPageId(null);
      setDeletingPageId(null);
      if (selected) {
        const currentWidget = doc.widgets.find(w => w.id === selected);
        const stillVisible =
          currentWidget &&
          (target === 'master' ? isMasterWidget(currentWidget) : isWidgetOnPage(currentWidget, target));
        if (!stillVisible) setSelected(null);
      }
      if (target !== 'master') {
        applyDashboardScenePreset(hostAdapter, doc, target, null, setTwinState);
      }
    },
    [doc, effectivePreview, hostAdapter, inspectorInvalid, interaction, selected],
  );

  const enableMultiPage = useCallback(() => {
    if (!doc || disabled || inspectorInvalid) return;
    if ((doc.pages?.length ?? 0) > 0) return;
    const firstPageId = id();
    const firstPage: DashboardPage = { id: firstPageId, name: '总览页', order: 0 };
    commit({
      ...doc,
      pages: [firstPage],
      defaultPageId: firstPageId,
      widgets: doc.widgets.map(widget => ({ ...widget, pageId: firstPageId })),
    });
    setEditPageTarget(firstPageId);
    setMessage('已启用多页母版模式：原有组件已归入「总览页」，可切换至「公共母版」添加全页常驻组件。');
  }, [commit, disabled, doc, inspectorInvalid]);

  const addPage = useCallback(() => {
    if (!doc || disabled || inspectorInvalid) return;
    if (orderedPages.length >= MAX_DASHBOARD_PAGES) {
      setMessage(`单个大屏最多支持 ${MAX_DASHBOARD_PAGES} 个子页。`);
      return;
    }
    const existingNames = new Set(orderedPages.map(page => page.name));
    let index = orderedPages.length + 1;
    let candidate = `页面 ${index}`;
    while (existingNames.has(candidate)) {
      index += 1;
      candidate = `页面 ${index}`;
    }
    const normalized = orderedPages.map((page, idx) => ({ ...page, order: idx }));
    const newPage: DashboardPage = { id: id(), name: candidate, order: normalized.length };
    commit({
      ...doc,
      pages: [...normalized, newPage],
      ...(doc.defaultPageId ? {} : { defaultPageId: normalized[0]?.id ?? newPage.id }),
    });
    setEditPageTarget(newPage.id);
    setSelected(null);
    setDeletingPageId(null);
    setRenamingPageId(null);
  }, [commit, disabled, doc, inspectorInvalid, orderedPages]);

  const commitRenamePage = useCallback(
    (pageId: string, rawName: string) => {
      setRenamingPageId(null);
      if (!doc || disabled || inspectorInvalid || !doc.pages) return;
      const trimmed = rawName.trim();
      if (!trimmed || trimmed.length > 200) return;
      const target = doc.pages.find(page => page.id === pageId);
      if (!target || target.name === trimmed) return;
      commit({
        ...doc,
        pages: doc.pages.map(page => (page.id === pageId ? { ...page, name: trimmed } : page)),
      });
    },
    [commit, disabled, doc, inspectorInvalid],
  );

  const duplicatePage = useCallback(
    (pageId: string) => {
      if (!doc || disabled || inspectorInvalid) return;
      if (orderedPages.length >= MAX_DASHBOARD_PAGES) {
        setMessage(`单个大屏最多支持 ${MAX_DASHBOARD_PAGES} 个子页。`);
        return;
      }
      const sourceIndex = orderedPages.findIndex(page => page.id === pageId);
      if (sourceIndex < 0) return;
      const sourcePage = orderedPages[sourceIndex];
      const pageWidgets = doc.widgets.filter(widget => widget.pageId === pageId);
      if (doc.widgets.length + pageWidgets.length > 1000) {
        setMessage('复制该页后组件总数将超过 1000 上限，无法复制。');
        return;
      }
      const newPageId = id();
      const copiedPage: DashboardPage = {
        ...structuredClone(sourcePage),
        id: newPageId,
        name: `${sourcePage.name} 副本`.slice(0, 200).trim(),
      };
      const inserted = [...orderedPages];
      inserted.splice(sourceIndex + 1, 0, copiedPage);
      const nextPages = inserted.map((page, idx) => ({ ...page, order: idx }));
      const exclusiveGroupIds = new Set(doc.groups.filter(group => group.mode === 'exclusive').map(group => group.id));
      let nextZ = doc.widgets.length ? Math.max(...doc.widgets.map(w => w.layout.zIndex)) : -1;
      const clonedWidgets: DashboardWidget[] = pageWidgets.map(widget => {
        nextZ = clampNumber(nextZ + 1, -10000, 10000);
        const clone = structuredClone(widget);
        if (clone.groupId && exclusiveGroupIds.has(clone.groupId)) {
          delete clone.groupId;
        }
        return {
          ...clone,
          id: id(),
          pageId: newPageId,
          layout: { ...clone.layout, zIndex: nextZ },
        };
      });
      commit({
        ...doc,
        pages: nextPages,
        widgets: [...doc.widgets, ...clonedWidgets],
      });
      setEditPageTarget(newPageId);
      setSelected(null);
      setDeletingPageId(null);
      setMessage(`已复制页面「${sourcePage.name}」（含 ${clonedWidgets.length} 个页内组件）。`);
    },
    [commit, disabled, doc, inspectorInvalid, orderedPages],
  );

  const movePageOrder = useCallback(
    (pageId: string, delta: -1 | 1) => {
      if (!doc || disabled || inspectorInvalid) return;
      const index = orderedPages.findIndex(page => page.id === pageId);
      const targetIndex = index + delta;
      if (index < 0 || targetIndex < 0 || targetIndex >= orderedPages.length) return;
      const swapped = [...orderedPages];
      [swapped[index], swapped[targetIndex]] = [swapped[targetIndex], swapped[index]];
      commit({
        ...doc,
        pages: swapped.map((page, idx) => ({ ...page, order: idx })),
      });
    },
    [commit, disabled, doc, inspectorInvalid, orderedPages],
  );

  const setDefaultPage = useCallback(
    (pageId: string) => {
      if (!doc || disabled || inspectorInvalid) return;
      if (!orderedPages.some(page => page.id === pageId) || doc.defaultPageId === pageId) return;
      commit({ ...doc, defaultPageId: pageId });
      const target = orderedPages.find(page => page.id === pageId);
      if (target) setMessage(`已将「${target.name}」设为默认首页。`);
    },
    [commit, disabled, doc, inspectorInvalid, orderedPages],
  );

  const executeDeletePage = useCallback(
    (pageId: string, mode: 'move-to-master' | 'delete-widgets') => {
      if (!doc || disabled || inspectorInvalid) return;
      const targetPage = orderedPages.find(page => page.id === pageId);
      if (!targetPage) return;

      const switchRules = doc.rules.filter(rule =>
        rule.actions.some(action => action.type === 'switchPage' && action.pageId === pageId),
      );
      if (switchRules.length > 0) {
        setMessage(`无法删除「${targetPage.name}」：有 ${switchRules.length} 条联动规则的「切换子页」指向该页，请先修改或移除相关规则。`);
        setDeletingPageId(null);
        return;
      }

      const remainingPages = orderedPages
        .filter(page => page.id !== pageId)
        .map((page, idx) => ({ ...page, order: idx }));

      if (remainingPages.length === 0) {
        const anySwitchPageRules = doc.rules.filter(rule =>
          rule.actions.some(action => action.type === 'switchPage'),
        );
        if (anySwitchPageRules.length > 0) {
          setMessage(`无法回退至单页模式：仍有 ${anySwitchPageRules.length} 条规则包含「切换子页」动作，请先移除相关规则。`);
          setDeletingPageId(null);
          return;
        }
      }

      const pageWidgetIds = new Set(doc.widgets.filter(widget => widget.pageId === pageId).map(widget => widget.id));
      if (mode === 'delete-widgets' && pageWidgetIds.size > 0) {
        const blockingRules = doc.rules.filter(
          rule =>
            pageWidgetIds.has(rule.sourceWidgetId) ||
            rule.actions.some(action => 'widgetId' in action && pageWidgetIds.has(action.widgetId)),
        );
        const blockingGroups = doc.groups.filter(
          group => group.defaultActiveWidgetId && pageWidgetIds.has(group.defaultActiveWidgetId),
        );
        if (blockingRules.length > 0 || blockingGroups.length > 0) {
          setMessage(
            `不能连带删除「${targetPage.name}」的组件：有 ${blockingRules.length} 条规则与 ${blockingGroups.length} 个互斥组引用了页内组件。可改选“移入公共母版”或先解除引用。`,
          );
          return;
        }
      }

      const stripPageId = (widget: DashboardWidget): DashboardWidget => {
        const { pageId: _removed, ...rest } = widget;
        return rest;
      };

      if (remainingPages.length === 0) {
        const { pages: _p, defaultPageId: _d, ...docRest } = doc;
        const nextWidgets = (
          mode === 'delete-widgets'
            ? doc.widgets.filter(widget => !pageWidgetIds.has(widget.id))
            : doc.widgets
        ).map(stripPageId);
        commit({
          ...docRest,
          widgets: nextWidgets,
        });
        setEditPageTarget(null);
        setDeletingPageId(null);
        if (selected && !nextWidgets.some(w => w.id === selected)) setSelected(null);
        setMessage('已移除最后一个子页并回退为单页大屏（已清理多页与母版字段）。');
        return;
      }

      const nextWidgets =
        mode === 'delete-widgets'
          ? doc.widgets.filter(widget => !pageWidgetIds.has(widget.id))
          : doc.widgets.map(widget => (widget.pageId === pageId ? { ...widget, pageId: null } : widget));
      const nextDefaultPageId =
        doc.defaultPageId && remainingPages.some(page => page.id === doc.defaultPageId)
          ? doc.defaultPageId
          : remainingPages[0].id;
      commit({
        ...doc,
        pages: remainingPages,
        defaultPageId: nextDefaultPageId,
        widgets: nextWidgets,
      });
      setEditPageTarget(remainingPages[0].id);
      setDeletingPageId(null);
      if (selected && !nextWidgets.some(w => w.id === selected)) setSelected(null);
      setMessage(
        mode === 'delete-widgets'
          ? `已删除页面「${targetPage.name}」及页内 ${pageWidgetIds.size} 个组件（可撤销）。`
          : `已删除页面「${targetPage.name}」，${pageWidgetIds.size > 0 ? `原页内 ${pageWidgetIds.size} 个组件已移入公共母版` : '无页内组件受影响'}。`,
      );
    },
    [commit, disabled, doc, inspectorInvalid, orderedPages, selected],
  );

  function beginPreview() {
    if (inspectorInvalid) {
      setMessage('请先应用、修正或取消属性面板草稿。');
      return;
    }
    if (!doc) return;
    const requestedPage = isMultiPage && activeEditPageId && activeEditPageId !== 'master' ? activeEditPageId : null;
    const result = makeInteraction(doc, requestedPage);
    if (!result.state) {
      setMessage(`无法进入预览：${result.diagnostics.map(item => item.message).join('；')}`);
      return;
    }
    setInteraction(result.state);
    setTwinState(syncTwinStateFromVariables(createTwinSceneLinkState(sceneDocument), result.state));
    applyDashboardScenePreset(hostAdapter, doc, result.state.activePageId, null, setTwinState);
    setPreview(true);
    setDeletingPageId(null);
    setRenamingPageId(null);
    setMessage('预览为独立内存状态，不改变文档。');
  }

  function insertTwinLinkedSuite() {
    if (inspectorInvalid) {
      setMessage('请先应用、修正或取消属性面板草稿。');
      return;
    }
    if (!doc || disabled || doc.widgets.length + 6 > 1000) return;
    const oldIds = new Set(doc.widgets.map(w => w.id));
    const suite = buildTwinLinkedSuiteDocument(doc, id);
    const assignPageId = isMultiPage && activeEditPageId && activeEditPageId !== 'master' ? activeEditPageId : null;
    const nextDoc = assignPageId
      ? {
          ...suite.document,
          widgets: suite.document.widgets.map(w => (oldIds.has(w.id) ? w : { ...w, pageId: assignPageId })),
        }
      : suite.document;
    commit(nextDoc);
    setSelected(suite.primaryWidgetId);
    setMessage('已一键置入「三维数字孪生双向联动组合」（含三维视窗、图层控制、属性卡、联动趋势图、巡检控制条与告警列表）。');
  }

  function insertWarehouseTwinPreset() {
    if (inspectorInvalid) {
      setMessage('请先应用、修正或取消属性面板草稿。');
      return;
    }
    if (!doc || disabled || doc.widgets.length + 9 > 1000) return;
    const oldIds = new Set(doc.widgets.map(w => w.id));
    const suite = buildWarehouseTwinPresetDocument(doc, sceneDocument, id);
    const assignPageId = isMultiPage && activeEditPageId && activeEditPageId !== 'master' ? activeEditPageId : null;
    const nextDoc = assignPageId
      ? {
          ...suite.document,
          widgets: suite.document.widgets.map(w => (oldIds.has(w.id) ? w : { ...w, pageId: assignPageId })),
        }
      : suite.document;
    commit(nextDoc);
    setSelected(suite.primaryWidgetId);
    setMessage(
      sceneDocument
        ? '已基于当前场景的仓储实体、绑定与区域视角生成「仓储孪生预设」大屏。'
        : '当前未打开三维场景，已置入标准三维孪生联动套件。',
    );
  }

  function handleEvent(widget: DashboardWidget, event: string, payload: unknown) {
    if (widget.type === 'patrol-timeline' && widget.variant === 'history') {
      if (event === 'change' && typeof payload === 'number' && Number.isFinite(payload)) {
        const rounded = Math.round(payload);
        setLocalTimeCursor(rounded);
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
      setTwinState(prev => applyDashboardEventToTwinState(prev, widget, event, payload));
      return;
    }
    try {
      const value = payload === undefined ? null : copyJson(payload, { maxBytes: 65536, maxNodes: 10000, maxDepth: 32 });
      const result = dispatchInteraction(interaction, {
        sourceWidgetId: widget.id,
        event,
        fields: { value: value as InteractionValue },
        transaction: { id: id(), remaining: MAX_INTERACTION_BUDGET, visitedRuleIds: [] },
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
        setTwinState(prev => {
          const direct = applyDashboardEventToTwinState(prev, widget, event, payload);
          return variableChanged ? syncTwinStateFromVariables(direct, finalState) : direct;
        });
        executeTwinHostEffects(result.hostEffects, {
          hostAdapter,
          twinState: mergedTwinState,
          setTwinState,
          onTimeSeek: utcMs => setLocalTimeCursor(utcMs),
          onSwitchDashboard: (target: DashboardSwitchTarget) => {
            if (target.regionId) {
              hostAdapter?.switchRegionView(target.regionId);
            }
            if (doc && target.dashboardId === doc.dashboardId) {
              if (target.pageId && interactionRef.current) {
                const switched = switchInteractionPage(interactionRef.current, target.pageId, false);
                if (switched.diagnostics.length === 0) {
                  setInteraction(switched.state);
                  applyDashboardScenePreset(hostAdapter, doc, switched.state.activePageId, target.regionId ?? null, setTwinState);
                }
              }
              return;
            }
            const targetSummary = list.find(item => item.dashboardId === target.dashboardId);
            if (targetSummary) {
              pendingSwitchPageIdRef.current = target.pageId ?? null;
              void openById(targetSummary.dashboardId);
            } else {
              setMessage(`联动目标大屏（${target.dashboardId}）不在当前项目列表中。`);
            }
          },
        });
      } else {
        setTwinState(prev => applyDashboardEventToTwinState(prev, widget, event, payload));
        setMessage(`联动失败：${result.diagnostics.map(item => item.message).join('；')}`);
      }
    } catch (e) {
      setMessage(`事件数据无效：${errorText(e)}`);
    }
  }

  const selectedWidget = useMemo(() => doc?.widgets.find(item => item.id === selected) ?? null, [doc, selected]);
  const sortedLayers = useMemo(
    () => (doc ? [...doc.widgets].sort((a, b) => b.layout.zIndex - a.layout.zIndex) : []),
    [doc],
  );

  // 编辑态快捷键（微调位置、撤销重做、复制、删除、保存）
  useEffect(() => {
    if (!doc || effectivePreview) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableElement(event.target)) return;
      const mod = event.ctrlKey || event.metaKey;

      if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void save();
        return;
      }
      if (!isLiveBackdrop && mod && (event.key === '=' || event.key === '+')) {
        event.preventDefault();
        stepZoom(1);
        return;
      }
      if (!isLiveBackdrop && mod && event.key === '-') {
        event.preventDefault();
        stepZoom(-1);
        return;
      }
      if (!isLiveBackdrop && mod && event.key === '0') {
        event.preventDefault();
        resetViewportFit();
        return;
      }
      if (!isLiveBackdrop && mod && event.key === '1') {
        event.preventDefault();
        setManualScale(1);
        return;
      }
      if (event.key === 'Escape' && deletingPageId) {
        setDeletingPageId(null);
        return;
      }
      if (event.key === 'Escape' && themePopoverOpen) {
        setThemePopoverOpen(false);
        return;
      }
      if (disabled) return;
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        travel(event.shiftKey ? 'redo' : 'undo');
        return;
      }
      if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        travel('redo');
        return;
      }
      if (mod && event.key.toLowerCase() === 'd' && selected) {
        event.preventDefault();
        duplicateSelected();
        return;
      }
      if (event.key === 'Escape' && selected) {
        setSelected(null);
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selected) {
        event.preventDefault();
        removeWidget();
        return;
      }
      if (
        selectedWidget &&
        !selectedWidget.layout.locked &&
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)
      ) {
        event.preventDefault();
        const step = event.shiftKey ? DEFAULT_GRID_SIZE : 1;
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        commitWidgetLayout(selectedWidget.id, {
          x: clampNumber(selectedWidget.layout.x + dx, 0, Math.max(0, doc.canvas.width - selectedWidget.layout.width)),
          y: clampNumber(selectedWidget.layout.y + dy, 0, Math.max(0, doc.canvas.height - selectedWidget.layout.height)),
          width: selectedWidget.layout.width,
          height: selectedWidget.layout.height,
        });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    commitWidgetLayout,
    deletingPageId,
    disabled,
    doc,
    duplicateSelected,
    effectivePreview,
    isLiveBackdrop,
    removeWidget,
    resetViewportFit,
    save,
    selected,
    selectedWidget,
    stepZoom,
    themePopoverOpen,
    travel,
  ]);

  const isHud = !isLiveBackdrop && localPresentationMode === 'hud';
  const isSplit = !isLiveBackdrop && localPresentationMode === 'split';
  const exitLiveHandler = onExitLiveEdit ?? onExitPresentation;
  const activeThemeId: DashboardThemeId = doc?.appearance.themeId ?? 'azure';
  const liveThemeAttrs = isLiveBackdrop
    ? dashboardThemeAttributes(activeThemeId, doc?.appearance.motion ?? true, doc?.appearance.transparency ?? true)
    : undefined;

  const pageNameById = useMemo(() => new Map(orderedPages.map(page => [page.id, page.name])), [orderedPages]);
  const masterWidgetCount = useMemo(
    () => (doc ? doc.widgets.filter(widget => isMasterWidget(widget)).length : 0),
    [doc],
  );
  const pageWidgetCountById = useMemo(() => {
    const counts = new Map<string, number>();
    if (!doc) return counts;
    for (const widget of doc.widgets) {
      if (widget.pageId) counts.set(widget.pageId, (counts.get(widget.pageId) ?? 0) + 1);
    }
    return counts;
  }, [doc]);

  const activeSubPage = useMemo(
    () =>
      isMultiPage && currentActivePageId && currentActivePageId !== 'master'
        ? orderedPages.find(page => page.id === currentActivePageId) ?? null
        : null,
    [currentActivePageId, isMultiPage, orderedPages],
  );
  const activeSubPageIndex = activeSubPage ? orderedPages.findIndex(page => page.id === activeSubPage.id) : -1;
  const deletingPage = deletingPageId ? orderedPages.find(page => page.id === deletingPageId) ?? null : null;
  const deletingPageWidgetCount = deletingPage ? pageWidgetCountById.get(deletingPage.id) ?? 0 : 0;

  const pageBarElement = doc ? (
    <div
      className={`dw-page-bar${isMultiPage ? ' is-multi' : ' is-single'}${effectivePreview ? ' is-preview' : ''}`}
      role="region"
      aria-label="大屏多页与公共母版导航栏"
    >
      {!isMultiPage ? (
        <>
          <div className="dw-page-bar-left">
            <span className="dw-page-mode-pill">单页模式</span>
            {!effectivePreview && (
              <button
                type="button"
                className="dw-page-action-btn is-primary"
                disabled={disabled || inspectorInvalid}
                title="启用单文档多页与公共母版常驻层，现有组件自动归入首页（可撤销）"
                onClick={enableMultiPage}
              >
                + 启用多页母版
              </button>
            )}
          </div>
          <div className="dw-page-bar-meta">
            {doc.sceneBinding?.groupName && <span>分组：{doc.sceneBinding.groupName}</span>}
            {doc.sceneBinding?.sceneId && <span>已绑 3D 场景</span>}
            {!doc.sceneBinding && <span>未选中组件时可在右侧配置 3D 场景绑定</span>}
          </div>
        </>
      ) : (
        <>
          <div className="dw-page-tabs" role="tablist" aria-label="大屏子页与公共母版切换">
            {!effectivePreview && (
              <button
                type="button"
                role="tab"
                aria-selected={activeEditPageId === 'master'}
                className={`dw-page-tab is-master${activeEditPageId === 'master' ? ' is-active' : ''}`}
                title="公共母版层：组件在全部子页常驻显示且切页不卸载"
                onClick={() => handleSelectPage('master')}
              >
                <span>公共母版</span>
                <small>{masterWidgetCount}</small>
              </button>
            )}
            {orderedPages.map(page => {
              const isActive = currentActivePageId === page.id;
              const isDefault = doc.defaultPageId === page.id;
              const count = pageWidgetCountById.get(page.id) ?? 0;
              if (!effectivePreview && renamingPageId === page.id) {
                return (
                  <input
                    key={page.id}
                    aria-label="重命名子页"
                    className="dw-page-rename-input"
                    autoFocus
                    maxLength={200}
                    value={renamePageDraft}
                    onChange={event => setRenamePageDraft(event.target.value)}
                    onBlur={() => commitRenamePage(page.id, renamePageDraft)}
                    onKeyDown={event => {
                      if (event.key === 'Enter') commitRenamePage(page.id, renamePageDraft);
                      else if (event.key === 'Escape') setRenamingPageId(null);
                    }}
                  />
                );
              }
              return (
                <button
                  key={page.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`dw-page-tab${isActive ? ' is-active' : ''}`}
                  title={`${page.name}${isDefault ? '（默认首页）' : ''}${page.description ? ` · ${page.description}` : ''}${!effectivePreview ? '（双击重命名）' : ''}`}
                  onClick={() => handleSelectPage(page.id)}
                  onDoubleClick={() => {
                    if (effectivePreview || disabled || inspectorInvalid) return;
                    setRenamingPageId(page.id);
                    setRenamePageDraft(page.name);
                  }}
                >
                  {isDefault && <span className="dw-page-default-star" aria-label="默认页">★</span>}
                  <span className="dw-page-tab-name">{page.name}</span>
                  <small>{count}</small>
                </button>
              );
            })}
          </div>

          {!effectivePreview ? (
            <div className="dw-page-actions">
              <button
                type="button"
                className="dw-page-action-btn"
                disabled={disabled || inspectorInvalid || orderedPages.length >= MAX_DASHBOARD_PAGES}
                title={`新建子页（${orderedPages.length}/${MAX_DASHBOARD_PAGES}）`}
                onClick={addPage}
              >
                + 页
              </button>
              {activeSubPage && (
                <>
                  <button
                    type="button"
                    className="dw-page-action-btn"
                    disabled={disabled || inspectorInvalid}
                    title="重命名当前子页"
                    onClick={() => {
                      setRenamingPageId(activeSubPage.id);
                      setRenamePageDraft(activeSubPage.name);
                    }}
                  >
                    重命名
                  </button>
                  <button
                    type="button"
                    className="dw-page-action-btn"
                    disabled={disabled || inspectorInvalid || orderedPages.length >= MAX_DASHBOARD_PAGES}
                    title="复制当前子页及页内全部组件"
                    onClick={() => duplicatePage(activeSubPage.id)}
                  >
                    复制页
                  </button>
                  <button
                    type="button"
                    className="dw-page-action-btn"
                    disabled={disabled || inspectorInvalid || activeSubPageIndex <= 0}
                    aria-label="左移当前子页"
                    title="向左调整顺序"
                    onClick={() => movePageOrder(activeSubPage.id, -1)}
                  >
                    ◀
                  </button>
                  <button
                    type="button"
                    className="dw-page-action-btn"
                    disabled={disabled || inspectorInvalid || activeSubPageIndex >= orderedPages.length - 1}
                    aria-label="右移当前子页"
                    title="向右调整顺序"
                    onClick={() => movePageOrder(activeSubPage.id, 1)}
                  >
                    ▶
                  </button>
                  <button
                    type="button"
                    className={`dw-page-action-btn${doc.defaultPageId === activeSubPage.id ? ' is-toggled' : ''}`}
                    disabled={disabled || inspectorInvalid || doc.defaultPageId === activeSubPage.id}
                    title="将当前子页设为打开时的默认首页"
                    onClick={() => setDefaultPage(activeSubPage.id)}
                  >
                    {doc.defaultPageId === activeSubPage.id ? '★默认' : '设默认'}
                  </button>
                  <button
                    type="button"
                    className="dw-page-action-btn dw-danger-btn"
                    disabled={disabled || inspectorInvalid}
                    title={orderedPages.length === 1 ? '删除此页并回退为单页模式' : '删除当前子页'}
                    onClick={() => {
                      const count = pageWidgetCountById.get(activeSubPage.id) ?? 0;
                      if (count === 0 && orderedPages.length > 1) {
                        executeDeletePage(activeSubPage.id, 'move-to-master');
                      } else {
                        setDeletingPageId(activeSubPage.id);
                      }
                    }}
                  >
                    删页
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="dw-page-bar-meta">
              <span>预览切页 · 母版常驻 · 变量跨页共享</span>
            </div>
          )}

          {!effectivePreview && deletingPage && (
            <div className="dw-page-delete-popover" role="dialog" aria-label="确认删除子页">
              <span>
                删除「{deletingPage.name}」
                {orderedPages.length === 1 ? '（将回退为单页大屏）' : ''}
                {deletingPageWidgetCount > 0 ? `，页内含 ${deletingPageWidgetCount} 个组件：` : '？'}
              </span>
              <div className="dw-page-delete-actions">
                <button
                  type="button"
                  onClick={() => executeDeletePage(deletingPage.id, 'move-to-master')}
                >
                  {orderedPages.length === 1 ? '保留组件并退回单页' : '移入公共母版并删页'}
                </button>
                {deletingPageWidgetCount > 0 && (
                  <button
                    type="button"
                    className="dw-danger-btn"
                    onClick={() => executeDeletePage(deletingPage.id, 'delete-widgets')}
                  >
                    连带删除 {deletingPageWidgetCount} 个组件
                  </button>
                )}
                <button type="button" onClick={() => setDeletingPageId(null)}>
                  取消
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  ) : null;

  const sidebarSections = (
    <>
      <details
        className="dw-collapsible dw-sidebar-directory"
        open={directoryOpen}
        onToggle={event => setDirectoryOpen(event.currentTarget.open)}
      >
        <summary className="dw-section-title">
          <h2>大屏目录</h2>
          <span>{list.length}</span>
        </summary>
        <div className="dw-collapsible-body">
          <div className="dw-directory-list">
            {list.map(item => (
              <button
                className={`dw-directory-item ${item.dashboardId === activeId ? 'is-active' : ''}`}
                type="button"
                key={item.dashboardId}
                disabled={busy}
                onClick={() => open(item)}
              >
                <strong>{item.name}</strong>
                <small>v{item.revision}</small>
              </button>
            ))}
          </div>
          <div className="dw-create">
            <input
              aria-label="新建大屏名称"
              placeholder="输入新大屏名称"
              value={newName}
              maxLength={200}
              disabled={readOnly || busy}
              onChange={event => setNewName(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') void create();
              }}
            />
            <button type="button" disabled={readOnly || busy || !newName.trim()} onClick={create}>
              新建
            </button>
          </div>
        </div>
      </details>

      {doc && (
        <>
          <DashboardCatalogPanel
            className="dw-sidebar-catalog"
            definitions={definitions}
            catalogGroups={catalogGroups}
            groupFilter={groupFilter}
            onGroupFilterChange={setGroupFilter}
            search={search}
            onSearchChange={setSearch}
            canAdd={!disabled && doc.widgets.length < 1000}
            appearance={doc.appearance}
            canvasSize={doc.canvas}
            gridSize={DEFAULT_GRID_SIZE}
            onAddWidget={addWidget}
            onDragStartWidget={definition => {
              draggingCatalogRef.current = definition;
              setCatalogDragging(true);
            }}
            onDragEndWidget={() => {
              draggingCatalogRef.current = null;
              setCatalogDragging(false);
            }}
          />

          {isLiveBackdrop && (
            <section>
              <div className="dw-section-title">
                <h2>画布设置与微调</h2>
                <span>
                  {doc.canvas.width}×{doc.canvas.height}
                </span>
              </div>
              <div className="dw-live-canvas-settings">
                <label>
                  标题
                  <input
                    key={`${doc.dashboardId}-${doc.name}-live`}
                    defaultValue={doc.name}
                    disabled={disabled}
                    maxLength={200}
                    onBlur={event => {
                      const name = event.target.value.trim();
                      if (name && name !== doc.name) commit({ ...doc, name });
                      else event.target.value = doc.name;
                    }}
                  />
                </label>
                <label>
                  分辨率
                  <select
                    value={`${doc.canvas.width}x${doc.canvas.height}`}
                    disabled={disabled || inspectorInvalid}
                    onChange={event => {
                      const [w, h] = event.target.value.split('x').map(Number);
                      if (w && h) commit({ ...doc, canvas: { ...doc.canvas, width: w, height: h } });
                    }}
                  >
                    {CANVAS_PRESETS.map(preset => (
                      <option key={preset.label} value={`${preset.width}x${preset.height}`}>
                        {preset.label}
                      </option>
                    ))}
                    {!CANVAS_PRESETS.some(p => p.width === doc.canvas.width && p.height === doc.canvas.height) && (
                      <option value={`${doc.canvas.width}x${doc.canvas.height}`}>
                        自定义（{doc.canvas.width} × {doc.canvas.height}）
                      </option>
                    )}
                  </select>
                </label>
                <label>
                  发布适配
                  <select
                    value={doc.canvas.fit}
                    disabled={disabled || inspectorInvalid}
                    onChange={event =>
                      commit({
                        ...doc,
                        canvas: { ...doc.canvas, fit: event.target.value === 'cover' ? 'cover' : 'contain' },
                      })
                    }
                  >
                    <option value="contain">完整显示（留边）</option>
                    <option value="cover">铺满视口（居中裁切）</option>
                  </select>
                </label>
                <div className="dw-live-quick-ops">
                  <button type="button" disabled={!editable || !selectedWidget} onClick={duplicateSelected}>
                    复制
                  </button>
                  <button
                    type="button"
                    disabled={!editable || !selectedWidget || selectedWidget.layout.locked}
                    onClick={() => alignSelected('center-x')}
                  >
                    水平居中
                  </button>
                  <button
                    type="button"
                    disabled={!editable || !selectedWidget || selectedWidget.layout.locked}
                    onClick={() => alignSelected('center-y')}
                  >
                    垂直居中
                  </button>
                  <button
                    type="button"
                    disabled={!editable || !selectedWidget}
                    onClick={() => selectedWidget && adjustLayer(selectedWidget.id, 'front')}
                  >
                    置顶
                  </button>
                  <button
                    type="button"
                    disabled={!editable || !selectedWidget}
                    onClick={() => selectedWidget && adjustLayer(selectedWidget.id, 'back')}
                  >
                    置底
                  </button>
                  <button
                    type="button"
                    disabled={!editable || !selectedWidget}
                    onClick={() => selectedWidget && toggleLock(selectedWidget.id)}
                  >
                    {selectedWidget?.layout.locked ? '解锁' : '锁定'}
                  </button>
                  <button
                    type="button"
                    className="dw-danger-btn"
                    disabled={disabled || !selected}
                    onClick={() => removeWidget()}
                  >
                    删除
                  </button>
                </div>
              </div>
            </section>
          )}

          <details className="dw-collapsible dw-sidebar-layers">
            <summary className="dw-section-title">
              <h2>画布图层</h2>
              <span>{doc.widgets.length}</span>
            </summary>
            <div className="dw-collapsible-body">
              {sortedLayers.length === 0 ? (
                <p className="dw-muted-hint">画布暂无组件，可从上方组件库拖入或点击添加。</p>
              ) : (
                <div className="dw-layer-list">
                  {sortedLayers.map(widget => (
                    <div
                      key={widget.id}
                      className={`dw-layer-item${selected === widget.id ? ' is-active' : ''}`}
                    >
                      <button
                        type="button"
                        className="dw-layer-main"
                        onClick={() => {
                          if (inspectorInvalid && widget.id !== selected) {
                            setMessage('请先应用、修正或取消属性面板草稿。');
                            return;
                          }
                          if (isMultiPage && widget.pageId && activeEditPageId !== widget.pageId) {
                            setEditPageTarget(widget.pageId);
                          }
                          setSelected(widget.id);
                        }}
                      >
                        <strong>
                          {isMultiPage && (
                            <span className={`dw-layer-scope${isMasterWidget(widget) ? ' is-master' : ''}`}>
                              {isMasterWidget(widget) ? '母版' : pageNameById.get(widget.pageId ?? '') ?? '子页'}
                            </span>
                          )}
                          {widget.name}
                        </strong>
                        <small>
                          Z:{widget.layout.zIndex} · {Math.round(widget.layout.x)},{Math.round(widget.layout.y)} ·{' '}
                          {Math.round(widget.layout.width)}×{Math.round(widget.layout.height)}
                        </small>
                      </button>
                      <div className="dw-layer-actions">
                        <button
                          type="button"
                          disabled={disabled}
                          title={widget.layout.locked ? '解锁布局' : '锁定布局'}
                          onClick={() => toggleLock(widget.id)}
                        >
                          {widget.layout.locked ? '🔒' : '🔓'}
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          title="置于顶层"
                          onClick={() => adjustLayer(widget.id, 'front')}
                        >
                          ⤒
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </details>

          <OrganizationEditor doc={doc} disabled={disabled || inspectorInvalid} onChange={commit} onError={setMessage} />

          <details className="dw-collapsible">
            <summary className="dw-section-title">
              <h2>数据源与查询</h2>
              <span>{doc.queries.length}</span>
            </summary>
            <div className="dw-collapsible-body">
              <p>静态数据可用；桌面实时与本地历史需已有对应会话和权限。</p>
              <div className="dw-source-buttons">
                {(['desktop-mqtt', 'desktop-history'] as const)
                  .filter(kind => !!externalAdapters?.[kind])
                  .map(kind => (
                    <button
                      type="button"
                      key={kind}
                      disabled={disabled || doc.sources.length >= 100}
                      onClick={() =>
                        commit({
                          ...doc,
                          sources: [
                            ...doc.sources,
                            { id: id(), name: kind === 'desktop-mqtt' ? '桌面实时源' : '桌面本地历史', kind },
                          ],
                        })
                      }
                    >
                      添加{kind === 'desktop-mqtt' ? '实时源' : '历史源'}
                    </button>
                  ))}
                <button
                  type="button"
                  disabled={disabled || doc.sources.length >= 100}
                  onClick={() =>
                    commit({
                      ...doc,
                      sources: [...doc.sources, { id: id(), name: `静态数据源 ${doc.sources.length + 1}`, kind: 'static' }],
                    })
                  }
                >
                  添加静态源
                </button>
              </div>
              {doc.sources.map(source => (
                <div className="dw-source" key={source.id}>
                  <strong>{source.name}</strong>
                  <small>
                    {source.kind === 'static'
                      ? '静态'
                      : `${source.kind} · ${externalAdapters?.[source.kind] ? '可配置' : '未提供适配器'}`}
                  </small>
                  {source.kind === 'static' && (
                    <button
                      type="button"
                      disabled={disabled || doc.queries.length >= 500}
                      onClick={() =>
                        commit({
                          ...doc,
                          queries: [
                            ...doc.queries,
                            {
                              id: id(),
                              name: `查询 ${doc.queries.length + 1}`,
                              sourceId: source.id,
                              shape: 'scalar',
                              mode: 'static',
                              staticValue: null,
                            },
                          ],
                        })
                      }
                    >
                      添加查询
                    </button>
                  )}
                  {source.kind !== 'static' && externalAdapters?.[source.kind] && (
                    <button
                      type="button"
                      disabled={disabled || doc.queries.length >= 500}
                      onClick={() =>
                        commit({
                          ...doc,
                          queries: [
                            ...doc.queries,
                            {
                              id: id(),
                              name: `查询 ${doc.queries.length + 1}`,
                              sourceId: source.id,
                              shape: 'scalar',
                              mode: source.kind === 'desktop-mqtt' ? 'live' : 'history',
                              params: {},
                            },
                          ],
                        })
                      }
                    >
                      添加查询
                    </button>
                  )}
                  {doc.queries
                    .filter(query => query.sourceId === source.id)
                    .map(query =>
                      query.mode === 'static' ? (
                        <QueryEditor
                          key={query.id}
                          query={query}
                          disabled={disabled}
                          onSave={next => commit({ ...doc, queries: doc.queries.map(item => (item.id === next.id ? next : item)) })}
                        />
                      ) : (
                        <ExternalQueryEditor
                          key={query.id}
                          query={query}
                          disabled={disabled}
                          sceneDocument={sceneDocument}
                          timeRange={timeRange}
                          onSave={next => commit({ ...doc, queries: doc.queries.map(item => (item.id === next.id ? next : item)) })}
                        />
                      ),
                    )}
                </div>
              ))}
            </div>
          </details>
        </>
      )}
    </>
  );

  return (
    <TwinSceneHostProvider adapter={hostAdapter}>
      <DashboardLinkProvider hostAdapter={hostAdapter}>
        <div
          className={`dw-workspace${isLiveBackdrop ? ' is-live-backdrop' : ''}${isLiveBackdrop && effectivePassthrough ? ' is-scene-passthrough' : ''}${isHud ? ' is-hud' : ''}${isSplit ? ' is-split' : ''}`}
          data-testid={isLiveBackdrop ? 'dashboard-live-backdrop-workspace' : undefined}
          data-dashboard-theme={activeThemeId}
          {...liveThemeAttrs}
        >
          {isLiveBackdrop ? (
            <>
              <header className="dw-live-topbar" role="toolbar" aria-label="3D 背景透明直编工具条">
                <div className="dw-live-topbar-group">
                  <button
                    type="button"
                    className={liveLeftOpen && !effectivePassthrough ? 'is-toggled' : ''}
                    aria-expanded={liveLeftOpen && !effectivePassthrough}
                    disabled={effectivePassthrough}
                    onClick={() => setLiveLeftOpen(v => !v)}
                  >
                    ☰ 组件与目录
                  </button>
                  <select
                    aria-label="切换大屏"
                    className="dw-hud-select"
                    value={activeId ?? ''}
                    disabled={busy}
                    onChange={event => {
                      const targetItem = list.find(item => item.dashboardId === event.target.value);
                      if (targetItem) void open(targetItem);
                    }}
                  >
                    <option value="">选择大屏…</option>
                    {list.map(item => (
                      <option key={item.dashboardId} value={item.dashboardId}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                  {doc && (
                    <span className="dw-live-status-badge">
                      {readOnly ? '只读' : dirty ? '未保存' : '已保存'}
                      {draft?.uncertain ? ' · 待核对' : ''}
                    </span>
                  )}
                </div>

                <div className="dw-live-mode-switch" role="group" aria-label="画布与三维背景交互模式">
                  <button
                    type="button"
                    className={!effectivePassthrough ? 'is-active' : ''}
                    aria-pressed={!effectivePassthrough}
                    onClick={() => setLivePassthrough(false)}
                  >
                    编排卡片
                  </button>
                  <button
                    type="button"
                    className={effectivePassthrough ? 'is-active' : ''}
                    aria-pressed={effectivePassthrough}
                    onClick={() => setLivePassthrough(true)}
                  >
                    操作 3D 背景
                  </button>
                </div>

                <div className="dw-live-topbar-group">
                  {doc && (
                    <>
                      <button type="button" disabled={disabled || !draft?.undo.length} onClick={() => travel('undo')}>
                        撤销
                      </button>
                      <button type="button" disabled={disabled || !draft?.redo.length} onClick={() => travel('redo')}>
                        重做
                      </button>
                      {!effectivePassthrough && (
                        <>
                          <button
                            type="button"
                            className={showGrid ? 'is-toggled' : ''}
                            onClick={() => setShowGrid(v => !v)}
                          >
                            {showGrid ? '网格：开' : '网格：关'}
                          </button>
                          <button
                            type="button"
                            className={snapToGrid ? 'is-toggled' : ''}
                            onClick={() => setSnapToGrid(v => !v)}
                          >
                            {snapToGrid ? '吸附：10px' : '吸附：关'}
                          </button>
                          <button
                            type="button"
                            disabled={!editable || doc.widgets.length + 6 > 1000}
                            title="一键置入三维孪生联动套件"
                            onClick={insertTwinLinkedSuite}
                          >
                            + 三维孪生联动组
                          </button>
                          <button
                            type="button"
                            disabled={!editable || doc.widgets.length + 9 > 1000}
                            title="基于当前真实场景生成仓储孪生预设"
                            onClick={insertWarehouseTwinPreset}
                          >
                            + 仓储孪生预设
                          </button>
                        </>
                      )}
                      <select
                        aria-label="切换大屏主题"
                        className="dw-hud-select"
                        value={doc.appearance.themeId}
                        disabled={readOnly || busy}
                        onChange={event => {
                          if (isDashboardTheme(event.target.value)) {
                            commitTheme(event.target.value);
                          }
                        }}
                      >
                        {DASHBOARD_THEMES.map(theme => (
                          <option key={theme.id} value={theme.id}>
                            {theme.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className={liveRightOpen && !effectivePassthrough ? 'is-toggled' : ''}
                        aria-expanded={liveRightOpen && !effectivePassthrough}
                        disabled={effectivePassthrough}
                        onClick={() => setLiveRightOpen(v => !v)}
                      >
                        属性检查器{selectedWidget ? ` · ${selectedWidget.name.slice(0, 8)}` : ''}
                      </button>
                      {draft?.uncertain && (
                        <button type="button" disabled={busy} onClick={reconcile}>
                          重读核对
                        </button>
                      )}
                      <button
                        type="button"
                        className="dw-primary"
                        disabled={readOnly || busy || !dirty || draft?.uncertain || inspectorInvalid}
                        onClick={save}
                      >
                        保存大屏
                      </button>
                    </>
                  )}
                  {exitLiveHandler && (
                    <button type="button" onClick={exitLiveHandler}>
                      退出编排
                    </button>
                  )}
                </div>
              </header>

              {message && (
                <div className="dw-notice dw-live-notice" role="status">
                  {message}
                  <button type="button" aria-label="关闭提示" onClick={() => setMessage('')}>
                    ×
                  </button>
                </div>
              )}

              <div className="dw-live-stage">
                <main className="dw-live-canvas-stage">
                  {!doc ? (
                    <div className="dw-live-empty-card">
                      <span className="dw-eyebrow">LIVE 3D BACKDROP EDITOR</span>
                      <h2>在 3D 场景上直接编排大屏</h2>
                      <p>在下方新建大屏或展开左侧「组件与目录」选择已有大屏，空白区域可直接透视并操作底层三维场景。</p>
                      <div className="dw-create">
                        <input
                          aria-label="快速新建大屏名称"
                          placeholder="输入新大屏名称…"
                          value={newName}
                          maxLength={200}
                          disabled={readOnly || busy}
                          onChange={event => setNewName(event.target.value)}
                          onKeyDown={event => {
                            if (event.key === 'Enter') void create();
                          }}
                        />
                        <button type="button" className="dw-primary" disabled={readOnly || busy || !newName.trim()} onClick={create}>
                          新建大屏
                        </button>
                      </div>
                    </div>
                  ) : (
                    <DashboardSurface
                      background="transparent"
                      widgetUsesDroplet={doc.widgets.some(widget => widget.styleOverrides.themeId === 'droplet')}
                      theme={doc.appearance.themeId}
                      motion={doc.appearance.motion}
                      transparency={doc.appearance.transparency}
                      className="dw-surface"
                    >
                      <Canvas
                        doc={doc}
                        preview={effectivePassthrough}
                        editable={!effectivePassthrough && editable}
                        isMultiPage={isMultiPage}
                        activePageId={currentActivePageId}
                        transparentCanvas
                        passthrough
                        catalogDragging={!effectivePassthrough && catalogDragging}
                        hostAdapter={hostAdapter}
                        interaction={interaction}
                        twinState={mergedTwinState}
                        selected={effectivePassthrough ? null : selected}
                        showGrid={!effectivePassthrough && showGrid}
                        snapToGrid={snapToGrid}
                        manualScale={null}
                        draggingCatalogRef={draggingCatalogRef}
                        onSelect={next => {
                          if (effectivePassthrough) return;
                          if (inspectorInvalid && next !== selected) {
                            setMessage('请先应用、修正或取消属性面板草稿。');
                            return;
                          }
                          setSelected(next);
                        }}
                        onCommitLayout={commitWidgetLayout}
                        onDropWidget={(def, rect) => {
                          setCatalogDragging(false);
                          addWidget(def, rect);
                        }}
                        onEvent={handleEvent}
                        onCommand={onCommand}
                        onTwinStateChange={setTwinState}
                        onNotice={setMessage}
                        states={states}
                        querySeriesByKey={querySeriesByKey}
                      />
                      {(!effectivePassthrough || isMultiPage) && pageBarElement}
                    </DashboardSurface>
                  )}
                </main>

                {liveLeftOpen && !effectivePassthrough && (
                  <aside className="dw-sidebar dw-live-drawer dw-live-drawer-left" aria-label="组件库与大屏目录">
                    <div className="dw-live-drawer-header">
                      <strong>组件库与目录</strong>
                      <button type="button" aria-label="收起左侧面板" onClick={() => setLiveLeftOpen(false)}>
                        ×
                      </button>
                    </div>
                    <div className="dw-live-drawer-body">{sidebarSections}</div>
                  </aside>
                )}

                {liveRightOpen && !effectivePassthrough && doc && (
                  <div className="dw-live-drawer dw-live-drawer-right" aria-label="属性检查器浮层">
                    <div className="dw-live-drawer-header">
                      <strong>属性检查器</strong>
                      <button type="button" aria-label="收起右侧检查器" onClick={() => setLiveRightOpen(false)}>
                        ×
                      </button>
                    </div>
                    <div className="dw-live-drawer-body">
                      <DashboardInspector
                        document={doc}
                        widgetId={selected}
                        sceneDocument={sceneDocument}
                        activePageId={activeEditPageId}
                        availableDashboards={list}
                        onActivePageChange={handleSelectPage}
                        onChange={commit}
                        onInvalidChange={setInspectorInvalid}
                        disabled={disabled}
                      />
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : isHud ? (
            <header className="dw-hud-bar" role="toolbar" aria-label="大屏叠加控制条">
              <div className="dw-hud-bar-group">
                <span className="dw-hud-bar-title">{doc ? doc.name : '大屏 HUD 叠加层'}</span>
                <select
                  aria-label="切换大屏"
                  className="dw-hud-select"
                  value={activeId ?? ''}
                  disabled={busy}
                  onChange={event => {
                    const targetItem = list.find(item => item.dashboardId === event.target.value);
                    if (targetItem) void open(targetItem);
                  }}
                >
                  <option value="">选择大屏…</option>
                  {list.map(item => (
                    <option key={item.dashboardId} value={item.dashboardId}>
                      {item.name}
                    </option>
                  ))}
                </select>
                {doc && (
                  <select
                    aria-label="切换大屏主题"
                    className="dw-hud-select"
                    value={doc.appearance.themeId}
                    disabled={readOnly || busy}
                    onChange={event => {
                      if (isDashboardTheme(event.target.value)) {
                        commitTheme(event.target.value);
                      }
                    }}
                  >
                    {DASHBOARD_THEMES.map(theme => (
                      <option key={theme.id} value={theme.id}>
                        {theme.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div className="dw-hud-bar-group">
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => {
                      if (hostAdapter) {
                        setLocalLiveBackdrop(true);
                        setLocalPassthrough(false);
                        setPreview(false);
                      } else {
                        setLocalPresentationMode('studio');
                        setPreview(false);
                      }
                    }}
                  >
                    进入编排模式
                  </button>
                )}
                {onExitPresentation && (
                  <button type="button" onClick={onExitPresentation}>
                    关闭叠加
                  </button>
                )}
              </div>
            </header>
          ) : (
            <header className="dw-top" role="toolbar" aria-label="大屏设计工作台顶部操作栏">
              <div className="dw-top-left">
                <button
                  type="button"
                  className={`dw-panel-toggle${leftSidebarOpen ? ' is-toggled' : ''}`}
                  aria-expanded={leftSidebarOpen}
                  aria-pressed={leftSidebarOpen}
                  title={leftSidebarOpen ? '折叠左侧组件库面板' : '展开左侧组件库面板'}
                  onClick={() => setLeftSidebarOpen(open => !open)}
                >
                  ☰ 组件库
                </button>

                {list.length > 0 && (
                  <select
                    aria-label="切换大屏"
                    className="dw-top-select"
                    value={activeId ?? ''}
                    disabled={busy}
                    onChange={event => {
                      const targetItem = list.find(item => item.dashboardId === event.target.value);
                      if (targetItem) void open(targetItem);
                    }}
                  >
                    <option value="">选择大屏…</option>
                    {list.map(item => (
                      <option key={item.dashboardId} value={item.dashboardId}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                )}

                {doc ? (
                  <>
                    {!preview ? (
                      <input
                        aria-label="大屏标题"
                        className="dw-top-title-input"
                        key={`${doc.dashboardId}-${doc.name}`}
                        defaultValue={doc.name}
                        disabled={disabled}
                        maxLength={200}
                        title="编辑当前大屏名称"
                        onBlur={event => {
                          const name = event.target.value.trim();
                          if (name && name !== doc.name) commit({ ...doc, name });
                          else event.target.value = doc.name;
                        }}
                        onKeyDown={event => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                        }}
                      />
                    ) : (
                      <strong className="dw-top-title-text">{doc.name}</strong>
                    )}
                    <span className={`dw-top-status${dirty ? ' is-dirty' : ''}`}>
                      {readOnly ? '只读' : dirty ? '未保存' : '已保存'}
                      {draft?.uncertain ? ' · 待核对' : ''}
                    </span>
                  </>
                ) : (
                  <strong className="dw-top-title-text">大屏设计工作台</strong>
                )}
              </div>

              <div className="dw-toolbar">
                {doc && (
                  <>
                    <div className="dw-theme-popover-wrap" ref={themePopoverRef}>
                      <select
                        aria-label="切换大屏主题"
                        className="dw-top-select dw-theme-select"
                        value={doc.appearance.themeId}
                        disabled={readOnly || busy}
                        onChange={event => {
                          if (isDashboardTheme(event.target.value)) {
                            commitTheme(event.target.value);
                          }
                        }}
                      >
                        {DASHBOARD_THEMES.map(theme => (
                          <option key={theme.id} value={theme.id}>
                            主题：{theme.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className={themePopoverOpen ? 'is-toggled' : ''}
                        aria-expanded={themePopoverOpen}
                        title="展开全部 9 套视觉主题色板"
                        disabled={readOnly || busy}
                        onClick={() => setThemePopoverOpen(open => !open)}
                      >
                        色板
                      </button>
                      {themePopoverOpen && (
                        <div className="dw-theme-popover" role="dialog" aria-label="选择视觉主题">
                          <div className="dw-theme-popover-header">
                            <strong>视觉主题（{DASHBOARD_THEMES.length} 套）</strong>
                            <button
                              type="button"
                              aria-label="关闭主题面板"
                              onClick={() => setThemePopoverOpen(false)}
                            >
                              ×
                            </button>
                          </div>
                          <div className="dw-theme">
                            <DashboardThemeSwitcher
                              value={doc.appearance.themeId}
                              disabled={readOnly || busy}
                              onChange={themeId => {
                                commitTheme(themeId);
                                setThemePopoverOpen(false);
                              }}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    <button type="button" disabled={disabled || !draft?.undo.length} onClick={() => travel('undo')}>
                      撤销
                    </button>
                    <button type="button" disabled={disabled || !draft?.redo.length} onClick={() => travel('redo')}>
                      重做
                    </button>
                    {preview ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const result = makeInteraction(doc);
                            setInteraction(result.state);
                            setTwinState(syncTwinStateFromVariables(createTwinSceneLinkState(sceneDocument), result.state));
                            if (!result.state) setMessage(result.diagnostics.map(item => item.message).join('；'));
                          }}
                        >
                          重置预览
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPreview(false);
                            setInteraction(null);
                          }}
                        >
                          返回编辑
                        </button>
                      </>
                    ) : (
                      <button type="button" onClick={beginPreview}>
                        预览
                      </button>
                    )}
                    {draft?.uncertain && (
                      <button type="button" disabled={busy} onClick={reconcile}>
                        重读核对
                      </button>
                    )}
                    <button
                      type="button"
                      className="dw-primary"
                      disabled={readOnly || busy || !dirty || draft?.uncertain || inspectorInvalid}
                      onClick={save}
                    >
                      保存
                    </button>
                    <span className="dw-top-divider" aria-hidden="true" />
                    <button
                      type="button"
                      className={`dw-panel-toggle${isFocusCanvas ? ' is-toggled' : ''}`}
                      aria-pressed={isFocusCanvas}
                      title={isFocusCanvas ? '恢复折叠前的左右面板' : '专注画布：一键折叠左右双侧栏'}
                      onClick={toggleFocusCanvas}
                    >
                      {isFocusCanvas ? '退出专注' : '专注画布'}
                    </button>
                    <button
                      type="button"
                      className={`dw-panel-toggle${rightInspectorOpen ? ' is-toggled' : ''}`}
                      aria-expanded={rightInspectorOpen}
                      aria-pressed={rightInspectorOpen}
                      title={rightInspectorOpen ? '折叠右侧属性检查器' : '展开右侧属性检查器'}
                      onClick={() => setRightInspectorOpen(open => !open)}
                    >
                      属性
                    </button>
                  </>
                )}
                {onExitPresentation && (
                  <button type="button" onClick={onExitPresentation}>
                    关闭
                  </button>
                )}
              </div>
            </header>
          )}

          {!isLiveBackdrop && message && (
            <div className="dw-notice" role="status">
              {message}
              <button type="button" aria-label="关闭提示" onClick={() => setMessage('')}>
                ×
              </button>
            </div>
          )}

          {!isLiveBackdrop && (isHud ? (
            <main className="dw-main">
              {!doc ? (
                <div className="dw-empty">
                  <span>HUD OVERLAY</span>
                  <h2>暂无已打开的大屏</h2>
                  <p>请在上方选择大屏或进入编排模式创建仓储大屏。</p>
                </div>
              ) : (
                <DashboardSurface
                  background="transparent"
                  widgetUsesDroplet={doc.widgets.some(widget => widget.styleOverrides.themeId === 'droplet')}
                  theme={doc.appearance.themeId}
                  motion={doc.appearance.motion}
                  transparency={doc.appearance.transparency}
                  className="dw-surface"
                >
                  <Canvas
                    doc={doc}
                    preview
                    editable={false}
                    transparentCanvas
                    passthrough
                    hostAdapter={hostAdapter}
                    interaction={interaction}
                    twinState={mergedTwinState}
                    selected={null}
                    showGrid={false}
                    snapToGrid={false}
                    manualScale={null}
                    draggingCatalogRef={draggingCatalogRef}
                    onSelect={() => {}}
                    onCommitLayout={commitWidgetLayout}
                    onDropWidget={addWidget}
                    onEvent={handleEvent}
                    onCommand={onCommand}
                    onTwinStateChange={setTwinState}
                    onNotice={setMessage}
                    states={states}
                    querySeriesByKey={querySeriesByKey}
                  />
                </DashboardSurface>
              )}
            </main>
          ) : (
            <div
              className="dw-layout"
              data-left-open={leftSidebarOpen ? 'true' : 'false'}
              data-right-open={doc && rightInspectorOpen ? 'true' : 'false'}
            >
              <aside className="dw-sidebar" hidden={!leftSidebarOpen} aria-label="组件库与大屏目录">
                {sidebarSections}
              </aside>

              <main className="dw-main">
                {!doc ? (
                  <div className="dw-empty">
                    <span>WORKSPACE / 01</span>
                    <h2>从一张大屏开始</h2>
                    <p>选择已有大屏，或直接新建大屏配置后从组件库拖入组件搭建。</p>
                    <div className="dw-empty-create">
                      <input
                        aria-label="快速新建大屏名称"
                        placeholder="输入新大屏名称…"
                        value={newName}
                        maxLength={200}
                        disabled={readOnly || busy}
                        onChange={event => setNewName(event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Enter') void create();
                        }}
                      />
                      <button
                        type="button"
                        className="dw-primary"
                        disabled={readOnly || busy || !newName.trim()}
                        onClick={create}
                      >
                        新建大屏
                      </button>
                    </div>
                  </div>
                ) : (
                  <DashboardSurface
                    background={isSplit ? 'transparent' : 'atmosphere'}
                    widgetUsesDroplet={doc.widgets.some(widget => widget.styleOverrides.themeId === 'droplet')}
                    theme={doc.appearance.themeId}
                    motion={doc.appearance.motion}
                    transparency={doc.appearance.transparency}
                    className="dw-surface"
                  >
                    {!preview && (
                      <div className="dw-canvas-toolbar" role="toolbar" aria-label="画布设计工具条">
                        <div className="dw-toolbar-group">
                          <select
                            aria-label="画布分辨率"
                            className="dw-toolbar-select"
                            value={`${doc.canvas.width}x${doc.canvas.height}`}
                            disabled={disabled || inspectorInvalid}
                            onChange={event => {
                              const [w, h] = event.target.value.split('x').map(Number);
                              if (w && h) commit({ ...doc, canvas: { ...doc.canvas, width: w, height: h } });
                            }}
                          >
                            {CANVAS_PRESETS.map(preset => (
                              <option key={preset.label} value={`${preset.width}x${preset.height}`}>
                                {preset.width}×{preset.height}
                              </option>
                            ))}
                            {!CANVAS_PRESETS.some(p => p.width === doc.canvas.width && p.height === doc.canvas.height) && (
                              <option value={`${doc.canvas.width}x${doc.canvas.height}`}>
                                {doc.canvas.width}×{doc.canvas.height}
                              </option>
                            )}
                          </select>
                          <select
                            aria-label="发布适配方式"
                            className="dw-toolbar-select"
                            value={doc.canvas.fit}
                            disabled={disabled || inspectorInvalid}
                            onChange={event =>
                              commit({
                                ...doc,
                                canvas: { ...doc.canvas, fit: event.target.value === 'cover' ? 'cover' : 'contain' },
                              })
                            }
                          >
                            <option value="contain">留边适配</option>
                            <option value="cover">铺满裁切</option>
                          </select>
                          <button
                            type="button"
                            className={showGrid ? 'is-toggled' : ''}
                            aria-pressed={showGrid}
                            title={showGrid ? '隐藏画布背景网格（当前：开）' : '显示画布背景网格（当前：关）'}
                            onClick={() => setShowGrid(v => !v)}
                          >
                            网格
                          </button>
                          <button
                            type="button"
                            className={snapToGrid ? 'is-toggled' : ''}
                            aria-pressed={snapToGrid}
                            title={`拖动与缩放 10px 网格吸附（当前：${snapToGrid ? '开' : '关'}；拖动时按住 Alt 可临时自由微调）`}
                            onClick={() => setSnapToGrid(v => !v)}
                          >
                            吸附
                          </button>
                          <button
                            type="button"
                            disabled={!editable || doc.widgets.length + 6 > 1000}
                            title="一键置入三维场景视窗、图层控制、属性卡、场景趋势联动、巡检漫游与告警列表并绑定双向联动规则"
                            onClick={insertTwinLinkedSuite}
                          >
                            + 孪生组
                          </button>
                          <button
                            type="button"
                            disabled={!editable || doc.widgets.length + 9 > 1000}
                            title="基于当前场景的仓储实体、MQTT 绑定、图层目录与区域视角自动生成仓储数字孪生预设"
                            onClick={insertWarehouseTwinPreset}
                          >
                            + 仓储预设
                          </button>
                        </div>

                        <div className="dw-toolbar-group">
                          <button type="button" disabled={!editable || !selectedWidget} onClick={duplicateSelected}>
                            复制
                          </button>
                          <button
                            type="button"
                            disabled={!editable || !selectedWidget || selectedWidget.layout.locked}
                            onClick={() => alignSelected('center-x')}
                          >
                            水平居中
                          </button>
                          <button
                            type="button"
                            disabled={!editable || !selectedWidget || selectedWidget.layout.locked}
                            onClick={() => alignSelected('center-y')}
                          >
                            垂直居中
                          </button>
                          <button
                            type="button"
                            disabled={!editable || !selectedWidget}
                            onClick={() => selectedWidget && adjustLayer(selectedWidget.id, 'front')}
                          >
                            置顶
                          </button>
                          <button
                            type="button"
                            disabled={!editable || !selectedWidget}
                            onClick={() => selectedWidget && adjustLayer(selectedWidget.id, 'back')}
                          >
                            置底
                          </button>
                          <button
                            type="button"
                            disabled={!editable || !selectedWidget}
                            onClick={() => selectedWidget && toggleLock(selectedWidget.id)}
                          >
                            {selectedWidget?.layout.locked ? '解锁' : '锁定'}
                          </button>
                          <button
                            type="button"
                            className="dw-danger-btn"
                            disabled={disabled || !selected}
                            onClick={() => removeWidget()}
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="dw-canvas-stage-wrap">
                      <Canvas
                        doc={doc}
                        preview={preview}
                        editable={editable}
                        isMultiPage={isMultiPage}
                        activePageId={currentActivePageId}
                        transparentCanvas={isSplit}
                        passthrough={isSplit && preview}
                        interactiveViewport={!preview}
                        hostAdapter={hostAdapter}
                        interaction={interaction}
                        twinState={mergedTwinState}
                        selected={selected}
                        showGrid={showGrid}
                        snapToGrid={snapToGrid}
                        manualScale={manualScale}
                        onManualScaleChange={setManualScale}
                        onScaleMetricsChange={setViewportMetrics}
                        resetViewTick={resetViewTick}
                        draggingCatalogRef={draggingCatalogRef}
                        onSelect={next => {
                          if (inspectorInvalid && next !== selected) {
                            setMessage('请先应用、修正或取消属性面板草稿。');
                            return;
                          }
                          setSelected(next);
                        }}
                        onCommitLayout={commitWidgetLayout}
                        onDropWidget={(def, rect) => {
                          setCatalogDragging(false);
                          addWidget(def, rect);
                        }}
                        onEvent={handleEvent}
                        onCommand={onCommand}
                        onTwinStateChange={setTwinState}
                        onNotice={setMessage}
                        states={states}
                        querySeriesByKey={querySeriesByKey}
                      />

                      {!preview && (
                        <div className="dw-viewport-hud" role="toolbar" aria-label="画布缩放与视图控制">
                          <span className="dw-viewport-meta">
                            {doc.canvas.width}×{doc.canvas.height} · {doc.widgets.length} 项
                          </span>
                          <span className="dw-viewport-divider" aria-hidden="true" />
                          <button
                            type="button"
                            className="dw-zoom-step-btn"
                            aria-label="缩小画布"
                            title="缩小（Ctrl/Cmd + - 或 Ctrl + 滚轮向下）"
                            onClick={() => stepZoom(-1)}
                          >
                            −
                          </button>
                          <select
                            aria-label="画布视图缩放"
                            className="dw-zoom-select"
                            value={manualScale === null ? 'fit' : String(manualScale)}
                            onChange={event => {
                              const raw = event.target.value;
                              if (raw === 'fit') {
                                resetViewportFit();
                              } else {
                                const parsed = Number(raw);
                                if (Number.isFinite(parsed) && parsed > 0) setManualScale(parsed);
                              }
                            }}
                          >
                            <option value="fit">
                              适配（{Math.round(viewportMetrics.fitScale * 100)}%）
                            </option>
                            {manualScale !== null && !ZOOM_OPTIONS.some(opt => opt.value === manualScale) && (
                              <option value={String(manualScale)}>
                                {Math.round(manualScale * 100)}%
                              </option>
                            )}
                            {ZOOM_OPTIONS.filter(opt => opt.value !== null).map(opt => (
                              <option key={opt.label} value={String(opt.value)}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="dw-zoom-step-btn"
                            aria-label="放大画布"
                            title="放大（Ctrl/Cmd + + 或 Ctrl + 滚轮向上）"
                            onClick={() => stepZoom(1)}
                          >
                            ＋
                          </button>
                          <button
                            type="button"
                            className={manualScale === null ? 'is-toggled' : ''}
                            aria-pressed={manualScale === null}
                            title="自适应填满视口并居中（Ctrl/Cmd + 0）"
                            onClick={resetViewportFit}
                          >
                            适配
                          </button>
                          <button
                            type="button"
                            className={manualScale === 1 ? 'is-toggled' : ''}
                            aria-pressed={manualScale === 1}
                            title="100% 原始像素查看（Ctrl/Cmd + 1）"
                            onClick={() => setManualScale(1)}
                          >
                            100%
                          </button>
                          <span
                            className="dw-viewport-hint"
                            title="按住 Ctrl/Cmd + 滚轮以光标为中心缩放；按住空格键 + 左键拖拽，或鼠标中键拖拽可平移画布"
                          >
                            空格/中键平移
                          </span>
                        </div>
                      )}
                    </div>
                    {pageBarElement}
                  </DashboardSurface>
                )}
              </main>

              {doc && (
                <aside className="dw-inspector-pane" hidden={!rightInspectorOpen} aria-label="组件属性检查器">
                  <DashboardInspector
                    document={doc}
                    widgetId={selected}
                    sceneDocument={sceneDocument}
                    activePageId={activeEditPageId}
                    availableDashboards={list}
                    onActivePageChange={handleSelectPage}
                    onChange={commit}
                    onInvalidChange={setInspectorInvalid}
                    disabled={disabled}
                  />
                </aside>
              )}
            </div>
      ))}
    </div>
    </DashboardLinkProvider>
    </TwinSceneHostProvider>
  );
}
