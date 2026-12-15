import { useMemo, useState } from 'react';
import { Button, Descriptions, Drawer, Input, Modal, Popconfirm, Select, Steps, Table } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { DemoHint, EmptyState, PageHeader, Panel, StatusBadge } from '../../components/ui';
import { formatTime, usePrototype } from '../../state';
import type { AlertItem } from '../../types';
import './operations.css';

export function AlertsPage() {
  const { state, focus } = usePrototype();
  return <AlertsWorkspace key={`${state.selectedProjectId}:${focus.alertId || ''}`} />;
}

function AlertsWorkspace() {
  const { state, focus, readonly, mutate, navigate, notify } = usePrototype();
  const projectId = state.selectedProjectId;
  const project = state.projects.find(item => item.id === projectId);
  const projectAlerts = useMemo(() => state.alerts.filter(item => item.projectId === projectId).sort((a, b) => Date.parse(b.time) - Date.parse(a.time)), [state.alerts, projectId]);
  const deviceMap = useMemo(() => new Map(state.devices.filter(item => item.projectId === projectId).map(item => [item.id, item])), [state.devices, projectId]);
  const [query, setQuery] = useState('');
  const [severity, setSeverity] = useState('all');
  const [status, setStatus] = useState('all');
  const initialAlert = projectAlerts.find(item => item.id === focus.alertId);
  const [selectedId, setSelectedId] = useState<string | null>(initialAlert?.id || null);
  const selected = projectAlerts.find(item => item.id === selectedId);
  const [owner, setOwner] = useState(initialAlert?.owner || '');
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState('');
  const [resolveOpen, setResolveOpen] = useState(false);
  const [resolution, setResolution] = useState('');
  const [resolutionError, setResolutionError] = useState('');
  const keyword = query.trim().toLowerCase();
  const filtered = projectAlerts.filter(item => (severity === 'all' || item.severity === severity) && (status === 'all' || item.status === status) && (!keyword || `${item.title} ${item.description} ${item.owner || ''} ${deviceMap.get(item.deviceId)?.name || ''} ${item.id}`.toLowerCase().includes(keyword)));
  const owners = [...new Set([...state.members.filter(item => item.status === 'active').map(item => item.name), ...projectAlerts.flatMap(item => item.owner ? [item.owner] : [])])].map(name => ({ value: name, label: name }));
  const selectedDevice = selected ? deviceMap.get(selected.deviceId) : undefined;

  function showDetail(item: AlertItem) {
    setSelectedId(item.id);
    setOwner(item.owner || '');
    setNote('');
    setNoteError('');
    setResolution('');
    setResolutionError('');
    setResolveOpen(false);
  }
  function updateAlert(action: string, update: (item: AlertItem) => void): boolean {
    if (readonly || !selected) { notify('当前角色仅可查看告警。', 'warning'); return false; }
    const id = selected.id;
    return mutate(action, draft => {
      const item = draft.alerts.find(alert => alert.id === id && alert.projectId === projectId);
      if (item) update(item);
    }, `[project:${projectId}] ${selected.title} (${id})`);
  }
  function acknowledge() {
    if (selected?.status !== 'open') return;
    if (updateAlert('确认告警', item => { item.status = 'acknowledged'; item.notes.push(`${formatTime(Date.now(), true)} · 已确认告警，进入处理。`); })) notify('告警已确认，状态已更新为处理中（UI 演示）。');
  }
  function assign() {
    const nextOwner = owner.trim();
    if (!selected || selected.status === 'resolved' || !nextOwner || !owners.some(item => item.value === nextOwner)) { notify('请选择有效的处理人。', 'warning'); return; }
    if (nextOwner === selected.owner) return;
    if (updateAlert('分派告警', item => {
      item.owner = nextOwner;
      if (item.status === 'open') item.status = 'acknowledged';
      item.notes.push(`${formatTime(Date.now(), true)} · 分派给 ${nextOwner}。`);
    })) notify(`已分派给 ${nextOwner}；未发送真实通知。`);
  }
  function addNote() {
    const text = note.trim();
    if (!text) { setNoteError('请填写备注内容。'); return; }
    if (text.length > 600) { setNoteError('备注不能超过 600 字。'); return; }
    if (updateAlert('添加告警备注', item => item.notes.push(`${formatTime(Date.now(), true)} · ${text}`))) {
      setNote('');
      setNoteError('');
      notify('备注已保存到原型告警记录。');
    }
  }
  function resolve() {
    const text = resolution.trim();
    if (!text) { setResolutionError('请填写处理结果，便于后续追溯。'); return; }
    if (text.length > 600) { setResolutionError('处理结果不能超过 600 字。'); return; }
    if (selected?.status !== 'acknowledged') { setResolutionError('请先确认或分派告警，再提交处理结果。'); return; }
    if (updateAlert('解决告警', item => {
      item.status = 'resolved';
      item.notes.push(`${formatTime(Date.now(), true)} · 解决说明：${text}`);
    })) {
      setResolveOpen(false);
      setResolution('');
      setResolutionError('');
      notify('告警已标记为已解决，处理结果已留存（UI 演示）。');
    }
  }

  return <div className="ui-page ops-page">
    <PageHeader title="告警中心" description={`${project?.name || '当前项目'} · 从异常发现、分派处理到解决留痕。`} actions={<Button onClick={() => navigate('history', { projectId })}>查看历史回放</Button>} />
    <div className="ui-toolbar ops-filterbar">
      <label className="ops-field ops-field-wide"><span>搜索告警</span><Input aria-label="搜索告警、设备或处理人" placeholder="告警、设备、处理人或编号" allowClear prefix={<SearchOutlined />} value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label className="ops-field"><span>严重度</span><Select aria-label="告警严重度筛选" value={severity} onChange={setSeverity} options={[{ value: 'all', label: '全部严重度' }, { value: 'critical', label: '严重' }, { value: 'warning', label: '预警' }]} /></label>
      <label className="ops-field"><span>处理状态</span><Select aria-label="告警状态筛选" value={status} onChange={setStatus} options={[{ value: 'all', label: '全部状态' }, { value: 'open', label: '待处理' }, { value: 'acknowledged', label: '处理中' }, { value: 'resolved', label: '已解决' }]} /></label>
      <Button onClick={() => { setQuery(''); setSeverity('all'); setStatus('all'); }}>重置筛选</Button>
    </div>
    <Panel title="项目告警" extra={<span className="muted">筛选后 {filtered.length} / 共 {projectAlerts.length} 条</span>}>
      <div className="ops-list-summary"><span>{filtered.filter(item => item.status === 'open').length} 条待处理</span><span>{filtered.filter(item => item.status === 'acknowledged').length} 条处理中</span><span>{filtered.filter(item => item.status === 'resolved').length} 条已解决</span><span className="muted">当前筛选结果 · 本地原型数据</span></div>
      <Table<AlertItem> size="small" rowKey="id" dataSource={filtered} scroll={{ x: 1000 }} pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }} locale={{ emptyText: <EmptyState title={projectAlerts.length ? '没有匹配的告警' : '当前项目暂无演示告警'} description={projectAlerts.length ? '调整严重度、状态或关键词后重试。' : '可在运行视图查看设备状态；这里不会生成或接收真实告警。'} action={<Button onClick={() => projectAlerts.length ? (setQuery(''), setSeverity('all'), setStatus('all')) : navigate('live', { projectId })}>{projectAlerts.length ? '清空筛选' : '进入运行视图'}</Button>} /> }} columns={[
        { title: '告警 / 设备', key: 'title', width: 320, render: (_, item) => <div><Button type="link" className="ui-table-link ops-table-title" size="small" onClick={() => showDetail(item)}>{item.title}</Button><div className="ops-table-secondary">{deviceMap.get(item.deviceId)?.name || '设备已移除'} · {item.id}</div></div> },
        { title: '严重度', dataIndex: 'severity', width: 100, render: value => <StatusBadge status={value} /> },
        { title: '处理状态', dataIndex: 'status', width: 110, render: value => <StatusBadge status={value} /> },
        { title: '处理人', dataIndex: 'owner', width: 130, render: value => value || '待分派' },
        { title: '发生时间', dataIndex: 'time', width: 160, render: (value: string) => formatTime(value, true) },
        { title: '操作', key: 'actions', width: 90, render: (_, item) => <Button type="link" size="small" onClick={() => showDetail(item)}>查看详情</Button> },
      ]} />
    </Panel>
    <DemoHint>确认、分派、备注和解决会更新当前原型，并自动写入操作审计；不会通知值班人员或控制设备。</DemoHint>
    <Drawer title="告警详情" open={Boolean(selected)} onClose={() => { setSelectedId(null); setResolveOpen(false); }} size={590} destroyOnHidden className="ops-drawer" footer={selected ? <div className="ops-drawer-footer"><Button onClick={() => setSelectedId(null)}>关闭</Button><div className="ops-inline-actions">{selected.status === 'open' ? <Popconfirm title="确认此告警？" description="确认后进入处理中，并写入原型审计。" okText="确认告警" cancelText="取消" onConfirm={acknowledge} disabled={readonly}><Button disabled={readonly}>确认告警</Button></Popconfirm> : null}<Button type="primary" disabled={readonly || selected.status !== 'acknowledged'} onClick={() => { setResolution(''); setResolutionError(''); setResolveOpen(true); }}>{selected.status === 'resolved' ? '已解决' : '解决告警'}</Button></div></div> : null}>
      {selected ? <div className="ops-detail-stack">
        <div className="ops-detail-heading"><div className="ops-inline-actions"><StatusBadge status={selected.severity} /><StatusBadge status={selected.status} /></div><h2>{selected.title}</h2><p>{selected.description}</p></div>
        <Steps size="small" current={selected.status === 'open' ? 0 : selected.status === 'acknowledged' ? 1 : 2} items={[{ title: '发现', description: '待处理' }, { title: '确认 / 分派', description: '处理中' }, { title: '处理完成', description: '已解决' }]} />
        <Descriptions size="small" column={1} items={[
          { key: 'device', label: '关联设备', children: selectedDevice?.name || `设备已移除（${selected.deviceId}）` },
          { key: 'time', label: '发生时间', children: formatTime(selected.time, true) },
          { key: 'id', label: '告警编号', children: selected.id },
          { key: 'origin', label: '事件来源', children: '本地演示数据，不代表真实设备异常' },
        ]} />
        <div className="ops-inline-actions"><Button disabled={!selectedDevice} onClick={() => navigate('devices', { projectId, deviceId: selected.deviceId })}>查看设备</Button><Button onClick={() => navigate('history', { projectId, deviceId: selected.deviceId, alertId: selected.id })}>回看事件历史</Button><Button onClick={() => navigate('logs', { projectId, alertId: selected.id })}>操作审计</Button></div>
        <section className="ops-detail-section"><h3>分派处理</h3><p className="muted">分派待处理告警后，状态同时变为处理中。已解决告警保留原处理人。</p><div className="ops-assignment"><Select aria-label="选择告警处理人" showSearch optionFilterProp="label" placeholder="选择处理人或已有值班组" value={owner || undefined} onChange={setOwner} options={owners} disabled={readonly || selected.status === 'resolved'} /><Popconfirm title="保存分派结果？" description="只更新原型状态，不会发送通知。" okText="分派" cancelText="取消" onConfirm={assign} disabled={readonly || !owner || owner === selected.owner || selected.status === 'resolved'}><Button disabled={readonly || !owner || owner === selected.owner || selected.status === 'resolved'}>保存分派</Button></Popconfirm></div></section>
        <section className="ops-detail-section"><h3>处理记录</h3>{selected.notes.length ? <ol className="ops-note-list">{selected.notes.map((text, index) => <li key={`${selected.id}-${index}`}><span>{text}</span></li>)}</ol> : <p className="ops-note">尚无处理记录。确认、分派或添加备注后将显示在这里。</p>}
          <label className="ops-field"><span>新增备注</span><Input.TextArea aria-label="新增告警备注" placeholder="记录判断依据、处理步骤或交接信息" value={note} onChange={event => { setNote(event.target.value); setNoteError(''); }} maxLength={600} showCount autoSize={{ minRows: 3, maxRows: 6 }} disabled={readonly} /></label>
          {noteError ? <p className="ops-field-error" role="alert">{noteError}</p> : null}<div className="ops-note-actions"><Button disabled={!note || readonly} onClick={() => { setNote(''); setNoteError(''); }}>取消备注</Button><Button disabled={readonly} onClick={addNote}>保存备注</Button></div>
        </section>
        {selected.status === 'open' ? <p className="ops-note">先确认或分派告警，再填写处理结果并解决。</p> : null}
        {readonly ? <p className="ops-note">当前为观察员预览：可以查看和回放，不能更改告警。</p> : null}
      </div> : null}
    </Drawer>
    <Modal title="解决告警" open={resolveOpen && Boolean(selected)} okText="确认解决" cancelText="取消" onCancel={() => setResolveOpen(false)} onOk={resolve} okButtonProps={{ disabled: readonly || selected?.status !== 'acknowledged' }} destroyOnHidden>
      <p>为“{selected?.title}”填写处理结果。此操作仅关闭原型告警，不代表真实故障已恢复。</p>
      <label className="ops-field"><span>处理结果（必填）</span><Input.TextArea aria-label="告警处理结果" value={resolution} onChange={event => { setResolution(event.target.value); setResolutionError(''); }} disabled={readonly} maxLength={600} showCount autoSize={{ minRows: 4, maxRows: 8 }} placeholder="说明采取的操作与确认依据" /></label>
      {resolutionError ? <p className="ops-field-error" role="alert">{resolutionError}</p> : null}
    </Modal>
  </div>;
}
