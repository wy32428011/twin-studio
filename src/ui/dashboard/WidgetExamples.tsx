import { useEffect, useState } from 'react';
import { PatrolTimeline } from './extended-spatial';
import { GlassPanel, SegmentedControl } from './components';
import {
  ActivityList, AlarmCounts, AlarmDetail, AlarmHistory, AlarmList, CarouselTable, DashboardButton,
  DashboardDialog, DashboardDrawer, DashboardImage, DashboardVideo, DataTable, LiveClock,
  DeviceSwitch, IconDivider, ImageCarousel, KeyValueTable, ParameterStepper, SearchFilter,
  TimeRangeControl, Timeline, WidgetContainer, WidgetState,
} from './extended-widgets';
import { SAMPLE_ALARMS, SAMPLE_DEVICES } from './catalog-samples';

const COLUMNS = [
  { key: 'name', label: '设备', render: (row: typeof SAMPLE_DEVICES[number]) => row.name },
  { key: 'status', label: '状态', render: (row: typeof SAMPLE_DEVICES[number]) => row.status },
  { key: 'temperature', label: '温度', render: (row: typeof SAMPLE_DEVICES[number]) => row.temperature === null ? '—' : `${row.temperature} °C` },
];
const EVENTS = [
  { id: 'e1', title: '设备状态更新', time: '10:24', description: '示例事件', status: 'info' as const },
  { id: 'e2', title: '巡检任务完成', time: '09:45', description: '示例任务', status: 'success' as const },
];
const SAMPLE_IMAGE = new URL('./sample-campus.svg', import.meta.url).href;
const NO_COMMAND = async () => { throw new Error('未配置设备控制通道，未发送命令。'); };

export function WidgetExample({ id }: { id: number }) {
  const [tab, setTab] = useState('overview');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [time, setTime] = useState({ start: '2026-11-05T08:00', end: '2026-11-05T18:00' });
  const [dialog, setDialog] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing || id !== 50) return;
    const timer = window.setInterval(() => setPlayhead(current => Math.min(10000, current + 250)), 250);
    return () => window.clearInterval(timer);
  }, [playing, id]);
  useEffect(() => { if (playhead >= 10000) setPlaying(false); }, [playhead]);
  switch (id) {
    case 26: return <KeyValueTable title="设备属性" items={[{ id: 'name', label: '设备名称', value: '水泵 A' }, { id: 'position', label: '位置', value: '生产区域' }, { id: 'state', label: '当前状态', value: '运行（示例）' }]} />;
    case 27: return <DataTable title="设备列表" columns={COLUMNS} rows={SAMPLE_DEVICES} rowKey={row => row.id} />;
    case 28: return <CarouselTable title="设备轮播表" columns={COLUMNS} rows={SAMPLE_DEVICES} pageSize={2} rowKey={row => row.id} />;
    case 29: return <AlarmCounts title="告警统计" items={[{ id: 'critical', label: '严重', count: 1, status: 'error' }, { id: 'warning', label: '警告', count: 1, status: 'warning' }]} />;
    case 30: return <AlarmList title="告警列表" items={SAMPLE_ALARMS} />;
    case 31: return <AlarmHistory title="告警历史" items={SAMPLE_ALARMS} />;
    case 32: return <ActivityList title="事件日志" items={EVENTS} />;
    case 33: return <AlarmDetail title="告警详情" item={SAMPLE_ALARMS[0]} />;
    case 34: return <ActivityList title="任务列表" items={EVENTS} />;
    case 47: return <><DashboardImage title="图片" image={{ id: 'campus', src: SAMPLE_IMAGE, alt: '示例园区插画', caption: '示例图片，非真实园区' }} /><ImageCarousel title="图片轮播" images={[{ id: 'campus1', src: SAMPLE_IMAGE, alt: '示例园区插画一', caption: '示例图片 1' }, { id: 'campus2', src: SAMPLE_IMAGE, alt: '示例园区插画二', caption: '示例图片 2' }]} /></>;
    case 48: return <DashboardVideo title="视频播放器" source={null} />;
    case 49: return <GlassPanel title="时间范围"><TimeRangeControl value={time} onChange={setTime} /></GlassPanel>;
    case 50: return <><GlassPanel title="历史回放"><PatrolTimeline start={0} end={10000} value={playhead} onChange={setPlayhead} playing={playing} onPlayingChange={next => { if (next && playhead >= 10000) setPlayhead(0); setPlaying(next); }} formatTime={value => `${Math.floor(value / 1000)} 秒`} /><p>示例播放进度，不连接真实历史。</p></GlassPanel><Timeline title="历史时间轴" items={[{ id: 't1', time: '09:00', label: '开始采集' }, { id: 't2', time: '10:24', label: '发生告警' }]} /></>;
    case 51: return <GlassPanel title="分段选择"><SegmentedControl label="示例视图" value={tab} options={[{ value: 'overview', label: '总览' }, { value: 'devices', label: '设备' }]} onChange={setTab} /></GlassPanel>;
    case 52: return <GlassPanel title="搜索与筛选"><SearchFilter query={query} onQueryChange={setQuery} filter={filter} onFilterChange={setFilter} options={[{ value: 'all', label: '全部' }, { value: 'running', label: '运行' }]} /></GlassPanel>;
    case 53: return <GlassPanel title="按钮"><DashboardButton onClick={() => setDialog(true)}>打开说明</DashboardButton><DashboardDialog title="示例说明" open={dialog} onClose={() => setDialog(false)}>这是界面交互示例，不会执行设备命令。</DashboardDialog></GlassPanel>;
    case 54: return <GlassPanel title="设备开关"><p>未连接设备控制通道</p><DeviceSwitch label="设备电源" value={false} onCommand={NO_COMMAND} disabled /></GlassPanel>;
    case 55: return <GlassPanel title="参数输入"><p>未连接设备控制通道</p><ParameterStepper label="温度设定" value={24} min={0} max={50} step={1} unit="°C" onCommand={NO_COMMAND} disabled /></GlassPanel>;
    case 59: return <GlassPanel title="装饰条"><IconDivider icon="◇" label="设备监控" /></GlassPanel>;
    case 60: return <WidgetContainer title="玻璃边框容器">内容由调用方提供。</WidgetContainer>;
    case 61: return <GlassPanel title="弹窗与抽屉"><DashboardButton onClick={() => setDialog(true)}>打开弹窗</DashboardButton> <DashboardButton onClick={() => setDrawer(true)}>打开抽屉</DashboardButton><DashboardDialog title="设备详情" open={dialog} onClose={() => setDialog(false)}>示例内容</DashboardDialog><DashboardDrawer title="设备详情" open={drawer} onClose={() => setDrawer(false)}>示例内容</DashboardDrawer></GlassPanel>;
    case 62: return <GlassPanel title="日期时间"><LiveClock timeZone="Asia/Shanghai" /></GlassPanel>;
    case 63: return <GlassPanel title="数据状态"><WidgetState state="loading" /><WidgetState state="empty" /><WidgetState state="error" error="示例错误" /></GlassPanel>;
    default: return null;
  }
}
