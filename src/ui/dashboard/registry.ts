import { DASHBOARD_CATALOG } from './catalog';

/** 注册表只描述可序列化配置和宿主绑定契约，不实现数据连接或动作执行。 */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };
export type PropertyCategory = '基础' | '外观' | '数据' | '交互' | '状态';
export type PropertyKind = 'string' | 'number' | 'boolean' | 'select' | 'json';
export interface PropertyField {
  name: string;
  label: string;
  kind: PropertyKind;
  category: PropertyCategory;
  defaultValue: JsonValue;
  min?: number;
  max?: number;
  exclusiveMin?: number;
  integer?: boolean;
  options?: readonly string[];
}
export interface DataSlot { id: string; label: string; shape: string; required: boolean }
export interface DashboardEvent { id: string; label: string; payload: string }
export interface DashboardCapabilities { visibility: boolean; actions: readonly string[] }
export interface DashboardDefinition {
  /** 仅用于目录检索，禁止作为持久化类型标识。 */
  id: number;
  type: string;
  variant: string;
  name: string;
  group: string;
  defaultProps: JsonObject;
  fields: readonly PropertyField[];
  dataSlots: readonly DataSlot[];
  events: readonly DashboardEvent[];
  capabilities: DashboardCapabilities;
}
export interface PropValidationError { field: string; message: string }

const field = (name: string, label: string, kind: PropertyKind, category: PropertyCategory, defaultValue: JsonValue, constraints: Partial<PropertyField> = {}): PropertyField => ({ name, label, kind, category, defaultValue, ...constraints });
const slot = (id: string, label: string, shape: string, required = true): DataSlot => ({ id, label, shape, required });
const event = (id: string, label: string, payload: string): DashboardEvent => ({ id, label, payload });
const title = field('title', '标题', 'string', '基础', '');
const unit = field('unit', '单位', 'string', '外观', '');
const description = field('description', '说明', 'string', '基础', '');
// state/error 表示运行时数据状态；保留字段兼容组件接口，宿主必须以真实绑定状态为准。
const state = field('state', '数据状态', 'select', '状态', 'empty', { options: ['ready', 'loading', 'empty', 'error'] });
const error = field('error', '错误信息', 'string', '状态', '');
const disabled = field('disabled', '禁用', 'boolean', '交互', false);
const interval = field('intervalMs', '轮播间隔（毫秒）', 'number', '交互', 5000, { min: 1 });
const range = [field('min', '最小值', 'number', '数据', 0), field('max', '最大值', 'number', '数据', 100)];
const value = field('value', '值', 'number', '数据', null);
const status = field('status', '状态', 'select', '状态', 'offline', { options: ['success', 'warning', 'error', 'info', 'offline'] });
const select = event('select', '选择', '所选数据对象');
const change = event('change', '变化', '新的值');
const retry = event('retry', '重试', '无');
const close = event('close', '关闭', '无');
const click = event('click', '点击', '无');
const command = event('command', '控制请求', '目标值；宿主负责授权、确认和执行');
const data = (id: string, shape: string, label = '数据', required = true) => slot(id, label, shape, required);
const scalar = data('value', 'number | null', '数值');
const namedValues = data('data', 'Array<{ label: string; value: number | null }>');
const series = data('series', 'Array<{ id: string; label: string; data: Array<{ label: string; value: number | null }> }>');
const items = (shape: string, label = '列表') => data('items', `Array<${shape}>`, label);
const geo = data('geojson', 'GeoFeatureCollection', '地理数据');
const points = data('points', 'Array<{ id: string; name: string; position: number[]; value?: number }>', '地图点位');
const markers = data('markers', 'Array<SceneMarker>', '场景标记');
const alarmItem = '{ id: string; title: string; time: string; status: DashboardStatus; source?: string; description?: string }';
const activityItem = '{ id: string; title: string; time: string; description?: string; status?: DashboardStatus }';

interface DefinitionSpec {
  id: number;
  type: string;
  variant?: string;
  fields?: readonly PropertyField[];
  slots?: readonly DataSlot[];
  events?: readonly DashboardEvent[];
  actions?: readonly string[];
  stateful?: boolean;
}
const meter = (id: number, variant: string): DefinitionSpec => ({ id, type: 'meter', variant, fields: [title, unit, description, value, ...range], slots: [scalar], stateful: true });
const chart = (id: number, type: string, variant: string, slots: readonly DataSlot[], fields: readonly PropertyField[] = []): DefinitionSpec => ({ id, type, variant, fields: [title, unit, description, ...fields], slots, stateful: true });
const list = (id: number, type: string, variant: string, slots: readonly DataSlot[], events: readonly DashboardEvent[] = []): DefinitionSpec => ({ id, type, variant, fields: [title], slots, events, stateful: true });
const spatial = (id: number, type: string, variant: string, slots: readonly DataSlot[], events: readonly DashboardEvent[] = []): DefinitionSpec => ({ id, type, variant, fields: [title], slots, events });
const specs: readonly DefinitionSpec[] = [
  { id: 1, type: 'metric-card', fields: [title, unit, description, value], slots: [scalar, data('change', 'number | null', '变化量', false)], stateful: true },
  chart(2, 'composite-metric', 'default', [data('data', 'Array<{ label: string; value: number | null; unit?: string; change?: number | null; trend?: Array<number | null> }>')]),
  { id: 3, type: 'status-badge', fields: [status, field('label', '标签', 'string', '基础', '')], slots: [data('status', 'DashboardStatus', '状态')] },
  meter(4, 'gauge'),
  { id: 5, type: 'progress-gauge', fields: [title, unit, description, value, field('total', '总量', 'number', '数据', 100, { exclusiveMin: 0 })], slots: [scalar, data('total', 'number', '总量')], stateful: true },
  meter(6, 'bar'), meter(7, 'liquid'), meter(8, 'temperature'), meter(9, 'battery'),
  chart(10, 'flip-number', 'default', [scalar], [value]),
  chart(11, 'trend-chart', 'single', [data('data', 'Array<{ label: string; value: number | null }>')]),
  chart(12, 'multi-series-chart', 'line', [series]),
  chart(13, 'multi-series-chart', 'stacked-area', [series]),
  chart(14, 'grouped-bar-chart', 'grouped', [series]),
  list(15, 'ranking-list', 'default', [items('{ id: string; label: string; value: number }')]),
  chart(16, 'pie-chart', 'donut', [namedValues], [field('donut', '环形', 'boolean', '外观', true)]),
  chart(17, 'scatter-chart', 'bubble', [data('data', 'Array<{ label: string; x: number | null; y: number | null; size: number | null; seriesId?: string; seriesLabel?: string }>')], [field('xLabel', '横轴名称', 'string', '外观', 'X'), field('xUnit', '横轴单位', 'string', '外观', ''), field('sizeLabel', '气泡大小名称', 'string', '外观', '大小'), field('sizeUnit', '气泡大小单位', 'string', '外观', '')]),
  chart(18, 'heatmap', 'default', [data('data', 'Array<{ x: string; y: string; value: number | null }>')]),
  chart(19, 'radar-chart', 'default', [data('axes', 'Array<{ label: string; max: number }>', '坐标轴'), data('series', 'Array<{ id: string; label: string; values: Array<number | null> }>', '系列')]),
  chart(20, 'funnel-chart', 'default', [namedValues]),
  chart(21, 'sankey-chart', 'default', [data('nodes', 'Array<{ id: string; label: string; column: number }>', '节点'), data('links', 'Array<{ source: string; target: string; value: number | null }>', '连接')]),
  chart(22, 'topology-chart', 'default', [data('nodes', 'Array<{ id: string; label: string; x: number; y: number }>', '节点'), data('links', 'Array<{ source: string; target: string; value?: number | null; label?: string }>', '连接')]),
  chart(23, 'tree-chart', 'tree', [data('data', 'Array<TreeNode>')]),
  chart(24, 'status-timeline', 'chart', [data('data', 'Array<{ label: string; start: number | null; end: number | null; status: string }>')]),
  chart(25, 'distribution-chart', 'histogram', [data('values', 'Array<number | null>')], [field('bins', '分箱数量', 'number', '数据', 8, { min: 1, integer: true })]),
  list(26, 'key-value-table', 'default', [items('{ id: string; label: string; value: string | number | null }')]),
  list(27, 'data-table', 'default', [data('rows', 'Array<object>', '表格行'), data('columns', 'Array<{ key: string; label: string }>', '列配置')]),
  { id: 28, type: 'data-table', variant: 'carousel', fields: [title, field('pageSize', '每页条数', 'number', '外观', 5, { min: 1, integer: true }), interval], slots: [data('rows', 'Array<object>', '表格行'), data('columns', 'Array<{ key: string; label: string }>', '列配置')], stateful: true },
  list(29, 'alarm-counts', 'default', [items('{ id: string; label: string; count: number | null; status: DashboardStatus }', '告警数量')]),
  list(30, 'alarm-list', 'default', [items(alarmItem, '告警')], [select]),
  list(31, 'activity-list', 'alarm-history', [items(activityItem, '告警历史')], [select]),
  list(32, 'activity-list', 'operation-log', [items(activityItem, '操作日志')], [select]),
  list(33, 'alarm-detail', 'default', [data('item', `${alarmItem} | null`, '告警详情')]),
  list(34, 'activity-list', 'tasks', [items(activityItem, '任务')], [select]),
  spatial(35, 'scene-viewport', 'default', [data('scene', '宿主场景资源', '三维场景'), data('markers', 'Array<SceneMarker>', '场景标记', false), data('layers', 'Array<SpatialLayer>', '场景图层', false)], [event('selectDevice', '选择设备', 'SceneMarker'), event('layerChange', '图层变化', '{ id: string; visible: boolean }')]),
  spatial(36, 'spatial-layer-control', 'default', [data('layers', 'Array<{ id: string; label: string; visible: boolean; disabled?: boolean }>', '场景图层')], [event('layerChange', '图层变化', '{ id: string; visible: boolean }')]),
  spatial(37, 'scene-markers', 'device', [markers], [event('selectDevice', '选择设备', 'SceneMarker')]),
  spatial(38, 'scene-markers', 'data-label', [markers], [event('selectDevice', '选择设备', 'SceneMarker')]),
  spatial(39, 'scene-markers', 'alarm', [markers], [event('selectDevice', '选择设备', 'SceneMarker')]),
  spatial(40, 'device-property-card', 'default', [data('device', 'SpatialDevice | null', '设备属性')], [close]),
  spatial(41, 'spatial-map', 'base', [geo, data('points', 'Array<MapPoint>', '地图点位', false)], [event('selectFeature', '选择区域', 'GeoFeature'), event('selectPoint', '选择点位', 'MapPoint')]),
  spatial(42, 'spatial-map', 'points', [geo, points], [event('selectPoint', '选择点位', 'MapPoint'), event('selectCluster', '选择聚合', 'Array<MapPoint>')]),
  spatial(43, 'spatial-map', 'tracks', [geo, data('tracks', 'Array<{ id: string; name: string; positions: GeoPosition[] }>', '轨迹')], [event('selectFeature', '选择区域', 'GeoFeature')]),
  spatial(44, 'spatial-map', 'heat', [geo, data('heat', 'Array<{ id: string; position: GeoPosition; value: number; radius?: number }>', '热力数据')], [event('selectFeature', '选择区域', 'GeoFeature')]),
  spatial(45, 'globe-view', 'default', [geo, data('points', 'Array<MapPoint>', '地图点位', false), data('tracks', 'Array<MapTrack>', '轨迹', false)], [event('selectPoint', '选择点位', 'MapPoint'), event('selectFeature', '选择区域', 'GeoFeature')]),
  { id: 46, type: 'patrol-timeline', variant: 'patrol', fields: [field('start', '开始时间（毫秒）', 'number', '数据', 0), field('end', '结束时间（毫秒）', 'number', '数据', 1), field('value', '当前时间（毫秒）', 'number', '数据', 0), field('playing', '播放中', 'boolean', '状态', false)], slots: [data('range', '{ start: number; end: number; value: number }', '巡检时间范围')], events: [change, event('playingChange', '播放状态变化', 'boolean')], actions: ['seek', 'play', 'pause'] },
  { id: 47, type: 'dashboard-image', variant: 'carousel', fields: [title, interval], slots: [data('images', 'Array<{ id: string; src: string; alt: string; caption?: string }>', '图片')], stateful: true },
  list(48, 'dashboard-video', 'default', [data('source', '{ src: string; type?: string } | null', '视频源')]),
  { id: 49, type: 'time-range-control', fields: [disabled], slots: [data('value', '{ start: string; end: string }', '时间范围')], events: [change], actions: ['change'] },
  { id: 50, type: 'patrol-timeline', variant: 'history', fields: [field('start', '开始时间（毫秒）', 'number', '数据', 0), field('end', '结束时间（毫秒）', 'number', '数据', 1), field('value', '当前时间（毫秒）', 'number', '数据', 0), field('playing', '播放中', 'boolean', '状态', false)], slots: [data('range', '{ start: number; end: number; value: number }', '历史时间范围')], events: [change, event('playingChange', '播放状态变化', 'boolean')], actions: ['seek', 'play', 'pause'] },
  { id: 51, type: 'segmented-control', fields: [field('label', '标签', 'string', '基础', ''), field('value', '当前值', 'string', '数据', ''), disabled], slots: [data('options', 'Array<{ value: string; label: string }>', '选项')], events: [change], actions: ['change'] },
  { id: 52, type: 'search-filter', fields: [field('query', '搜索内容', 'string', '数据', ''), field('filter', '筛选值', 'string', '数据', ''), disabled], slots: [data('options', 'Array<{ value: string; label: string }>', '筛选选项')], events: [event('queryChange', '搜索变化', 'string'), event('filterChange', '筛选变化', 'string')], actions: ['change'] },
  { id: 53, type: 'dashboard-button', fields: [field('label', '按钮文字', 'string', '基础', '按钮'), disabled], events: [click], actions: ['click'] },
  { id: 54, type: 'device-switch', fields: [field('label', '标签', 'string', '基础', '设备开关'), field('value', '当前值', 'boolean', '数据', false), field('confirm', '执行前确认', 'boolean', '交互', true), field('disabled', '禁用', 'boolean', '交互', true)], slots: [data('value', 'boolean', '设备状态')], events: [command], actions: ['command'] },
  { id: 55, type: 'parameter-stepper', fields: [field('label', '标签', 'string', '基础', '参数'), field('value', '当前值', 'number', '数据', 0), ...range, field('step', '步长', 'number', '交互', 1, { exclusiveMin: 0 }), unit, field('confirm', '执行前确认', 'boolean', '交互', true), field('disabled', '禁用', 'boolean', '交互', true)], slots: [data('value', 'number', '设备参数')], events: [command], actions: ['command'] },
  spatial(56, 'scene-chart-link', 'default', [data('device', 'SpatialDevice', '场景设备'), data('data', '绑定的图表数据', '图表数据')], [event('selectDevice', '选择设备', 'SpatialDevice')]),
  { id: 57, type: 'glass-panel', fields: [title, field('content', '内容', 'string', '基础', '')] },
  { id: 58, type: 'dashboard-text', fields: [title, field('content', '文本', 'string', '基础', '')] },
  { id: 59, type: 'icon-divider', fields: [field('label', '标签', 'string', '基础', ''), field('icon', '图标标识', 'string', '外观', '')] },
  { id: 60, type: 'widget-container', fields: [title, field('content', '内容', 'string', '基础', '')] },
  { id: 61, type: 'dashboard-overlay', variant: 'dialog', fields: [title, field('content', '内容', 'string', '基础', ''), field('open', '打开', 'boolean', '状态', false)], events: [close], actions: ['open', 'close'] },
  { id: 62, type: 'dashboard-clock', variant: 'live', fields: [field('locale', '语言区域', 'string', '外观', 'zh-CN'), field('timeZone', '时区', 'string', '外观', '')] },
  { id: 63, type: 'widget-state', fields: [state, error], events: [retry], actions: ['retry'] },
  // 附加变体沿用目录编号以便关联目录，不新增目录条目；原有 type/variant 不变。
  meter(9, 'signal'),
  chart(13, 'multi-series-chart', 'area', [series], [field('area', '面积图', 'boolean', '外观', true)]),
  chart(14, 'grouped-bar-chart', 'bar', [namedValues]),
  chart(16, 'pie-chart', 'pie', [namedValues], [field('donut', '环形', 'boolean', '外观', false)]),
  chart(17, 'scatter-chart', 'scatter', [data('data', 'Array<{ label: string; x: number | null; y: number | null }>')], [field('xLabel', '横轴名称', 'string', '外观', 'X'), field('xUnit', '横轴单位', 'string', '外观', '')]),
  chart(23, 'tree-chart', 'treemap', [data('data', 'Array<TreeNode>')]),
  chart(25, 'distribution-chart', 'boxplot', [data('values', 'Array<number | null>')]),
  list(47, 'dashboard-image', 'image', [data('image', '{ id: string; src: string; alt: string; caption?: string } | null', '图片')]),
  { id: 61, type: 'dashboard-overlay', variant: 'drawer', fields: [title, field('content', '内容', 'string', '基础', ''), field('open', '打开', 'boolean', '状态', false)], events: [close], actions: ['open', 'close'] },
];

function makeDefinition(spec: DefinitionSpec): DashboardDefinition {
  const catalog = DASHBOARD_CATALOG.find(item => item.id === spec.id);
  if (!catalog) throw new Error(`大屏目录不存在编号 ${spec.id}`);
  const fields = [...(spec.fields ?? []), ...(spec.stateful ? [state, error] : [])];
  const defaultProps: JsonObject = {};
  for (const item of fields) defaultProps[item.name] = item.defaultValue;
  return {
    id: spec.id, type: spec.type, variant: spec.variant ?? 'default', name: catalog.name, group: catalog.group,
    defaultProps, fields, dataSlots: spec.slots ?? [],
    events: [...(spec.events ?? []), ...(spec.stateful ? [retry] : [])],
    capabilities: { visibility: true, actions: spec.actions ?? (spec.events ?? []).map(item => item.id) },
  };
}

/** type 与 variant 的组合才是持久化身份；id 仅对应当前目录编号。 */
export const DASHBOARD_REGISTRY: readonly DashboardDefinition[] = specs.map(makeDefinition);

export function getDashboardDefinitionById(id: number): DashboardDefinition | undefined {
  return DASHBOARD_REGISTRY.find(item => item.id === id);
}

/** 同一 type 可能有多个变体，必须指定 variant，避免静默选错。 */
export function getDashboardDefinitionByType(type: string, variant = 'default'): DashboardDefinition | undefined {
  return DASHBOARD_REGISTRY.find(item => item.type === type && item.variant === variant);
}

/** 未知身份立即报错；深拷贝避免实例之间共享可变默认值。 */
export function createDashboardDefaultProps(type: string, variant = 'default'): JsonObject {
  const definition = getDashboardDefinitionByType(type, variant);
  if (!definition) throw new Error(`未知大屏组件类型或变体：${type}/${variant}`);
  return JSON.parse(JSON.stringify(definition.defaultProps)) as JsonObject;
}

/** 校验配置值，不校验外部绑定数据或执行宿主动作。 */
export function validateProps(type: string, variant: string, props: Record<string, unknown>): PropValidationError[] {
  const definition = getDashboardDefinitionByType(type, variant);
  if (!definition) return [{ field: 'type', message: `未知大屏组件类型或变体：${type}/${variant}` }];
  const errors: PropValidationError[] = [];
  const known = new Set(definition.fields.map(item => item.name));
  for (const key of Object.keys(props)) if (!known.has(key)) errors.push({ field: key, message: `未知属性：${key}` });
  for (const item of definition.fields) {
    const current = props[item.name];
    if (current === undefined) continue;
    if (current === null && item.defaultValue === null) continue;
    if (item.kind === 'number') {
      if (typeof current !== 'number' || !Number.isFinite(current)) errors.push({ field: item.name, message: `${item.label}必须是有限数字` });
      else if ((item.min !== undefined && current < item.min) || (item.max !== undefined && current > item.max) || (item.exclusiveMin !== undefined && current <= item.exclusiveMin) || (item.integer && !Number.isInteger(current))) errors.push({ field: item.name, message: `${item.label}超出允许范围或不是整数` });
    } else if (item.kind === 'select') {
      if (typeof current !== 'string' || !item.options?.includes(current)) errors.push({ field: item.name, message: `${item.label}不在允许的选项中` });
    } else if (item.kind !== 'json' && typeof current !== item.kind) errors.push({ field: item.name, message: `${item.label}类型应为 ${item.kind}` });
  }
  const effective = { ...definition.defaultProps, ...props };
  if (typeof effective.min === 'number' && typeof effective.max === 'number' && Number.isFinite(effective.min) && Number.isFinite(effective.max) && effective.max <= effective.min) errors.push({ field: 'max', message: '最大值必须大于最小值' });
  if (typeof effective.start === 'number' && typeof effective.end === 'number' && Number.isFinite(effective.start) && Number.isFinite(effective.end) && effective.end <= effective.start) errors.push({ field: 'end', message: '结束时间必须大于开始时间' });
  if (type === 'parameter-stepper' && typeof effective.value === 'number' && typeof effective.min === 'number' && typeof effective.max === 'number' && (effective.value < effective.min || effective.value > effective.max)) errors.push({ field: 'value', message: '参数值必须处于最小值与最大值之间' });
  return errors;
}
