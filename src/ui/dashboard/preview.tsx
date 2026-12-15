import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DashboardDocumentSchema, createEmptyDashboard, type DashboardDocument } from '../../shared/dashboard';
import DashboardLibrary from './DashboardLibrary';
import DashboardWorkspace from './DashboardWorkspace';
import { PREVIEW_PROJECT, previewDashboardStorage } from './preview-storage';
import './preview.css';

function buildMultiPageMasterDemoDocument(projectId: string, dashboardId: string): DashboardDocument {
  const base = createEmptyDashboard(projectId, dashboardId, '园区数字运营（多页母版示例）');
  const pageOverviewId = crypto.randomUUID();
  const pageEnergyId = crypto.randomUUID();
  const pageAlarmId = crypto.randomUUID();

  const sourceId = crypto.randomUUID();
  const qDevicesId = crypto.randomUUID();
  const qLatencyId = crypto.randomUUID();
  const qGreenValueId = crypto.randomUUID();
  const qGreenTotalId = crypto.randomUUID();
  const qTrendId = crypto.randomUUID();
  const qRankId = crypto.randomUUID();
  const qAlarmCountsId = crypto.randomUUID();
  const qAlarmsId = crypto.randomUUID();

  const masterTitleId = crypto.randomUUID();
  const masterClockId = crypto.randomUUID();
  const btnOverviewId = crypto.randomUUID();
  const btnEnergyId = crypto.randomUUID();
  const btnAlarmId = crypto.randomUUID();

  return DashboardDocumentSchema.parse({
    ...base,
    pages: [
      { id: pageOverviewId, name: '总览态势', order: 0, icon: 'overview', description: '园区核心运行指标与趋势总览' },
      { id: pageEnergyId, name: '能耗监测', order: 1, icon: 'energy', description: '各区域能耗排行与任务达成率' },
      { id: pageAlarmId, name: '告警运维', order: 2, icon: 'alarm', description: '实时告警分布与待处置清单' },
    ],
    defaultPageId: pageOverviewId,
    sceneBinding: {
      groupName: '园区总控专题',
      displayOrder: 1,
    },
    variables: [
      { name: 'activeTopic', label: '当前专题', valueType: 'string', defaultValue: '总览态势' },
    ],
    sources: [
      { id: sourceId, name: '多页演示静态源', kind: 'static' },
    ],
    queries: [
      {
        id: qDevicesId,
        name: '在线设备总数',
        sourceId,
        shape: 'scalar',
        mode: 'static',
        staticValue: 1286,
      },
      {
        id: qLatencyId,
        name: '遥测平均延迟',
        sourceId,
        shape: 'scalar',
        mode: 'static',
        staticValue: 24,
      },
      {
        id: qGreenValueId,
        name: '绿电消纳当前值',
        sourceId,
        shape: 'scalar',
        mode: 'static',
        staticValue: 78,
      },
      {
        id: qGreenTotalId,
        name: '绿电消纳目标总量',
        sourceId,
        shape: 'scalar',
        mode: 'static',
        staticValue: 100,
      },
      {
        id: qTrendId,
        name: '本周负荷趋势',
        sourceId,
        shape: 'series',
        mode: 'static',
        staticValue: [
          { label: '周一', value: 42 },
          { label: '周二', value: 58 },
          { label: '周三', value: 51 },
          { label: '周四', value: 73 },
          { label: '周五', value: 66 },
          { label: '周六', value: null },
          { label: '周日', value: 79 },
        ],
      },
      {
        id: qRankId,
        name: '区域能耗排行',
        sourceId,
        shape: 'rows',
        mode: 'static',
        staticValue: [
          { id: 'zone-a', label: 'A区 智慧工厂', value: 468 },
          { id: 'zone-b', label: 'B区 研发中心', value: 352 },
          { id: 'zone-c', label: 'C区 物流分拨', value: 294 },
          { id: 'zone-d', label: 'D区 综合办公', value: 210 },
        ],
      },
      {
        id: qAlarmCountsId,
        name: '告警级别分布',
        sourceId,
        shape: 'rows',
        mode: 'static',
        staticValue: [
          { id: 'crit', label: '严重告警', count: 2, status: 'error' },
          { id: 'warn', label: '一般预警', count: 6, status: 'warning' },
          { id: 'info', label: '运行提示', count: 14, status: 'info' },
        ],
      },
      {
        id: qAlarmsId,
        name: '待处置告警清单',
        sourceId,
        shape: 'rows',
        mode: 'static',
        staticValue: [
          { id: 'al-1', title: '2# 冷却水泵出水温度偏高', source: 'B区动力站', time: '14:22', status: 'warning' },
          { id: 'al-2', title: 'AGV-04 充电桩通信超时', source: 'C区物流仓', time: '14:15', status: 'error' },
          { id: 'al-3', title: '东门道闸例行巡检完成', source: '园区安防', time: '13:50', status: 'success' },
        ],
      },
    ],
    widgets: [
      // 公共母版常驻层（pageId: null）
      {
        id: masterTitleId,
        type: 'dashboard-text',
        variant: 'default',
        componentVersion: 1,
        name: '园区运营顶栏（母版）',
        pageId: null,
        layout: { x: 40, y: 24, width: 640, height: 110, zIndex: 10, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { title: '园区数字孪生运营中心', content: '公共母版顶栏 · 切页常驻不卸载 · 跨页共享变量' },
        styleOverrides: {},
        bindings: {},
      },
      {
        id: btnOverviewId,
        type: 'dashboard-button',
        variant: 'default',
        componentVersion: 1,
        name: '切页：总览态势',
        pageId: null,
        layout: { x: 720, y: 36, width: 170, height: 84, zIndex: 11, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { label: '总览态势', disabled: false },
        styleOverrides: {},
        bindings: {},
      },
      {
        id: btnEnergyId,
        type: 'dashboard-button',
        variant: 'default',
        componentVersion: 1,
        name: '切页：能耗监测',
        pageId: null,
        layout: { x: 910, y: 36, width: 170, height: 84, zIndex: 12, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { label: '能耗监测', disabled: false },
        styleOverrides: {},
        bindings: {},
      },
      {
        id: btnAlarmId,
        type: 'dashboard-button',
        variant: 'default',
        componentVersion: 1,
        name: '切页：告警运维',
        pageId: null,
        layout: { x: 1100, y: 36, width: 170, height: 84, zIndex: 13, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { label: '告警运维', disabled: false },
        styleOverrides: {},
        bindings: {},
      },
      {
        id: masterClockId,
        type: 'dashboard-clock',
        variant: 'live',
        componentVersion: 1,
        name: '运行时钟（母版）',
        pageId: null,
        layout: { x: 1580, y: 24, width: 300, height: 110, zIndex: 14, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { locale: 'zh-CN', timeZone: '' },
        styleOverrides: {},
        bindings: {},
      },
      // 子页 1：总览态势
      {
        id: crypto.randomUUID(),
        type: 'metric-card',
        variant: 'default',
        componentVersion: 1,
        name: '在线设备总数',
        pageId: pageOverviewId,
        layout: { x: 40, y: 180, width: 380, height: 210, zIndex: 20, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { title: '在线设备总数', unit: '台', description: '全园区接入设备在线率 99.6%', value: 1286 },
        styleOverrides: {},
        bindings: { value: { queryId: qDevicesId } },
      },
      {
        id: crypto.randomUUID(),
        type: 'metric-card',
        variant: 'default',
        componentVersion: 1,
        name: '实时平均延迟',
        pageId: pageOverviewId,
        layout: { x: 40, y: 420, width: 380, height: 210, zIndex: 21, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { title: '遥测平均延迟', unit: 'ms', description: '较上周期优化 6 ms', value: 24 },
        styleOverrides: {},
        bindings: { value: { queryId: qLatencyId } },
      },
      {
        id: crypto.randomUUID(),
        type: 'trend-chart',
        variant: 'single',
        componentVersion: 1,
        name: '本周负荷趋势图',
        pageId: pageOverviewId,
        layout: { x: 1320, y: 180, width: 560, height: 450, zIndex: 22, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { title: '本周综合负荷趋势', unit: 'MW', description: '周六停机检修数据留空（null 断档）' },
        styleOverrides: {},
        bindings: { data: { queryId: qTrendId } },
      },
      // 子页 2：能耗监测
      {
        id: crypto.randomUUID(),
        type: 'ranking-list',
        variant: 'default',
        componentVersion: 1,
        name: '区域能耗排行',
        pageId: pageEnergyId,
        layout: { x: 40, y: 180, width: 520, height: 440, zIndex: 30, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { title: '各区域当日能耗排行（kWh）' },
        styleOverrides: {},
        bindings: { items: { queryId: qRankId } },
      },
      {
        id: crypto.randomUUID(),
        type: 'progress-gauge',
        variant: 'default',
        componentVersion: 1,
        name: '绿电占比进度',
        pageId: pageEnergyId,
        layout: { x: 1420, y: 180, width: 460, height: 320, zIndex: 31, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { title: '光伏绿电消纳目标', unit: '%', description: '目标 100%，当前 78%', value: 78, total: 100 },
        styleOverrides: {},
        bindings: {
          value: { queryId: qGreenValueId },
          total: { queryId: qGreenTotalId },
        },
      },
      // 子页 3：告警运维
      {
        id: crypto.randomUUID(),
        type: 'alarm-counts',
        variant: 'default',
        componentVersion: 1,
        name: '告警级别统计',
        pageId: pageAlarmId,
        layout: { x: 40, y: 180, width: 480, height: 240, zIndex: 40, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { title: '当前活跃告警分布' },
        styleOverrides: {},
        bindings: { items: { queryId: qAlarmCountsId } },
      },
      {
        id: crypto.randomUUID(),
        type: 'alarm-list',
        variant: 'default',
        componentVersion: 1,
        name: '待处置告警列表',
        pageId: pageAlarmId,
        layout: { x: 1320, y: 180, width: 560, height: 480, zIndex: 41, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { title: '重点告警处置动态' },
        styleOverrides: {},
        bindings: { items: { queryId: qAlarmsId } },
      },
    ],
    rules: [
      {
        id: crypto.randomUUID(),
        sourceWidgetId: btnOverviewId,
        enabled: true,
        event: 'click',
        actions: [
          { type: 'switchPage', pageId: pageOverviewId },
          { type: 'setVariable', name: 'activeTopic', value: { source: 'literal', value: '总览态势' } },
        ],
      },
      {
        id: crypto.randomUUID(),
        sourceWidgetId: btnEnergyId,
        enabled: true,
        event: 'click',
        actions: [
          { type: 'switchPage', pageId: pageEnergyId },
          { type: 'setVariable', name: 'activeTopic', value: { source: 'literal', value: '能耗监测' } },
        ],
      },
      {
        id: crypto.randomUUID(),
        sourceWidgetId: btnAlarmId,
        enabled: true,
        event: 'click',
        actions: [
          { type: 'switchPage', pageId: pageAlarmId },
          { type: 'setVariable', name: 'activeTopic', value: { source: 'literal', value: '告警运维' } },
        ],
      },
    ],
  });
}

function Preview() {
  const [page, setPage] = useState<'library' | 'workspace'>('library');
  const [workspaceSeed, setWorkspaceSeed] = useState(0);
  const [activeDashboardId, setActiveDashboardId] = useState<string | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);

  const loadMultiPageDemo = async () => {
    if (demoBusy) return;
    setDemoBusy(true);
    try {
      const created = await previewDashboardStorage.create(PREVIEW_PROJECT, '园区数字运营（多页母版示例）');
      const populated = buildMultiPageMasterDemoDocument(PREVIEW_PROJECT, created.dashboardId);
      const saved = await previewDashboardStorage.save(PREVIEW_PROJECT, populated, created.revision);
      setActiveDashboardId(saved.dashboardId);
      setWorkspaceSeed(seed => seed + 1);
      setPage('workspace');
    } finally {
      setDemoBusy(false);
    }
  };

  return (
    <div className={`td-preview-shell${page === 'workspace' ? ' is-workspace' : ' is-library'}`}>
      <nav className="td-preview-nav" aria-label="组件预览导航">
        <div className="td-preview-nav-tabs">
          <button type="button" aria-pressed={page === 'library'} onClick={() => setPage('library')}>
            组件库
          </button>
          <button type="button" aria-pressed={page === 'workspace'} onClick={() => setPage('workspace')}>
            大屏编辑
          </button>
          {page === 'workspace' && (
            <button
              type="button"
              disabled={demoBusy}
              title="一键创建包含公共母版顶栏/切页按钮与 3 个业务子页的演示大屏"
              onClick={() => void loadMultiPageDemo()}
            >
              {demoBusy ? '生成中…' : '+ 多页母版示例'}
            </button>
          )}
        </div>
        <span className="td-preview-nav-note">隔离预览：数据仅保存在此浏览器，不连接真实项目或设备</span>
      </nav>
      <div className="td-preview-pane td-preview-pane-library" hidden={page !== 'library'}>
        <DashboardLibrary />
      </div>
      <div className="td-preview-pane td-preview-pane-workspace" hidden={page !== 'workspace'}>
        <DashboardWorkspace
          key={workspaceSeed}
          projectId={PREVIEW_PROJECT}
          sessionId="isolated-preview"
          readOnly={false}
          storage={previewDashboardStorage}
          activeDashboardId={activeDashboardId}
          onActiveDashboardChange={setActiveDashboardId}
        />
      </div>
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('大屏组件预览根节点不存在。');
createRoot(root).render(<StrictMode><Preview /></StrictMode>);
