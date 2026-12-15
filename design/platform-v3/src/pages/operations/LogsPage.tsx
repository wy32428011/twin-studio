import { useMemo, useState } from 'react';
import type { Key } from 'react';
import { Button, Collapse, Input, Select, Table, Tabs } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { DemoHint, EmptyState, PageHeader, Panel, StatusBadge } from '../../components/ui';
import { formatTime, usePrototype } from '../../state';
import type { AuditEvent, PrototypeState, RunLog } from '../../types';
import './operations.css';

interface ScopedAudit { event: AuditEvent; scope: string }

function scopeAudit(state: PrototypeState): ScopedAudit[] {
  const targets = new Map<string, Set<string>>();
  function add(value: string, projectId: string) {
    const key = value.trim().toLowerCase();
    if (!key) return;
    const projects = targets.get(key) || new Set<string>();
    projects.add(projectId);
    targets.set(key, projects);
  }
  for (const project of state.projects) [project.id, project.name, project.code].forEach(value => add(value, project.id));
  for (const collection of [state.devices, state.sources, state.flows, state.datasets, state.scenes, state.publications]) {
    for (const item of collection) { add(item.id, item.projectId); add(item.name, item.projectId); }
  }
  return state.audit.map(event => {
    const marker = event.target.match(/^\[project:([^\]]+)\]/);
    if (marker) return { event, scope: marker[1] };
    if (event.target.startsWith('[platform]')) return { event, scope: 'platform' };
    // 旧记录没有项目字段；只接受唯一目标的精确匹配，不用模糊名称猜测归属。
    const target = event.target.trim().toLowerCase();
    const matches = targets.get(target) || targets.get(target.replace(/\s+v\d+$/, ''));
    return { event, scope: matches?.size === 1 ? [...matches][0] : 'unattributed' };
  });
}

function RunTrace({ log }: { log: RunLog }) {
  return <div className="ops-run-trace">
    <div className="ops-trace-summary">
      <dl><div><dt>流程入口</dt><dd>{log.inputCount} 条</dd></div><div><dt>流程出口</dt><dd>{log.outputCount} 条</dd></div><div><dt>记录耗时</dt><dd>{log.durationMs} ms</dd></div><div><dt>执行来源</dt><dd>UI 演示</dd></div></dl>
      <div className="ops-run-message"><StatusBadge status={log.status} label={log.status === 'failed' ? '演示失败' : '演示完成'} /><span>{log.message}</span></div>
    </div>
    <div className="ops-trace-heading"><strong>已记录节点轨迹</strong><span className="muted">展开节点查看输入、输出记录范围与错误摘要</span></div>
    {log.steps.length ? <Collapse size="small" className="ops-trace-collapse" items={log.steps.map((step, index) => ({
      key: `${step.nodeId}-${index}`,
      label: <div className="ops-node-trace-label"><span className="ops-node-index">{index + 1}</span><strong>{step.name}</strong><StatusBadge status={step.status} /><span className="muted">{step.rows} 条 · {step.durationMs} ms</span></div>,
      children: <div>
        <div className="ops-trace-io">
          <section><h4>输入</h4><p className="muted">未记录逐节点输入载荷；只能查看流程入口总量，不能推断分支输入。</p><pre className="ui-code">{JSON.stringify({ capture: 'not-recorded', flowInputCount: log.inputCount }, null, 2)}</pre></section>
          <section><h4>输出记录</h4><p className="muted">仅保存节点行数与执行状态，不包含原始数据内容。</p><pre className="ui-code">{JSON.stringify({ nodeId: step.nodeId, status: step.status, recordedRows: step.rows, durationMs: step.durationMs }, null, 2)}</pre></section>
        </div>
        <div className="ops-step-error"><strong>{step.status === 'failed' ? '关联流程错误（演示）' : '错误记录'}</strong><p>{step.status === 'failed' ? log.message : '此节点未记录错误。'}</p>{step.status === 'failed' ? <span className="muted">冻结日志仅提供流程级错误摘要；没有节点堆栈或服务端追踪信息。</span> : null}</div>
      </div>,
    }))} /> : <p className="ops-note">此条运行记录没有节点轨迹，不能从当前流程配置反推当时的执行过程。</p>}
    <p className="ops-note">这些记录不含逐节点输入输出快照或历史流程版本。种子耗时和错误为演示数据；浏览器内新增运行也不代表后端吞吐或真实任务调度。</p>
  </div>;
}

export function LogsPage() {
  const { state, focus } = usePrototype();
  return <LogsWorkspace key={`${state.selectedProjectId}:${focus.flowId || ''}:${focus.alertId || ''}`} />;
}

function LogsWorkspace() {
  const { state, focus, navigate } = usePrototype();
  const projectId = state.selectedProjectId;
  const project = state.projects.find(item => item.id === projectId);
  const flows = state.flows.filter(item => item.projectId === projectId);
  const logs = useMemo(() => state.logs.filter(item => item.projectId === projectId).sort((a, b) => Date.parse(b.time) - Date.parse(a.time)), [state.logs, projectId]);
  const [tab, setTab] = useState(focus.alertId ? 'audit' : 'runs');
  const [query, setQuery] = useState('');
  const [flowId, setFlowId] = useState(flows.some(item => item.id === focus.flowId) ? focus.flowId! : 'all');
  const [status, setStatus] = useState('all');
  const [expanded, setExpanded] = useState<Key[]>([]);
  const [auditQuery, setAuditQuery] = useState(focus.alertId || '');
  const [auditScope, setAuditScope] = useState('project');
  const audit = useMemo(() => scopeAudit(state), [state]);
  const keyword = query.trim().toLowerCase();
  const filteredLogs = logs.filter(item => (flowId === 'all' || item.flowId === flowId) && (status === 'all' || item.status === status) && (!keyword || `${item.id} ${item.flowName} ${item.message}`.toLowerCase().includes(keyword)));
  const scopedAudit = audit.filter(item => item.scope === (auditScope === 'project' ? projectId : 'platform')).map(item => item.event);
  const filteredAudit = scopedAudit.filter(item => `${item.actor} ${item.action} ${item.target} ${item.id}`.toLowerCase().includes(auditQuery.trim().toLowerCase()));
  const unassignedCount = audit.filter(item => item.scope === 'unattributed').length;
  const flowOptions = [...new Map([...flows.map(item => [item.id, item.name] as const), ...logs.map(item => [item.flowId, item.flowName] as const)]).entries()].map(([value, label]) => ({ value, label }));

  return <div className="ui-page ops-page">
    <PageHeader title="运行日志与审计" description={`${project?.name || '当前项目'} · 查看演示流程轨迹，追溯本地原型操作。`} actions={<><Button onClick={() => navigate('cleanup')}>日志清理</Button><Button onClick={() => navigate('flows', { projectId, ...(flows.some(item => item.id === flowId) ? { flowId } : {}) })}>打开流程工作区</Button></>} />
    <Tabs activeKey={tab} onChange={setTab} className="ops-page-tabs" items={[
      { key: 'runs', label: '流程运行', children: <div className="ops-tab-content">
        <div className="ui-toolbar ops-filterbar">
          <label className="ops-field ops-field-wide"><span>搜索运行记录</span><Input aria-label="搜索流程运行日志" prefix={<SearchOutlined />} placeholder="流程、运行编号或错误内容" allowClear value={query} onChange={event => setQuery(event.target.value)} /></label>
          <label className="ops-field ops-field-wide"><span>流程</span><Select aria-label="运行日志流程筛选" showSearch optionFilterProp="label" value={flowId} onChange={setFlowId} options={[{ value: 'all', label: '当前项目全部流程' }, ...flowOptions]} /></label>
          <label className="ops-field"><span>运行结果</span><Select aria-label="运行结果筛选" value={status} onChange={setStatus} options={[{ value: 'all', label: '全部结果' }, { value: 'success', label: '演示成功' }, { value: 'failed', label: '演示失败' }]} /></label>
          <Button onClick={() => { setQuery(''); setFlowId('all'); setStatus('all'); setExpanded([]); }}>重置筛选</Button>
        </div>
        <Panel title="流程执行记录" extra={<span className="muted">{filteredLogs.length} 条 · 点击展开节点</span>}>
          <Table<RunLog> rowKey="id" size="small" dataSource={filteredLogs} scroll={{ x: 1000 }} pagination={{ pageSize: 8, showSizeChanger: false, hideOnSinglePage: true }} expandable={{ expandedRowKeys: expanded, onExpandedRowsChange: keys => setExpanded([...keys]), expandedRowRender: log => <RunTrace log={log} />, columnTitle: '详情', columnWidth: 48 }} locale={{ emptyText: <EmptyState title={logs.length ? '没有匹配的运行记录' : '当前项目还没有运行记录'} description={logs.length ? '可以清空关键词、流程或状态筛选。' : '进入流程工作区对示例数据执行一次演示运行，即可在这里查看结果。'} action={<Button onClick={() => logs.length ? (setQuery(''), setFlowId('all'), setStatus('all')) : navigate('flows', { projectId })}>{logs.length ? '清空筛选' : '进入流程工作区'}</Button>} /> }} columns={[
            { title: '流程 / 运行编号', key: 'flow', width: 280, render: (_, item) => <div><Button type="link" size="small" className="ops-table-title" disabled={!flows.some(flow => flow.id === item.flowId)} onClick={() => navigate('flows', { projectId, flowId: item.flowId })}>{item.flowName}</Button><div className="ops-table-secondary">{item.id}</div></div> },
            { title: '运行结果', dataIndex: 'status', width: 120, render: value => <StatusBadge status={value} label={value === 'failed' ? '演示失败' : '演示成功'} /> },
            { title: '输入 / 输出', key: 'counts', width: 120, render: (_, item) => `${item.inputCount} / ${item.outputCount} 条` },
            { title: '耗时（演示）', dataIndex: 'durationMs', width: 120, render: (value: number) => `${value} ms` },
            { title: '发生时间', dataIndex: 'time', width: 160, render: (value: string) => formatTime(value, true) },
            { title: '操作', key: 'action', width: 100, render: (_, item) => <Button type="link" size="small" aria-expanded={expanded.includes(item.id)} onClick={() => setExpanded(keys => keys.includes(item.id) ? keys.filter(key => key !== item.id) : [...keys, item.id])}>{expanded.includes(item.id) ? '收起轨迹' : '执行轨迹'}</Button> },
          ]} />
        </Panel>
        <DemoHint>失败日志是明确标记的演示异常。此页面没有查询后端日志；记录耗时不能用作百万消息/秒的性能证据。</DemoHint>
      </div> },
      { key: 'audit', label: '操作审计', children: <div className="ops-tab-content">
        <div className="ui-toolbar ops-filterbar">
          <label className="ops-field ops-field-wide"><span>搜索操作</span><Input aria-label="搜索操作审计" placeholder="操作者、操作、目标或编号" prefix={<SearchOutlined />} value={auditQuery} allowClear onChange={event => setAuditQuery(event.target.value)} /></label>
          <label className="ops-field ops-field-wide"><span>审计范围</span><Select aria-label="审计归属范围" value={auditScope} onChange={setAuditScope} options={[{ value: 'project', label: '当前项目 · 可明确归属的操作' }, { value: 'platform', label: '平台级 · 成员与原型参数' }]} /></label>
          <Button onClick={() => { setAuditQuery(''); setAuditScope('project'); }}>重置筛选</Button>
        </div>
        <Panel title={auditScope === 'project' ? '当前项目操作记录' : '平台级操作记录'} extra={<span className="muted">{filteredAudit.length} 条</span>}>
          <div className="ops-audit-boundary">{auditScope === 'project' ? '仅显示目标可明确归属到当前项目的事件，不混入其他项目操作。' : '成员与原型参数属于平台级数据；本视图不表示它们是当前项目的授权记录。'}{unassignedCount ? ` 另有 ${unassignedCount} 条无明确归属的旧记录未混入此视图。` : ''}</div>
          <Table<AuditEvent> rowKey="id" size="small" dataSource={filteredAudit} scroll={{ x: 850 }} pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }} expandable={{ columnTitle: '详情', columnWidth: 48, expandedRowRender: item => <div className="ops-audit-detail"><dl className="ops-definition-list"><div><dt>事件编号</dt><dd>{item.id}</dd></div><div><dt>操作来源</dt><dd>本地原型 mutate 记录</dd></div><div><dt>完整目标</dt><dd className="ops-wrap-value">{item.target || '未记录目标'}</dd></div></dl><p className="ops-note">这是浏览器内的交互留痕，不提供服务端身份认证、防篡改或合规审计保证。</p></div> }} locale={{ emptyText: <EmptyState title="没有符合条件的审计记录" description="执行告警处理、成员修改或保存原型参数后，会自动写入相应范围的操作记录。" action={<Button onClick={() => { setAuditQuery(''); setAuditScope('project'); }}>清空筛选</Button>} /> }} columns={[
            { title: '时间', dataIndex: 'time', width: 165, render: (value: string) => formatTime(value, true) },
            { title: '操作者', dataIndex: 'actor', width: 130 },
            { title: '操作', dataIndex: 'action', width: 210 },
            { title: '目标', dataIndex: 'target', render: (value: string) => <span className="ops-wrap-value">{value.replace(/^\[(?:project:[^\]]+|platform)\]\s*/, '') || '未记录目标'}</span> },
          ]} />
        </Panel>
        <DemoHint>冻结审计契约没有 projectId，旧事件仅按唯一目标关联。原型最多保留 160 条本地操作记录，不等同于生产审计服务。</DemoHint>
      </div> },
    ]} />
  </div>;
}
