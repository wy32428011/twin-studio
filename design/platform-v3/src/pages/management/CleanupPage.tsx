import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, Modal, Popconfirm, Progress, Select } from 'antd';
import { CheckCircleOutlined, ClockCircleOutlined, SafetyCertificateOutlined, StopOutlined } from '@ant-design/icons';
import { DemoHint, EmptyState, PageHeader, Panel, StatusBadge } from '../../components/ui';
import { usePrototype } from '../../state';
import './cleanup.css';

type LogType = 'flow' | 'diagnostic';
type TaskStatus = 'running' | 'stopped' | 'completed' | 'ended';

interface DemoLog {
  id: string;
  type: LogType;
  time: number;
  protectedReason?: string;
}

interface CleanupPreview {
  projectId: string;
  projectName: string;
  types: LogType[];
  rangeStart: number;
  rangeEnd: number;
  retentionDays: number;
  cutoff: number;
  inRange: number;
  retained: number;
  previouslyProcessed: number;
  protectedLogs: DemoLog[];
  candidates: DemoLog[];
}

interface CleanupTask {
  id: string;
  snapshot: CleanupPreview;
  status: TaskStatus;
  processed: number;
  createdAt: number;
  updatedAt: number;
  stopReason?: string;
}

const DAY = 24 * 60 * 60 * 1000;
const LOG_TYPES: Array<{ value: LogType; label: string; description: string }> = [
  { value: 'flow', label: '流程运行日志', description: '流程执行结果与诊断摘要' },
  { value: 'diagnostic', label: '接入诊断日志', description: '接入过程的普通诊断信息' },
];
const STATUS: Record<TaskStatus, { label: string; tone: 'info' | 'warning' | 'success' | 'neutral' }> = {
  running: { label: '演示进行中', tone: 'info' },
  stopped: { label: '已停止，可续跑', tone: 'warning' },
  completed: { label: '演示已完成', tone: 'success' },
  ended: { label: '已结束', tone: 'neutral' },
};

function formatDate(value: number): string {
  return new Date(value).toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}

function typeName(type: LogType): string {
  return LOG_TYPES.find(item => item.value === type)?.label || type;
}

function makeDemoLogs(projectId: string, anchor: number): DemoLog[] {
  if (!projectId) return [];
  // 每个项目使用独立、稳定的样例，不读取或更改原型中的真实日志列表。
  return LOG_TYPES.flatMap(({ value }, typeIndex) => Array.from({ length: 18 }, (_, index) => ({
    id: `${projectId}:${value}:${index + 1}`,
    type: value,
    time: anchor - (4 + index * 8 + typeIndex * 2) * DAY,
    protectedReason: index % 5 === 0 ? '演示记录已标记为调查保留' : undefined,
  })));
}

function ScopeDetails({ snapshot }: { snapshot: CleanupPreview }) {
  return <dl className="cleanup-scope-details">
    <div><dt>项目</dt><dd>{snapshot.projectName}</dd></div>
    <div><dt>日志类型</dt><dd>{snapshot.types.map(typeName).join('、')}</dd></div>
    <div><dt>选择的范围</dt><dd>{formatDate(snapshot.rangeStart)} 至 {formatDate(snapshot.rangeEnd)}</dd></div>
    <div><dt>保留期限</dt><dd>{snapshot.retentionDays} 天</dd></div>
    <div><dt>固定截止时间</dt><dd>严格早于 {formatDate(snapshot.cutoff)}</dd></div>
    <div><dt>本次保护</dt><dd>{snapshot.protectedLogs.length} 条受保护记录不处理</dd></div>
  </dl>;
}

export function CleanupPage() {
  const { state, project, readonly } = usePrototype();
  const projectId = project && project.id === state.selectedProjectId ? project.id : '';
  const canExecute = Boolean(projectId && !readonly && state.role === 'admin');
  const [anchor] = useState(() => Math.floor(Date.now() / 1000) * 1000);
  const [types, setTypes] = useState<LogType[]>(['flow', 'diagnostic']);
  const [rangeDays, setRangeDays] = useState(90);
  const [retentionDays, setRetentionDays] = useState(30);
  const [preview, setPreview] = useState<CleanupPreview | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [tasks, setTasks] = useState<CleanupTask[]>([]);
  const sequence = useRef(0);
  const scope = useRef({ projectId, canExecute });
  scope.current = { projectId, canExecute };

  const logs = useMemo(() => makeDemoLogs(projectId, anchor), [projectId, anchor]);
  const projectTasks = tasks.filter(task => task.snapshot.projectId === projectId);
  const unfinished = projectTasks.find(task => task.status === 'running' || task.status === 'stopped');
  const running = tasks.find(task => task.status === 'running');
  const currentTask = unfinished || projectTasks[0];
  const visiblePreview = preview?.projectId === projectId ? preview : null;
  const processedIds = new Set(tasks.flatMap(task => task.snapshot.candidates.slice(0, task.processed).map(log => log.id)));

  useEffect(() => {
    setPreview(null);
    setConfirmOpen(false);
    setConfirmed(false);
  }, [projectId]);

  useEffect(() => {
    if (!canExecute) {
      setConfirmOpen(false);
      setConfirmed(false);
    }
  }, [canExecute]);

  useEffect(() => {
    if (!running) return;
    if (!canExecute || running.snapshot.projectId !== projectId) {
      const reason = running.snapshot.projectId !== projectId ? '已切换或未选择有效项目，原项目的演示已停止。' : '预览角色不再是管理员，演示已停止。';
      setTasks(previous => previous.map<CleanupTask>(task => task.id === running.id && task.status === 'running'
        ? { ...task, status: 'stopped', stopReason: reason, updatedAt: Date.now() } : task));
      return;
    }
    const timer = window.setInterval(() => {
      // 切换项目或角色后，即使定时器尚未清理，也不能继续推进演示。
      if (!scope.current.canExecute || scope.current.projectId !== running.snapshot.projectId) return;
      setTasks(previous => {
        if (!scope.current.canExecute || scope.current.projectId !== running.snapshot.projectId) return previous;
        return previous.map<CleanupTask>(task => {
          if (task.id !== running.id || task.status !== 'running') return task;
          const processed = Math.min(task.processed + 1, task.snapshot.candidates.length);
          return { ...task, processed, status: processed === task.snapshot.candidates.length ? 'completed' : 'running', updatedAt: Date.now() };
        });
      });
    }, 900);
    return () => window.clearInterval(timer);
  }, [running?.id, canExecute, projectId]);

  function invalidatePreview() {
    setPreview(null);
    setConfirmed(false);
    setConfirmOpen(false);
  }

  function createPreview() {
    if (!projectId || !project || !types.length || unfinished || running) return;
    const now = Math.floor(Date.now() / 1000) * 1000;
    const rangeStart = now - rangeDays * DAY;
    const cutoff = now - retentionDays * DAY;
    const inRange = logs.filter(log => types.includes(log.type) && log.time >= rangeStart && log.time <= now);
    const oldEnough = inRange.filter(log => log.time < cutoff);
    const protectedLogs = oldEnough.filter(log => Boolean(log.protectedReason));
    const unprotected = oldEnough.filter(log => !log.protectedReason);
    const candidates = unprotected.filter(log => !processedIds.has(log.id)).sort((a, b) => a.time - b.time);
    setPreview({
      projectId, projectName: project.name, types: [...types], rangeStart, rangeEnd: now, retentionDays, cutoff,
      inRange: inRange.length, retained: inRange.length - oldEnough.length,
      previouslyProcessed: unprotected.length - candidates.length, protectedLogs, candidates,
    });
    setConfirmed(false);
  }

  function startTask() {
    if (!canExecute || !visiblePreview || !confirmed || !visiblePreview.candidates.length || unfinished || running) return;
    if (visiblePreview.candidates.some(log => processedIds.has(log.id))) {
      invalidatePreview();
      return;
    }
    const now = Date.now();
    sequence.current += 1;
    setTasks(previous => [{
      id: `DEMO-${now.toString(36).toUpperCase()}-${sequence.current}`,
      snapshot: visiblePreview, status: 'running', processed: 0, createdAt: now, updatedAt: now,
    }, ...previous]);
    invalidatePreview();
  }

  function stopTask(id: string) {
    if (!canExecute) return;
    setTasks(previous => previous.map<CleanupTask>(task => task.id === id && task.status === 'running' && task.snapshot.projectId === projectId
      ? { ...task, status: 'stopped', stopReason: '由管理员停止演示。', updatedAt: Date.now() } : task));
  }

  function resumeTask(id: string) {
    if (!canExecute || running) return;
    setTasks(previous => previous.map<CleanupTask>(task => task.id === id && task.status === 'stopped' && task.snapshot.projectId === projectId
      ? { ...task, status: 'running', stopReason: undefined, updatedAt: Date.now() } : task));
  }

  function endTask(id: string) {
    if (!canExecute) return;
    setTasks(previous => previous.map<CleanupTask>(task => task.id === id && task.status === 'stopped' && task.snapshot.projectId === projectId
      ? { ...task, status: 'ended', stopReason: '已结束，未处理部分可重新预览。', updatedAt: Date.now() } : task));
  }

  return <div className="ui-page cleanup-page">
    <PageHeader title="日志清理" description="先限定范围并预览影响，再由管理员确认演示；不会清理任何真实数据。" actions={<StatusBadge tone="neutral" label="自动清理关闭" />} />
    <DemoHint>这是独立 UI 原型：记录、数量与任务进度均为演示，不连接后端、不创建定时任务，也不删除真实日志。离开页面后本页演示任务和处理标记会重置。</DemoHint>
    {!projectId ? <div className="cleanup-access-note" role="status">请先在顶部选择有效项目，再预览该项目的演示日志。</div> : null}
    {projectId && !canExecute ? <div className="cleanup-access-note" role="status">当前为{state.role === 'viewer' ? '观察员' : '编辑者'}预览，可查看和预览范围；仅管理员可开始、停止、续跑或结束演示任务。</div> : null}

    <div className="cleanup-workspace">
      <div className="cleanup-primary">
        <Panel title="清理范围" extra={<StatusBadge tone="info" label="仅当前项目" />}>
          <p className="cleanup-intro">只从白名单选择普通演示日志。生成预览时会固定范围和截止时间，之后的任务不会随时间滚动扩大。</p>
          <div className="cleanup-project-line"><span>当前项目</span><strong>{project?.name || '未选择项目'}</strong><span className="muted">项目由顶部项目选择器决定</span></div>
          <fieldset className="cleanup-type-fieldset" disabled={!projectId}>
            <legend>日志类型白名单</legend>
            <Checkbox.Group value={types} onChange={values => { setTypes(values as LogType[]); invalidatePreview(); }}>
              <div className="cleanup-type-list">{LOG_TYPES.map(item => <Checkbox key={item.value} value={item.value}><span className="cleanup-type-copy"><strong>{item.label}</strong><small>{item.description}</small></span></Checkbox>)}</div>
            </Checkbox.Group>
          </fieldset>
          {!types.length ? <p className="cleanup-field-note" role="status">请至少选择一种白名单日志类型。</p> : null}
          <div className="cleanup-fields">
            <label><span>时间范围</span><Select aria-label="演示日志时间范围" disabled={!projectId} value={rangeDays} onChange={value => { setRangeDays(value); invalidatePreview(); }} options={[{ value: 30, label: '最近 30 天' }, { value: 90, label: '最近 90 天' }, { value: 180, label: '最近 180 天' }]} /></label>
            <label><span>至少保留</span><Select aria-label="演示日志保留期限" disabled={!projectId} value={retentionDays} onChange={value => { setRetentionDays(value); invalidatePreview(); }} options={[{ value: 7, label: '7 天' }, { value: 30, label: '30 天' }, { value: 90, label: '90 天' }, { value: 180, label: '180 天' }]} /></label>
          </div>
          <p className="cleanup-field-note">按每 24 小时计算一天，时间显示为浏览器本地时间；只处理选定范围内严格早于保留截止时间的记录。</p>
          <div className="cleanup-form-actions"><Button type="primary" disabled={!projectId || !types.length || Boolean(unfinished) || Boolean(running)} onClick={createPreview}>生成影响预览</Button><span>{unfinished ? '请先续跑或结束当前项目的未完成任务。' : running ? '另一个演示任务正在停止，请稍候。' : '更改范围后需重新生成预览。'}</span></div>
        </Panel>

        <Panel title="影响预览" extra={<StatusBadge tone={visiblePreview ? 'info' : 'neutral'} label={visiblePreview ? '范围已固定' : '等待预览'} />}>
          {visiblePreview ? <div className="cleanup-preview">
            <div className="cleanup-impact"><div><span>预计演示处理</span><strong>{visiblePreview.candidates.length}<small> 条</small></strong></div><div><span>受保护，已排除</span><strong>{visiblePreview.protectedLogs.length}<small> 条</small></strong></div></div>
            <p className="cleanup-breakdown">选定范围内 {visiblePreview.inRange} 条：{visiblePreview.retained} 条未到保留期，{visiblePreview.protectedLogs.length} 条受保护，{visiblePreview.previouslyProcessed} 条已演示处理，{visiblePreview.candidates.length} 条可演示处理。</p>
            <ScopeDetails snapshot={visiblePreview} />
            {visiblePreview.protectedLogs.length ? <details className="cleanup-protected-details"><summary>查看受保护的演示记录（{visiblePreview.protectedLogs.length}）</summary><ul>{visiblePreview.protectedLogs.map(log => <li key={log.id}><span>{typeName(log.type)} · {formatDate(log.time)}</span><strong>{log.protectedReason}</strong></li>)}</ul></details> : <p className="cleanup-field-note">该范围没有符合时间条件的受保护演示记录；保护规则仍然生效。</p>}
            {!visiblePreview.candidates.length ? <div className="cleanup-empty-result" role="status">没有可演示处理的记录。可以调整类型、范围或保留期限后重新预览。</div> : null}
            <div className="cleanup-preview-actions"><Button type="primary" danger disabled={!canExecute || !visiblePreview.candidates.length || Boolean(unfinished) || Boolean(running)} onClick={() => { setConfirmed(false); setConfirmOpen(true); }}>确认并开始演示</Button><span>开始前还需再次核对并确认固定范围。</span></div>
          </div> : <EmptyState title="尚未生成影响预览" description="选择当前项目的日志类型、时间范围和保留期限，然后生成预览；不会访问或删除任何数据。" />}
        </Panel>
      </div>

      <div className="cleanup-aside">
        <Panel title="当前演示任务" extra={currentTask ? <StatusBadge tone={STATUS[currentTask.status].tone} label={STATUS[currentTask.status].label} /> : <StatusBadge tone="neutral" label="暂无任务" />}>
          {currentTask ? <div className="cleanup-task-current" aria-live="polite">
            <div className="cleanup-task-head"><strong>{currentTask.id}</strong><span>创建于 {formatDate(currentTask.createdAt)}</span></div>
            <div className="cleanup-progress-heading"><span>演示进度</span><strong>{currentTask.processed} / {currentTask.snapshot.candidates.length} 条</strong></div>
            <Progress percent={Math.round(currentTask.processed / currentTask.snapshot.candidates.length * 100)} showInfo={false} strokeColor="var(--accent)" aria-label={`演示进度 ${currentTask.processed} / ${currentTask.snapshot.candidates.length} 条`} />
            <p className="cleanup-field-note">范围和截止时间固定；停止不会撤销已演示处理的部分。</p>
            {currentTask.stopReason ? <p className="cleanup-stop-reason">{currentTask.stopReason}</p> : null}
            <div className="cleanup-task-actions">
              {currentTask.status === 'running' ? <Popconfirm title="停止当前演示任务？" description="已演示处理的部分不会撤销，可按原范围续跑。" okText="停止演示" cancelText="继续运行" onConfirm={() => stopTask(currentTask.id)} disabled={!canExecute}><Button icon={<StopOutlined />} disabled={!canExecute}>停止演示</Button></Popconfirm> : null}
              {currentTask.status === 'stopped' ? <><Popconfirm title="按原范围续跑演示？" description="从未处理部分继续，范围和截止时间不变。" okText="续跑演示" cancelText="取消" onConfirm={() => resumeTask(currentTask.id)} disabled={!canExecute || Boolean(running)}><Button type="primary" disabled={!canExecute || Boolean(running)}>续跑演示</Button></Popconfirm><Popconfirm title="结束这条演示任务？" description="已处理标记保留；未处理部分可重新预览，但此任务不能再续跑。" okText="结束任务" cancelText="取消" onConfirm={() => endTask(currentTask.id)} disabled={!canExecute}><Button disabled={!canExecute}>结束任务</Button></Popconfirm></> : null}
            </div>
          </div> : <div className="cleanup-task-empty"><ClockCircleOutlined /><strong>还没有演示任务</strong><p>生成影响预览并经管理员确认后，进度会显示在这里。</p></div>}
        </Panel>

        <Panel title="保护边界" extra={<SafetyCertificateOutlined className="cleanup-shield" />}>
          <div className="cleanup-boundary"><strong><CheckCircleOutlined /> 受保护记录始终排除</strong><p>标记为调查保留的演示记录不会进入待处理范围，即使其时间已超过保留期限。</p></div>
          <div className="cleanup-boundary"><strong><SafetyCertificateOutlined /> 以下内容不属于普通日志清理</strong><ul><li>操作审计记录</li><li>设备历史数据</li><li>Kafka 数据</li><li>对象资源及备份</li></ul></div>
          <div className="cleanup-automatic"><span>自动清理</span><StatusBadge tone="neutral" label="关闭" /><p>此原型仅演示手动任务，不提供自动清理配置或调度。</p></div>
        </Panel>
      </div>
    </div>

    <Panel title="演示任务记录" extra={<span className="muted">当前项目 · {projectTasks.length} 条</span>}>
      {projectTasks.length ? <div className="cleanup-history">{projectTasks.map(task => <article className="cleanup-history-item" key={task.id}>
        <div className="cleanup-history-heading"><div><strong>{task.id}</strong><span>创建于 {formatDate(task.createdAt)} · 最近更新 {formatDate(task.updatedAt)}</span></div><StatusBadge tone={STATUS[task.status].tone} label={STATUS[task.status].label} /></div>
        <div className="cleanup-history-count">已演示处理 {task.processed} / {task.snapshot.candidates.length} 条<span>受保护 {task.snapshot.protectedLogs.length} 条</span></div>
        <details className="cleanup-history-details"><summary>查看固定范围</summary><ScopeDetails snapshot={task.snapshot} />{task.stopReason ? <p>{task.stopReason}</p> : null}</details>
      </article>)}</div> : <EmptyState title="当前项目没有演示任务记录" description="确认开始演示后，可在这里查看固定范围、状态和处理进度。" />}
    </Panel>

    <Modal title="确认开始日志清理演示" open={confirmOpen && Boolean(visiblePreview)} onCancel={() => { setConfirmOpen(false); setConfirmed(false); }} onOk={startTask} okText="开始演示" cancelText="取消" okButtonProps={{ danger: true, disabled: !canExecute || !confirmed || !visiblePreview?.candidates.length || Boolean(unfinished) || Boolean(running) }} width={650} destroyOnHidden>
      {visiblePreview ? <div className="cleanup-confirm"><p>请核对以下固定范围。本操作仅模拟处理 <strong>{visiblePreview.candidates.length} 条</strong>示例记录，不会删除真实数据。</p><ScopeDetails snapshot={visiblePreview} /><div className="cleanup-confirm-warning">停止不会撤销已演示处理的部分。续跑沿用此范围和截止时间，不纳入新记录。</div><Checkbox checked={confirmed} onChange={event => setConfirmed(event.target.checked)}>我已核对项目、类型、时间范围与保留截止时间，了解停止不会撤销已处理部分。</Checkbox></div> : null}
    </Modal>
  </div>;
}
