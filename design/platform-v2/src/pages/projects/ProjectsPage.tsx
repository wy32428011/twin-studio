import { useState } from 'react';
import { Button, Drawer, Form, Input, Modal, Popconfirm, Select, Space, Tag } from 'antd';
import { ArrowRightOutlined, BuildOutlined, CloudOutlined, EditOutlined, ExportOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { usePrototype, formatTime } from '../../state';
import { makeId, nowISO } from '../../seed';
import type { Project } from '../../types';
import { AssetGlyph, DemoHint, EmptyState, PageHeader, Panel, StatusBadge } from '../../components/ui';
import './projects.css';

export function ProjectsPage() {
  const { state, navigate, selectProject, createProject, mutate, notify, readonly } = usePrototype();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Project | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [sceneOpen, setSceneOpen] = useState(false);
  const [form] = Form.useForm();
  const [sceneForm] = Form.useForm();
  const detail = state.projects.find(item => item.id === detailId);
  const visible = state.projects.filter(item => (category === 'all' ? item.status !== 'archived' : category === 'archived' ? item.status === 'archived' : item.category === category && item.status !== 'archived') && `${item.name} ${item.code} ${item.description}`.toLowerCase().includes(query.toLowerCase()));
  function openForm(project: Project | null = null) { setEditing(project); form.resetFields(); form.setFieldsValue(project || { category: 'factory' }); setFormOpen(true); }
  function save(values: { name: string; code: string; description: string; category: Project['category'] }) {
    if (editing) {
      if (state.projects.some(item => item.id !== editing.id && item.code.toLowerCase() === values.code.trim().toLowerCase())) { notify('项目编码已存在。', 'warning'); return; }
      if (!mutate('修改项目', draft => { const target = draft.projects.find(item => item.id === editing.id)!; Object.assign(target, values, { name: values.name.trim(), code: values.code.trim(), updatedAt: nowISO() }); }, values.name)) return;
      notify('项目资料已在原型中更新。');
    } else {
      const id = createProject(values);
      if (!id) return;
      setDetailId(id);
    }
    setFormOpen(false);
  }
  function exportProject(project: Project) {
    const blob = new Blob([JSON.stringify({ format: 'twin-studio/ui-prototype-project', demo: true, project, scenes: state.scenes.filter(scene => scene.projectId === project.id) }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `${project.code}-ui-demo.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <div className="ui-page"><PageHeader title="项目与场景" description="一个项目承载设备、数据流程与多个孪生场景，发布时固定对应版本。" actions={<Button type="primary" icon={<PlusOutlined />} disabled={readonly} onClick={() => openForm()}>新建项目</Button>} />
    <div className="ui-toolbar"><Space wrap><Select aria-label="项目分类" value={category} onChange={setCategory} style={{ width: 150 }} options={[{ value: 'all', label: '全部进行中项目' }, { value: 'factory', label: '工业制造' }, { value: 'water', label: '水务设施' }, { value: 'energy', label: '能源设备' }, { value: 'archived', label: '已归档' }]} /><span className="muted">{visible.length} 个演示项目</span></Space><Input allowClear prefix={<SearchOutlined />} placeholder="搜索项目名称或编码" aria-label="搜索项目" value={query} onChange={event => setQuery(event.target.value)} style={{ width: 260 }} /></div>
    <div className="pj-grid">{visible.map(project => <article className={`pj-card ${state.selectedProjectId === project.id ? 'selected' : ''}`} key={project.id}>
      <button className={`pj-visual ${project.category}`} onClick={() => { selectProject(project.id); setDetailId(project.id); }} aria-label={`查看${project.name}`}><AssetGlyph asset={{ name: project.name, color: project.category === 'water' ? '#6c9caa' : project.category === 'energy' ? '#8d9f78' : '#6b91ad', shape: project.category === 'water' ? 'tank' : 'building' }} size={210} /><span className="pj-visual-caption"><CloudOutlined />平台项目 · 演示</span>{state.selectedProjectId === project.id ? <span className="pj-current">当前工作项目</span> : null}</button>
      <div className="pj-body"><div className="pj-title"><button className="ui-table-link" onClick={() => { selectProject(project.id); setDetailId(project.id); }}>{project.name}</button><StatusBadge status={project.status} /></div><p>{project.description}</p><div className="pj-tags">{project.tags.map(tag => <Tag key={tag} variant="filled">{tag}</Tag>)}</div><div className="pj-counts"><span><b>{state.scenes.filter(scene => scene.projectId === project.id).length}</b> 场景</span><span><b>{state.devices.filter(device => device.projectId === project.id).length}</b> 设备</span><span><b>{state.flows.filter(flow => flow.projectId === project.id).length}</b> 流程</span></div><div className="pj-card-footer"><span>{formatTime(project.updatedAt, true)}</span><Button size="small" onClick={() => { selectProject(project.id); setDetailId(project.id); }}>进入项目<ArrowRightOutlined /></Button></div></div>
    </article>)}</div>
    {!visible.length ? <Panel><EmptyState title="没有匹配的项目" description="调整筛选条件，或创建一个项目开始体验设备到场景的完整流程。" action={<Button type="primary" disabled={readonly} onClick={() => openForm()}>创建项目</Button>} /></Panel> : null}
    <div className="ui-section-gap"><DemoHint>平台模式与现有本地工程并行保留；此原型不读取或修改本地项目文件。</DemoHint></div>
    <Drawer title={detail?.name || '项目详情'} open={Boolean(detail)} size={620} onClose={() => setDetailId(null)} extra={detail ? <Space><Button size="small" icon={<ExportOutlined />} onClick={() => exportProject(detail)}>导出原型 JSON</Button><Button size="small" icon={<EditOutlined />} disabled={readonly} onClick={() => openForm(detail)}>编辑</Button></Space> : null}>{detail ? <div className="ui-stack"><dl className="ui-detail-grid"><dt>项目编码</dt><dd>{detail.code}</dd><dt>负责人</dt><dd>{detail.owner}</dd><dt>项目状态</dt><dd><StatusBadge status={detail.status} /></dd><dt>项目说明</dt><dd>{detail.description}</dd></dl><Panel title="项目场景" extra={<Button size="small" icon={<PlusOutlined />} disabled={readonly || detail.status === 'archived'} onClick={() => { sceneForm.resetFields(); setSceneOpen(true); }}>新增场景</Button>}>{state.scenes.filter(scene => scene.projectId === detail.id).map(scene => <div className="pj-scene-row" key={scene.id}><span className="pj-scene-icon"><BuildOutlined /></span><div><strong>{scene.name}</strong><p>{scene.entities.length} 个对象 / {scene.bindings.length} 条绑定 / rev.{scene.revision}</p></div><Button type="link" onClick={() => { navigate('editor', { sceneId: scene.id }); setDetailId(null); }}>编辑场景</Button></div>)}</Panel><Panel title="下一步业务操作"><Space wrap><Button onClick={() => { navigate('devices', { projectId: detail.id }); setDetailId(null); }}>接入设备</Button><Button onClick={() => { navigate('flows', { projectId: detail.id }); setDetailId(null); }}>配置流程</Button><Button onClick={() => { navigate('publish', { projectId: detail.id }); setDetailId(null); }}>管理发布</Button></Space></Panel><Popconfirm title={detail.status === 'archived' ? '恢复此演示项目？' : '归档此演示项目？'} description="归档保留设备、场景与历史关联，不执行真实数据删除。" okText="确认" cancelText="取消" onConfirm={() => { if (mutate(detail.status === 'archived' ? '恢复项目' : '归档项目', draft => { draft.projects.find(item => item.id === detail.id)!.status = detail.status === 'archived' ? 'draft' : 'archived'; }, detail.name)) notify('项目状态已在原型中更新。'); }}><Button danger={detail.status !== 'archived'} disabled={readonly}>{detail.status === 'archived' ? '恢复项目' : '归档项目'}</Button></Popconfirm></div> : null}</Drawer>
    <Modal title={editing ? '编辑项目' : '创建项目'} open={formOpen} forceRender onCancel={() => setFormOpen(false)} onOk={() => form.submit()} okText={editing ? '保存修改' : '创建项目'} cancelText="取消"><Form form={form} layout="vertical" onFinish={save}><Form.Item name="name" label="项目名称" rules={[{ required: true, whitespace: true, message: '请输入项目名称' }]}><Input maxLength={50} /></Form.Item><Form.Item name="code" label="项目编码" rules={[{ required: true, message: '请输入项目编码' }, { pattern: /^[A-Za-z][A-Za-z0-9_-]{2,31}$/, message: '以字母开头，使用 3–32 位字母、数字、下划线或连字符' }]}><Input /></Form.Item><Form.Item name="category" label="项目类型"><Select options={[{ value: 'factory', label: '工业制造' }, { value: 'water', label: '水务设施' }, { value: 'energy', label: '能源设备' }]} /></Form.Item><Form.Item name="description" label="项目说明"><Input.TextArea rows={3} maxLength={250} /></Form.Item><DemoHint>新建项目会同时创建一个空的主场景，仅保存在原型中。</DemoHint></Form></Modal>
    <Modal title="新增场景" open={sceneOpen} forceRender onCancel={() => setSceneOpen(false)} onOk={() => sceneForm.submit()} okText="创建场景" cancelText="取消"><Form form={sceneForm} layout="vertical" onFinish={({ name }) => { if (!detail) return; const id = makeId('scene'); if (mutate('新增场景', draft => { draft.scenes.push({ id, projectId: detail.id, name: name.trim(), revision: 1, entities: [], bindings: [], updatedAt: nowISO() }); draft.selectedProjectId = detail.id; draft.selectedSceneId = id; }, name)) { setSceneOpen(false); setDetailId(null); navigate('editor', { sceneId: id }); } }}><Form.Item name="name" label="场景名称" rules={[{ required: true, whitespace: true, message: '请输入场景名称' }]}><Input maxLength={50} placeholder="例如：一号生产车间" /></Form.Item></Form></Modal>
  </div>;
}
