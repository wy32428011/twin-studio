import React, { Component, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert, Avatar, Button, Drawer, Dropdown, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, Tooltip } from 'antd';
import { AlertOutlined, ApartmentOutlined, ApiOutlined, AppstoreOutlined, ArrowRightOutlined, BookOutlined, BuildOutlined, BulbOutlined, CheckCircleOutlined, ClearOutlined, CloseOutlined, CloudOutlined, ClusterOutlined, CodeOutlined, DatabaseOutlined, DesktopOutlined, DisconnectOutlined, FileImageOutlined, FolderOpenOutlined, HddOutlined, HistoryOutlined, MenuOutlined, PlayCircleOutlined, PlusOutlined, ReloadOutlined, RocketOutlined, SafetyCertificateOutlined, SearchOutlined, SettingOutlined, UnorderedListOutlined, UserOutlined } from '@ant-design/icons';
import { usePrototype, formatTime } from './state';
import type { PageId, Project, Role } from './types';
import { DemoHint, EmptyState, PageHeader, Panel, StatusBadge } from './components/ui';
import { LoginPage } from './LoginPage';
import { TrendChart } from './components/TrendChart';
import { ProjectsPage } from './pages/projects/ProjectsPage';
import { AssetsPage } from './pages/projects/AssetsPage';
import { DevicesPage } from './pages/ingestion/DevicesPage';
import { SourcesPage } from './pages/ingestion/SourcesPage';
import { FlowsPage } from './pages/data/FlowsPage';
import { DatasetsPage } from './pages/data/DatasetsPage';
import { EditorPage } from './pages/twin/EditorPage';
import { PublishPage } from './pages/twin/PublishPage';
import { LivePage } from './pages/twin/LivePage';
import { SceneCanvas } from './pages/twin/SceneCanvas';
import { HistoryPage } from './pages/operations/HistoryPage';
import { AlertsPage } from './pages/operations/AlertsPage';
import { LogsPage } from './pages/operations/LogsPage';
import { AccessPage } from './pages/operations/AccessPage';
import { SettingsPage } from './pages/operations/SettingsPage';
import { ScriptsPage } from './pages/management/ScriptsPage';
import { ScreensPage } from './pages/management/ScreensPage';
import { StoragePage } from './pages/management/StoragePage';
import { CleanupPage } from './pages/management/CleanupPage';

type NavItem = { id: PageId; title: string; group: string; icon: ReactNode };
export const NAV: NavItem[] = [
  { id: 'login', title: '登录入口预览', group: '入口预览', icon: <SafetyCertificateOutlined /> },
  { id: 'overview', title: '项目工作台', group: '工作空间', icon: <AppstoreOutlined /> },
  { id: 'projects', title: '项目与场景', group: '工作空间', icon: <FolderOpenOutlined /> },
  { id: 'assets', title: '资源中心', group: '工作空间', icon: <FileImageOutlined /> },
  { id: 'scripts', title: '脚本管理', group: '工作空间', icon: <CodeOutlined /> },
  { id: 'devices', title: '设备接入', group: '数据接入与处理', icon: <ClusterOutlined /> },
  { id: 'sources', title: '数据源', group: '数据接入与处理', icon: <ApiOutlined /> },
  { id: 'flows', title: '数据编排', group: '数据接入与处理', icon: <ApartmentOutlined /> },
  { id: 'datasets', title: '结果数据集', group: '数据接入与处理', icon: <DatabaseOutlined /> },
  { id: 'editor', title: '孪生场景编辑', group: '孪生应用', icon: <BuildOutlined /> },
  { id: 'screens', title: '大屏管理', group: '孪生应用', icon: <DesktopOutlined /> },
  { id: 'publish', title: '发布中心', group: '孪生应用', icon: <RocketOutlined /> },
  { id: 'live', title: '实时运行', group: '孪生应用', icon: <PlayCircleOutlined /> },
  { id: 'history', title: '历史回放', group: '孪生应用', icon: <HistoryOutlined /> },
  { id: 'alerts', title: '告警中心', group: '运营与治理', icon: <AlertOutlined /> },
  { id: 'logs', title: '运行与审计', group: '运营与治理', icon: <UnorderedListOutlined /> },
  { id: 'cleanup', title: '日志清理', group: '运营与治理', icon: <ClearOutlined /> },
  { id: 'storage', title: '存储管理', group: '运营与治理', icon: <HddOutlined /> },
  { id: 'access', title: '成员与权限', group: '运营与治理', icon: <SafetyCertificateOutlined /> },
  { id: 'settings', title: '系统设置', group: '运营与治理', icon: <SettingOutlined /> },
];
const GROUPS = ['工作空间', '数据接入与处理', '孪生应用', '运营与治理'];
const GUIDE: Array<{ title: string; text: string; page: PageId; action: string }> = [
  { title: '登录与身份预览', text: '检查账号表单、校验反馈与不同角色的界面。只接受演示输入，不发送或保存密码，不代表真实身份认证。', page: 'login', action: '查看登录界面' },
  { title: '建立项目与场景', text: '创建项目，确定项目归属，并为主场景准备资源。所有修改仅保存在当前浏览器的原型状态中。', page: 'projects', action: '进入项目管理' },
  { title: '注册设备与接入参数', text: '填写设备身份、Topic、QoS 和上报间隔，检查演示消息与设备详情。', page: 'devices', action: '体验设备向导' },
  { title: '定义数据源与字段', text: '选择 MQTT 或 HTTP，编辑示例报文，并预览字段映射；演示校验不会连接真实服务。', page: 'sources', action: '配置数据源' },
  { title: '编排、运行并发布流程', text: '拖动节点，配置映射与过滤，校验连线，在原型中运行示例数据，再保存发布快照。', page: 'flows', action: '打开流程设计器' },
  { title: '检查标准结果集', text: '确认字段、记录和版本，沿着来源关系返回流程或进入场景绑定。', page: 'datasets', action: '查看结果集' },
  { title: '构建三维场景与设备绑定', text: '从资源架拖放模型到指定落点，在视口外切换变换工具，通过属性面板绑定设备与字段。', page: 'editor', action: '进入场景编辑' },
  { title: '发布固定版本', text: '检查场景修订、模型与设备绑定，设置访问范围，发布后运行视图使用固定快照而不是草稿。', page: 'publish', action: '检查发布流程' },
  { title: '运行、告警与历史追溯', text: '查看演示状态，从异常设备进入告警详情与历史时间轴，观察缺口和来源质量提示。', page: 'live', action: '打开运行视图' },
  { title: '管理模型脚本', text: '区分模型参数与流程脚本，查看版本、授权和示例运行。', page: 'scripts', action: '打开脚本管理' },
  { title: '设计业务大屏', text: '配置组件、绑定示例数据并查看发布版本，预览不连接真实业务。', page: 'screens', action: '打开大屏管理' },
  { title: '查看存储状态', text: '区分资源、事件流、历史和最新态，检查容量与保存策略的演示界面。', page: 'storage', action: '打开存储管理' },
  { title: '预览日志清理', text: '选择允许的范围、预览影响并模拟确认；不会删除实际日志。', page: 'cleanup', action: '查看清理流程' },
  { title: '审核权限与部署边界', text: '切换管理员、编辑者和观察员预览；查看容量测算、保存策略和免费开源组件限制。', page: 'access', action: '检查权限体验' },
];

function OverviewPage() {
  const { state, project, scene, navigate, readonly, createProject } = usePrototype();
  const [createOpen, setCreateOpen] = useState(false);
  const [form] = Form.useForm();
  const devices = state.devices.filter(item => item.projectId === state.selectedProjectId);
  const sources = state.sources.filter(item => item.projectId === state.selectedProjectId);
  const flows = state.flows.filter(item => item.projectId === state.selectedProjectId);
  const publications = state.publications.filter(item => item.projectId === state.selectedProjectId && item.status === 'published');
  const alerts = state.alerts.filter(item => item.projectId === state.selectedProjectId && item.status !== 'resolved');
  const logs = state.logs.filter(item => item.projectId === state.selectedProjectId).slice(0, 4);
  const points = useMemo(() => Array.from({ length: 15 }, (_, i) => ({ label: `${String(9 + Math.floor(i / 12)).padStart(2, '0')}:${String((i * 5) % 60).padStart(2, '0')}`, primary: Math.max(0, Math.round(devices.length * (125 + Math.sin(i / 1.7) * 19 + i * 1.1))), secondary: Math.max(0, Math.round(devices.length * (120 + Math.sin((i + 0.3) / 1.7) * 18 + i * 1.1))) })), [devices.length]);
  const routes: Array<{ title: string; text: string; page: PageId; icon: ReactNode }> = [
    { title: '设备与数据源', text: `${devices.length} 台演示设备，${sources.length} 个数据源；检查身份与字段。`, page: 'devices', icon: <ApiOutlined /> },
    { title: '数据编排与结果', text: `${flows.length} 条流程；从原始消息到可绑定结果集。`, page: 'flows', icon: <ApartmentOutlined /> },
    { title: '场景与设备绑定', text: `${scene?.entities.length ?? 0} 个模型对象，${scene?.bindings.length ?? 0} 条设备绑定。`, page: 'editor', icon: <BuildOutlined /> },
    { title: '版本发布与运行', text: `${publications.length} 个可查看的演示发布；检查固定快照。`, page: 'publish', icon: <RocketOutlined /> },
  ];
  return <div className="ui-page">
    <PageHeader title="项目工作台" description="继续当前项目，沿着设备接入、数据编排、场景绑定与发布完成业务闭环。" actions={<><Button icon={<BookOutlined />} onClick={() => navigate('logs')}>查看运行记录</Button><Button type="primary" icon={<PlusOutlined />} disabled={readonly} onClick={() => setCreateOpen(true)}>新建项目</Button></>} />
    <div className="overview-layout">
      <Panel title={<span className="overview-project-title">{project?.name || '选择一个项目'}<StatusBadge status={project?.status || 'draft'} /></span>} extra={<Button type="text" size="small" onClick={() => navigate('projects')}>全部项目 <ArrowRightOutlined /></Button>} bodyClassName="overview-project-body">
        <div className="overview-scene">{scene ? <SceneCanvas scene={scene} assets={state.assets} mode="thumbnail" /> : <EmptyState title="还没有场景" description="创建项目后即可准备场景与模型。" action={<Button onClick={() => navigate('projects')}>管理项目</Button>} />}</div>
        <div className="overview-scene-info"><div><strong>{scene?.name || '未选择场景'} <span className="muted">/ rev.{scene?.revision ?? 0}</span></strong><p>右手坐标系 · Y 向上 · 米；三维画面为交互原型中的示意场景</p></div><Space><Button onClick={() => navigate('live')} icon={<PlayCircleOutlined />}>运行预览</Button><Button type="primary" onClick={() => navigate('editor')} icon={<BuildOutlined />}>编辑场景</Button></Space></div>
        <div className="overview-kpis"><div className="overview-kpi"><span>演示设备</span><strong>{devices.length}</strong><small>台</small></div><div className="overview-kpi"><span>待处理告警</span><strong>{alerts.length}</strong><small>条</small></div><div className="overview-kpi"><span>数据流程</span><strong>{flows.length}</strong><small>条</small></div><div className="overview-kpi"><span>可查看发布</span><strong>{publications.length}</strong><small>个</small></div></div>
      </Panel>
      <Panel title="当前项目的业务路径" extra={<Tag variant="filled" color="blue">可点击体验</Tag>}><div className="overview-route-list">{routes.map(route => <button key={route.page} className="overview-route" onClick={() => navigate(route.page)}><span className="overview-route-symbol">{route.icon}</span><div><strong>{route.title}</strong><p>{route.text}</p></div><ArrowRightOutlined /></button>)}</div><div style={{ marginTop: 20 }}><DemoHint>新增项目、运行流程或发布场景后，相关列表与数量会在原型中同步更新。</DemoHint></div></Panel>
    </div>
    <div className="overview-lower">
      <Panel title="接入与处理趋势" extra={<span className="muted" style={{ fontSize: 11 }}>曲线为演示，不代表生产吞吐</span>}><TrendChart points={points} primaryLabel="接收消息" secondaryLabel="处理消息" unit="条/秒" height={215} /></Panel>
      <Panel title="需要关注" extra={<Button type="link" size="small" onClick={() => navigate('alerts')}>全部告警</Button>}>{alerts.length ? alerts.slice(0, 3).map(alert => <div className={`overview-alert-row ${alert.severity}`} key={alert.id}><span className="overview-alert-icon"><AlertOutlined /></span><div><strong>{alert.title}</strong><p>{formatTime(alert.time)}　{state.devices.find(device => device.id === alert.deviceId)?.code}</p><p>{alert.description}</p></div><Button type="text" size="small" onClick={() => navigate('alerts', { alertId: alert.id })}>处理</Button></div>) : <EmptyState title="没有待处理的演示告警" description="已解决记录仍可在告警中心追溯。" />}</Panel>
    </div>
    <div className="overview-bottom"><Panel title="最近流程运行" extra={<Button type="link" size="small" onClick={() => navigate('logs')}>完整记录</Button>}><Table size="small" rowKey="id" pagination={false} dataSource={logs} scroll={{ x: 650 }} columns={[{ title: '流程', dataIndex: 'flowName', render: (value, row) => <button className="ui-table-link" onClick={() => navigate('flows', { flowId: row.flowId })}>{value}</button> }, { title: '状态', dataIndex: 'status', render: value => <StatusBadge status={value} /> }, { title: '输入 / 输出', render: (_, row) => `${row.inputCount} / ${row.outputCount} 条` }, { title: '演示耗时', dataIndex: 'durationMs', render: value => `${value} ms` }, { title: '运行时间', dataIndex: 'time', render: value => formatTime(value) }, { title: '操作', render: (_, row) => <Button type="link" size="small" onClick={() => navigate('logs', { flowId: row.flowId })}>查看详情</Button> }]} locale={{ emptyText: '当前项目尚未运行流程，可先配置数据源。' }} /></Panel></div>
    <div className="overview-bottom"><Panel title="新增管理流程" extra={<span className="muted">本轮审阅重点</span>}><div className="overview-route-list">{[
      { page: 'scripts' as const, icon: <CodeOutlined />, title: '脚本管理', text: '版本、授权与演示运行' },
      { page: 'screens' as const, icon: <DesktopOutlined />, title: '大屏管理', text: '组件配置、数据绑定与发布' },
      { page: 'storage' as const, icon: <HddOutlined />, title: '存储管理', text: '容量、用途与保存策略' },
      { page: 'cleanup' as const, icon: <ClearOutlined />, title: '日志清理', text: '范围预览、确认及任务记录' },
    ].map(item => <button className="overview-route" key={item.page} onClick={() => navigate(item.page)}><span className="overview-route-symbol">{item.icon}</span><div><strong>{item.title}</strong><p>{item.text}</p></div><ArrowRightOutlined /></button>)}</div></Panel></div>
    <div className="overview-target"><ClusterOutlined /><div><strong>容量目标与演示流量分开呈现</strong><div style={{ marginTop: 4 }}>规划 {state.settings.targetDevices.toLocaleString()} 台设备，每 {state.settings.reportIntervalMs}ms 一条；推算 {(state.settings.targetDevices * 1000 / Math.max(1, state.settings.reportIntervalMs)).toLocaleString()} 条/秒，尚未进行容量验证。</div></div><Button type="link" onClick={() => navigate('settings')}>查看容量边界</Button></div>
    <Modal title="创建数字孪生项目" open={createOpen} onCancel={() => { setCreateOpen(false); form.resetFields(); }} onOk={() => form.submit()} okText="创建并进入项目" cancelText="取消" destroyOnHidden><Form form={form} layout="vertical" initialValues={{ category: 'factory' }} onFinish={values => { const id = createProject(values); if (id) { setCreateOpen(false); form.resetFields(); navigate('projects', { projectId: id }); } }}><Form.Item name="name" label="项目名称" rules={[{ required: true, whitespace: true, message: '请输入项目名称' }]}><Input maxLength={50} placeholder="例如：东区生产车间" /></Form.Item><Form.Item name="code" label="项目编码" rules={[{ required: true, message: '请输入项目编码' }, { pattern: /^[A-Za-z][A-Za-z0-9_-]{2,31}$/, message: '使用 3–32 位字母、数字、下划线或连字符，以字母开头' }]}><Input maxLength={32} placeholder="例如：EAST-WORKSHOP" /></Form.Item><Form.Item name="category" label="项目类型"><Select options={[{ value: 'factory', label: '工业制造' }, { value: 'water', label: '水务设施' }, { value: 'energy', label: '能源设备' }]} /></Form.Item><Form.Item name="description" label="项目说明"><Input.TextArea rows={3} maxLength={250} placeholder="说明项目关注的设备、场景与业务目标" /></Form.Item><DemoHint>创建仅改变当前浏览器中的原型数据，不会创建真实后端项目。</DemoHint></Form></Modal>
  </div>;
}

const ROUTES: Record<PageId, React.ComponentType> = { login: LoginPage, overview: OverviewPage, projects: ProjectsPage, assets: AssetsPage, scripts: ScriptsPage, devices: DevicesPage, sources: SourcesPage, flows: FlowsPage, datasets: DatasetsPage, editor: EditorPage, screens: ScreensPage, publish: PublishPage, live: LivePage, history: HistoryPage, alerts: AlertsPage, logs: LogsPage, cleanup: CleanupPage, storage: StoragePage, access: AccessPage, settings: SettingsPage };
class PageBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('[UI prototype]', error); }
  render() { return this.state.error ? <div className="proto-error"><AlertOutlined style={{ fontSize: 34 }} /><h2>页面需要修复</h2><p>{this.state.error.message}</p><Button onClick={() => { location.hash = 'overview'; this.setState({ error: null }); }}>返回工作台</Button></div> : this.props.children; }
}

export function PrototypeApp() {
  const { state, page, project, navigate, setTheme, setRole, selectProject, notice, dismissNotice, resetDemo } = usePrototype();
  const [guideOpen, setGuideOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const meta = NAV.find(item => item.id === page)!;
  const Page = ROUTES[page];
  useEffect(() => { document.title = `${meta.title} · Twin Studio UI 原型`; }, [meta.title]);
  useEffect(() => { document.querySelector('.proto-main')?.scrollTo({ top: 0 }); }, [page]);
  const openAlerts = state.alerts.filter(item => item.projectId === state.selectedProjectId && item.status !== 'resolved').length;
  function navContent(mobile = false) { return <div className={mobile ? 'proto-mobile-nav' : 'proto-nav-scroll'}>{GROUPS.map(group => <div className="proto-nav-group" key={group}><div className="proto-nav-label">{group}</div>{NAV.filter(item => item.group === group).map(item => <Tooltip title={item.title} placement="right" key={item.id}><button className={`proto-nav-item ${page === item.id ? 'active' : ''}`} aria-current={page === item.id ? 'page' : undefined} aria-label={item.title} onClick={() => { navigate(item.id); setNavOpen(false); }}>{item.icon}<span>{item.title}</span>{item.id === 'alerts' && openAlerts ? <span className="proto-nav-count">{openAlerts}</span> : null}</button></Tooltip>)}</div>)}</div>; }
  const searchItems = NAV.filter(item => !query || item.title.toLowerCase().includes(query.toLowerCase()));
  const searchDevices = query ? state.devices.filter(device => `${device.name} ${device.code}`.toLowerCase().includes(query.toLowerCase())).slice(0, 6) : [];
  if (page === 'login') return <LoginPage />;
  return <div className="proto-app">
    <header className="proto-header"><Button className="proto-menu-button" type="text" icon={<MenuOutlined />} aria-label="打开导航" onClick={() => setNavOpen(true)} /><div className="proto-brand"><span className="proto-brand-mark"><BuildOutlined /></span><div className="proto-brand-word"><strong>Twin Studio</strong><span>数字孪生数据中台</span></div></div><div className="proto-context"><span>当前项目</span><Select aria-label="切换当前项目" value={state.selectedProjectId} onChange={selectProject} options={state.projects.filter(item => item.status !== 'archived').map(item => ({ value: item.id, label: item.name }))} /></div><div className="proto-header-actions"><span className="proto-prototype-tag">UI 设计预览 v3</span><Tooltip title="搜索页面或演示设备"><Button type="text" aria-label="搜索页面或设备" icon={<SearchOutlined />} onClick={() => setSearchOpen(true)} /></Tooltip><Tooltip title={state.settings.theme === 'light' ? '切换深色主题' : '切换浅色主题'}><Button type="text" aria-label="切换明暗主题" icon={<BulbOutlined />} onClick={() => setTheme(state.settings.theme === 'light' ? 'dark' : 'light')} /></Tooltip><Button type="text" icon={<BookOutlined />} onClick={() => setGuideOpen(true)}>体验流程</Button><div className="proto-role"><Select aria-label="切换预览角色" variant="borderless" value={state.role} onChange={role => setRole(role as Role)} options={[{ value: 'admin', label: '管理员预览' }, { value: 'editor', label: '编辑者预览' }, { value: 'viewer', label: '观察员预览' }]} /></div><Dropdown trigger={['click']} menu={{ selectedKeys: [state.role], items: [{ key: 'admin', label: '以管理员身份预览' }, { key: 'editor', label: '以编辑者身份预览' }, { key: 'viewer', label: '以观察员身份预览' }, { type: 'divider' }, { key: 'login', label: '查看登录界面' }], onClick: ({ key }) => key === 'login' ? navigate('login') : setRole(key as Role) }}><button className="proto-avatar-button" aria-label="打开预览角色菜单"><Avatar size={29} icon={<UserOutlined />} style={{ background: 'var(--selected)', color: 'var(--accent)' }} /></button></Dropdown></div></header>
    <aside className="proto-sidebar">{navContent()}<div className="proto-sidebar-footer"><strong><DisconnectOutlined />未连接真实后端</strong><p>先确认整套业务 UI，再进入服务实现与真实联调。</p><Popconfirm title="重置原型演示数据？" description="只清理本原型在浏览器中的演示修改，不影响真实项目。" onConfirm={resetDemo} okText="重置演示" cancelText="取消"><Button type="text" size="small" icon={<ReloadOutlined />}>重置演示数据</Button></Popconfirm></div></aside>
    <main className="proto-main"><div className="proto-demo-banner"><CloudOutlined /><span>交互设计稿：设备、连接、运行结果与发布均为演示，不代表真实接入或容量验证。</span><Button type="link" size="small" onClick={() => setGuideOpen(true)}>查看完整业务路径</Button></div><div className="proto-breadcrumb"><span>{meta.group}</span><span>/</span><strong>{meta.title}</strong></div>{state.role === 'viewer' ? <div style={{ margin: '14px 28px 0' }}><Alert type="info" showIcon title="观察员预览：可以查看与筛选，不可修改项目、设备或发布。" /></div> : null}<PageBoundary key={page}><Page /></PageBoundary></main>
    <footer className="proto-statusbar"><span><strong>{project?.name || '未选择项目'}</strong>　/　演示数据，仅保存在本浏览器</span><span>免费开源方案　|　5,000 台 × 5ms 为待验证目标　|　等待 UI 确认</span></footer>
    {notice ? <div className={`proto-toast tone-${notice.tone}`} role="status">{notice.tone === 'danger' || notice.tone === 'warning' ? <AlertOutlined /> : <CheckCircleOutlined />}<span>{notice.text}</span><button aria-label="关闭提示" onClick={dismissNotice}><CloseOutlined /></button></div> : null}
    <Drawer title="完整业务流程体验" size={510} open={guideOpen} onClose={() => setGuideOpen(false)}><p className="flow-guide-intro">原有项目、设备、流程、结果集、场景和发布共享浏览器内的演示状态。新增脚本、大屏、存储和清理页面用于体验管理交互；所有内容均不连接真实后端。</p>{GUIDE.map((step, i) => <div className="flow-guide-step" key={step.page}><span>{i + 1}</span><div><h3>{step.title}</h3><p>{step.text}</p><Button type="link" size="small" style={{ paddingLeft: 0 }} onClick={() => { navigate(step.page); setGuideOpen(false); }}>{step.action}<ArrowRightOutlined /></Button></div></div>)}<DemoHint>本轮只确认 UI 与交互，不会因为点击“发布”或“运行”而启动真实后端。</DemoHint></Drawer>
    <Drawer title="业务导航" placement="left" size={255} open={navOpen} onClose={() => setNavOpen(false)}>{navContent(true)}</Drawer>
    <Modal title="搜索页面与演示设备" open={searchOpen} onCancel={() => { setSearchOpen(false); setQuery(''); }} footer={null} width={540}><Input autoFocus aria-label="输入搜索关键词" prefix={<SearchOutlined />} placeholder="输入页面名称、设备名称或编号" value={query} onChange={event => setQuery(event.target.value)} allowClear style={{ marginBottom: 16 }} /><div style={{ display: 'grid', gap: 5, maxHeight: 410, overflowY: 'auto' }}>{searchItems.map(item => <button key={item.id} className="proto-nav-item" onClick={() => { navigate(item.id); setSearchOpen(false); setQuery(''); }}>{item.icon}<span>{item.title}</span><span className="proto-nav-count">{item.group}</span></button>)}{searchDevices.map(device => <button key={device.id} className="proto-nav-item" onClick={() => { navigate('devices', { projectId: device.projectId, deviceId: device.id }); setSearchOpen(false); setQuery(''); }}><ClusterOutlined /><span>{device.name}</span><span className="proto-nav-count">{device.code}</span></button>)}{!searchItems.length && !searchDevices.length ? <EmptyState title="没有匹配结果" description="可以搜索“编排”“设备”“发布”或 PUMP 编号。" /> : null}</div></Modal>
  </div>;
}
