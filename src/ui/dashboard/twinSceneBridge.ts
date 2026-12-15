import {
  DashboardDocumentSchema,
  resolveDashboardPageScenePreset,
  type DashboardDocument,
  type DashboardQuery,
  type DashboardSwitchTarget,
  type DashboardWidget,
} from '../../shared/dashboard';
import {
  resolveReplayVisualState,
  type ReplayFrame,
} from '../../shared/replay';
import type { SimulationRuntimeStatus } from '../../shared/simulation';
import type {
  JsonValue,
  SceneDocument,
  TwinHighlightLevel,
} from '../../shared/types';
import {
  FACILITY_INFRA_SUBTYPE_LABELS,
  WAREHOUSE_CATEGORY_LABELS,
  WarehouseProfileSchema,
  type WarehouseCategory,
  type WarehouseProfile,
} from '../../shared/warehouse';
import {
  isWidgetVisible,
  type Action,
  type InteractionState,
} from './interaction-runtime';
import {
  mapGlobalMarkerToLocalSlot,
  type SceneMarker,
  type SpatialDevice,
  type SpatialLayer,
  type ViewportRectLike,
} from './extended-spatial';
import type { DashboardTwinSceneHostAdapter, TwinHostSeriesPoint } from './linkage';
import {
  DEFAULT_TWIN_LAYERS,
  DEFAULT_TWIN_NODES,
  DEFAULT_TWIN_PATROL_ROUTE,
  DEFAULT_TWIN_REGIONS,
  nodeToSceneMarker,
  visibleSceneMarkers,
  type TwinAlarmRecord,
  type TwinChartSeriesPoint,
  type TwinPatrolWaypoint,
  type TwinRegionView,
  type TwinSceneLinkState,
  type TwinSceneNode,
} from './TwinSceneCanvas';

export type {
  DashboardTwinSceneHostAdapter,
  TwinAlarmRecord,
  TwinChartSeriesPoint,
  TwinHostSeriesPoint,
  ViewportRectLike,
};
export { mapGlobalMarkerToLocalSlot };

/** 动态跟随当前选中 3D 设备的查询哨兵值（合法通过 `DashboardQuerySchema.params.deviceId` 的字符串校验）。 */
export const SELECTED_DEVICE_SENTINEL = '$selectedDeviceId' as const;

export function isSelectedDeviceQuery(query: Pick<DashboardQuery, 'mode' | 'params'>): boolean {
  return query.mode !== 'static' && query.params?.deviceId === SELECTED_DEVICE_SENTINEL;
}

export function inferPrimaryTelemetryFieldPath(entity?: SceneDocument['entities'][number] | null): string | null {
  const raw = entity?.parameters?.warehouse;
  if (!raw) return null;
  const parsed = WarehouseProfileSchema.safeParse(raw);
  if (!parsed.success) return null;
  switch (parsed.data.category) {
    case 'rack-storage':
      return 'occupancyPct';
    case 'conveyor-sorter':
      return 'speedMps';
    case 'robot-agv':
      return 'batteryPct';
    case 'sensor-gate':
      return 'itemsPerMin';
    case 'cargo-unit':
      return 'quantity';
    case 'facility-infra':
      if (parsed.data.subType === 'tank') return 'levelPct';
      if (parsed.data.subType === 'server-rack') return 'powerKw';
      return 'temperatureC';
  }
}

export type ResolvedDynamicQueryResult =
  | {
      status: 'resolved';
      params: Record<string, JsonValue>;
      resolvedDeviceId: string;
      resolvedEntityId: string | null;
    }
  | { status: 'unselected'; reason: string }
  | { status: 'unbound'; reason: string };

/**
 * 将 `deviceId === '$selectedDeviceId'` 的动态实时/历史查询解析为当前选中 3D 实体的真实参数。
 * 严格遵守数据诚实原则：未选中或无真实绑定时返回明确空状态原因，绝不猜测或伪造设备 ID。
 */
export function resolveDynamicQueryParams(
  query: Pick<DashboardQuery, 'mode' | 'params'>,
  options: {
    selectedEntityId?: string | null;
    selectedDeviceId?: string | null;
    sceneDocument?: SceneDocument | null;
    timeRange?: { startUtcMs: number; endUtcMsExclusive: number } | null;
  },
): ResolvedDynamicQueryResult {
  const selectedId =
    (typeof options.selectedEntityId === 'string' && options.selectedEntityId.trim()
      ? options.selectedEntityId.trim()
      : null) ??
    (typeof options.selectedDeviceId === 'string' && options.selectedDeviceId.trim()
      ? options.selectedDeviceId.trim()
      : null);

  if (!selectedId) {
    return { status: 'unselected', reason: '请先在三维场景中选择设备' };
  }

  const sceneDoc = options.sceneDocument ?? null;
  const sceneId = query.params?.sceneId?.trim() || sceneDoc?.sceneId || '';
  if (!sceneId) {
    return { status: 'unbound', reason: '当前未加载关联三维场景' };
  }

  const bindings = sceneDoc?.mqtt.bindings ?? [];
  const matchedBinding = bindings.find(b => b.entityId === selectedId || b.deviceId === selectedId) ?? null;

  if (query.mode === 'live') {
    if (!matchedBinding) {
      return { status: 'unbound', reason: '当前选中设备未绑定 MQTT 遥测' };
    }
    const entity = sceneDoc?.entities.find(e => e.entityId === matchedBinding.entityId) ?? null;
    const fieldPath = query.params?.fieldPath?.trim() || inferPrimaryTelemetryFieldPath(entity) || 'value';
    return {
      status: 'resolved',
      params: {
        sceneId,
        bindingId: matchedBinding.bindingId,
        deviceId: matchedBinding.deviceId,
        fieldPath,
      },
      resolvedDeviceId: matchedBinding.deviceId,
      resolvedEntityId: matchedBinding.entityId,
    };
  }

  if (query.mode === 'history') {
    const matchedSimRule =
      sceneDoc?.simulation?.rules.find(r => r.entityId === selectedId || r.deviceId === selectedId) ?? null;
    const deviceId = matchedBinding?.deviceId ?? matchedSimRule?.deviceId ?? null;
    const resolvedEntityId = matchedBinding?.entityId ?? matchedSimRule?.entityId ?? null;
    if (!deviceId) {
      return { status: 'unbound', reason: '当前选中设备未绑定遥测或历史记录' };
    }
    const startUtcMs = query.params?.startUtcMs ?? options.timeRange?.startUtcMs;
    const endUtcMsExclusive = query.params?.endUtcMsExclusive ?? options.timeRange?.endUtcMsExclusive;
    if (
      typeof startUtcMs !== 'number' ||
      typeof endUtcMsExclusive !== 'number' ||
      !Number.isSafeInteger(startUtcMs) ||
      !Number.isSafeInteger(endUtcMsExclusive) ||
      startUtcMs >= endUtcMsExclusive
    ) {
      return { status: 'unbound', reason: '请先配置有效的历史查询时间范围' };
    }
    return {
      status: 'resolved',
      params: {
        sceneId,
        deviceId,
        startUtcMs,
        endUtcMsExclusive,
      },
      resolvedDeviceId: deviceId,
      resolvedEntityId,
    };
  }

  return { status: 'unbound', reason: '仅实时与历史查询支持动态跟随设备' };
}

function extractNumericFromLiveValue(candidate: unknown): number | null {
  if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
  if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
    const obj = candidate as Record<string, unknown>;
    for (const key of ['value', 'occupancyPct', 'levelPct', 'speedMps', 'temperatureC', 'powerKw', 'batteryPct', 'itemsPerMin', 'loadPct']) {
      if (typeof obj[key] === 'number' && Number.isFinite(obj[key])) return obj[key] as number;
    }
  }
  return null;
}

/**
 * 从单次 `desktop-mqtt` 实时观测对象中提取诚实时序样本点。
 * 冲突、过期或缺失数值一律记录为 `null`（图表断线），绝不伪造为 `0`。
 */
export function extractLiveNumericSample(raw: unknown): TwinChartSeriesPoint | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!('value' in obj) && !('receivedTimeUtcMs' in obj) && !('eventTimeUtcMs' in obj)) return null;
  const eventTs = typeof obj.eventTimeUtcMs === 'number' && Number.isFinite(obj.eventTimeUtcMs) ? obj.eventTimeUtcMs : null;
  const recvTs = typeof obj.receivedTimeUtcMs === 'number' && Number.isFinite(obj.receivedTimeUtcMs) ? obj.receivedTimeUtcMs : null;
  const ts = eventTs !== null && (recvTs === null || eventTs <= recvTs) ? eventTs : recvTs;
  if (ts === null) return null;
  const label = new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
  if (obj.conflicting === true || obj.expired === true) {
    return { label, value: null };
  }
  return { label, value: extractNumericFromLiveValue(obj.value) };
}

export function appendHonestSeriesSample(
  prev: readonly TwinChartSeriesPoint[] | undefined,
  sample: TwinChartSeriesPoint,
  maxPoints = 40,
): TwinChartSeriesPoint[] {
  const list = prev ? [...prev] : [];
  const last = list[list.length - 1];
  if (last && last.label === sample.label && last.value === sample.value) {
    return list;
  }
  list.push(sample);
  return list.length > maxPoints ? list.slice(list.length - maxPoints) : list;
}

/**
 * 为外部 3D 网格点击事件构造可安全传入 `interaction-runtime` 的 `selectDevice` 载荷。
 * 同时兼容 `value.id`、`value.deviceId`、`value.entityId`、`value.label`、`value.name` 路径。
 */
export function buildHostSelectDevicePayload(
  twin: TwinSceneLinkState,
  sceneDocument: SceneDocument | null | undefined,
  selectedEntityId: string,
): Record<string, JsonValue> {
  const node =
    twin.nodes.find(n => n.entityId === selectedEntityId || n.id === selectedEntityId) ?? null;
  const entity =
    sceneDocument?.entities.find(e => e.entityId === selectedEntityId) ?? null;
  const binding =
    sceneDocument?.mqtt.bindings.find(b => b.entityId === selectedEntityId || b.deviceId === selectedEntityId) ?? null;
  const marker =
    twin.projectedMarkers?.find(m => m.entityId === selectedEntityId || m.deviceId === selectedEntityId) ?? null;

  const id = node?.id ?? binding?.deviceId ?? selectedEntityId;
  const deviceId = binding?.deviceId ?? node?.id ?? selectedEntityId;
  const entityId = node?.entityId ?? entity?.entityId ?? selectedEntityId;
  const name = node?.name ?? entity?.name ?? marker?.label ?? selectedEntityId;
  const label = marker?.label ?? name;

  const payload: Record<string, JsonValue> = {
    id,
    deviceId,
    entityId,
    name,
    label,
  };
  if (node?.status) payload.status = node.status;
  if (marker && Number.isFinite(marker.screenX) && Number.isFinite(marker.screenY)) {
    payload.x = marker.screenX;
    payload.y = marker.screenY;
  }
  return payload;
}

/**
 * 查找应响应外部 3D 网格直接点击的 `selectDevice` 规则来源组件 ID 列表：
 * 优先匹配当前可见且绑定了 `selectDevice` 规则的 `scene-viewport` 组件；若无，则兜底匹配其他可见的 `selectDevice` 规则来源组件。
 */
export function findHostSelectDeviceRuleSources(
  doc: Pick<DashboardDocument, 'widgets' | 'rules'>,
  interaction: InteractionState,
): string[] {
  const ruleSourceIds = new Set(
    doc.rules.filter(rule => rule.enabled && rule.event === 'selectDevice').map(rule => rule.sourceWidgetId),
  );
  if (ruleSourceIds.size === 0) return [];

  const viewportSources: string[] = [];
  const fallbackSources: string[] = [];
  for (const widget of doc.widgets) {
    if (!ruleSourceIds.has(widget.id)) continue;
    if (!isWidgetVisible(interaction, widget.id)) continue;
    if (widget.type === 'scene-viewport') {
      viewportSources.push(widget.id);
    } else {
      fallbackSources.push(widget.id);
    }
  }
  return viewportSources.length > 0 ? viewportSources : fallbackSources;
}

const DEFAULT_DEVICE_TRENDS: Readonly<Record<string, readonly TwinChartSeriesPoint[]>> = {
  'pump-1': [
    { label: '09:00', value: 33.4 },
    { label: '10:00', value: 34.1 },
    { label: '11:00', value: 35.0 },
    { label: '12:00', value: 35.8 },
    { label: '13:00', value: 36.2 },
    { label: '14:00', value: 35.9 },
  ],
  'fan-1': [
    { label: '09:00', value: 42.0 },
    { label: '10:00', value: 44.8 },
    { label: '11:00', value: 47.5 },
    { label: '12:00', value: 49.2 },
    { label: '13:00', value: 50.6 },
    { label: '14:00', value: 51.8 },
  ],
  'tower-1': [
    { label: '09:00', value: 29.8 },
    { label: '10:00', value: 29.1 },
    { label: '11:00', value: 28.9 },
    { label: '12:00', value: 28.6 },
    { label: '13:00', value: 28.5 },
    { label: '14:00', value: 28.4 },
  ],
  'sensor-1': [
    { label: '09:00', value: 295 },
    { label: '10:00', value: 302 },
    { label: '11:00', value: 308 },
    { label: '12:00', value: 312 },
    { label: '13:00', value: 309 },
    { label: '14:00', value: 310 },
  ],
};

export const DEFAULT_TWIN_ALARMS: readonly TwinAlarmRecord[] = [
  {
    id: 'alarm-fan-1',
    deviceId: 'fan-1',
    title: '二号变频排风机轴承高温告警',
    time: '14:05:20',
    status: 'error',
    source: '二号变频排风机',
    description: '实时轴承温度 51.8 °C，超过阈值 48.0 °C，请联动三维视口核查排风通道。',
  },
  {
    id: 'alarm-pump-1',
    deviceId: 'pump-1',
    title: '一号循环主泵出水压力波动预警',
    time: '13:42:10',
    status: 'warning',
    source: '一号循环主泵',
    description: '出水压力峰值 0.68 MPa，接近上限区间。',
  },
  {
    id: 'alarm-tower-1',
    deviceId: 'tower-1',
    title: '三号闭式冷却塔补水自检完成',
    time: '12:15:00',
    status: 'info',
    source: '三号闭式冷却塔',
    description: '补水液位 86%，运行负荷平稳。',
  },
];

function extractWarehouseProperties(
  profile: WarehouseProfile,
): Array<{ label: string; value: string | number | null }> {
  const props: Array<{ label: string; value: string | number | null }> = [
    { label: '仓储类别', value: WAREHOUSE_CATEGORY_LABELS[profile.category] },
  ];
  switch (profile.category) {
    case 'rack-storage':
      props.push(
        { label: '货架编码', value: profile.code },
        { label: '规格（排×列×层）', value: `${profile.rows}×${profile.bays}×${profile.levels}` },
        { label: '占用率', value: `${profile.occupancyPct}%` },
        { label: '最大承载', value: `${profile.maxLoadKg} kg` },
        { label: '温区', value: profile.tempZone },
        { label: '运行状态', value: profile.status },
      );
      break;
    case 'conveyor-sorter':
      if (profile.code) props.push({ label: '输送线编码', value: profile.code });
      props.push(
        { label: '线速', value: `${profile.speedMps} m/s` },
        { label: '负载率', value: `${profile.loadPct}%` },
        { label: '输送方向', value: profile.direction },
        { label: '运行状态', value: profile.status },
      );
      break;
    case 'robot-agv':
      if (profile.code) props.push({ label: '设备编码', value: profile.code });
      props.push(
        { label: '工位编码', value: profile.stationCode },
        { label: '作业模式', value: profile.mode },
        { label: '额定负载', value: `${profile.payloadKg} kg` },
        { label: '运行状态', value: profile.status },
      );
      if (profile.batteryPct !== undefined) props.push({ label: '电量', value: `${profile.batteryPct}%` });
      break;
    case 'sensor-gate':
      if (profile.code) props.push({ label: '门禁编码', value: profile.code });
      props.push(
        { label: '识别类型', value: profile.gateType },
        { label: '通行方向', value: profile.direction },
        { label: '吞吐率', value: `${profile.itemsPerMin} 件/分` },
        { label: '运行状态', value: profile.status },
      );
      break;
    case 'cargo-unit':
      props.push(
        { label: 'SKU', value: profile.sku },
        { label: '货物名称', value: profile.cargoName },
        { label: '数量', value: profile.quantity },
        { label: '单重', value: `${profile.weightKg} kg` },
        { label: '流转状态', value: profile.flowStatus },
      );
      break;
    case 'facility-infra':
      props.push({ label: '设施子类型', value: FACILITY_INFRA_SUBTYPE_LABELS[profile.subType] });
      if (profile.code) props.push({ label: '设施编码', value: profile.code });
      if (profile.status) props.push({ label: '运行状态', value: profile.status });
      if (profile.levelPct !== undefined) props.push({ label: '液位', value: `${profile.levelPct}%` });
      if (profile.capacityM3 !== undefined) props.push({ label: '容积', value: `${profile.capacityM3} m³` });
      if (profile.totalU !== undefined) props.push({ label: '机位占用', value: `${profile.usedU ?? 0}/${profile.totalU} U` });
      if (profile.powerKw !== undefined) props.push({ label: '功率', value: `${profile.powerKw} kW` });
      if (profile.doorOpenDeg !== undefined) props.push({ label: '柜门开角', value: `${profile.doorOpenDeg}°` });
      if (profile.temperatureC !== undefined) props.push({ label: '温度', value: `${profile.temperatureC} °C` });
      break;
  }
  return props;
}

function summarizeWarehouseStatus(profile: WarehouseProfile): { status: string; displayValue?: string } {
  switch (profile.category) {
    case 'rack-storage':
      return { status: profile.status, displayValue: `${profile.occupancyPct}%` };
    case 'conveyor-sorter':
      return { status: profile.status, displayValue: `${profile.speedMps} m/s` };
    case 'robot-agv':
      return {
        status: profile.status,
        displayValue: profile.batteryPct !== undefined ? `${profile.batteryPct}%` : `${profile.payloadKg} kg`,
      };
    case 'sensor-gate':
      return { status: profile.status, displayValue: `${profile.itemsPerMin}/min` };
    case 'cargo-unit':
      return { status: profile.flowStatus, displayValue: `${profile.quantity} 件` };
    case 'facility-infra':
      return {
        status: profile.status ?? 'normal',
        displayValue:
          profile.levelPct !== undefined
            ? `${profile.levelPct}%`
            : profile.powerKw !== undefined
              ? `${profile.powerKw} kW`
              : undefined,
      };
  }
}

function resolveNodeId(twin: TwinSceneLinkState, candidateId: string | null): string | null {
  if (!candidateId) return null;
  const matched = twin.nodes.find(n => n.id === candidateId || n.entityId === candidateId);
  return matched ? matched.id : candidateId;
}

function resolveEntityId(twin: TwinSceneLinkState, candidateId: string | null): string | null {
  if (!candidateId) return null;
  const matched = twin.nodes.find(n => n.id === candidateId || n.entityId === candidateId);
  return matched?.entityId ?? candidateId;
}

/**
 * 将宿主的三维场景文档（`SceneDocument`）转换为大屏数字孪生联动状态。
 * - 当 `sceneDoc == null` 时（独立预览 / `platform/web` 演示），提供园区演示状态并标记 `isDemoFallback: true`。
 * - 当 `sceneDoc != null` 时（真实项目场景，即使实体为空），严格遵循数据诚实性（`isDemoFallback: false`），绝不注入虚假园区节点、告警或趋势。
 */
export function createTwinSceneLinkState(sceneDoc?: SceneDocument | null): TwinSceneLinkState {
  if (!sceneDoc) {
    return {
      title: '数字孪生三维场景',
      isDemoFallback: true,
      selectedDeviceId: 'pump-1',
      activeRegionId: DEFAULT_TWIN_REGIONS[0].id,
      highlightedEntityId: null,
      highlightLevel: 'none',
      patrolProgress: 0,
      patrolPlaying: false,
      currentTimeUtcMs: null,
      timeRange: null,
      layers: DEFAULT_TWIN_LAYERS.map(layer => ({ ...layer })),
      nodes: DEFAULT_TWIN_NODES.map(node => ({ ...node })),
      regions: DEFAULT_TWIN_REGIONS.map(region => ({ ...region })),
      patrolRoute: DEFAULT_TWIN_PATROL_ROUTE.map(wp => ({ ...wp })),
      alarms: DEFAULT_TWIN_ALARMS.map(a => ({ ...a })),
      seriesByDevice: DEFAULT_DEVICE_TRENDS,
    };
  }

  const layers: SpatialLayer[] = sceneDoc.folders.map(folder => ({
    id: folder.folderId,
    label: folder.name,
    visible: folder.visible,
  }));

  const bindingByEntity = new Map(sceneDoc.mqtt.bindings.map(b => [b.entityId, b]));
  const supportedKinds = new Set(['box', 'sphere', 'cylinder', 'plane', 'poi', 'model']);
  const nodes: TwinSceneNode[] = [];

  for (const entity of sceneDoc.entities) {
    if (!supportedKinds.has(entity.kind)) continue;
    const binding = bindingByEntity.get(entity.entityId);
    const kind: TwinSceneNode['kind'] =
      entity.kind === 'sphere' || entity.kind === 'cylinder' || entity.kind === 'plane' || entity.kind === 'poi'
        ? entity.kind
        : 'box';
    const rawColor = typeof entity.parameters?.color === 'string' ? entity.parameters.color : undefined;
    const materialVariant =
      typeof entity.parameters?.materialVariant === 'string' && entity.parameters.materialVariant.trim()
        ? entity.parameters.materialVariant.trim()
        : null;
    const warehouseParsed = entity.parameters?.warehouse
      ? WarehouseProfileSchema.safeParse(entity.parameters.warehouse)
      : null;
    const warehouseProps = warehouseParsed?.success ? extractWarehouseProperties(warehouseParsed.data) : [];
    const warehouseSummary = warehouseParsed?.success ? summarizeWarehouseStatus(warehouseParsed.data) : null;

    const id = binding?.deviceId || entity.entityId;
    nodes.push({
      id,
      entityId: entity.entityId,
      name: entity.name,
      kind,
      layerId: entity.folderId ?? null,
      position: [...entity.transform.position] as [number, number, number],
      rotationQuaternion: [...entity.transform.rotationQuaternion] as [number, number, number, number],
      scale: [...entity.transform.scale] as [number, number, number],
      color: rawColor ?? '#38bdf8',
      status: warehouseSummary?.status ?? (binding ? '已绑定' : entity.visible ? '就绪' : '隐藏'),
      displayValue: warehouseSummary?.displayValue ?? (binding ? binding.deviceId : undefined),
      properties: [
        { label: '实体 ID', value: entity.entityId },
        { label: '图元类型', value: entity.kind },
        ...(materialVariant ? [{ label: '材质变体', value: materialVariant }] : []),
        ...warehouseProps,
        ...(binding
          ? [
              { label: '绑定设备', value: binding.deviceId },
              { label: 'MQTT 主题', value: binding.topic },
            ]
          : []),
      ],
    });
  }

  const regions: TwinRegionView[] = sceneDoc.regionViews.map(rv => ({
    id: rv.id,
    name: rv.name,
    position: [...rv.camera.position] as [number, number, number],
    target: [...rv.camera.target] as [number, number, number],
    fov: rv.camera.fov,
  }));

  const patrolEntities = sceneDoc.entities.filter(e => e.kind === 'patrol-route');
  const waypoints: TwinPatrolWaypoint[] = [];
  for (const pe of patrolEntities) {
    const rawWps = pe.parameters?.waypoints;
    if (Array.isArray(rawWps)) {
      for (const wp of rawWps) {
        if (
          wp &&
          typeof wp === 'object' &&
          !Array.isArray(wp) &&
          Array.isArray((wp as Record<string, unknown>).position) &&
          Array.isArray((wp as Record<string, unknown>).target)
        ) {
          const pos = (wp as Record<string, unknown>).position as number[];
          const tgt = (wp as Record<string, unknown>).target as number[];
          if (pos.length === 3 && tgt.length === 3) {
            waypoints.push({
              position: [pos[0], pos[1], pos[2]],
              target: [tgt[0], tgt[1], tgt[2]],
            });
          }
        }
      }
    }
  }

  return {
    title: '项目三维场景',
    isDemoFallback: false,
    selectedDeviceId: null,
    activeRegionId: regions[0]?.id ?? null,
    highlightedEntityId: null,
    highlightLevel: 'none',
    patrolProgress: 0,
    patrolPlaying: false,
    currentTimeUtcMs: null,
    timeRange: null,
    layers,
    nodes,
    regions,
    patrolRoute: waypoints.length > 1 ? waypoints : [],
    alarms: [],
    seriesByDevice: {},
  };
}

function formatReplayProperties(value: JsonValue | null): Array<{ label: string; value: string | number | null }> {
  if (value === null || value === undefined) return [];
  if (typeof value !== 'object' || Array.isArray(value)) {
    return [{ label: '回放状态值', value: typeof value === 'number' || typeof value === 'string' ? value : String(value) }];
  }
  const rows: Array<{ label: string; value: string | number | null }> = [];
  for (const [key, item] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) continue;
    if (item === null || typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      rows.push({ label: key, value: typeof item === 'boolean' ? (item ? '是' : '否') : item });
    }
  }
  return rows;
}

/**
 * 将宿主三维适配器、时间游标、仿真状态与历史回放帧合并到 `TwinSceneLinkState`（3D -> Dashboard）。
 */
export function mergeHostAdapterIntoTwinState(
  twin: TwinSceneLinkState,
  hostAdapter?: DashboardTwinSceneHostAdapter | null,
  options?: {
    sceneDocument?: SceneDocument | null;
    timeCursorUtcMs?: number | null;
    timeRange?: { startUtcMs: number; endUtcMsExclusive: number } | null;
    simulationStatus?: SimulationRuntimeStatus | null;
    replayFrame?: ReplayFrame | null;
    dynamicSeriesByDevice?: Readonly<Record<string, readonly TwinChartSeriesPoint[]>>;
    telemetryNoticeByDevice?: Readonly<Record<string, string>>;
  },
): TwinSceneLinkState {
  let next = twin;

  const effectiveTimeRange = options?.timeRange !== undefined ? options.timeRange : twin.timeRange ?? null;
  const effectiveTimeCursor =
    options?.timeCursorUtcMs !== undefined
      ? options.timeCursorUtcMs
      : hostAdapter?.currentTimeUtcMs !== undefined
        ? hostAdapter.currentTimeUtcMs
        : twin.currentTimeUtcMs ?? null;

  let nextNodes = twin.nodes;
  let nextAlarms: readonly TwinAlarmRecord[] = twin.alarms ?? [];

  if (options?.replayFrame) {
    const replayAlarms: TwinAlarmRecord[] = [];
    const deviceEntries = Object.values(options.replayFrame.devices);
    const replayByKey = new Map(deviceEntries.map(d => [d.deviceId, d]));
    for (const dev of deviceEntries) {
      if (dev.entityId) replayByKey.set(dev.entityId, dev);
      const visual = resolveReplayVisualState(dev);
      const alarmHonest =
        dev.alarm &&
        dev.alarm.quality === 'recorded' &&
        dev.alarm.sourceKind !== 'unverified' &&
        dev.alarm.timeBasis !== 'received' &&
        dev.alarm.value &&
        typeof dev.alarm.value === 'object' &&
        !Array.isArray(dev.alarm.value) &&
        dev.alarm.value.active === true;
      if (alarmHonest) {
        const alarmObj = dev.alarm!.value as Record<string, unknown>;
        const matchedNode = twin.nodes.find(n => n.id === dev.deviceId || n.entityId === dev.entityId);
        replayAlarms.push({
          id: `replay-alarm-${dev.deviceId}`,
          deviceId: dev.deviceId,
          title: typeof alarmObj.code === 'string' && alarmObj.code ? alarmObj.code : `${matchedNode?.name ?? dev.deviceId} 历史告警`,
          time: new Date(options.replayFrame.timeUtcMs).toLocaleTimeString('zh-CN', { hour12: false }),
          status: visual.status === 'warning' ? 'warning' : 'error',
          source: matchedNode?.name ?? dev.deviceId,
          description:
            typeof alarmObj.message === 'string' && alarmObj.message
              ? alarmObj.message
              : `回放时刻 ${new Date(options.replayFrame.timeUtcMs).toLocaleString('zh-CN')} 处于${visual.label}状态`,
        });
      }
    }
    nextAlarms = replayAlarms;
    nextNodes = twin.nodes.map(node => {
      const dev = replayByKey.get(node.id) ?? (node.entityId ? replayByKey.get(node.entityId) : undefined);
      if (!dev) return node;
      const visual = resolveReplayVisualState(dev);
      const honestState =
        dev.state.quality === 'recorded' &&
        dev.state.sourceKind !== 'unverified' &&
        dev.state.timeBasis !== 'received'
          ? dev.state.value
          : null;
      const baseProps = (node.properties ?? []).filter(p => !String(p.label).startsWith('回放·'));
      const replayProps = formatReplayProperties(honestState).map(p => ({
        label: `回放·${p.label}`,
        value: p.value,
      }));
      return {
        ...node,
        status: visual.label,
        alarm: visual.status === 'alarm' || visual.status === 'warning',
        displayValue: visual.status === 'unknown' ? '未知' : visual.label,
        properties: [...baseProps, ...replayProps],
      };
    });
  } else if (options?.simulationStatus) {
    const faultByEntity = new Map<string, SimulationRuntimeStatus['activeFaults'][number]>();
    const simAlarms: TwinAlarmRecord[] = options.simulationStatus.activeFaults.map(fault => {
      if (fault.targetEntityId) faultByEntity.set(fault.targetEntityId, fault);
      const matchedNode = twin.nodes.find(
        n => n.entityId === fault.targetEntityId || n.id === fault.targetEntityId,
      );
      const sec = (fault.activatedAtSimMs / 1000).toFixed(1);
      return {
        id: fault.faultId,
        deviceId: matchedNode?.id ?? fault.targetEntityId ?? fault.faultId,
        title: `${fault.code} · ${fault.faultType}`,
        time: `T+${sec}s`,
        status: fault.severity === 'error' ? 'error' : 'warning',
        source: matchedNode?.name ?? fault.targetEntityId ?? '仿真引擎',
        description: fault.message,
      };
    });
    nextAlarms = simAlarms;
    nextNodes = twin.nodes.map(node => {
      const fault =
        (node.entityId ? faultByEntity.get(node.entityId) : undefined) ?? faultByEntity.get(node.id);
      if (!fault) {
        return node.alarm ? { ...node, alarm: false } : node;
      }
      return {
        ...node,
        alarm: true,
        status: fault.severity === 'error' ? '故障告警' : '仿真预警',
        displayValue: fault.code,
      };
    });
  }

  let nextSelected = hostAdapter ? resolveNodeId(twin, hostAdapter.selectedEntityId) : twin.selectedDeviceId;
  if (hostAdapter && hostAdapter.selectedEntityId === null) {
    nextSelected = null;
  }

  const nextLayers: SpatialLayer[] =
    hostAdapter && hostAdapter.layers.length > 0
      ? hostAdapter.layers.map(layer => ({ id: layer.id, label: layer.label, visible: layer.visible }))
      : twin.layers;

  let nextSeriesByDevice = twin.seriesByDevice;
  const hostSeriesEntityId = hostAdapter?.selectedEntityId ?? nextSelected;
  const hostProvidedSeries =
    hostAdapter?.getEntitySeries && hostSeriesEntityId
      ? (() => {
          try {
            const raw = hostAdapter.getEntitySeries!(hostSeriesEntityId);
            if (!Array.isArray(raw) || raw.length === 0) return null;
            return raw
              .filter(
                item =>
                  item &&
                  typeof item.label === 'string' &&
                  (item.value === null || (typeof item.value === 'number' && Number.isFinite(item.value))),
              )
              .map(item => ({ label: item.label, value: item.value }));
          } catch {
            return null;
          }
        })()
      : null;

  if (options?.dynamicSeriesByDevice || hostProvidedSeries) {
    const mergedSeries: Record<string, readonly TwinChartSeriesPoint[]> = {
      ...(twin.seriesByDevice ?? {}),
      ...(options?.dynamicSeriesByDevice ?? {}),
    };
    if (hostProvidedSeries && hostProvidedSeries.length > 0) {
      if (hostSeriesEntityId) mergedSeries[hostSeriesEntityId] = hostProvidedSeries;
      if (nextSelected) mergedSeries[nextSelected] = hostProvidedSeries;
    }
    nextSeriesByDevice = mergedSeries;
  }

  next = {
    ...twin,
    selectedDeviceId: nextSelected,
    activeRegionId: hostAdapter ? hostAdapter.activeRegionId : twin.activeRegionId,
    layers: nextLayers,
    nodes: nextNodes,
    alarms: nextAlarms,
    currentTimeUtcMs: effectiveTimeCursor,
    timeRange: effectiveTimeRange,
    patrolProgress: twin.patrolProgress,
    seriesByDevice: nextSeriesByDevice,
    ...(options?.telemetryNoticeByDevice ? { telemetryNoticeByDevice: options.telemetryNoticeByDevice } : {}),
    ...(hostAdapter ? { projectedMarkers: hostAdapter.projectedMarkers } : {}),
  };

  return next;
}

/**
 * 将单条 M1 三维动作效果应用到降级 `TwinSceneLinkState`（兼容无 `hostAdapter` 的独立预览与测试）。
 */
export function applyHostEffectToTwinState(twin: TwinSceneLinkState, effect: Action): TwinSceneLinkState {
  switch (effect.type) {
    case 'focusEntity': {
      if (typeof effect.entityId !== 'string') return twin;
      return {
        ...twin,
        selectedDeviceId: resolveNodeId(twin, effect.entityId),
        patrolPlaying: false,
      };
    }
    case 'switchRegionView': {
      if (typeof effect.regionId !== 'string') return twin;
      return {
        ...twin,
        activeRegionId: effect.regionId,
        patrolPlaying: false,
      };
    }
    case 'setLayerVisibility': {
      if (typeof effect.folderId !== 'string' || typeof effect.visible !== 'boolean') return twin;
      return {
        ...twin,
        layers: twin.layers.map(layer =>
          layer.id === effect.folderId ? { ...layer, visible: effect.visible as boolean } : layer,
        ),
      };
    }
    case 'controlPatrol': {
      switch (effect.command) {
        case 'start':
          return { ...twin, patrolPlaying: true };
        case 'pause':
          return { ...twin, patrolPlaying: false };
        case 'stop':
          return { ...twin, patrolPlaying: false, patrolProgress: 0 };
        case 'toggle':
          return { ...twin, patrolPlaying: !twin.patrolPlaying };
        case 'seek':
          return {
            ...twin,
            patrolProgress:
              typeof effect.progress === 'number' && Number.isFinite(effect.progress)
                ? Math.max(0, Math.min(1, effect.progress))
                : twin.patrolProgress,
          };
      }
      return twin;
    }
    case 'highlightEntity': {
      const entityId = effect.entityId === null ? null : typeof effect.entityId === 'string' ? effect.entityId : null;
      return {
        ...twin,
        highlightedEntityId: entityId,
        highlightLevel: effect.level ?? (entityId ? 'selected' : 'none'),
      };
    }
    case 'seekTime': {
      if (typeof effect.timeUtcMs !== 'number' || !Number.isFinite(effect.timeUtcMs)) return twin;
      let nextProgress = twin.patrolProgress;
      if (twin.timeRange && twin.timeRange.endUtcMsExclusive > twin.timeRange.startUtcMs) {
        const clamped = Math.max(
          twin.timeRange.startUtcMs,
          Math.min(twin.timeRange.endUtcMsExclusive, effect.timeUtcMs),
        );
        nextProgress = (clamped - twin.timeRange.startUtcMs) / (twin.timeRange.endUtcMsExclusive - twin.timeRange.startUtcMs);
      }
      return {
        ...twin,
        currentTimeUtcMs: Math.round(effect.timeUtcMs),
        patrolProgress: nextProgress,
        ...(effect.play !== undefined ? { patrolPlaying: effect.play } : {}),
      };
    }
    case 'controlSimulation':
    case 'switchPage':
    case 'switchDashboard':
      return twin;
    default:
      return twin;
  }
}

/**
 * 执行 `interaction-runtime` 产出的 `hostEffects`（Dashboard -> 3D / 宿主切屏），同时驱动 `TwinSceneHostAdapter` 与降级状态。
 */
export function executeTwinHostEffects(
  effects: readonly Action[] | undefined,
  ctx: {
    hostAdapter?: DashboardTwinSceneHostAdapter | null;
    twinState?: TwinSceneLinkState;
    setTwinState?: (updater: (prev: TwinSceneLinkState) => TwinSceneLinkState) => void;
    onTimeSeek?: (utcMs: number, play?: boolean) => void;
    onSwitchDashboard?: (target: DashboardSwitchTarget) => void;
  },
): void {
  if (!effects || effects.length === 0) return;
  for (const effect of effects) {
    if (effect.type === 'switchDashboard') {
      if (typeof effect.dashboardId === 'string' && effect.dashboardId.trim()) {
        ctx.onSwitchDashboard?.({
          dashboardId: effect.dashboardId.trim(),
          ...(typeof effect.pageId === 'string' && effect.pageId.trim() ? { pageId: effect.pageId.trim() } : {}),
          ...(typeof effect.regionId === 'string' && effect.regionId.trim() ? { regionId: effect.regionId.trim() } : {}),
        });
      }
      continue;
    }
    if (ctx.hostAdapter) {
      switch (effect.type) {
        case 'focusEntity':
          if (typeof effect.entityId === 'string') {
            const targetId = ctx.twinState ? resolveEntityId(ctx.twinState, effect.entityId) ?? effect.entityId : effect.entityId;
            ctx.hostAdapter.focusEntity(targetId, effect.durationMs);
          }
          break;
        case 'switchRegionView':
          if (typeof effect.regionId === 'string') {
            ctx.hostAdapter.switchRegionView(effect.regionId);
          }
          break;
        case 'setLayerVisibility':
          if (typeof effect.folderId === 'string' && typeof effect.visible === 'boolean') {
            ctx.hostAdapter.setLayerVisibility(effect.folderId, effect.visible);
          }
          break;
        case 'controlPatrol':
          ctx.hostAdapter.controlPatrol(effect.command, {
            ...(effect.routeId !== undefined ? { routeId: effect.routeId } : {}),
            ...(effect.progress !== undefined ? { progress: effect.progress } : {}),
          });
          break;
        case 'highlightEntity': {
          const targetId =
            effect.entityId === null
              ? null
              : typeof effect.entityId === 'string'
                ? (ctx.twinState ? resolveEntityId(ctx.twinState, effect.entityId) ?? effect.entityId : effect.entityId)
                : null;
          ctx.hostAdapter.highlightEntity(targetId, effect.level);
          break;
        }
        case 'seekTime':
          if (typeof effect.timeUtcMs === 'number' && Number.isFinite(effect.timeUtcMs)) {
            ctx.hostAdapter.seekTime(effect.timeUtcMs, effect.play);
          }
          break;
        case 'controlSimulation':
          ctx.hostAdapter.controlSimulation(effect.command, {
            ...(effect.speed !== undefined ? { speed: effect.speed } : {}),
            ...(effect.faultId !== undefined ? { faultId: effect.faultId } : {}),
          });
          break;
      }
    }
    if (effect.type === 'seekTime' && typeof effect.timeUtcMs === 'number' && Number.isFinite(effect.timeUtcMs)) {
      ctx.onTimeSeek?.(Math.round(effect.timeUtcMs), effect.play);
    }
    if (ctx.setTwinState) {
      ctx.setTwinState(prev => applyHostEffectToTwinState(prev, effect));
    }
  }
}

/**
 * 统一执行大屏/子页入场 3D 预设：
 * 视角优先级：`explicitRegionId` > `page.entryRegionViewId` > `doc.sceneBinding.entryRegionViewId`；
 * 图层显隐：`doc.sceneBinding.layerVisibility` 叠加 `page.layerVisibility`（子页覆盖文档级）。
 */
export function applyDashboardScenePreset(
  hostAdapter: DashboardTwinSceneHostAdapter | null | undefined,
  doc: Pick<DashboardDocument, 'pages' | 'sceneBinding'>,
  activePageId?: string | null,
  explicitRegionId?: string | null,
  setTwinState?: (updater: (prev: TwinSceneLinkState) => TwinSceneLinkState) => void,
): { appliedRegionId: string | null; appliedLayers: number } {
  const preset = resolveDashboardPageScenePreset(doc, activePageId, explicitRegionId);
  const effects: Action[] = [];
  if (preset.entryRegionViewId) {
    effects.push({ type: 'switchRegionView', regionId: preset.entryRegionViewId });
  }
  const layerEntries = Object.entries(preset.layerVisibility);
  for (const [folderId, visible] of layerEntries) {
    effects.push({ type: 'setLayerVisibility', folderId, visible });
  }
  if (effects.length > 0) {
    executeTwinHostEffects(effects, { hostAdapter, setTwinState });
  }
  return {
    appliedRegionId: preset.entryRegionViewId,
    appliedLayers: layerEntries.length,
  };
}

/**
 * 从大屏交互状态变量（如 `selectedDeviceId` / `selectedDevice` / `activeRegionId` / `currentTimeUtcMs`）
 * 同步到三维联动状态，实现「大屏规则 setVariable -> 三维场景聚焦/切视角」的反控闭环。
 */
export function syncTwinStateFromVariables(
  twin: TwinSceneLinkState,
  interaction: Pick<InteractionState, 'variables'> | null,
): TwinSceneLinkState {
  if (!interaction) return twin;
  const vars = interaction.variables;
  let next = twin;

  const varDeviceId =
    typeof vars.selectedDeviceId === 'string' && vars.selectedDeviceId.trim()
      ? vars.selectedDeviceId.trim()
      : typeof vars.selectedDevice === 'string' && vars.selectedDevice.trim()
        ? vars.selectedDevice.trim()
        : typeof vars.deviceId === 'string' && vars.deviceId.trim()
          ? vars.deviceId.trim()
          : null;

  if (varDeviceId) {
    const matchedNode = next.nodes.find(n => n.id === varDeviceId || n.entityId === varDeviceId);
    if (matchedNode && matchedNode.id !== next.selectedDeviceId) {
      next = { ...next, selectedDeviceId: matchedNode.id };
    }
  }

  const varRegionId =
    typeof vars.activeRegionId === 'string' && vars.activeRegionId.trim()
      ? vars.activeRegionId.trim()
      : typeof vars.regionId === 'string' && vars.regionId.trim()
        ? vars.regionId.trim()
        : null;

  if (varRegionId && varRegionId !== next.activeRegionId && next.regions.some(r => r.id === varRegionId)) {
    next = { ...next, activeRegionId: varRegionId };
  }

  const varTime =
    typeof vars.currentTimeUtcMs === 'number' && Number.isSafeInteger(vars.currentTimeUtcMs)
      ? vars.currentTimeUtcMs
      : typeof vars.timeCursorUtcMs === 'number' && Number.isSafeInteger(vars.timeCursorUtcMs)
        ? vars.timeCursorUtcMs
        : null;
  if (varTime !== null && varTime !== next.currentTimeUtcMs) {
    next = { ...next, currentTimeUtcMs: varTime };
  }

  return next;
}

/**
 * 处理大屏任意组件发出的交互事件，驱动三维数字孪生联动状态（双向联动核心纯函数）。
 */
export function applyDashboardEventToTwinState(
  twin: TwinSceneLinkState,
  widget: Pick<DashboardWidget, 'id' | 'type' | 'variant'>,
  event: string,
  payload: unknown,
): TwinSceneLinkState {
  if (event === 'selectDevice' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const id = (payload as { id?: unknown }).id;
    if (typeof id === 'string' && id.trim()) {
      const resolvedId = resolveNodeId(twin, id.trim());
      return {
        ...twin,
        selectedDeviceId: resolvedId,
        patrolPlaying: false,
      };
    }
  }

  if (event === 'layerChange' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const { id, visible } = payload as { id?: unknown; visible?: unknown };
    if (typeof id === 'string' && typeof visible === 'boolean') {
      return {
        ...twin,
        layers: twin.layers.map(layer => (layer.id === id ? { ...layer, visible } : layer)),
      };
    }
  }

  if (event === 'close' && widget.type === 'device-property-card') {
    return {
      ...twin,
      selectedDeviceId: null,
    };
  }

  if (widget.type === 'patrol-timeline') {
    if (event === 'playingChange' && typeof payload === 'boolean') {
      return {
        ...twin,
        patrolPlaying: payload,
      };
    }
    if (event === 'change' && typeof payload === 'number' && Number.isFinite(payload)) {
      if (widget.variant === 'history') {
        if (twin.timeRange && twin.timeRange.endUtcMsExclusive > twin.timeRange.startUtcMs) {
          const clamped = Math.max(twin.timeRange.startUtcMs, Math.min(twin.timeRange.endUtcMsExclusive, payload));
          return {
            ...twin,
            currentTimeUtcMs: Math.round(clamped),
          };
        }
        return {
          ...twin,
          currentTimeUtcMs: Math.round(payload),
        };
      }
      // patrol 模式下进度标尺固定为 0..10000（与 PatrolTimeline step=1 及 formatTime 一致）
      const progress = Math.max(0, Math.min(1, payload / 10000));
      return {
        ...twin,
        patrolProgress: progress,
      };
    }
  }

  if (event === 'select' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    const rawId = typeof record.deviceId === 'string' ? record.deviceId : typeof record.id === 'string' ? record.id : '';
    const sourceName = typeof record.source === 'string' ? record.source : '';
    const alarmSource = twin.isDemoFallback === false ? (twin.alarms ?? []) : DEFAULT_TWIN_ALARMS;
    const matchedAlarm = alarmSource.find(a => a.id === rawId);
    const targetDeviceId =
      matchedAlarm?.deviceId ||
      twin.nodes.find(n => n.id === rawId || n.entityId === rawId || (sourceName && n.name === sourceName))?.id ||
      null;
    if (targetDeviceId) {
      return {
        ...twin,
        selectedDeviceId: resolveNodeId(twin, targetDeviceId),
        patrolPlaying: false,
      };
    }
  }

  if (event === 'change' && typeof payload === 'string' && payload.trim()) {
    const value = payload.trim();
    if (twin.regions.some(r => r.id === value)) {
      return {
        ...twin,
        activeRegionId: value,
        patrolPlaying: false,
      };
    }
    const matchedNode = twin.nodes.find(n => n.id === value || n.entityId === value);
    if (matchedNode) {
      return {
        ...twin,
        selectedDeviceId: matchedNode.id,
        patrolPlaying: false,
      };
    }
  }

  return twin;
}

/**
 * 依据 `timeCursorUtcMs` 对 `desktop-history` 返回的 `{ events, metadata }` 做诚实切片与转换（R4）。
 * 严格遵循 `AGENTS.md` §5.7：过滤 `sourceKind === 'unverified'` 与非 `'recorded'` 事件，缺失值保持 `null`，绝不伪造为 `0`。
 */
export function resolveHistoryBoundWidgetData(
  widget: Pick<DashboardWidget, 'type' | 'variant' | 'bindings'>,
  rawData: Readonly<Record<string, unknown>>,
  timeCursorUtcMs?: number | null,
): Record<string, unknown> {
  if (!Object.keys(widget.bindings).length) return { ...rawData };
  let changed = false;
  const next: Record<string, unknown> = { ...rawData };

  for (const [slot, value] of Object.entries(rawData)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const container = value as { events?: unknown; metadata?: unknown };
    if (!Array.isArray(container.events)) continue;

    const binding = widget.bindings[slot];
    const fieldPath = binding?.fieldPath;
    const honestEvents = container.events.filter((item): item is Record<string, unknown> => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
      const evt = item as Record<string, unknown>;
      if (evt.sourceKind === 'unverified') return false;
      if (evt.timeBasis === 'received') return false;
      if (evt.quality !== undefined && evt.quality !== 'recorded') return false;
      if (typeof evt.eventTimeUtcMs !== 'number' || !Number.isFinite(evt.eventTimeUtcMs)) return false;
      if (timeCursorUtcMs != null && Number.isFinite(timeCursorUtcMs) && evt.eventTimeUtcMs > timeCursorUtcMs) return false;
      return true;
    });

    const extractField = (payload: unknown): unknown => {
      if (!fieldPath) return payload;
      const parts = fieldPath.replace(/^\$\./, '').split('.');
      let cur: unknown = payload;
      for (const part of parts) {
        if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
        if (['__proto__', 'prototype', 'constructor'].includes(part)) return undefined;
        cur = (cur as Record<string, unknown>)[part];
      }
      return cur;
    };

    const extractNumeric = (payload: unknown): number | null => {
      const candidate = extractField(payload);
      if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        const obj = candidate as Record<string, unknown>;
        for (const key of ['value', 'occupancyPct', 'levelPct', 'speedMps', 'temperatureC', 'powerKw', 'batteryPct', 'itemsPerMin']) {
          if (typeof obj[key] === 'number' && Number.isFinite(obj[key])) return obj[key] as number;
        }
      }
      return null;
    };

    if (slot === 'data' && (widget.type === 'trend-chart' || widget.type === 'scene-chart-link' || widget.type === 'grouped-bar-chart')) {
      next[slot] = honestEvents.map(evt => ({
        label: new Date(evt.eventTimeUtcMs as number).toLocaleTimeString('zh-CN', { hour12: false }),
        value: extractNumeric(evt.payload),
      }));
      changed = true;
    } else if (slot === 'value' && (widget.type === 'metric-card' || widget.type === 'meter' || widget.type === 'progress-gauge' || widget.type === 'flip-number')) {
      const latest = honestEvents[honestEvents.length - 1];
      next[slot] = latest ? extractNumeric(latest.payload) : null;
      changed = true;
    } else if (slot === 'device' && widget.type === 'device-property-card') {
      const latest = honestEvents[honestEvents.length - 1];
      if (latest) {
        const deviceId = typeof latest.deviceId === 'string' ? latest.deviceId : 'history-device';
        next[slot] = {
          id: deviceId,
          name: deviceId,
          status: '历史回放',
          properties: [
            { label: '记录时间', value: new Date(latest.eventTimeUtcMs as number).toLocaleString('zh-CN') },
            ...formatReplayProperties((latest.payload ?? null) as JsonValue | null),
          ],
        };
      } else {
        next[slot] = null;
      }
      changed = true;
    }
  }

  return changed ? next : { ...rawData };
}

/**
 * 为空间与联动组件提供与当前三维场景实时同步的桥接数据槽。
 * 真实场景（`twin.isDemoFallback === false`）绝不回退到虚假园区默认数据或假告警。
 */
export function resolveTwinLinkedWidgetData(
  widget: Pick<DashboardWidget, 'type' | 'variant' | 'bindings' | 'props'>,
  rawData: Readonly<Record<string, unknown>>,
  twin: TwinSceneLinkState,
): Record<string, unknown> {
  const slicedRaw = resolveHistoryBoundWidgetData(widget, rawData, twin.currentTimeUtcMs ?? null);
  const resolved: Record<string, unknown> = { ...slicedRaw };
  const isDemo = twin.isDemoFallback !== false;

  const selectedNode = twin.selectedDeviceId
    ? twin.nodes.find(n => n.id === twin.selectedDeviceId || n.entityId === twin.selectedDeviceId) ?? null
    : null;
  const selectedDevice: SpatialDevice | null = selectedNode
    ? {
        id: selectedNode.id,
        name: selectedNode.name,
        status: selectedNode.status,
        properties: selectedNode.properties,
      }
    : null;
  const markers: SceneMarker[] = visibleSceneMarkers(twin);

  switch (widget.type) {
    case 'scene-viewport': {
      if (resolved.markers === undefined) resolved.markers = markers;
      if (resolved.layers === undefined) resolved.layers = twin.layers;
      if (resolved.selectedId === undefined && twin.selectedDeviceId) resolved.selectedId = twin.selectedDeviceId;
      break;
    }
    case 'spatial-layer-control': {
      if (resolved.layers === undefined) resolved.layers = twin.layers;
      break;
    }
    case 'scene-markers': {
      if (resolved.markers === undefined) {
        if (widget.variant === 'alarm') {
          const alarmMarkers = markers.filter(m => m.alarm);
          resolved.markers = isDemo
            ? (alarmMarkers.length ? alarmMarkers : markers.map(m => ({ ...m, alarm: true })))
            : alarmMarkers;
        } else {
          resolved.markers = markers;
        }
      }
      if (resolved.selectedId === undefined && twin.selectedDeviceId) resolved.selectedId = twin.selectedDeviceId;
      break;
    }
    case 'device-property-card': {
      if (!Object.prototype.hasOwnProperty.call(widget.bindings, 'device') || resolved.device === undefined) {
        resolved.device = selectedDevice;
      }
      break;
    }
    case 'scene-chart-link': {
      if (!Object.prototype.hasOwnProperty.call(widget.bindings, 'device') || resolved.device === undefined) {
        resolved.device = isDemo
          ? selectedDevice ?? {
              id: 'pump-1',
              name: '一号循环主泵',
              status: '运行中',
              properties: [{ label: '出水温度', value: '36.2 °C' }],
            }
          : selectedDevice;
      }
      if (resolved.data !== undefined && !Array.isArray(resolved.data)) {
        const liveSample = extractLiveNumericSample(resolved.data);
        resolved.data = liveSample ? [liveSample] : [];
      }
      if (!Object.prototype.hasOwnProperty.call(widget.bindings, 'data') || resolved.data === undefined) {
        const deviceId = (resolved.device as SpatialDevice | null | undefined)?.id ?? null;
        const entityId = selectedNode?.entityId ?? null;
        if (isDemo) {
          const fallbackId = deviceId ?? 'pump-1';
          resolved.data = twin.seriesByDevice?.[fallbackId] ?? DEFAULT_DEVICE_TRENDS[fallbackId] ?? DEFAULT_DEVICE_TRENDS['pump-1'];
        } else {
          resolved.data =
            (deviceId ? twin.seriesByDevice?.[deviceId] : undefined) ??
            (entityId ? twin.seriesByDevice?.[entityId] : undefined) ??
            [];
        }
      }
      if (!isDemo && Array.isArray(resolved.data) && resolved.data.length === 0 && resolved.__emptyText === undefined) {
        const deviceId = (resolved.device as SpatialDevice | null | undefined)?.id ?? null;
        const entityId = selectedNode?.entityId ?? null;
        if (!deviceId) {
          resolved.__emptyText = '请先在三维场景中选择设备';
        } else {
          const explicitNotice =
            twin.telemetryNoticeByDevice?.[deviceId] ??
            (entityId ? twin.telemetryNoticeByDevice?.[entityId] : undefined);
          const hasMqttProp = selectedNode?.properties?.some(p => p.label === '绑定设备' || p.label === 'MQTT 主题');
          resolved.__emptyText = explicitNotice ?? (hasMqttProp ? '当前设备暂无有效遥测采样' : '当前设备未绑定遥测');
        }
      }
      break;
    }
    case 'trend-chart': {
      if (resolved.data !== undefined && !Array.isArray(resolved.data)) {
        const liveSample = extractLiveNumericSample(resolved.data);
        resolved.data = liveSample ? [liveSample] : [];
      }
      break;
    }
    case 'metric-card':
    case 'meter':
    case 'progress-gauge':
    case 'flip-number': {
      if (resolved.value && typeof resolved.value === 'object' && !Array.isArray(resolved.value)) {
        const liveObj = resolved.value as Record<string, unknown>;
        if ('value' in liveObj && ('receivedTimeUtcMs' in liveObj || 'eventTimeUtcMs' in liveObj)) {
          resolved.value =
            liveObj.conflicting === true || liveObj.expired === true
              ? null
              : extractNumericFromLiveValue(liveObj.value);
        }
      }
      break;
    }
    case 'patrol-timeline': {
      if (!Object.prototype.hasOwnProperty.call(widget.bindings, 'range') || resolved.range === undefined) {
        if (widget.variant === 'history') {
          if (twin.timeRange && twin.timeRange.endUtcMsExclusive > twin.timeRange.startUtcMs) {
            const clamped =
              twin.currentTimeUtcMs != null
                ? Math.max(twin.timeRange.startUtcMs, Math.min(twin.timeRange.endUtcMsExclusive, twin.currentTimeUtcMs))
                : twin.timeRange.startUtcMs;
            resolved.range = {
              start: twin.timeRange.startUtcMs,
              end: twin.timeRange.endUtcMsExclusive,
              value: clamped,
              playing: twin.patrolPlaying,
            };
          } else {
            resolved.range = { start: 0, end: 0, value: 0, playing: false };
          }
        } else if (isDemo || twin.patrolRoute.length > 1) {
          resolved.range = {
            start: 0,
            end: 10000,
            value: Math.round(twin.patrolProgress * 10000),
            playing: twin.patrolPlaying,
          };
        } else {
          resolved.range = { start: 0, end: 0, value: 0, playing: false };
        }
      }
      break;
    }
    case 'alarm-list': {
      if (!Object.prototype.hasOwnProperty.call(widget.bindings, 'items') || resolved.items === undefined) {
        const sourceAlarms = isDemo ? (twin.alarms?.length ? twin.alarms : DEFAULT_TWIN_ALARMS) : (twin.alarms ?? []);
        resolved.items = sourceAlarms.map(item => ({
          id: item.id,
          title: item.title,
          time: item.time,
          status: item.status,
          source: item.source,
          description: item.description,
        }));
      }
      break;
    }
    case 'alarm-detail': {
      if (!Object.prototype.hasOwnProperty.call(widget.bindings, 'item') || resolved.item === undefined) {
        const sourceAlarms = isDemo ? (twin.alarms?.length ? twin.alarms : DEFAULT_TWIN_ALARMS) : (twin.alarms ?? []);
        const matched =
          sourceAlarms.find(a => a.deviceId === twin.selectedDeviceId) ?? sourceAlarms[0] ?? null;
        resolved.item = matched
          ? {
              id: matched.id,
              title: matched.title,
              time: matched.time,
              status: matched.status,
              source: matched.source,
              description: matched.description,
            }
          : null;
      }
      break;
    }
    default:
      break;
  }

  return resolved;
}

/**
 * 一键在大屏画布中生成一套完整的「三维数字孪生双向联动组合套件」。
 */
export function buildTwinLinkedSuiteDocument(
  doc: DashboardDocument,
  createId: () => string = () => crypto.randomUUID(),
): { document: DashboardDocument; primaryWidgetId: string } {
  const viewportId = createId();
  const layerControlId = createId();
  const propertyCardId = createId();
  const chartLinkId = createId();
  const patrolId = createId();
  const alarmListId = createId();

  const baseZ = doc.widgets.length ? Math.max(...doc.widgets.map(w => w.layout.zIndex)) + 1 : 1;
  const cw = doc.canvas.width;
  const ch = doc.canvas.height;

  const nextWidgets: DashboardWidget[] = [
    ...doc.widgets,
    {
      id: viewportId,
      type: 'scene-viewport',
      variant: 'default',
      componentVersion: 1,
      name: '三维数字孪生主视窗',
      layout: {
        x: Math.round(cw * 0.22),
        y: 30,
        width: Math.round(cw * 0.54),
        height: Math.round(ch * 0.62),
        zIndex: baseZ,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { title: '三维数字孪生主视窗' },
      styleOverrides: {},
      bindings: {},
    },
    {
      id: layerControlId,
      type: 'spatial-layer-control',
      variant: 'default',
      componentVersion: 1,
      name: '三维图层显隐控制',
      layout: {
        x: 30,
        y: 30,
        width: Math.round(cw * 0.17),
        height: 210,
        zIndex: baseZ + 1,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { title: '三维图层显隐控制' },
      styleOverrides: {},
      bindings: {},
    },
    {
      id: alarmListId,
      type: 'alarm-list',
      variant: 'default',
      componentVersion: 1,
      name: '空间设备告警列表',
      layout: {
        x: 30,
        y: 260,
        width: Math.round(cw * 0.17),
        height: Math.round(ch * 0.68),
        zIndex: baseZ + 2,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { title: '空间设备告警列表' },
      styleOverrides: {},
      bindings: {},
    },
    {
      id: propertyCardId,
      type: 'device-property-card',
      variant: 'default',
      componentVersion: 1,
      name: '孪生设备实时属性卡',
      layout: {
        x: Math.round(cw * 0.78),
        y: 30,
        width: Math.round(cw * 0.2),
        height: 300,
        zIndex: baseZ + 3,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { title: '孪生设备实时属性卡' },
      styleOverrides: {},
      bindings: {},
    },
    {
      id: chartLinkId,
      type: 'scene-chart-link',
      variant: 'default',
      componentVersion: 1,
      name: '场景—趋势图表联动',
      layout: {
        x: Math.round(cw * 0.78),
        y: 350,
        width: Math.round(cw * 0.2),
        height: Math.round(ch * 0.6),
        zIndex: baseZ + 4,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { title: '选中设备工艺趋势' },
      styleOverrides: {},
      bindings: {},
    },
    {
      id: patrolId,
      type: 'patrol-timeline',
      variant: 'patrol',
      componentVersion: 1,
      name: '三维巡检漫游控制条',
      layout: {
        x: Math.round(cw * 0.22),
        y: Math.round(ch * 0.67),
        width: Math.round(cw * 0.54),
        height: 180,
        zIndex: baseZ + 5,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { start: 0, end: 10000, value: 0, playing: false },
      styleOverrides: {},
      bindings: {},
    },
  ];

  const hasDeviceVar = doc.variables.some(v => v.name === 'selectedDeviceId');
  const nextVariables = hasDeviceVar
    ? doc.variables
    : [
        ...doc.variables,
        {
          name: 'selectedDeviceId',
          label: '当前选中三维设备 ID',
          valueType: 'string' as const,
          defaultValue: 'pump-1',
        },
      ];

  const nextRules = [
    ...doc.rules,
    {
      id: createId(),
      sourceWidgetId: viewportId,
      enabled: true,
      event: 'selectDevice' as const,
      actions: [
        {
          type: 'setVariable' as const,
          name: 'selectedDeviceId',
          value: { source: 'event' as const, path: 'value.id' },
        },
        {
          type: 'show' as const,
          widgetId: propertyCardId,
        },
      ],
    },
    {
      id: createId(),
      sourceWidgetId: alarmListId,
      enabled: true,
      event: 'select' as const,
      actions: [
        {
          type: 'show' as const,
          widgetId: propertyCardId,
        },
      ],
    },
  ];

  return {
    document: {
      ...doc,
      variables: nextVariables,
      widgets: nextWidgets,
      rules: nextRules,
    },
    primaryWidgetId: viewportId,
  };
}

/**
 * 依据当前真实 `SceneDocument` 中的仓储实体、MQTT 绑定、图层目录、区域视角与仿真配置生成「仓储数字孪生预设大屏」。
 * 仅绑定场景中实际存在的 ID，绝不捏造不存在的设备或仿真数据。
 */
export function buildWarehouseTwinPresetDocument(
  doc: DashboardDocument,
  sceneDoc?: SceneDocument | null,
  createId: () => string = () => crypto.randomUUID(),
): { document: DashboardDocument; primaryWidgetId: string } {
  if (!sceneDoc) {
    return buildTwinLinkedSuiteDocument(doc, createId);
  }

  const trimLabel = (text: string, fallback = '未命名') => text.trim().slice(0, 200).trim() || fallback;

  const viewportId = createId();
  const layerControlId = createId();
  const summaryCardId = createId();
  const propertyCardId = createId();
  const chartLinkId = createId();
  const alarmListId = createId();
  const patrolId = createId();
  const regionControlId = createId();
  const simStartBtnId = createId();

  const staticSourceId = createId();
  const summaryQueryId = createId();
  const regionQueryId = createId();

  const categoryCounts: Record<WarehouseCategory, number> = {
    'rack-storage': 0,
    'conveyor-sorter': 0,
    'robot-agv': 0,
    'sensor-gate': 0,
    'cargo-unit': 0,
    'facility-infra': 0,
  };

  for (const entity of sceneDoc.entities) {
    const parsed = entity.parameters?.warehouse
      ? WarehouseProfileSchema.safeParse(entity.parameters.warehouse)
      : null;
    if (parsed?.success) {
      categoryCounts[parsed.data.category] += 1;
    }
  }

  const summaryItems = (Object.keys(categoryCounts) as WarehouseCategory[]).map(cat => ({
    id: cat,
    label: WAREHOUSE_CATEGORY_LABELS[cat],
    value: categoryCounts[cat],
  }));

  const nextSources: DashboardDocument['sources'] = [
    ...doc.sources,
    { id: staticSourceId, name: trimLabel('仓储资产统计（静态）'), kind: 'static' },
  ];

  const nextQueries: DashboardDocument['queries'] = [
    ...doc.queries,
    {
      id: summaryQueryId,
      name: trimLabel('仓储模型分类统计'),
      sourceId: staticSourceId,
      shape: 'rows',
      mode: 'static',
      staticValue: summaryItems,
    },
  ];

  const baseZ = doc.widgets.length ? Math.max(...doc.widgets.map(w => w.layout.zIndex)) + 1 : 1;
  const cw = doc.canvas.width;
  const ch = doc.canvas.height;

  const nextWidgets: DashboardWidget[] = [
    ...doc.widgets,
    {
      id: viewportId,
      type: 'scene-viewport',
      variant: 'default',
      componentVersion: 1,
      name: trimLabel('仓储三维数字孪生视窗'),
      layout: {
        x: Math.round(cw * 0.22),
        y: 28,
        width: Math.round(cw * 0.54),
        height: Math.round(ch * 0.62),
        zIndex: baseZ,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { title: '仓储三维数字孪生视窗' },
      styleOverrides: {},
      bindings: {},
    },
    {
      id: summaryCardId,
      type: 'key-value-table',
      variant: 'default',
      componentVersion: 1,
      name: trimLabel('仓储模型资产分布'),
      layout: {
        x: 28,
        y: 28,
        width: Math.round(cw * 0.17),
        height: 240,
        zIndex: baseZ + 1,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { title: '仓储模型资产分布' },
      styleOverrides: {},
      bindings: { items: { queryId: summaryQueryId } },
    },
    {
      id: layerControlId,
      type: 'spatial-layer-control',
      variant: 'default',
      componentVersion: 1,
      name: trimLabel('仓储图层显隐控制'),
      layout: {
        x: 28,
        y: 286,
        width: Math.round(cw * 0.17),
        height: 200,
        zIndex: baseZ + 2,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { title: '仓储图层显隐控制' },
      styleOverrides: {},
      bindings: {},
    },
    {
      id: alarmListId,
      type: 'alarm-list',
      variant: 'default',
      componentVersion: 1,
      name: trimLabel('仓储仿真与运行告警'),
      layout: {
        x: 28,
        y: 504,
        width: Math.round(cw * 0.17),
        height: Math.max(220, Math.round(ch - 532)),
        zIndex: baseZ + 3,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { title: '仓储仿真与运行告警' },
      styleOverrides: {},
      bindings: {},
    },
    {
      id: propertyCardId,
      type: 'device-property-card',
      variant: 'default',
      componentVersion: 1,
      name: trimLabel('选中仓储实体属性'),
      layout: {
        x: Math.round(cw * 0.78),
        y: 28,
        width: Math.round(cw * 0.2),
        height: 320,
        zIndex: baseZ + 4,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { title: '选中仓储实体属性' },
      styleOverrides: {},
      bindings: {},
    },
    {
      id: chartLinkId,
      type: 'scene-chart-link',
      variant: 'default',
      componentVersion: 1,
      name: trimLabel('实体指标趋势联动'),
      layout: {
        x: Math.round(cw * 0.78),
        y: 366,
        width: Math.round(cw * 0.2),
        height: Math.max(260, Math.round(ch - 394)),
        zIndex: baseZ + 5,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { title: '实体指标趋势联动' },
      styleOverrides: {},
      bindings: {},
    },
    {
      id: patrolId,
      type: 'patrol-timeline',
      variant: sceneDoc.simulation?.autoRecord ? 'history' : 'patrol',
      componentVersion: 1,
      name: trimLabel(sceneDoc.simulation?.autoRecord ? '仓储历史回放时间轴' : '仓储巡检漫游控制条'),
      layout: {
        x: Math.round(cw * 0.22),
        y: Math.round(ch * 0.67),
        width: Math.round(cw * 0.54),
        height: 160,
        zIndex: baseZ + 6,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { start: 0, end: 10000, value: 0, playing: false },
      styleOverrides: {},
      bindings: {},
    },
  ];

  const nextVariables = [...doc.variables];
  const ensureVar = (name: string, label: string) => {
    if (!nextVariables.some(v => v.name === name)) {
      nextVariables.push({
        name,
        label: trimLabel(label),
        valueType: 'string',
        defaultValue: null,
      });
    }
  };
  ensureVar('selectedDeviceId', '当前选中仓储实体 ID');
  ensureVar('activeRegionId', '当前区域视角 ID');

  const nextRules: DashboardDocument['rules'] = [
    ...doc.rules,
    {
      id: createId(),
      sourceWidgetId: viewportId,
      enabled: true,
      event: 'selectDevice',
      actions: [
        { type: 'setVariable', name: 'selectedDeviceId', value: { source: 'event', path: 'value.id' } },
        { type: 'focusEntity', entityId: { source: 'event', path: 'value.id' } },
        { type: 'highlightEntity', entityId: { source: 'event', path: 'value.id' }, level: 'selected' },
        { type: 'show', widgetId: propertyCardId },
      ],
    },
    {
      id: createId(),
      sourceWidgetId: layerControlId,
      enabled: true,
      event: 'layerChange',
      actions: [
        {
          type: 'setLayerVisibility',
          folderId: { source: 'event', path: 'value.id' },
          visible: { source: 'event', path: 'value.visible' },
        },
      ],
    },
    {
      id: createId(),
      sourceWidgetId: alarmListId,
      enabled: true,
      event: 'select',
      actions: [
        { type: 'focusEntity', entityId: { source: 'event', path: 'value.deviceId' } },
        { type: 'highlightEntity', entityId: { source: 'event', path: 'value.deviceId' }, level: 'alarm' },
        { type: 'show', widgetId: propertyCardId },
      ],
    },
  ];

  if (sceneDoc.regionViews.length > 0) {
    nextQueries.push({
      id: regionQueryId,
      name: trimLabel('仓储区域视角选项'),
      sourceId: staticSourceId,
      shape: 'rows',
      mode: 'static',
      staticValue: sceneDoc.regionViews.map(rv => ({ value: rv.id, label: trimLabel(rv.name) })),
    });
    nextWidgets.push({
      id: regionControlId,
      type: 'segmented-control',
      variant: 'default',
      componentVersion: 1,
      name: trimLabel('仓储区域视角切换'),
      layout: {
        x: Math.round(cw * 0.22),
        y: Math.round(ch * 0.67) + 174,
        width: Math.round(cw * 0.36),
        height: 86,
        zIndex: baseZ + 7,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { label: '区域视角', value: sceneDoc.regionViews[0].id, disabled: false },
      styleOverrides: {},
      bindings: { options: { queryId: regionQueryId } },
    });
    nextRules.push({
      id: createId(),
      sourceWidgetId: regionControlId,
      enabled: true,
      event: 'change',
      actions: [
        { type: 'setVariable', name: 'activeRegionId', value: { source: 'event', path: 'value' } },
        { type: 'switchRegionView', regionId: { source: 'event', path: 'value' } },
      ],
    });
  }

  if (sceneDoc.simulation) {
    nextWidgets.push({
      id: simStartBtnId,
      type: 'dashboard-button',
      variant: 'default',
      componentVersion: 1,
      name: trimLabel('启动仓储仿真'),
      layout: {
        x: Math.round(cw * 0.6),
        y: Math.round(ch * 0.67) + 174,
        width: Math.round(cw * 0.16),
        height: 86,
        zIndex: baseZ + 8,
        locked: false,
      },
      visibility: { initialVisible: true, hiddenLayout: 'remove' },
      props: { label: '启动仓储仿真', disabled: false },
      styleOverrides: {},
      bindings: {},
    });
    nextRules.push({
      id: createId(),
      sourceWidgetId: simStartBtnId,
      enabled: true,
      event: 'click',
      actions: [{ type: 'controlSimulation', command: 'start' }],
    });
  }

  const candidate: DashboardDocument = {
    ...doc,
    sources: nextSources,
    queries: nextQueries,
    variables: nextVariables,
    widgets: nextWidgets,
    rules: nextRules,
  };

  const validated = DashboardDocumentSchema.safeParse(candidate);
  return {
    document: validated.success ? validated.data : candidate,
    primaryWidgetId: viewportId,
  };
}

export { nodeToSceneMarker };
