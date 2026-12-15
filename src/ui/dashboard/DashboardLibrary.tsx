import { useState } from 'react';
import { DashboardHeader, DashboardSurface, DashboardText, DashboardThemeSwitcher, GlassPanel, MetricCard, ProgressGauge, RankingList, SegmentedControl, StatusBadge, TrendChart, type DashboardDataState, type TrendPoint } from './components';
import { useDashboardPreferences } from './preferences';
import { getDashboardTheme } from './themes';
import { CatalogBrowser, type CatalogPreview } from './CatalogBrowser';
import { DASHBOARD_CATALOG } from './catalog';
import { ChartExample } from './ChartExamples';
import { WidgetExample } from './WidgetExamples';
import { SpatialExample } from './SpatialExamples';

const PERIODS = [{ value: 'week', label: '本周' }, { value: 'month', label: '本月' }, { value: 'year', label: '全年' }] as const;
type Period = typeof PERIODS[number]['value'];
const STATES = [{ value: 'ready', label: '正常' }, { value: 'loading', label: '加载中' }, { value: 'empty', label: '无数据' }, { value: 'error', label: '错误' }] as const;
const DATA: Record<Period, readonly TrendPoint[]> = {
  week: [{ label: '周一', value: 38 }, { label: '周二', value: 54 }, { label: '周三', value: 47 }, { label: '周四', value: 69 }, { label: '周五', value: 62 }, { label: '周六', value: 82 }, { label: '周日', value: 76 }],
  month: [{ label: '1日', value: 48 }, { label: '5日', value: 43 }, { label: '10日', value: 61 }, { label: '15日', value: 57 }, { label: '20日', value: 79 }, { label: '25日', value: 70 }, { label: '30日', value: 88 }],
  year: [{ label: '1月', value: 34 }, { label: '3月', value: 48 }, { label: '5月', value: 66 }, { label: '7月', value: 59 }, { label: '9月', value: 78 }, { label: '11月', value: 85 }, { label: '12月', value: 93 }],
};
const RANKING = [{ id: 'research', label: '研发中心', value: 428 }, { id: 'factory', label: '智慧工厂', value: 356 }, { id: 'logistics', label: '物流中心', value: 284 }, { id: 'office', label: '办公园区', value: 218 }];

const catalogPreviews: Record<number, CatalogPreview> = Object.fromEntries(DASHBOARD_CATALOG.map(({ id }) => [id, {
  render() {
    if (id <= 25) return <ChartExample id={id} />;
    if ((id >= 35 && id <= 46) || id === 56) return <SpatialExample id={id} />;
    if (id === 57) return <GlassPanel title="玻璃卡片">面板材质跟随当前大屏主题。</GlassPanel>;
    if (id === 58) return <DashboardText title="大屏标题">示例说明</DashboardText>;
    return <WidgetExample id={id} />;
  },
}]));

/** 桌面端、中台和独立预览共用同一组件实例，展示数据与业务数据明确隔离。 */
export default function DashboardLibrary() {
  const { preferences, notice, update } = useDashboardPreferences();
  const [period, setPeriod] = useState<Period>('week');
  const [state, setState] = useState<DashboardDataState>('ready');
  const selected = getDashboardTheme(preferences.theme);
  const dataState = { state, error: '这是错误状态演示，不代表真实服务故障。', onRetry: () => setState('ready') };
  return <div className="td-library">
    <header className="td-library-heading"><div><h1>大屏组件</h1><p>选择主题即可切换整屏的面板、图表和控件外观。</p></div><span className="td-library-note">组件示例 · 非实时业务数据</span></header>
    <div className="td-library-toolbar">
      <DashboardThemeSwitcher value={preferences.theme} onChange={theme => update({ theme })} />
      <div className="td-preference-controls">
        <button type="button" className="td-utility-button" aria-pressed={!preferences.motion} onClick={() => update({ motion: !preferences.motion })}>{preferences.motion ? '暂停动效' : '恢复动效'}</button>
        <button type="button" className="td-utility-button" aria-pressed={!preferences.transparency} onClick={() => update({ transparency: !preferences.transparency })}>{preferences.transparency ? '降低透明度' : '恢复玻璃透明'}</button>
        <span className="td-library-note" role="status">当前：{selected.name}{notice ? ' · 仅本次有效或需重新保存' : ' · 自动记住主题选择'}</span>
      </div>
      {notice ? <p className="td-storage-note" role="status">{notice}</p> : null}
    </div>
    <DashboardSurface theme={preferences.theme} motion={preferences.motion} transparency={preferences.transparency} aria-label={`${selected.name}大屏组件`}>
      <DashboardHeader title="园区数字运营中心" subtitle="Campus operations · 数据驱动的可复用组件" extra={<StatusBadge status="info">示例数据</StatusBadge>} />
      <div className="td-demo-controls"><div><span>趋势时间范围</span><SegmentedControl label="趋势时间范围" value={period} options={PERIODS} onChange={setPeriod} /></div><div><span>演示数据状态</span><SegmentedControl label="演示数据状态" value={state} options={STATES} onChange={setState} /></div></div>
      <div className="td-kpi-grid">
        <MetricCard title="接入设备" value={1286} unit="台" change={{ value: 12.8, label: '较上周期', tone: 'positive' }} {...dataState} />
        <MetricCard title="设备在线率" value={99.8} unit="%" description="示例目标 ≥ 99.5%" {...dataState} />
        <MetricCard title="平均延迟" value={24} unit="ms" description="较上周期减少 6 ms" {...dataState} />
      </div>
      <div className="td-main-grid">
        <TrendChart title="数据接入趋势" data={DATA[period]} unit="万条" {...dataState} />
        <RankingList title="区域设备排行" items={RANKING} unit="台" {...dataState} />
      </div>
      <div className="td-bottom-grid">
        <ProgressGauge title="采集任务完成率" value={46} total={50} description="已完成 46 项，共 50 项" {...dataState} />
        <DashboardText title="状态标签"><p>状态同时使用符号和文字表达，不只依靠颜色。</p><div className="td-inline-status-list"><StatusBadge status="success" /><StatusBadge status="warning" /><StatusBadge status="error" /><StatusBadge status="info" /><StatusBadge status="offline" /></div></DashboardText>
        <DashboardText title="说明与文本"><p>玻璃只作用于材质层，数字和图表保持清晰。</p><p>主题切换不会改变数据、所选时间范围或当前展开的数据表。</p></DashboardText>
      </div>
      <CatalogBrowser previews={catalogPreviews} />
      <footer className="td-library-footer"><span>{selected.name} / {selected.englishName}</span><span>全部展示值为示例，未接入真实设备</span></footer>
    </DashboardSurface>
    <div className="td-component-legend"><strong>可复用组件</strong><span>主题容器</span><span>玻璃面板</span><span>大屏标题</span><span>指标卡</span><span>趋势图</span><span>排行榜</span><span>进度环</span><span>状态标签</span><span>说明文本</span><span>分段选择器</span></div>
    <p className="td-library-note">主题与动效偏好仅保存在当前设备/浏览器，不修改场景数据或应用明暗主题。完整大屏编排、设备绑定与发布不在此组件库中执行。</p>
  </div>;
}
