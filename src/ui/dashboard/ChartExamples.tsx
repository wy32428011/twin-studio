import {
  AreaChart, BarChart, BarMetric, BatteryMetric, BoxPlotChart, BubbleChart, CompositeMetric, DonutChart,
  FlipNumber, FunnelChart, GaugeMetric, GroupedBarChart, Heatmap, HistogramChart, LineChart, LiquidMetric,
  PieChart, RadarChart, SankeyChart, ScatterChart, SignalMetric, StackedAreaChart, StatusTimeline,
  TemperatureMetric, TopologyChart, TreeChart, TreemapChart,
} from './extended-charts';
import { MetricCard, ProgressGauge, RankingList, StatusBadge, TrendChart } from './components';
import { SAMPLE_RANKING, SAMPLE_TREND } from './catalog-samples';

const named = [{ label: '研发中心', value: 42 }, { label: '智慧工厂', value: 35 }, { label: '物流中心', value: 28 }];
const series = [
  { id: 'a', label: '设备 A', data: SAMPLE_TREND },
  { id: 'b', label: '设备 B', data: SAMPLE_TREND.map(item => ({ ...item, value: item.value === null ? null : item.value * .7 })) },
];
const tree = [{ id: 'park', label: '园区', children: [{ id: 'factory', label: '工厂', value: 45 }, { id: 'office', label: '办公', value: 30 }, { id: 'warehouse', label: '仓储', value: 25 }] }];

export function ChartExample({ id }: { id: number }) {
  switch (id) {
    case 1: return <MetricCard title="接入设备" value={1286} unit="台" />;
    case 2: return <CompositeMetric title="设备概览" data={[{ label: '在线', value: 1280, unit: '台', change: 2.8, trend: [1190, 1205, 1210, 1250, 1280] }, { label: '离线', value: 6, unit: '台', change: -1.2, trend: [12, 10, null, 8, 6] }]} />;
    case 3: return <StatusBadge status="success">运行</StatusBadge>;
    case 4: return <GaugeMetric title="设备负载" value={72} unit="%" />;
    case 5: return <ProgressGauge title="完成率" value={46} total={50} />;
    case 6: return <BarMetric title="运行负载" value={68} unit="%" />;
    case 7: return <LiquidMetric title="储罐液位" value={62} unit="%" />;
    case 8: return <TemperatureMetric title="温度" value={36} min={-10} max={80} unit="°C" />;
    case 9: return <><BatteryMetric title="电量" value={78} unit="%" /><SignalMetric title="信号" value={80} unit="%" /></>;
    case 10: return <FlipNumber title="累计产量" value={108286} unit="件" />;
    case 11: return <TrendChart title="单系列趋势" data={SAMPLE_TREND} unit="kW" />;
    case 12: return <LineChart title="多设备趋势" series={series} colors={{ a: 1, b: 2 }} unit="kW" />;
    case 13: return <><AreaChart title="面积趋势" series={series} colors={{ a: 1, b: 2 }} unit="kW" /><StackedAreaChart title="堆叠面积" series={series} colors={{ a: 1, b: 2 }} unit="kW" /></>;
    case 14: return <><BarChart title="区域设备对比" data={named} unit="台" /><GroupedBarChart title="分组柱状图" series={series} colors={{ a: 1, b: 2 }} unit="kW" /></>;
    case 15: return <RankingList title="区域排行" items={SAMPLE_RANKING} unit="台" />;
    case 16: return <><PieChart title="状态占比" data={named} colors={{ '研发中心': 1, '智慧工厂': 2, '物流中心': 3 }} unit="台" /><DonutChart title="状态环图" data={named} colors={{ '研发中心': 1, '智慧工厂': 2, '物流中心': 3 }} unit="台" /></>;
    case 17: return <><ScatterChart title="设备关系分布" xLabel="负载" xUnit="%" unit="°C" data={[{ label: '设备 A', x: 30, y: 25 }, { label: '设备 B', x: 68, y: 38 }, { label: '设备 C', x: 82, y: 51 }]} /><BubbleChart title="设备气泡图" xLabel="负载" xUnit="%" unit="°C" sizeLabel="设备数" data={[{ label: '区域 A', x: 30, y: 25, size: 12 }, { label: '区域 B', x: 68, y: 38, size: 24 }, { label: '区域 C', x: 82, y: 51, size: 16 }]} /></>;
    case 18: return <Heatmap title="时段热力" data={[{ x: '上午', y: '区域 A', value: 24 }, { x: '下午', y: '区域 A', value: 38 }, { x: '上午', y: '区域 B', value: 32 }, { x: '下午', y: '区域 B', value: 43 }]} />;
    case 19: return <RadarChart title="设备状态" axes={[{ label: '负载', max: 100 }, { label: '效率', max: 100 }, { label: '稳定性', max: 100 }]} series={[{ id: 'a', label: '设备 A', values: [60, 75, 82] }]} />;
    case 20: return <FunnelChart title="工单流程" data={[{ label: '创建', value: 100 }, { label: '处理中', value: 75 }, { label: '完成', value: 52 }]} />;
    case 21: return <SankeyChart title="能源流向" nodes={[{ id: 'source', label: '能源', column: 0 }, { id: 'factory', label: '工厂', column: 1 }, { id: 'office', label: '办公', column: 1 }]} links={[{ source: 'source', target: 'factory', value: 60 }, { source: 'source', target: 'office', value: 30 }]} unit="kWh" />;
    case 22: return <TopologyChart title="设备拓扑" nodes={[{ id: 'gateway', label: '网关', x: .5, y: .2 }, { id: 'a', label: '设备 A', x: .2, y: .8 }, { id: 'b', label: '设备 B', x: .8, y: .8 }]} links={[{ source: 'gateway', target: 'a' }, { source: 'gateway', target: 'b' }]} />;
    case 23: return <><TreeChart title="区域层级" data={tree} /><TreemapChart title="区域占比" data={tree} /></>;
    case 24: return <StatusTimeline title="运行状态" data={[{ label: '设备 A', start: 0, end: 4, status: '运行' }, { label: '设备 A', start: 4, end: 5, status: '停机' }, { label: '设备 A', start: 5, end: 8, status: '运行' }]} formatTime={n => `${n}:00`} />;
    case 25: return <><HistogramChart title="温度分布" values={[24, 27, 28, 30, 31, 32, 34, 35, 38]} unit="°C" /><BoxPlotChart title="温度箱线" values={[24, 27, 28, 30, 31, 32, 34, 35, 38]} unit="°C" /></>;
    default: return null;
  }
}
