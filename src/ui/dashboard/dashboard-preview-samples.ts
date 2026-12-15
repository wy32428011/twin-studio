import type { DashboardWidget } from '../../shared/dashboard';
import { DASHBOARD_CATALOG } from './catalog';
import { SAMPLE_ALARMS, SAMPLE_DEVICES, SAMPLE_RANKING, SAMPLE_TREND } from './catalog-samples';
import { defaultWidgetSize, type CanvasSize } from './dashboardLayout';
import { createDashboardDefaultProps, type DashboardDefinition, type JsonObject } from './registry';

const PREVIEW_QUERY_ID = '00000000-0000-4000-8000-000000000099';

/** 内联 SVG Data URI，确保在 Electron、中台 Web 与独立预览三端均通过 safeMediaUrl 校验。 */
const SAMPLE_CAMPUS_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" role="img" aria-label="示例园区插画">' +
  '<defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="#6fa8c9"/><stop offset="1" stop-color="#c9e2eb"/></linearGradient></defs>' +
  '<rect width="640" height="360" fill="url(#s)"/>' +
  '<path d="M0 260 160 200 330 255 480 195 640 245V360H0Z" fill="#4c8094"/>' +
  '<path d="M175 230v-90l120-45 105 45v90l-105 48Z" fill="#d8e9ef"/>' +
  '<path d="M295 95v183l105-48v-90Z" fill="#93bacd"/>' +
  '<path d="M198 151v63m24-72v63m24-72v63m24-72v63m51-68v68m24-58v68m24-57v67" stroke="#537d94" stroke-width="5"/>' +
  '<text x="20" y="340" fill="#17384d" font-family="sans-serif" font-size="18">示例图片 · 非真实园区</text></svg>';

export const PREVIEW_SAMPLE_IMAGE_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(SAMPLE_CAMPUS_SVG)}`;

const SAMPLE_NAMED = [
  { label: '研发中心', value: 42 },
  { label: '智慧工厂', value: 35 },
  { label: '物流中心', value: 28 },
  { label: '能源站', value: 19 },
];

const SAMPLE_SERIES = [
  {
    id: 'device-a',
    label: '设备 A',
    data: SAMPLE_TREND.map(point => ({ label: point.label, value: point.value })),
  },
  {
    id: 'device-b',
    label: '设备 B',
    data: SAMPLE_TREND.map((point, index) => ({
      label: point.label,
      value: index === 2 || point.value === null ? null : Math.round(point.value * 0.72),
    })),
  },
];

const SAMPLE_STACKED_SERIES = [
  {
    id: 'east',
    label: '东区负荷',
    data: SAMPLE_TREND.map(point => ({ label: point.label, value: point.value })),
  },
  {
    id: 'west',
    label: '西区负荷',
    data: SAMPLE_TREND.map(point => ({
      label: point.label,
      value: point.value === null ? null : Math.round(point.value * 0.65),
    })),
  },
];

const SAMPLE_BAR_SERIES = [
  {
    id: 'cur',
    label: '本期',
    data: [
      { label: '一厂', value: 64 },
      { label: '二厂', value: 52 },
      { label: '仓储', value: 41 },
      { label: '园区', value: 33 },
    ],
  },
  {
    id: 'prev',
    label: '上期',
    data: [
      { label: '一厂', value: 51 },
      { label: '二厂', value: 48 },
      { label: '仓储', value: 36 },
      { label: '园区', value: 29 },
    ],
  },
];

const SAMPLE_TREE = [
  {
    id: 'park',
    label: '园区',
    children: [
      { id: 'factory', label: '智慧工厂', value: 45 },
      { id: 'office', label: '研发办公', value: 30 },
      { id: 'warehouse', label: '立体仓储', value: 25 },
    ],
  },
];

const SAMPLE_TABLE_COLUMNS = [
  { key: 'name', label: '设备' },
  { key: 'status', label: '状态' },
  { key: 'temperature', label: '温度(°C)' },
];

const SAMPLE_TABLE_ROWS = SAMPLE_DEVICES.map(item => ({
  id: item.id,
  name: item.name,
  status: item.status,
  temperature: item.temperature,
}));

const SAMPLE_ALARM_ITEMS = SAMPLE_ALARMS.map(item => ({ ...item }));

const SAMPLE_ACTIVITY_LOGS = [
  { id: 'log-1', title: '巡检策略已切换至夜间模式', time: '10:24', status: 'info' as const, description: '示例操作记录' },
  { id: 'log-2', title: '水泵 A 阈值已核对', time: '09:48', status: 'success' as const, description: '示例操作记录' },
  { id: 'log-3', title: '风机 C 链路待复检', time: '09:10', status: 'warning' as const, description: '示例操作记录' },
];

const SAMPLE_TASK_ITEMS = [
  { id: 'task-1', title: '冷机换热器例行巡检', time: '进行中 · 10:30', status: 'info' as const, description: '责任班组 A' },
  { id: 'task-2', title: '3# 配电柜红外测温', time: '已完成 · 09:20', status: 'success' as const, description: '责任班组 B' },
];

const SAMPLE_LAYERS = [
  { id: 'building', label: '厂房建筑', visible: true },
  { id: 'equipment', label: '关键设备', visible: true },
  { id: 'pipeline', label: '管网管廊', visible: false },
];

const SAMPLE_MARKERS = [
  {
    id: 'pump-1',
    name: '水泵 A',
    status: '运行',
    x: 34,
    y: 44,
    properties: [{ label: '温度', value: '36.2 °C' }],
  },
  {
    id: 'fan-1',
    name: '风机 B',
    status: '待机',
    x: 68,
    y: 58,
    properties: [{ label: '转速', value: '1240 rpm' }],
  },
];

const SAMPLE_DATA_MARKERS = [
  { id: 'pump-1', name: '水泵 A', status: '运行', x: 32, y: 42, displayValue: '36.2 °C' },
  { id: 'tank-1', name: '储罐 02', status: '运行', x: 68, y: 54, displayValue: '62%' },
];

const SAMPLE_ALARM_MARKERS = [
  { id: 'fan-1', name: '风机 C', status: '告警', x: 52, y: 46, displayValue: '温度偏高', alarm: true },
  { id: 'pump-1', name: '水泵 A', status: '运行', x: 28, y: 66, displayValue: '正常' },
];

const SAMPLE_SPATIAL_DEVICE = {
  id: 'pump-1',
  name: '1# 循环水泵',
  status: '运行（示例）',
  properties: [
    { label: '出口温度', value: '36.2 °C' },
    { label: '额定负载', value: '72 %' },
    { label: '振动监测', value: null },
  ],
};

/**
 * DashboardWidgetRenderer 内置 wgs84Project（[-180..180, -90..90] -> 600×360）。
 * 示例地理多边形采用跨度适中的 WGS84 坐标，确保在 600×360 视口内清晰铺满。
 */
const SAMPLE_WGS84_GEO = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'west-zone',
      properties: { name: '西区厂房' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-130, 52],
            [-15, 58],
            [-5, -18],
            [-122, -32],
            [-130, 52],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      id: 'east-zone',
      properties: { name: '东区仓储' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [8, 56],
            [132, 48],
            [125, -36],
            [12, -24],
            [8, 56],
          ],
        ],
      },
    },
  ],
};

const SAMPLE_WGS84_POINTS = [
  { id: 'pt-1', name: '水泵 A', position: [-78, 22], value: 36 },
  { id: 'pt-2', name: '风机 B', position: [56, 26], value: 51 },
  { id: 'pt-3', name: '冷机 C', position: [78, -8], value: 29 },
];

const SAMPLE_WGS84_CLUSTER_POINTS = [
  { id: 'c-1', name: '传感器 01', position: [-76, 24], value: 34 },
  { id: 'c-2', name: '传感器 02', position: [-72, 22], value: 39 },
  { id: 'c-3', name: '传感器 03', position: [-74, 20], value: 37 },
  { id: 'c-4', name: '变电站 A', position: [62, 20], value: 68 },
  { id: 'c-5', name: '变电站 B', position: [65, 18], value: 71 },
  { id: 'c-6', name: '能源站', position: [86, -12], value: 45 },
];

const SAMPLE_WGS84_TRACKS = [
  {
    id: 'route-1',
    name: '园区巡检路线',
    positions: [
      [-104, -8],
      [-78, 22],
      [-20, 32],
      [56, 26],
      [96, -14],
    ],
  },
];

const SAMPLE_WGS84_HEAT = [
  { id: 'h-1', position: [-72, 18], value: 42, radius: 58 },
  { id: 'h-2', position: [56, 22], value: 68, radius: 72 },
  { id: 'h-3', position: [84, -12], value: 54, radius: 52 },
];

interface SampleConfig {
  props?: Record<string, unknown>;
  data: Record<string, unknown>;
}

const SAMPLE_CONFIGS: Readonly<Record<string, SampleConfig>> = {
  'metric-card/default': {
    props: { title: '接入设备', unit: '台', description: '较上周期 +12.8%' },
    data: { value: 1286, change: 12.8 },
  },
  'composite-metric/default': {
    props: { title: '设备概览' },
    data: {
      data: [
        { label: '在线', value: 1280, unit: '台', change: 2.8, trend: [1190, 1205, 1210, 1250, 1280] },
        { label: '离线', value: 6, unit: '台', change: -1.2, trend: [12, 10, null, 8, 6] },
      ],
    },
  },
  'status-badge/default': {
    props: { status: 'success', label: '运行正常' },
    data: { status: 'success' },
  },
  'meter/gauge': {
    props: { title: '设备负载', unit: '%', min: 0, max: 100 },
    data: { value: 72 },
  },
  'progress-gauge/default': {
    props: { title: '采集完成率', unit: '项', description: '已完成 46 / 50 项' },
    data: { value: 46, total: 50 },
  },
  'meter/bar': {
    props: { title: '运行负载', unit: '%', min: 0, max: 100 },
    data: { value: 68 },
  },
  'meter/liquid': {
    props: { title: '储罐液位', unit: '%', min: 0, max: 100 },
    data: { value: 62 },
  },
  'meter/temperature': {
    props: { title: '机房温度', unit: '°C', min: -10, max: 80 },
    data: { value: 36 },
  },
  'meter/battery': {
    props: { title: 'AGV 电量', unit: '%', min: 0, max: 100 },
    data: { value: 78 },
  },
  'meter/signal': {
    props: { title: '网关信号', unit: '%', min: 0, max: 100 },
    data: { value: 84 },
  },
  'flip-number/default': {
    props: { title: '累计产量', unit: '件' },
    data: { value: 108286 },
  },
  'trend-chart/single': {
    props: { title: '单系列趋势', unit: 'kW' },
    data: { data: SAMPLE_TREND.map(point => ({ label: point.label, value: point.value })) },
  },
  'multi-series-chart/line': {
    props: { title: '多设备趋势', unit: 'kW' },
    data: { series: SAMPLE_SERIES },
  },
  'multi-series-chart/stacked-area': {
    props: { title: '堆叠面积趋势', unit: 'kW' },
    data: { series: SAMPLE_STACKED_SERIES },
  },
  'multi-series-chart/area': {
    props: { title: '面积趋势图', unit: 'kW', area: true },
    data: { series: SAMPLE_SERIES },
  },
  'grouped-bar-chart/grouped': {
    props: { title: '分组柱状对比', unit: 'kW' },
    data: { series: SAMPLE_BAR_SERIES },
  },
  'grouped-bar-chart/bar': {
    props: { title: '区域设备对比', unit: '台' },
    data: { data: SAMPLE_NAMED },
  },
  'ranking-list/default': {
    props: { title: '区域设备排行' },
    data: { items: SAMPLE_RANKING.map(item => ({ ...item })) },
  },
  'pie-chart/donut': {
    props: { title: '状态占比环图', unit: '台', donut: true },
    data: { data: SAMPLE_NAMED },
  },
  'pie-chart/pie': {
    props: { title: '状态占比饼图', unit: '台', donut: false },
    data: { data: SAMPLE_NAMED },
  },
  'scatter-chart/bubble': {
    props: { title: '设备气泡分布', unit: '°C', xLabel: '负载', xUnit: '%', sizeLabel: '设备数', sizeUnit: '台' },
    data: {
      data: [
        { label: '区域 A', x: 30, y: 25, size: 12, seriesId: 's1', seriesLabel: '东区' },
        { label: '区域 B', x: 68, y: 38, size: 24, seriesId: 's2', seriesLabel: '西区' },
        { label: '区域 C', x: 82, y: 51, size: 16, seriesId: 's3', seriesLabel: '北区' },
      ],
    },
  },
  'scatter-chart/scatter': {
    props: { title: '设备散点分布', unit: '°C', xLabel: '负载', xUnit: '%' },
    data: {
      data: [
        { label: '设备 A', x: 30, y: 25 },
        { label: '设备 B', x: 52, y: 34 },
        { label: '设备 C', x: 68, y: 38 },
        { label: '设备 D', x: 82, y: 51 },
      ],
    },
  },
  'heatmap/default': {
    props: { title: '时段热力分布' },
    data: {
      data: [
        { x: '上午', y: '东区', value: 24 },
        { x: '下午', y: '东区', value: 38 },
        { x: '夜间', y: '东区', value: 19 },
        { x: '上午', y: '西区', value: 32 },
        { x: '下午', y: '西区', value: 43 },
        { x: '夜间', y: '西区', value: null },
      ],
    },
  },
  'radar-chart/default': {
    props: { title: '设备能力雷达' },
    data: {
      axes: [
        { label: '负载', max: 100 },
        { label: '效率', max: 100 },
        { label: '稳定性', max: 100 },
        { label: '能效', max: 100 },
      ],
      series: [
        { id: 'a', label: '设备 A', values: [64, 78, 86, 72] },
        { id: 'b', label: '设备 B', values: [48, 66, 74, 88] },
      ],
    },
  },
  'funnel-chart/default': {
    props: { title: '工单流转漏斗' },
    data: {
      data: [
        { label: '创建', value: 100 },
        { label: '派单', value: 78 },
        { label: '处理中', value: 56 },
        { label: '闭环', value: 44 },
      ],
    },
  },
  'sankey-chart/default': {
    props: { title: '能源流向分析', unit: 'kWh' },
    data: {
      nodes: [
        { id: 'source', label: '总电', column: 0 },
        { id: 'factory', label: '厂房', column: 1 },
        { id: 'office', label: '办公', column: 1 },
        { id: 'warehouse', label: '仓储', column: 1 },
      ],
      links: [
        { source: 'source', target: 'factory', value: 60 },
        { source: 'source', target: 'office', value: 25 },
        { source: 'source', target: 'warehouse', value: 15 },
      ],
    },
  },
  'topology-chart/default': {
    props: { title: '设备拓扑关系' },
    data: {
      nodes: [
        { id: 'gw', label: '网关', x: 0.5, y: 0.18 },
        { id: 'a', label: '水泵 A', x: 0.18, y: 0.78 },
        { id: 'b', label: '风机 B', x: 0.5, y: 0.82 },
        { id: 'c', label: '传感器 C', x: 0.82, y: 0.78 },
      ],
      links: [
        { source: 'gw', target: 'a' },
        { source: 'gw', target: 'b' },
        { source: 'gw', target: 'c' },
      ],
    },
  },
  'tree-chart/tree': {
    props: { title: '园区组织层级' },
    data: { data: SAMPLE_TREE },
  },
  'tree-chart/treemap': {
    props: { title: '区域占比树图' },
    data: { data: SAMPLE_TREE },
  },
  'status-timeline/chart': {
    props: { title: '运行状态时间线' },
    data: {
      data: [
        { label: '水泵 A', start: 0, end: 4, status: '运行' },
        { label: '水泵 A', start: 4, end: 5, status: '待机' },
        { label: '水泵 A', start: 5, end: 8, status: '运行' },
        { label: '风机 C', start: 0, end: 6, status: '运行' },
        { label: '风机 C', start: 6, end: 8, status: '离线' },
      ],
    },
  },
  'distribution-chart/histogram': {
    props: { title: '温度分布直方图', unit: '°C', bins: 6 },
    data: { values: [24, 27, 28, 30, 31, 32, 34, 35, 38, 31, 29, 33] },
  },
  'distribution-chart/boxplot': {
    props: { title: '温度分布箱线图', unit: '°C' },
    data: { values: [24, 27, 28, 30, 31, 32, 34, 35, 38, 31, 29, 33] },
  },
  'key-value-table/default': {
    props: { title: '设备属性' },
    data: {
      items: [
        { id: 'name', label: '设备名称', value: '水泵 A' },
        { id: 'zone', label: '所在区域', value: '生产厂房' },
        { id: 'temp', label: '运行温度', value: '36.2 °C' },
        { id: 'offline', label: '备用测点', value: null },
      ],
    },
  },
  'data-table/default': {
    props: { title: '设备台账列表' },
    data: { columns: SAMPLE_TABLE_COLUMNS, rows: SAMPLE_TABLE_ROWS },
  },
  'data-table/carousel': {
    props: { title: '设备轮播表', pageSize: 2, intervalMs: 5000 },
    data: { columns: SAMPLE_TABLE_COLUMNS, rows: SAMPLE_TABLE_ROWS },
  },
  'alarm-counts/default': {
    props: { title: '告警分类统计' },
    data: {
      items: [
        { id: 'err', label: '严重', count: 1, status: 'error' },
        { id: 'warn', label: '警告', count: 2, status: 'warning' },
        { id: 'off', label: '离线', count: null, status: 'offline' },
      ],
    },
  },
  'alarm-list/default': {
    props: { title: '实时告警列表' },
    data: { items: SAMPLE_ALARM_ITEMS },
  },
  'activity-list/alarm-history': {
    props: { title: '告警历史记录' },
    data: { items: SAMPLE_ALARM_ITEMS },
  },
  'activity-list/operation-log': {
    props: { title: '事件与操作日志' },
    data: { items: SAMPLE_ACTIVITY_LOGS },
  },
  'alarm-detail/default': {
    props: { title: '告警详情卡' },
    data: { item: SAMPLE_ALARM_ITEMS[0] },
  },
  'activity-list/tasks': {
    props: { title: '巡检工单任务' },
    data: { items: SAMPLE_TASK_ITEMS },
  },
  'scene-viewport/default': {
    props: { title: '三维场景视窗' },
    data: { markers: SAMPLE_MARKERS, layers: SAMPLE_LAYERS, selectedId: 'pump-1' },
  },
  'spatial-layer-control/default': {
    props: { title: '场景图层控制' },
    data: { layers: SAMPLE_LAYERS },
  },
  'scene-markers/device': {
    props: { title: '设备空间标记' },
    data: { markers: SAMPLE_MARKERS, selectedId: 'pump-1' },
  },
  'scene-markers/data-label': {
    props: { title: '场景数据标签' },
    data: { markers: SAMPLE_DATA_MARKERS, selectedId: 'pump-1' },
  },
  'scene-markers/alarm': {
    props: { title: '场景告警标记' },
    data: { markers: SAMPLE_ALARM_MARKERS, selectedId: 'fan-1' },
  },
  'device-property-card/default': {
    props: { title: '设备属性弹出卡' },
    data: { device: SAMPLE_SPATIAL_DEVICE },
  },
  'spatial-map/base': {
    props: { title: '园区平面地图' },
    data: { geojson: SAMPLE_WGS84_GEO, points: SAMPLE_WGS84_POINTS },
  },
  'spatial-map/points': {
    props: { title: '地图点位聚合' },
    data: { geojson: SAMPLE_WGS84_GEO, points: SAMPLE_WGS84_CLUSTER_POINTS },
  },
  'spatial-map/tracks': {
    props: { title: '地图巡检轨迹' },
    data: { geojson: SAMPLE_WGS84_GEO, tracks: SAMPLE_WGS84_TRACKS },
  },
  'spatial-map/heat': {
    props: { title: '地图区域热力' },
    data: { geojson: SAMPLE_WGS84_GEO, heat: SAMPLE_WGS84_HEAT },
  },
  'globe-view/default': {
    props: { title: '三维地理地球' },
    data: { geojson: SAMPLE_WGS84_GEO, points: SAMPLE_WGS84_POINTS, tracks: SAMPLE_WGS84_TRACKS },
  },
  'patrol-timeline/patrol': {
    props: { start: 0, end: 10000, value: 4200, playing: false },
    data: { range: { start: 0, end: 10000, value: 4200, playing: false } },
  },
  'dashboard-image/carousel': {
    props: { title: '园区图集轮播', intervalMs: 5000 },
    data: {
      images: [
        { id: 'img-1', src: PREVIEW_SAMPLE_IMAGE_URL, alt: '示例园区图 1', caption: '示例图片 1 · 非真实园区' },
        { id: 'img-2', src: PREVIEW_SAMPLE_IMAGE_URL, alt: '示例园区图 2', caption: '示例图片 2 · 非真实园区' },
      ],
    },
  },
  'dashboard-image/image': {
    props: { title: '园区示意图' },
    data: {
      image: { id: 'img-1', src: PREVIEW_SAMPLE_IMAGE_URL, alt: '示例园区图', caption: '示例图片 · 非真实园区' },
    },
  },
  'dashboard-video/default': {
    props: { title: '视频监控画面' },
    data: { source: null, __emptyText: '绑定兼容视频流后播放' },
  },
  'time-range-control/default': {
    props: { disabled: false },
    data: { value: { start: '2026-11-05T08:00', end: '2026-11-05T18:00' } },
  },
  'patrol-timeline/history': {
    props: { start: 1762300800000, end: 1762336800000, value: 1762318800000, playing: false },
    data: { range: { start: 1762300800000, end: 1762336800000, value: 1762318800000, playing: false } },
  },
  'segmented-control/default': {
    props: { label: '视角切换', value: 'overview', disabled: false },
    data: {
      options: [
        { value: 'overview', label: '总览' },
        { value: 'devices', label: '设备' },
        { value: 'energy', label: '能耗' },
      ],
    },
  },
  'search-filter/default': {
    props: { query: '水泵', filter: 'running', disabled: false },
    data: {
      options: [
        { value: 'all', label: '全部状态' },
        { value: 'running', label: '运行中' },
        { value: 'alarm', label: '告警' },
      ],
    },
  },
  'dashboard-button/default': {
    props: { label: '触发场景联动', disabled: false },
    data: {},
  },
  'device-switch/default': {
    props: { label: '水泵电源', value: true, confirm: true, disabled: true },
    data: { value: true },
  },
  'parameter-stepper/default': {
    props: { label: '设定温度', value: 24, min: 0, max: 50, step: 1, unit: '°C', confirm: true, disabled: true },
    data: { value: 24 },
  },
  'scene-chart-link/default': {
    props: { title: '设备趋势联动', unit: '°C' },
    data: {
      device: SAMPLE_SPATIAL_DEVICE,
      data: SAMPLE_TREND.map(point => ({ label: point.label, value: point.value })),
    },
  },
  'glass-panel/default': {
    props: { title: '玻璃卡片容器', content: '面板材质与边框跟随当前大屏主题。' },
    data: {},
  },
  'dashboard-text/default': {
    props: { title: '大屏标题与说明', content: '支持自定义标题与多行业务指标说明文本。' },
    data: {},
  },
  'icon-divider/default': {
    props: { label: '设备监控区', icon: '◇' },
    data: {},
  },
  'widget-container/default': {
    props: { title: '边框容器层', content: '用于分组承载子组件与装饰背景层。' },
    data: {},
  },
  'dashboard-overlay/dialog': {
    props: { title: '设备详情弹窗', content: '触发联动后居中展示设备明细与操作。', open: false },
    data: {},
  },
  'dashboard-overlay/drawer': {
    props: { title: '设备详情抽屉', content: '触发联动后从侧边滑出展示业务详情。', open: false },
    data: {},
  },
  'dashboard-clock/live': {
    props: { locale: 'zh-CN', timeZone: 'Asia/Shanghai' },
    data: {},
  },
  'widget-state/default': {
    props: { state: 'empty', error: '' },
    data: {},
  },
};

const catalogDependencyById = new Map<number, string>(
  DASHBOARD_CATALOG.flatMap(item => (item.dependency ? [[item.id, item.dependency] as const] : [])),
);

export function getCatalogDependency(id: number): string | undefined {
  return catalogDependencyById.get(id);
}

export interface CatalogPreviewBundle {
  key: string;
  widget: DashboardWidget;
  data: Readonly<Record<string, unknown>>;
  size: { width: number; height: number };
}

function makePreviewWidgetId(index: number): string {
  const hex = Math.max(1, index).toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${hex}`;
}

const staticPreviewCache = new Map<string, { props: JsonObject; bindings: DashboardWidget['bindings']; data: Readonly<Record<string, unknown>> }>();

function getStaticSample(definition: DashboardDefinition) {
  const key = `${definition.type}/${definition.variant}`;
  const cached = staticPreviewCache.get(key);
  if (cached) return cached;

  const sample = SAMPLE_CONFIGS[key] ?? { data: {} };
  const baseProps = createDashboardDefaultProps(definition.type, definition.variant);
  if (definition.type !== 'widget-state' && baseProps.state === 'empty') {
    delete baseProps.state;
  }

  const allowedFields = new Set(definition.fields.map(field => field.name));
  const mergedProps: JsonObject = { ...baseProps };
  if (sample.props) {
    for (const [propKey, propValue] of Object.entries(sample.props)) {
      if (allowedFields.has(propKey)) {
        mergedProps[propKey] = propValue as JsonObject[string];
      }
    }
  }

  const bindings: DashboardWidget['bindings'] = {};
  for (const slot of definition.dataSlots) {
    if (slot.id === 'scene') continue;
    if (Object.prototype.hasOwnProperty.call(sample.data, slot.id)) {
      bindings[slot.id] = { queryId: PREVIEW_QUERY_ID };
    }
  }

  const entry = { props: mergedProps, bindings, data: sample.data };
  staticPreviewCache.set(key, entry);
  return entry;
}

/**
 * 为指定注册表定义构建预览用的标准化 DashboardWidget 与绑定示例数据。
 * 组件持久化身份严格遵守 type + variant + componentVersion: 1。
 */
export function buildCatalogPreviewBundle(
  definition: DashboardDefinition,
  canvasSize: CanvasSize,
  ordinal = definition.id,
): CatalogPreviewBundle {
  const key = `${definition.type}/${definition.variant}`;
  const sample = getStaticSample(definition);
  const size = defaultWidgetSize(definition.type, definition.variant, canvasSize);
  const widget: DashboardWidget = {
    id: makePreviewWidgetId(ordinal),
    type: definition.type,
    variant: definition.variant,
    componentVersion: 1,
    name: definition.name,
    layout: {
      x: 0,
      y: 0,
      width: size.width,
      height: size.height,
      zIndex: 1,
      locked: false,
    },
    visibility: {
      initialVisible: true,
      hiddenLayout: 'remove',
    },
    props: sample.props,
    styleOverrides: {},
    bindings: sample.bindings,
  };
  return { key, widget, data: sample.data, size };
}
