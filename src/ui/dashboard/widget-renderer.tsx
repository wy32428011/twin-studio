import { memo, type ReactNode } from 'react';
import { z } from 'zod';
import type { DashboardWidget } from '../../shared/dashboard';
import type { WidgetControlValues } from './interaction-runtime';
import { getDashboardDefinitionByType, validateProps } from './registry';
import { DashboardText, GlassPanel, MetricCard, ProgressGauge, RankingList, SegmentedControl, StatusBadge, TrendChart } from './components';
import { BarChart, BoxPlotChart, BubbleChart, CompositeMetric, FlipNumber, FunnelChart, GroupedBarChart, Heatmap, HistogramChart, Meter, MultiSeriesChart, PieChart, RadarChart, SankeyChart, ScatterChart, StackedAreaChart, StatusTimeline, TopologyChart, TreemapChart, TreeChart, type SeriesColorMap, type SeriesColorSlot } from './extended-charts';
import { ActivityList, AlarmCounts, AlarmDetail, AlarmList, CarouselTable, DashboardButton, DashboardDialog, DashboardDrawer, DashboardImage, DashboardVideo, DataTable, DeviceSwitch, IconDivider, ImageCarousel, KeyValueTable, LiveClock, ParameterStepper, SearchFilter, TimeRangeControl, WidgetContainer, WidgetState, type CommandResult } from './extended-widgets';
import { DevicePropertyCard, GlobeView, PatrolTimeline, SceneViewport, SpatialLayerControl, SpatialMap, type GeoFeatureCollection, type GeoPosition, type SpatialDevice, type SceneMarker } from './extended-spatial';

const finite = z.number().finite();
const maybeNumber = finite.nullable();
const text = z.string();
const status = z.enum(['success', 'warning', 'error', 'info', 'offline']);
const named = z.object({ label: text, value: maybeNumber });
const series = z.object({ id: text, label: text, data: z.array(named) });
const alarm = z.object({ id: text, title: text, time: text, status, statusLabel: text.optional(), source: text.optional(), description: text.optional() });
const activity = z.object({ id: text, title: text, time: text, status: status.optional(), statusLabel: text.optional(), description: text.optional() });
const scalarNode = z.union([text, finite, z.null()]);
const device = z.object({ id: text, name: text, status: text.optional(), properties: z.array(z.object({ label: text, value: scalarNode })).optional() });
const marker = device.extend({ x: finite, y: finite, displayValue: scalarNode.optional(), alarm: z.boolean().optional() });
const layer = z.object({ id: text, label: text, visible: z.boolean(), disabled: z.boolean().optional() });
const position = z.array(finite).min(2).max(3).refine(p => p[0] >= -180 && p[0] <= 180 && p[1] >= -90 && p[1] <= 90).transform((p): [number, number, ...number[]] => [p[0], p[1], ...p.slice(2)]);
const point = z.object({ id: text, name: text, position, value: finite.optional() });
const track = z.object({ id: text, name: text, positions: z.array(position).max(10000) });
const heat = z.object({ id: text, position, value: finite, radius: finite.positive().max(600).optional() });
const positions = z.array(position).max(10000);
// 限制嵌套和数量，避免不可信地理数据触发无限递归或过量绘制。
function geometryValid(value: unknown, depth = 0): boolean {
  if (depth > 8 || !value || typeof value !== 'object' || Array.isArray(value)) return false;
  const g = value as Record<string, unknown>;
  switch (g.type) {
    case 'Point': return position.safeParse(g.coordinates).success;
    case 'MultiPoint': case 'LineString': return positions.safeParse(g.coordinates).success;
    case 'MultiLineString': case 'Polygon': return z.array(positions).max(1000).safeParse(g.coordinates).success;
    case 'MultiPolygon': return z.array(z.array(positions).max(1000)).max(1000).safeParse(g.coordinates).success;
    case 'GeometryCollection': return Array.isArray(g.geometries) && g.geometries.length <= 1000 && g.geometries.every(item => geometryValid(item, depth + 1));
    default: return false;
  }
}
const feature = z.object({ type: z.literal('Feature'), id: z.union([text, finite]).optional(), geometry: z.unknown(), properties: z.record(z.string(), z.unknown()).nullable().optional() }).refine(f => (f.geometry === null || geometryValid(f.geometry)) && (f.properties?.name == null || typeof f.properties.name === 'string' || typeof f.properties.name === 'number'));
const geo = z.object({ type: z.literal('FeatureCollection'), features: z.array(feature).max(10000) });
const tree: z.ZodType<{ id: string; label: string; value?: number | null; children?: unknown[] }> = z.object({ id: text, label: text, value: maybeNumber.optional(), children: z.array(z.unknown()).optional() });
function validTree(value: unknown, depth = 0): boolean {
  if (depth > 32 || !Array.isArray(value) || value.length > 1000) return false;
  return value.every(item => { const parsed = tree.safeParse(item); return parsed.success && (parsed.data.children === undefined || validTree(parsed.data.children, depth + 1)); });
}
const safeKey = text.regex(/^[A-Za-z_][A-Za-z0-9_-]{0,127}$/).refine(key => !['__proto__', 'prototype', 'constructor'].includes(key.toLowerCase()));
const columns = z.array(z.object({ key: safeKey, label: text })).max(100);
const row = z.record(z.string(), z.unknown());
const options = z.array(z.object({ value: text, label: text }));
const compositeList = z.array(named.extend({ unit: text.optional(), change: maybeNumber.optional(), trend: z.array(maybeNumber).optional() }));
const positiveFinite = finite.positive();
const namedList = z.array(named);
const seriesList = z.array(series);
const rankingList = z.array(z.object({ id: text, label: text, value: finite }));
const scatterList = z.array(z.object({ label: text, x: maybeNumber, y: maybeNumber }));
const bubbleList = z.array(z.object({ label: text, x: maybeNumber, y: maybeNumber, size: maybeNumber, seriesId: text.optional(), seriesLabel: text.optional() }));
const heatmapList = z.array(z.object({ x: text, y: text, value: maybeNumber }));
const radarAxes = z.array(z.object({ label: text, max: finite }));
const radarSeries = z.array(z.object({ id: text, label: text, values: z.array(maybeNumber) }));
const sankeyNodes = z.array(z.object({ id: text, label: text, column: finite }));
const sankeyLinks = z.array(z.object({ source: text, target: text, value: maybeNumber }));
const topologyNodes = z.array(z.object({ id: text, label: text, x: finite, y: finite }));
const topologyLinks = z.array(z.object({ source: text, target: text, value: maybeNumber.optional(), label: text.optional() }));
const timelineList = z.array(z.object({ label: text, start: maybeNumber, end: maybeNumber, status: text }));
const numberList = z.array(maybeNumber);
const keyValueList = z.array(z.object({ id: text, label: text, value: scalarNode }));
const tableRowList = z.array(row).max(10000);
const alarmCountList = z.array(z.object({ id: text, label: text, count: maybeNumber, status }));
const alarmList = z.array(alarm);
const alarmNullable = alarm.nullable();
const activityList = z.array(activity);
const markerList = z.array(marker);
const layerList = z.array(layer);
const deviceNullable = device.nullable();
const pointList = z.array(point).max(10000);
const trackList = z.array(track).max(10000);
const heatList = z.array(heat).max(10000);
const patrolRange = z.object({ start: finite, end: finite, value: finite, playing: z.boolean().optional() }).refine(v => v.end >= v.start && Math.abs(v.start) <= 8640000000000000 && Math.abs(v.end) <= 8640000000000000 && Math.abs(v.value) <= 8640000000000000);
const imageItem = z.object({ id: text, src: text, alt: text, caption: text.optional() });
const imageNullable = imageItem.nullable();
const imageList = z.array(imageItem);
const videoSourceNullable = z.object({ src: text, type: text.optional() }).nullable();
const timeRangeValue = z.object({ start: text, end: text });
const booleanValue = z.boolean();
// 仅内置 WGS84 等经纬投影；不执行配置或数据中的函数。
const wgs84Project = ([lon, lat]: GeoPosition): [number, number] | null =>
  Number.isFinite(lon) && Number.isFinite(lat) && lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90
    ? [(lon + 180) / 360 * 600, (90 - lat) / 180 * 360]
    : null;
const emptyCommand = async (): Promise<never> => { throw new Error('未接入设备命令适配器'); };
const noop = () => {};
function hashSlot(id: string): SeriesColorSlot {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return ((hash >>> 0) % 4 + 1) as SeriesColorSlot;
}
function resolveNonCollidingColors(ids: readonly string[], maxSlot: 3 | 4 = 4): SeriesColorMap | undefined {
  if (ids.length === 0 || ids.length > maxSlot) return undefined;
  const unique = Array.from(new Set(ids));
  if (unique.length !== ids.length || unique.length > maxSlot) return undefined;
  const initial = unique.map(id => hashSlot(id));
  if (initial.every(slot => slot <= maxSlot) && new Set(initial).size === initial.length) return undefined;
  const used = new Set<SeriesColorSlot>();
  const map: Record<string, SeriesColorSlot> = {};
  const remaining: string[] = [];
  for (const id of unique) {
    const slot = hashSlot(id);
    if (slot <= maxSlot && !used.has(slot)) {
      used.add(slot);
      map[id] = slot;
    } else {
      remaining.push(id);
    }
  }
  const allSlots: SeriesColorSlot[] = maxSlot === 3 ? [1, 2, 3] : [1, 2, 3, 4];
  for (const id of remaining) {
    const free = allSlots.find(slot => !used.has(slot));
    if (free !== undefined) {
      used.add(free);
      map[id] = free;
    }
  }
  return map;
}
// 目录编号不是持久化身份；这些仅是渲染器内部的分支编号。
const rendererCases: Readonly<Record<string, number>> = {
  'metric-card/default': 1, 'composite-metric/default': 2, 'status-badge/default': 3,
  'meter/gauge': 4, 'progress-gauge/default': 5, 'meter/bar': 6, 'meter/liquid': 7, 'meter/temperature': 8, 'meter/battery': 9, 'meter/signal': 9,
  'flip-number/default': 10, 'trend-chart/single': 11, 'multi-series-chart/line': 12, 'multi-series-chart/stacked-area': 13, 'multi-series-chart/area': 13,
  'grouped-bar-chart/grouped': 14, 'grouped-bar-chart/bar': 14, 'ranking-list/default': 15, 'pie-chart/donut': 16, 'pie-chart/pie': 16,
  'scatter-chart/bubble': 17, 'scatter-chart/scatter': 17, 'heatmap/default': 18, 'radar-chart/default': 19, 'funnel-chart/default': 20,
  'sankey-chart/default': 21, 'topology-chart/default': 22, 'tree-chart/tree': 23, 'tree-chart/treemap': 23, 'status-timeline/chart': 24,
  'distribution-chart/histogram': 25, 'distribution-chart/boxplot': 25, 'key-value-table/default': 26, 'data-table/default': 27, 'data-table/carousel': 28,
  'alarm-counts/default': 29, 'alarm-list/default': 30, 'activity-list/alarm-history': 31, 'activity-list/operation-log': 32, 'alarm-detail/default': 33, 'activity-list/tasks': 34,
  'scene-viewport/default': 35, 'spatial-layer-control/default': 36, 'scene-markers/device': 37, 'scene-markers/data-label': 38, 'scene-markers/alarm': 39,
  'device-property-card/default': 40, 'spatial-map/base': 41, 'spatial-map/points': 42, 'spatial-map/tracks': 43, 'spatial-map/heat': 44, 'globe-view/default': 45,
  'patrol-timeline/patrol': 46, 'dashboard-image/carousel': 47, 'dashboard-image/image': 47, 'dashboard-video/default': 48, 'time-range-control/default': 49,
  'patrol-timeline/history': 50, 'segmented-control/default': 51, 'search-filter/default': 52, 'dashboard-button/default': 53, 'device-switch/default': 54,
  'parameter-stepper/default': 55, 'scene-chart-link/default': 56, 'glass-panel/default': 57, 'dashboard-text/default': 58, 'icon-divider/default': 59,
  'widget-container/default': 60, 'dashboard-overlay/dialog': 61, 'dashboard-overlay/drawer': 61, 'dashboard-clock/live': 62, 'widget-state/default': 63,
};

/** data 以注册表槽位 ID 为键，值为宿主已解析的绑定结果。 */
export interface DashboardWidgetRendererProps {
  widget: DashboardWidget;
  data: Readonly<Record<string, unknown>>;
  onEvent?: (event: string, payload: unknown) => void;
  onCommand?: (widget: DashboardWidget, value: boolean | number) => Promise<CommandResult>;
  scene?: ReactNode;
  hostPassthrough?: boolean;
  controlValues?: WidgetControlValues;
}

export const DashboardWidgetRenderer = memo(function DashboardWidgetRenderer({ widget, data, onEvent, onCommand, scene, hostPassthrough = false, controlValues }: DashboardWidgetRendererProps) {
  const definition = getDashboardDefinitionByType(widget.type, widget.variant);
  const message = (value: string) => <GlassPanel title={widget.name}><div role="status">{value}</div></GlassPanel>;
  if (!definition) return message(`未知组件类型或变体：${widget.type}/${widget.variant}`);
  if (widget.componentVersion !== 1) return message(`不支持的组件版本：${widget.componentVersion}`);
  const errors = validateProps(widget.type, widget.variant, widget.props);
  if (errors.length) return message(`组件配置无效：${errors.map(error => error.message).join('；')}`);
  const rendererCase = rendererCases[`${widget.type}/${widget.variant}`];
  if (rendererCase === undefined) return message('组件尚未接入渲染器');
  const p = { ...definition.defaultProps, ...widget.props } as Record<string, any>;
  const title: string = p.title || widget.name;
  const emit = (event: string, payload: unknown) => { if (definition.events.some(item => item.id === event)) onEvent?.(event, payload); };
  const retry = onEvent && definition.events.some(item => item.id === 'retry') ? () => emit('retry', undefined) : undefined;
  // 业务状态不得由持久化配置冒充；是否可显示由宿主提供的绑定数据决定。
  const emptyText = typeof data.__emptyText === 'string' && data.__emptyText.trim() ? data.__emptyText.trim() : undefined;
  const common = { title, unit: p.unit as string | undefined, description: p.description as string | undefined, state: 'ready' as const, ...(emptyText ? { emptyText } : {}), onRetry: retry };
  const slots: Record<string, unknown> = {};
  const twinAutoFeedTypes = new Set([
    'scene-viewport',
    'spatial-layer-control',
    'scene-markers',
    'device-property-card',
    'patrol-timeline',
    'scene-chart-link',
    'alarm-list',
  ]);
  for (const slot of definition.dataSlots) {
    if (slot.id === 'scene') {
      if (slot.required && scene == null && !(hostPassthrough && widget.type === 'scene-viewport')) {
        return message('未提供宿主场景');
      }
      continue;
    }
    const hasBinding = Object.prototype.hasOwnProperty.call(widget.bindings, slot.id);
    const hasData = Object.prototype.hasOwnProperty.call(data, slot.id) && data[slot.id] !== undefined;
    if ((!hasBinding && !twinAutoFeedTypes.has(widget.type)) || !hasData) {
      if (slot.required) return message(`未绑定或未提供数据：${slot.label}（${slot.id}）`);
      continue;
    }
    slots[slot.id] = data[slot.id];
  }
  function read<T>(id: string, schema: z.ZodType<T>, fallback?: T): T {
    if (!(id in slots) && fallback !== undefined) return fallback;
    const result = schema.safeParse(slots[id]);
    if (!result.success) throw new Error(`数据槽 ${id} 格式无效`);
    return result.data;
  }
  try {
    switch (rendererCase) {
      case 1: { const value = read('value', maybeNumber); const change = read('change', maybeNumber, null); return <MetricCard {...common} value={value} change={change === null ? undefined : { value: change, label: '变化' }} />; }
      case 2: return <CompositeMetric {...common} data={read('data', compositeList)} />;
      case 3: return <StatusBadge status={read('status', status)}>{p.label || undefined}</StatusBadge>;
      case 4: case 6: case 7: case 8: case 9: return <Meter {...common} kind={widget.variant as 'gauge' | 'bar' | 'liquid' | 'temperature' | 'battery' | 'signal'} value={read('value', maybeNumber)} min={p.min} max={p.max} />;
      case 5: { const total = read('total', positiveFinite); return <ProgressGauge {...common} value={read('value', maybeNumber)} total={total} />; }
      case 10: return <FlipNumber {...common} value={read('value', maybeNumber)} />;
      case 11: return <TrendChart {...common} data={read('data', namedList)} />;
      case 12: { const list = read('series', seriesList); return <MultiSeriesChart {...common} series={list} colors={resolveNonCollidingColors(list.map(s => s.id))} />; }
      case 13: { const list = read('series', seriesList); const colors = resolveNonCollidingColors(list.map(s => s.id)); return widget.variant === 'area' ? <MultiSeriesChart {...common} area series={list} colors={colors} /> : <StackedAreaChart {...common} series={list} colors={colors} />; }
      case 14: { if (widget.variant === 'bar') return <BarChart {...common} data={read('data', namedList)} />; const list = read('series', seriesList); return <GroupedBarChart {...common} series={list} colors={resolveNonCollidingColors(list.map(s => s.id))} />; }
      case 15: return <RankingList {...common} items={read('items', rankingList)} />;
      case 16: { const list = read('data', namedList); const goodIds = list.filter(d => typeof d.value === 'number' && Number.isFinite(d.value) && d.value >= 0).map(d => d.label); return <PieChart {...common} donut={widget.variant === 'donut'} data={list} colors={resolveNonCollidingColors(goodIds)} />; }
      case 17: { if (widget.variant === 'scatter') return <ScatterChart {...common} xLabel={p.xLabel} xUnit={p.xUnit} data={read('data', scatterList)} />; const list = read('data', bubbleList); const groupIds = Array.from(new Set(list.map(d => d.seriesId ?? 'default'))); return <BubbleChart {...common} xLabel={p.xLabel} xUnit={p.xUnit} sizeLabel={p.sizeLabel} sizeUnit={p.sizeUnit} data={list} colors={resolveNonCollidingColors(groupIds, 3)} />; }
      case 18: return <Heatmap {...common} data={read('data', heatmapList)} />;
      case 19: { const list = read('series', radarSeries); return <RadarChart {...common} axes={read('axes', radarAxes)} series={list} colors={resolveNonCollidingColors(list.map(s => s.id))} />; }
      case 20: return <FunnelChart {...common} data={read('data', namedList)} />;
      case 21: return <SankeyChart {...common} nodes={read('nodes', sankeyNodes)} links={read('links', sankeyLinks)} />;
      case 22: return <TopologyChart {...common} nodes={read('nodes', topologyNodes)} links={read('links', topologyLinks)} />;
      case 23: { if (!validTree(slots.data)) throw new Error('数据槽 data 的树结构无效'); const treeData = slots.data as Parameters<typeof TreeChart>[0]['data']; return widget.variant === 'treemap' ? <TreemapChart {...common} data={treeData} /> : <TreeChart {...common} data={treeData} />; }
      case 24: return <StatusTimeline {...common} data={read('data', timelineList)} />;
      case 25: return widget.variant === 'boxplot' ? <BoxPlotChart {...common} values={read('values', numberList)} /> : <HistogramChart {...common} bins={p.bins} values={read('values', numberList)} />;
      case 26: return <KeyValueTable {...common} items={read('items', keyValueList)} />;
      case 27: case 28: {
        const rows = read('rows', tableRowList); const cols = read('columns', columns);
        // 只读取明确声明的自有字段；渲染函数由适配器生成，不执行数据中的代码。
        const tableColumns = cols.map(col => ({ ...col, render: (item: Record<string, unknown>) => { const value = Object.prototype.hasOwnProperty.call(item, col.key) ? item[col.key] : null; return typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) ? String(value) : '—'; } }));
        const indexedRows = rows.map((item, index) => ({ item, index }));
        const safeColumns = tableColumns.map(col => ({ key: col.key, label: col.label, render: (entry: typeof indexedRows[number]) => col.render(entry.item) }));
        const tableProps = { ...common, rows: indexedRows, columns: safeColumns, rowKey: (entry: typeof indexedRows[number]) => String(entry.index) };
        return rendererCase === 28 ? <CarouselTable {...tableProps} pageSize={p.pageSize} intervalMs={p.intervalMs} /> : <DataTable {...tableProps} />;
      }
      case 29: return <AlarmCounts {...common} items={read('items', alarmCountList)} />;
      case 30: return <AlarmList {...common} items={read('items', alarmList)} onSelect={onEvent ? item => emit('select', item) : undefined} />;
      case 31: case 32: case 34: return <ActivityList {...common} items={read('items', activityList)} onSelect={onEvent ? item => emit('select', item) : undefined} />;
      case 33: return <AlarmDetail {...common} item={read('item', alarmNullable)} />;
      case 35: case 37: case 38: case 39: {
        const markers = read('markers', markerList, []) as SceneMarker[];
        const layers = rendererCase === 35 ? read('layers', layerList, []) : [];
        const selectedId = typeof data.selectedId === 'string' && data.selectedId.trim() ? data.selectedId : undefined;
        return <SceneViewport title={title} scene={rendererCase === 35 ? scene : undefined} passthrough={rendererCase === 35 && hostPassthrough} markers={markers} selectedId={selectedId} layers={layers} onSelectDevice={onEvent ? item => emit('selectDevice', item) : undefined} onLayerChange={onEvent && rendererCase === 35 ? (id, visible) => emit('layerChange', { id, visible }) : undefined} />;
      }
      case 36: return <SpatialLayerControl layers={read('layers', layerList)} onChange={onEvent ? (id, visible) => emit('layerChange', { id, visible }) : undefined} />;
      case 40: return <DevicePropertyCard device={read('device', deviceNullable) as SpatialDevice | null} onClose={onEvent ? () => emit('close', undefined) : undefined} />;
      case 41: case 42: case 43: case 44: case 45: {
        const geojson = read('geojson', geo) as GeoFeatureCollection;
        const points = read('points', pointList, []);
        const tracks = read('tracks', trackList, []);
        const heats = read('heat', heatList, []);
        if (rendererCase === 45) return <GlobeView title={title} geojson={geojson} points={points} tracks={tracks} onSelectPoint={onEvent ? item => emit('selectPoint', item) : undefined} onSelectFeature={onEvent ? item => emit('selectFeature', item) : undefined} />;
        return <SpatialMap title={title} geojson={geojson} project={wgs84Project} points={points} tracks={tracks} heat={heats} clusterRadius={rendererCase === 42 ? 12 : undefined} onSelectPoint={onEvent && (rendererCase === 41 || rendererCase === 42) ? item => emit('selectPoint', item) : undefined} onSelectCluster={onEvent && rendererCase === 42 ? item => emit('selectCluster', item) : undefined} onSelectFeature={onEvent && rendererCase !== 42 ? item => emit('selectFeature', item) : undefined} />;
      }
      case 46: case 50: {
        const range = read('range', patrolRange);
        const isHistory = widget.variant === 'history';
        return (
          <PatrolTimeline
            start={range.start}
            end={range.end}
            value={range.value}
            playing={range.playing ?? Boolean(p.playing)}
            formatTime={isHistory ? undefined : value => `${Math.round(value / 100)}%`}
            onChange={onEvent ? value => emit('change', value) : undefined}
            onPlayingChange={onEvent ? value => emit('playingChange', value) : undefined}
          />
        );
      }
      case 47: { return widget.variant === 'image' ? <DashboardImage {...common} image={read('image', imageNullable)} /> : <ImageCarousel {...common} intervalMs={p.intervalMs} images={read('images', imageList)} />; }
      case 48: return <DashboardVideo {...common} source={read('source', videoSourceNullable)} />;
      case 49: return <TimeRangeControl value={read('value', timeRangeValue)} disabled={p.disabled || !onEvent} onChange={value => emit('change', value)} />;
      case 51: return <SegmentedControl label={p.label} value={controlValues?.value ?? p.value} options={read('options', options)} disabled={p.disabled || !onEvent} onChange={value => emit('change', value)} />;
      case 52: return <SearchFilter query={controlValues?.query ?? p.query} filter={controlValues?.filter ?? p.filter} options={read('options', options)} disabled={p.disabled || !onEvent} onQueryChange={value => emit('queryChange', value)} onFilterChange={value => emit('filterChange', value)} />;
      case 53: return <DashboardButton disabled={p.disabled || !onEvent} onClick={() => emit('click', undefined)}>{p.label}</DashboardButton>;
      case 54: return onCommand ? <DeviceSwitch label={p.label} value={read('value', booleanValue)} confirm={p.confirm} disabled={Boolean(p.disabled)} onCommand={next => onCommand(widget, next)} /> : <><DeviceSwitch label={p.label} value={read('value', booleanValue)} confirm={p.confirm} disabled onCommand={emptyCommand} /><span>未接入设备命令适配器</span></>;
      case 55: return onCommand ? <ParameterStepper label={p.label} value={read('value', finite)} min={p.min} max={p.max} step={p.step} unit={p.unit} confirm={p.confirm} disabled={Boolean(p.disabled)} onCommand={next => onCommand(widget, next)} /> : <><ParameterStepper label={p.label} value={read('value', finite)} min={p.min} max={p.max} step={p.step} unit={p.unit} confirm={p.confirm} disabled onCommand={emptyCommand} /><span>未接入设备命令适配器</span></>;
      case 56: { const current = read('device', deviceNullable) as SpatialDevice | null; const chartData = read('data', namedList); return <><DevicePropertyCard device={current} /><TrendChart {...common} data={chartData} />{onEvent && current ? <DashboardButton onClick={() => emit('selectDevice', current)}>选择设备</DashboardButton> : null}</>; }
      case 57: return <GlassPanel title={title}>{p.content}</GlassPanel>;
      case 58: return <DashboardText title={title}>{p.content}</DashboardText>;
      case 59: return <IconDivider label={p.label} icon={p.icon} />;
      case 60: return <WidgetContainer title={title}>{p.content}</WidgetContainer>;
      case 61: { if (p.open && !onEvent) return message('弹层缺少关闭事件处理器'); const props = { title, open: p.open as boolean, onClose: onEvent ? () => emit('close', undefined) : noop, children: p.content as string }; return widget.variant === 'drawer' ? <DashboardDrawer {...props} /> : <DashboardDialog {...props} />; }
      case 62: return <LiveClock locale={p.locale} timeZone={p.timeZone || undefined} />;
      case 63: return <WidgetState state={p.state} error={p.error} onRetry={retry}>{p.state === 'ready' ? '状态正常' : null}</WidgetState>;
      default: return message('组件尚未接入渲染器');
    }
  } catch (error) {
    return message(error instanceof Error ? error.message : '绑定数据无效');
  }
});
