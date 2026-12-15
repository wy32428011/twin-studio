import { useEffect, useState, type ReactNode } from 'react';
import { Button, Drawer, Form, Input, Modal, Popconfirm, Select, Tag } from 'antd';
import { AppstoreOutlined, ArrowDownOutlined, ArrowLeftOutlined, ArrowUpOutlined, BuildOutlined, DashboardOutlined, DeleteOutlined, EyeOutlined, FontSizeOutlined, HistoryOutlined, LineChartOutlined, PlusOutlined, RocketOutlined } from '@ant-design/icons';
import { SceneCanvas } from '../twin/SceneCanvas';
import { TrendChart } from '../../components/TrendChart';
import { DemoHint, EmptyState, PageHeader, Panel, StatusBadge } from '../../components/ui';
import { formatTime, usePrototype } from '../../state';
import type { Dataset, Scene } from '../../types';
import './screens.css';

type WidgetType = 'metric' | 'trend' | 'text' | 'scene';
interface ScreenWidget {
  id: string;
  type: WidgetType;
  title: string;
  datasetId: string;
  field: string;
  text: string;
  sceneId?: string;
  sceneRevision?: number;
}
interface ScreenVersion {
  version: number;
  revision: number;
  at: string;
  name: string;
  widgets: ScreenWidget[];
}
interface DemoScreen {
  id: string;
  projectId: string;
  name: string;
  description: string;
  revision: number;
  updatedAt: string;
  widgets: ScreenWidget[];
  versions: ScreenVersion[];
}
type PreviewTarget = { screenId: string; version?: number };

const WIDGET_LIBRARY: Array<{ type: WidgetType; title: string; description: string; icon: ReactNode }> = [
  { type: 'metric', title: '指标卡', description: '展示一个字段的样例值', icon: <DashboardOutlined /> },
  { type: 'trend', title: '趋势图', description: '单系列趋势示意', icon: <LineChartOutlined /> },
  { type: 'text', title: '说明文字', description: '补充标题或业务说明', icon: <FontSizeOutlined /> },
  { type: 'scene', title: '三维场景', description: '关联项目中的场景', icon: <BuildOutlined /> },
];
const TREND_POINTS = [
  { label: '09:00', primary: 32 }, { label: '09:10', primary: 36 },
  { label: '09:20', primary: 34 }, { label: '09:30', primary: 40 },
  { label: '09:40', primary: 38 }, { label: '09:50', primary: 43 },
];
const newId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
const snapshotWidgets = (widgets: ScreenWidget[], scenes: Scene[]) => widgets.map(widget => ({
  ...widget,
  ...(widget.type === 'scene' ? { sceneRevision: scenes.find(scene => scene.id === widget.sceneId)?.revision } : {}),
}));

function makeExample(projectId: string, projectName: string, datasets: Dataset[], scenes: Scene[]): DemoScreen {
  const dataset = datasets.find(item => item.projectId === projectId);
  const scene = scenes.find(item => item.projectId === projectId);
  const field = dataset?.columns.find(column => typeof dataset.rows[0]?.[column] === 'number') || dataset?.columns[0] || '';
  const widgets: ScreenWidget[] = [
    { id: 'example-metric', type: 'metric', title: '关键指标', datasetId: dataset?.id || '', field, text: '' },
    { id: 'example-text', type: 'text', title: '运行说明', datasetId: '', field: '', text: '关注重点设备状态，示例数据仅供界面预览。' },
    ...(scene ? [{ id: 'example-scene', type: 'scene' as const, title: '三维场景', datasetId: '', field: '', text: '', sceneId: scene.id }] : []),
    { id: 'example-trend', type: 'trend', title: '指标变化趋势', datasetId: dataset?.id || '', field, text: '' },
  ];
  const now = new Date().toISOString();
  const name = `${projectName}运行总览`;
  return { id: 'example-screen', projectId, name, description: '查看项目重点指标与运行趋势。', revision: 1, updatedAt: now, widgets, versions: dataset && field ? [{ version: 1, revision: 1, at: now, name, widgets: snapshotWidgets(widgets, scenes) }] : [] };
}

function bindingProblem(widget: ScreenWidget, datasets: Dataset[], scenes: Scene[]): string | null {
  if (widget.type === 'text') return null;
  if (widget.type === 'scene') {
    return scenes.some(scene => scene.id === widget.sceneId) ? null : '尚未选择当前项目的场景';
  }
  if (!widget.datasetId || !widget.field) return '尚未选择数据集和字段';
  const dataset = datasets.find(item => item.id === widget.datasetId);
  if (!dataset) return '数据集不在当前项目或已不可用';
  if (!dataset.columns.includes(widget.field)) return '绑定字段已不可用';
  return null;
}

function sampleValue(value: unknown): string {
  if (value === undefined || value === null) return '—';
  if (typeof value === 'object') return JSON.stringify(value) ?? '—';
  return String(value);
}

function WidgetContent({ widget, datasets }: { widget: ScreenWidget; datasets: Dataset[] }) {
  const { state } = usePrototype();
  const scenes = state.scenes.filter(item => item.projectId === state.selectedProjectId);
  const dataset = datasets.find(item => item.id === widget.datasetId);
  const problem = bindingProblem(widget, datasets, scenes);
  const binding = `${widget.datasetId ? dataset?.name || '数据集不可用' : '未选择数据集'} / ${widget.field || '未选择字段'}`;
  if (widget.type === 'text') return <p className="smx-widget-text">{widget.text || '尚未填写说明文字'}</p>;
  if (widget.type === 'scene') {
    const scene = scenes.find(item => item.id === widget.sceneId);
    if (!scene) return <div className="smx-scene-empty">尚未选择当前项目的场景。</div>;
    if (widget.sceneRevision !== undefined && widget.sceneRevision !== scene.revision) {
      return <div className="smx-scene-empty">发布配置关联 {scene.name} rev.{widget.sceneRevision}；历史场景快照尚未接入，不能使用当前场景替代。</div>;
    }
    return <div className="smx-scene-preview"><SceneCanvas scene={scene} assets={state.assets} mode="thumbnail" /><p>{scene.name} · rev.{scene.revision} · 程序化演示场景</p></div>;
  }
  if (widget.type === 'metric') return <div className="smx-metric"><strong>{problem ? '—' : sampleValue(dataset?.rows[0]?.[widget.field])}</strong><span>{problem || (dataset?.rows.length ? '当前数据集首条样例值' : '数据集暂无样例记录')}</span><span>绑定配置：{binding}</span></div>;
  return <div className="smx-trend"><TrendChart points={TREND_POINTS} primaryLabel={widget.title || '趋势'} unit="演示值" height={170} /><p>绑定配置：{binding}。{problem ? `${problem}；` : ''}曲线是固定示例，不由绑定数据计算。</p></div>;
}

function ScreenPreview({ name, widgets, datasets }: { name: string; widgets: ScreenWidget[]; datasets: Dataset[] }) {
  return <div className="smx-preview-board"><div className="smx-preview-heading"><div><span>大屏预览 / 演示</span><h3>{name || '未命名大屏'}</h3></div><span>配置预览，不是实时画面</span></div>{widgets.length ? <div className="smx-board-grid">{widgets.map(widget => <article className={`smx-widget smx-widget-${widget.type}`} key={widget.id}><div className="smx-widget-heading"><strong>{widget.title || '未命名组件'}</strong><span>{WIDGET_LIBRARY.find(item => item.type === widget.type)?.title}</span></div><WidgetContent widget={widget} datasets={datasets} /></article>)}</div> : <EmptyState title="画布还没有组件" description="返回编辑器，从组件库添加内容后再预览。" />}</div>;
}

export function ScreensPage() {
  const { state, project, readonly, notify } = usePrototype();
  const projectId = project?.id === state.selectedProjectId ? project.id : '';
  const canEdit = Boolean(projectId) && !readonly && state.role !== 'viewer';
  const datasets = state.datasets.filter(item => item.projectId === projectId);
  const scenes = state.scenes.filter(item => item.projectId === projectId);
  // 大屏仅存在本页内存中，避免与共享原型状态或真实业务数据混淆。
  const [screens, setScreens] = useState<DemoScreen[]>(() => projectId && project ? [makeExample(projectId, project.name, state.datasets, state.scenes)] : []);
  const [selectedScreenId, setSelectedScreenId] = useState<string | null>(null);
  const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [publishOpen, setPublishOpen] = useState(false);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewTarget | null>(null);

  useEffect(() => {
    setSelectedScreenId(null); setSelectedWidgetId(null); setCreateOpen(false);
    setPublishOpen(false); setHistoryId(null); setPreview(null); setNewName(''); setNewDescription('');
  }, [projectId]);
  useEffect(() => { if (!canEdit) { setCreateOpen(false); setPublishOpen(false); } }, [canEdit]);

  const projectScreens = screens.filter(item => item.projectId === projectId);
  const screen = projectScreens.find(item => item.id === selectedScreenId);
  const widget = screen?.widgets.find(item => item.id === selectedWidgetId);
  const latestVersion = screen?.versions[0];
  const historyScreen = projectScreens.find(item => item.id === historyId);
  const previewScreen = projectScreens.find(item => item.id === preview?.screenId);
  const previewVersion = preview?.version === undefined ? undefined : previewScreen?.versions.find(item => item.version === preview.version);
  const previewExists = Boolean(previewScreen && (preview?.version === undefined || previewVersion));
  const publishProblems = screen ? [
    ...(!screen.name.trim() ? ['请填写大屏名称'] : []),
    ...(!screen.widgets.length ? ['请至少添加一个画布组件'] : []),
    ...screen.widgets.flatMap(item => {
      const problem = bindingProblem(item, datasets, scenes);
      return problem ? [`${item.title || '未命名组件'}：${problem}`] : [];
    }),
  ] : [];

  function updateScreen(edit: (current: DemoScreen) => DemoScreen) {
    if (!canEdit || !screen || screen.projectId !== projectId) return;
    setScreens(previous => previous.map(item => item.id === screen.id && item.projectId === projectId
      ? { ...edit(item), revision: item.revision + 1, updatedAt: new Date().toISOString() }
      : item));
  }
  function updateWidget(patch: Partial<ScreenWidget>) {
    if (!widget) return;
    updateScreen(current => ({ ...current, widgets: current.widgets.map(item => item.id === widget.id ? { ...item, ...patch } : item) }));
  }
  function createScreen() {
    if (!canEdit || !projectId) return;
    const name = newName.trim();
    if (!name) { notify('请填写大屏名称。', 'warning'); return; }
    const id = newId('screen');
    setScreens(previous => [{ id, projectId, name, description: newDescription.trim(), revision: 1, updatedAt: new Date().toISOString(), widgets: [], versions: [] }, ...previous]);
    setCreateOpen(false); setNewName(''); setNewDescription(''); setSelectedScreenId(id); setSelectedWidgetId(null);
    notify('已创建页面内的大屏演示草稿。');
  }
  function addWidget(type: WidgetType) {
    if (!canEdit || !screen) return;
    const template = WIDGET_LIBRARY.find(item => item.type === type)!;
    const id = newId('widget');
    updateScreen(current => ({ ...current, widgets: [...current.widgets, { id, type, title: template.title, datasetId: '', field: '', text: type === 'text' ? '在此填写大屏说明。' : '' }] }));
    setSelectedWidgetId(id);
  }
  function moveWidget(direction: -1 | 1) {
    if (!canEdit || !widget || !screen) return;
    const index = screen.widgets.findIndex(item => item.id === widget.id);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= screen.widgets.length) return;
    updateScreen(current => {
      const widgets = [...current.widgets];
      const currentIndex = widgets.findIndex(item => item.id === widget.id);
      const targetIndex = currentIndex + direction;
      if (currentIndex < 0 || targetIndex < 0 || targetIndex >= widgets.length) return current;
      [widgets[currentIndex], widgets[targetIndex]] = [widgets[targetIndex], widgets[currentIndex]];
      return { ...current, widgets };
    });
  }
  function publishSnapshot() {
    if (!canEdit || !screen || publishProblems.length) return;
    const version = Math.max(0, ...screen.versions.map(item => item.version)) + 1;
    // 快照只复制画布与绑定配置；数据集行和样例值不进入快照。
    setScreens(previous => previous.map(item => item.id === screen.id && item.projectId === projectId ? {
      ...item,
      versions: [{ version, revision: item.revision, at: new Date().toISOString(), name: item.name, widgets: snapshotWidgets(item.widgets, scenes) }, ...item.versions],
    } : item));
    setPublishOpen(false);
    notify(`已保存演示发布配置 v${version}，未执行真实发布。`);
  }

  return <div className="ui-page smx-page">
    <PageHeader title={screen ? '大屏编辑' : '项目大屏'} description={screen ? '选择组件并设置展示与数据绑定；工具栏位于画布外。' : '为当前项目组织大屏草稿、预览配置并查看演示发布版本。'} actions={screen ? <>
      <Button icon={<ArrowLeftOutlined />} onClick={() => { setSelectedScreenId(null); setSelectedWidgetId(null); }}>返回列表</Button>
      <Button icon={<EyeOutlined />} onClick={() => setPreview({ screenId: screen.id })}>预览草稿</Button>
      <Button type="primary" icon={<RocketOutlined />} disabled={!canEdit} onClick={() => setPublishOpen(true)}>发布演示版本</Button>
    </> : <Button type="primary" icon={<PlusOutlined />} disabled={!canEdit} onClick={() => setCreateOpen(true)}>新建大屏</Button>} />
    <DemoHint>仅供 UI 确认：所有大屏修改保存在本页面内存，离开页面或刷新后重置；不连接后端、不执行真实发布。发布快照固定的是配置，不是实时值。</DemoHint>
    {!projectId ? <Panel className="smx-main-panel"><EmptyState title="尚未选择项目" description="请先选择一个项目，再查看该项目的大屏。" /></Panel> : screen ? <>
      <div className="smx-editor-toolbar"><div className="smx-editor-identity"><span>大屏名称</span><Input aria-label="大屏名称" value={screen.name} maxLength={60} disabled={!canEdit} onChange={event => updateScreen(current => ({ ...current, name: event.target.value }))} /><span className="smx-revision">草稿 rev.{screen.revision}</span><StatusBadge tone={latestVersion?.revision === screen.revision ? 'success' : 'warning'} label={latestVersion?.revision === screen.revision ? '与演示发布版一致' : latestVersion ? '草稿有变更' : '尚无演示发布版'} /></div><div className="smx-toolbar-note">{canEdit ? '修改即时保存在页面演示状态' : '观察员仅可查看'}</div></div>
      <div className="smx-editor-layout">
        <aside className="smx-library"><div className="smx-pane-heading"><strong>组件库</strong><span>点击添加</span></div><p className="smx-pane-help">组件按顺序排列，可在属性中调整。</p>{WIDGET_LIBRARY.map(item => <button type="button" className="smx-library-item" key={item.type} disabled={!canEdit} onClick={() => addWidget(item.type)}><span className="smx-library-icon">{item.icon}</span><span><strong>{item.title}</strong><small>{item.description}</small></span><PlusOutlined /></button>)}<div className="smx-library-note">趋势图使用既有单系列演示组件，不代表实时采集结果。</div></aside>
        <div className="smx-canvas-column"><div className="smx-canvas-top"><strong>大屏画布</strong><span>{screen.widgets.length} 个组件 / 点击组件标题选择</span></div><div className="smx-canvas"><div className="smx-canvas-title"><div><span>画布预览</span><h2>{screen.name || '未命名大屏'}</h2></div><Tag>演示内容</Tag></div>{screen.widgets.length ? <div className="smx-board-grid">{screen.widgets.map(item => <article className={`smx-widget smx-widget-${item.type} ${widget?.id === item.id ? 'is-selected' : ''}`} key={item.id}><button type="button" className="smx-widget-select" aria-pressed={widget?.id === item.id} onClick={() => setSelectedWidgetId(item.id)}><strong>{item.title || '未命名组件'}</strong><span>{widget?.id === item.id ? '已选择' : '选择'}</span></button><WidgetContent widget={item} datasets={datasets} /></article>)}</div> : <EmptyState title="画布还没有组件" description={canEdit ? '从左侧组件库选择一个组件，开始搭建大屏。' : '此大屏尚未添加组件。'} />}</div><div className="smx-canvas-footer"><span>{widget ? `当前选择：${widget.title || '未命名组件'}` : '未选择组件'}</span><span>样例值与趋势不代表实时数据</span></div></div>
        <aside className="smx-inspector"><div className="smx-pane-heading"><strong>组件属性</strong><span>{widget ? '已选择' : ''}</span></div>{widget ? <div className="smx-inspector-body"><Form layout="vertical" size="small" disabled={!canEdit}><Form.Item label="组件名称"><Input aria-label="组件名称" value={widget.title} maxLength={50} onChange={event => updateWidget({ title: event.target.value })} /></Form.Item>{widget.type === 'text' ? <Form.Item label="说明内容"><Input.TextArea aria-label="说明内容" rows={4} maxLength={240} value={widget.text} onChange={event => updateWidget({ text: event.target.value })} /></Form.Item> : widget.type === 'scene' ? <><Form.Item label="当前项目场景"><Select aria-label="绑定三维场景" value={widget.sceneId || undefined} placeholder="选择场景" options={scenes.map(item => ({ value: item.id, label: `${item.name} · rev.${item.revision}` }))} onChange={value => updateWidget({ sceneId: value, sceneRevision: undefined })} notFoundContent="当前项目没有场景" /></Form.Item><p className="smx-inspector-help">发布时固定场景编号和修订；历史快照未接入时不会用当前场景冒充。</p></> : <><div className="smx-binding-title">数据绑定 <StatusBadge tone={bindingProblem(widget, datasets, scenes) ? 'warning' : 'success'} label={bindingProblem(widget, datasets, scenes) ? '待配置' : '已配置'} /></div><Form.Item label="当前项目数据集"><Select aria-label="绑定数据集" value={widget.datasetId || undefined} placeholder="选择数据集" options={datasets.map(item => ({ value: item.id, label: item.name }))} onChange={value => updateWidget({ datasetId: value, field: '' })} notFoundContent="当前项目没有数据集" /></Form.Item><Form.Item label="字段"><Select aria-label="绑定字段" value={widget.field || undefined} placeholder="选择字段" disabled={!canEdit || !widget.datasetId} options={(datasets.find(item => item.id === widget.datasetId)?.columns || []).map(field => ({ value: field, label: field }))} onChange={value => updateWidget({ field: value })} notFoundContent="该数据集没有字段" /></Form.Item><p className="smx-inspector-help">{bindingProblem(widget, datasets, scenes) || '已记录数据集和字段。样例值随当前数据集变化，不属于版本快照。'}</p></>}
          <div className="smx-order-controls"><Button icon={<ArrowUpOutlined />} disabled={!canEdit || screen.widgets[0]?.id === widget.id} onClick={() => moveWidget(-1)}>上移</Button><Button icon={<ArrowDownOutlined />} disabled={!canEdit || screen.widgets.at(-1)?.id === widget.id} onClick={() => moveWidget(1)}>下移</Button></div><Popconfirm title="移除这个组件？" description="仅移除草稿中的组件，已保存的演示版本不变。" disabled={!canEdit} okText="移除" cancelText="取消" onConfirm={() => { if (!canEdit) return; updateScreen(current => ({ ...current, widgets: current.widgets.filter(item => item.id !== widget.id) })); setSelectedWidgetId(null); }}><Button danger block disabled={!canEdit} icon={<DeleteOutlined />}>移除组件</Button></Popconfirm></Form></div> : <div className="smx-inspector-empty"><AppstoreOutlined /><strong>选择一个画布组件</strong><p>在这里配置名称、数据绑定与排列顺序。</p></div>}</aside>
      </div>
    </> : <Panel className="smx-main-panel" title={<span>当前项目 <span className="smx-project-name">{project?.name}</span></span>} extra={<span className="smx-list-count">{projectScreens.length} 个大屏</span>}><div className="smx-list-intro"><div><strong>项目大屏</strong><p>草稿和演示发布配置相互独立，修改草稿不会改变已保存的版本。</p></div><span>当前角色：{state.role === 'viewer' ? '观察员' : state.role === 'admin' ? '管理员' : '编辑者'}</span></div>{projectScreens.length ? <div className="smx-screen-list">{projectScreens.map(item => { const latest = item.versions[0]; return <article className="smx-screen-row" key={item.id}><div className="smx-screen-thumbnail" aria-hidden="true"><div className="smx-thumb-title" /><div className="smx-thumb-row"><i /><i /><i /></div><div className="smx-thumb-wide" /></div><div className="smx-screen-info"><div className="smx-screen-name"><strong>{item.name || '未命名大屏'}</strong><StatusBadge tone={latest ? 'success' : 'neutral'} label={latest ? '有演示发布版' : '仅草稿'} /></div><p>{item.description || '暂无大屏说明'}</p><div className="smx-screen-meta"><span>草稿 rev.{item.revision}</span><span>{item.widgets.length} 个组件</span><span>{latest ? `演示发布 v${latest.version}` : '未保存演示版本'}</span><span>更新于 {formatTime(item.updatedAt, true)}</span></div></div><div className="smx-row-actions"><Button size="small" onClick={() => { setSelectedScreenId(item.id); setSelectedWidgetId(item.widgets[0]?.id || null); }}>{canEdit ? '编辑' : '查看配置'}</Button><Button size="small" icon={<EyeOutlined />} onClick={() => setPreview({ screenId: item.id })}>预览</Button><Button size="small" icon={<HistoryOutlined />} disabled={!latest} onClick={() => setHistoryId(item.id)}>演示版本</Button></div></article>; })}</div> : <EmptyState title="当前项目还没有大屏" description={canEdit ? '新建大屏后，从组件库开始设计页面。' : '当前项目暂无可查看的大屏。'} action={canEdit ? <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>新建大屏</Button> : undefined} />}</Panel>}

    <Modal title="新建大屏（演示）" open={createOpen && canEdit} onCancel={() => { setCreateOpen(false); setNewName(''); setNewDescription(''); }} onOk={createScreen} okText="创建草稿" cancelText="取消" destroyOnHidden><Form layout="vertical"><Form.Item label="大屏名称" required><Input aria-label="新建大屏名称" autoFocus maxLength={60} value={newName} onChange={event => setNewName(event.target.value)} placeholder="例如：生产运行总览" /></Form.Item><Form.Item label="说明"><Input.TextArea aria-label="大屏说明" rows={3} maxLength={200} value={newDescription} onChange={event => setNewDescription(event.target.value)} placeholder="简要说明这个大屏的用途" /></Form.Item><DemoHint>只在当前页面创建演示草稿，取消不会产生大屏。</DemoHint></Form></Modal>
    <Modal title="保存演示发布配置" open={publishOpen && Boolean(screen) && canEdit} onCancel={() => setPublishOpen(false)} onOk={publishSnapshot} okText="保存演示版本" cancelText="取消" okButtonProps={{ disabled: publishProblems.length > 0 }} destroyOnHidden>{screen ? <div className="smx-publish-content"><p>将 <strong>{screen.name || '未命名大屏'}</strong> 的草稿 rev.{screen.revision} 保存为演示版本 v{Math.max(0, ...screen.versions.map(item => item.version)) + 1}。</p><DemoHint>版本只固定组件、文字和数据绑定配置，不固定数据集的样例值；不会产生真实发布或访问地址。</DemoHint>{publishProblems.length ? <div className="smx-problems"><strong>请先完善草稿</strong><ul>{publishProblems.map((problem, index) => <li key={`${problem}-${index}`}>{problem}</li>)}</ul></div> : <div className="smx-publish-ready"><StatusBadge tone="success" label="配置可以保存为演示版本" /> <span>{screen.widgets.length} 个组件</span></div>}</div> : null}</Modal>
    <Drawer title="演示发布版本" open={Boolean(historyScreen)} size={480} onClose={() => setHistoryId(null)}>{historyScreen ? <div className="smx-version-list"><DemoHint>这里保存的是大屏配置快照，不代表真实发布；预览中的数据集样例取自当前状态。</DemoHint>{historyScreen.versions.length ? historyScreen.versions.map(version => <div className="smx-version-row" key={version.version}><div><strong>演示版本 v{version.version}</strong><p>{version.name} / 草稿 rev.{version.revision}</p><span>{formatTime(version.at, true)} · {version.widgets.length} 个组件</span></div><Button size="small" onClick={() => { setHistoryId(null); setPreview({ screenId: historyScreen.id, version: version.version }); }}>查看配置</Button></div>) : <EmptyState title="尚无演示版本" description="在编辑器中保存演示发布配置后，会出现在这里。" />}</div> : null}</Drawer>
    <Modal title={previewVersion ? `演示发布配置 v${previewVersion.version}` : '大屏草稿预览'} open={previewExists} onCancel={() => setPreview(null)} footer={<Button onClick={() => setPreview(null)}>关闭预览</Button>} width={1000} destroyOnHidden>{previewScreen ? <div className="smx-preview-modal"><DemoHint>{previewVersion ? '当前展示固定的发布配置；数据集样例可能变化，趋势为静态示例，未连接真实数据。' : '当前展示草稿配置；数据集样例和趋势均为演示，不代表真实运行。'}</DemoHint><ScreenPreview name={previewVersion?.name ?? previewScreen.name} widgets={previewVersion?.widgets ?? previewScreen.widgets} datasets={datasets} /></div> : null}</Modal>
  </div>;
}
