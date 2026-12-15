import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Segmented, Select, Space, Table } from 'antd';
import { SceneCanvas } from '../twin/SceneCanvas';
import { PauseCircleOutlined, PlayCircleOutlined, StepBackwardOutlined, StepForwardOutlined } from '@ant-design/icons';
import { TrendChart } from '../../components/TrendChart';
import { DemoHint, EmptyState, PageHeader, Panel, StatusBadge } from '../../components/ui';
import { formatTime, usePrototype } from '../../state';
import type { HistoryRecord } from '../../types';
import './operations.css';

type Metric = 'temperature' | 'vibration';
type Range = 'all' | '5m' | '15m' | 'custom';
const metricNames: Record<Metric, string> = { temperature: '温度', vibration: '振动' };
const metricUnits: Record<Metric, string> = { temperature: '°C', vibration: 'mm/s' };
const isGap = (record: HistoryRecord) => record.event === 'gap' || record.quality === 'gap';

function latestRecordBefore(records: HistoryRecord[], time: number, inclusive = true): HistoryRecord | undefined {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index];
    if (inclusive ? record.time <= time : record.time < time) return record;
  }
  return undefined;
}

function localDateTime(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function HistoryPage() {
  const { state, focus } = usePrototype();
  return <HistoryWorkspace key={`${state.selectedProjectId}:${focus.deviceId || ''}:${focus.alertId || ''}`} />;
}

function HistoryWorkspace() {
  const { state, focus, navigate } = usePrototype();
  const projectId = state.selectedProjectId;
  const project = state.projects.find(item => item.id === projectId);
  const devices = useMemo(() => state.devices.filter(item => item.projectId === projectId), [state.devices, projectId]);
  const projectHistory = useMemo(() => state.history.filter(item => item.projectId === projectId).sort((a, b) => a.time - b.time), [state.history, projectId]);
  const deviceOptions = useMemo(() => {
    const options = devices.map(device => ({ value: device.id, label: `${device.name} / ${device.code}` }));
    const known = new Set(devices.map(device => device.id));
    for (const record of projectHistory) {
      if (!known.has(record.deviceId)) {
        options.push({ value: record.deviceId, label: `已移除设备 / ${record.deviceId}` });
        known.add(record.deviceId);
      }
    }
    return options;
  }, [devices, projectHistory]);
  const [deviceId, setDeviceId] = useState(() => deviceOptions.some(item => item.value === focus.deviceId) ? focus.deviceId! : projectHistory[0]?.deviceId || deviceOptions[0]?.value || '');
  const activeDeviceId = deviceOptions.some(item => item.value === deviceId) ? deviceId : deviceOptions[0]?.value || '';
  const device = devices.find(item => item.id === activeDeviceId);
  const allRecords = useMemo(() => projectHistory.filter(item => item.deviceId === activeDeviceId), [projectHistory, activeDeviceId]);
  const [range, setRange] = useState<Range>('all');
  const [metric, setMetric] = useState<Metric>('temperature');
  const [view, setView] = useState<'chart' | 'scene'>('chart');
  const [customStart, setCustomStart] = useState(() => allRecords.length ? localDateTime(allRecords[0].time) : '');
  const [customEnd, setCustomEnd] = useState(() => allRecords.length ? localDateTime(allRecords[allRecords.length - 1].time) : '');
  const [eventsOnly, setEventsOnly] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(16);
  const focusedAlert = state.alerts.find(item => item.id === focus.alertId && item.projectId === projectId && item.deviceId === activeDeviceId);
  const [position, setPosition] = useState<number | null>(() => focusedAlert ? Date.parse(focusedAlert.time) : null);
  const positionRef = useRef(0);
  const [jump, setJump] = useState('');
  const [jumpError, setJumpError] = useState('');
  const [versionId, setVersionId] = useState('');
  const parsedStart = Date.parse(customStart);
  const parsedEnd = Date.parse(customEnd);
  const rangeError = range === 'custom' && (!Number.isFinite(parsedStart) || !Number.isFinite(parsedEnd)) ? '请填写完整的开始与结束时间。' : range === 'custom' && parsedStart > parsedEnd ? '结束时间不能早于开始时间。' : '';
  const records = useMemo(() => {
    if (rangeError) return [];
    if (range === 'custom') return allRecords.filter(item => item.time >= parsedStart && item.time < parsedEnd + 1000);
    if (range === 'all') return allRecords;
    const end = allRecords.at(-1)?.time ?? 0;
    return allRecords.filter(item => item.time >= end - (range === '5m' ? 5 : 15) * 60_000);
  }, [allRecords, range, parsedStart, parsedEnd, rangeError]);
  const start = records[0]?.time ?? 0;
  const end = records.at(-1)?.time ?? start;
  const currentTime = Math.max(start, Math.min(end, position ?? start));
  const current = latestRecordBefore(records, currentTime);
  const segments = useMemo(() => {
    // 冻结图表契约不支持空值断线，因此按有效区间分别展示，绝不跨缺口补线。
    const result: HistoryRecord[][] = [];
    let segment: HistoryRecord[] = [];
    for (const item of records) {
      if (isGap(item)) {
        if (segment.length) result.push(segment);
        segment = [];
      } else segment.push(item);
    }
    if (segment.length) result.push(segment);
    return result;
  }, [records]);
  const segmentIndex = current && !isGap(current) ? segments.findIndex(segment => segment.some(item => item.id === current.id)) : -1;
  const currentSegment = segments[segmentIndex] || [];
  const chartPoints = useMemo(() => currentSegment.map(item => ({ label: formatTime(item.time), primary: item[metric] })), [currentSegment, metric]);
  const gaps = records.filter(isGap);
  const tableRecords = eventsOnly ? records.filter(item => item.event !== 'sample' || isGap(item)) : records;
  const versions = state.publications.filter(item => item.projectId === projectId);
  const selectedVersion = versions.find(item => item.id === versionId) || versions.find(item => item.sceneSnapshot.bindings.some(binding => binding.deviceId === activeDeviceId)) || versions[0];
  const source = state.sources.find(item => item.projectId === projectId && item.id === device?.sourceId);

  useEffect(() => {
    if (!playing || end <= start || rangeError) return;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const next = Math.min(end, positionRef.current + (now - last) * speed);
      last = now;
      positionRef.current = next;
      setPosition(next);
      if (next >= end) setPlaying(false);
    }, 250);
    return () => window.clearInterval(timer);
  }, [playing, speed, start, end, rangeError]);

  function resetPlayback() {
    setPlaying(false);
    setPosition(null);
    setJump('');
    setJumpError('');
  }
  function seek(time: number) {
    setPlaying(false);
    positionRef.current = time;
    setPosition(time);
    setJumpError('');
  }
  function selectDevice(value: string) {
    setDeviceId(value);
    const items = projectHistory.filter(item => item.deviceId === value);
    setCustomStart(items.length ? localDateTime(items[0].time) : '');
    setCustomEnd(items.length ? localDateTime(items[items.length - 1].time) : '');
    setVersionId('');
    resetPlayback();
  }
  function togglePlay() {
    if (playing) { setPlaying(false); return; }
    if (records.length < 2) return;
    positionRef.current = currentTime >= end ? start : currentTime;
    setPosition(positionRef.current);
    setPlaying(true);
  }
  function locateTime() {
    const value = Date.parse(jump);
    if (!Number.isFinite(value)) { setJumpError('请选择要定位的时间。'); return; }
    if (!records.length || value < Math.floor(start / 1000) * 1000 || value > Math.floor(end / 1000) * 1000) { setJumpError('定位时间必须在当前有记录的时间范围内。'); return; }
    seek(Math.max(start, Math.min(end, value)));
  }

  return <div className="ui-page ops-page">
    <PageHeader title="历史回放" description={`${project?.name || '当前项目'} · 查看演示采样、事件和数据缺口，不重建未采集的数据。`} actions={<Button onClick={() => navigate('live', { projectId })}>返回运行视图</Button>} />
    <div className="ui-toolbar ops-filterbar" aria-label="历史查询条件">
      <label className="ops-field"><span>时间范围</span><Select aria-label="历史时间范围" value={range} onChange={value => { setRange(value); resetPlayback(); }} options={[{ value: 'all', label: '全部已有记录' }, { value: '5m', label: '末条记录前 5 分钟' }, { value: '15m', label: '末条记录前 15 分钟' }, { value: 'custom', label: '自定义范围' }]} /></label>
      <label className="ops-field ops-field-wide"><span>设备</span><Select aria-label="历史设备" showSearch optionFilterProp="label" value={activeDeviceId || undefined} placeholder="选择设备" options={deviceOptions} onChange={selectDevice} notFoundContent="当前项目暂无设备" /></label>
      <label className="ops-field ops-field-small"><span>指标</span><Select aria-label="回放指标" value={metric} onChange={setMetric} options={[{ value: 'temperature', label: '温度 / °C' }, { value: 'vibration', label: '振动 / mm/s' }]} /></label>
      <Button onClick={() => { setRange('all'); setEventsOnly(false); resetPlayback(); }}>重置范围</Button>
    </div>
    {range === 'custom' ? <div className="ops-custom-range">
      <label className="ops-field"><span>开始时间</span><Input aria-label="历史开始时间" type="datetime-local" step={1} value={customStart} onChange={event => { setCustomStart(event.target.value); resetPlayback(); }} /></label>
      <label className="ops-field"><span>结束时间</span><Input aria-label="历史结束时间" type="datetime-local" step={1} value={customEnd} onChange={event => { setCustomEnd(event.target.value); resetPlayback(); }} /></label>
      {rangeError ? <p className="ops-field-error" role="alert">{rangeError}</p> : null}
    </div> : null}
    <div className="ops-history-workspace">
      <Panel title="采样与时间轴" extra={<Space size="small" wrap><Segmented size="small" aria-label="历史回放视图" value={view} onChange={value => setView(value as 'chart' | 'scene')} disabled={!records.length} options={[{ value: 'chart', label: '指标曲线' }, { value: 'scene', label: '场景参照' }]} /><StatusBadge status="simulated" /></Space>} className="ops-history-main">
        {records.length ? <>
          <div className="ops-history-readout">
            <div><span className="muted">回放位置</span><strong>{formatTime(currentTime, true)}</strong></div>
            <div><span className="muted">最近记录 · {metricNames[metric]}</span><strong>{current && !isGap(current) ? `${current[metric]} ${metricUnits[metric]}` : '— · 采集缺口'}</strong></div>
            <div><span className="muted">记录时间</span><strong>{current ? formatTime(current.time) : '—'}</strong></div>
          </div>
          <div className="ops-segment-heading">
            <span className="muted">连续片段独立绘制，不插值、不跨缺口连接</span>
            <Select aria-label="选择连续历史片段" className="ops-segment-select" value={segmentIndex >= 0 ? segmentIndex : undefined} placeholder="当前位于采集缺口" options={segments.map((items, index) => ({ value: index, label: `片段 ${index + 1} · ${formatTime(items[0].time)} — ${formatTime(items[items.length - 1].time)}` }))} onChange={index => seek(segments[index][0].time)} />
          </div>
          {view === 'scene' ? selectedVersion && !(selectedVersion.access === 'private' && state.role === 'viewer') ? <><div aria-label="历史场景参考视图" style={{ height: 210, overflow: 'hidden', borderRadius: 5, border: '1px solid var(--border)' }}><SceneCanvas scene={selectedVersion.sceneSnapshot} assets={state.assets} mode="history" playing={false} selectedEntityId={current && !isGap(current) ? selectedVersion.sceneSnapshot.bindings.find(binding => binding.deviceId === activeDeviceId)?.entityId : null} /></div><p className="ops-note" style={{ margin: '7px 0 12px' }}>{current && isGap(current) ? '采集缺口：不还原设备状态；几何仅为所选发布快照参照。' : `参考发布 v${selectedVersion.version} / rev.${selectedVersion.revision}；未验证与回放时点的版本对应关系，不模拟未记录的运动。`}</p></> : <EmptyState title={selectedVersion ? '当前角色不能查看私人快照' : '没有可用的参考场景'} description="仍可切换到指标曲线查看已有演示记录。" /> : currentSegment.length ? <TrendChart points={chartPoints} primaryLabel={metricNames[metric]} unit={metricUnits[metric]} title={`${metricNames[metric]} · 连续片段 ${segmentIndex + 1}/${segments.length}`} height={230} /> : <div className="ops-gap-placeholder"><EmptyState title="当前位置没有有效采样" description="这里是明确标记的采集缺口，不显示沿用值或推测曲线。可继续播放，或选择一个有效片段。" /></div>}
          <div className="ops-timeline">
            <div className="ops-timeline-caption"><strong>记录时间轴</strong><span className="muted">{records.length} 条记录 · {gaps.length} 条缺口标记</span></div>
            <div className="ops-timeline-gaps" aria-label="数据缺口位置">
              {gaps.map(item => <button type="button" key={item.id} className="ops-gap-mark" style={{ left: `${(item.time - start) / Math.max(1, end - start) * 100}%` }} title={`${formatTime(item.time)} 采集缺口，点击定位`} aria-label={`${formatTime(item.time)} 采集缺口，点击定位`} onClick={() => seek(item.time)}>缺</button>)}
            </div>
            <input className="ops-range-input" type="range" aria-label="历史时间轴位置" aria-valuetext={formatTime(currentTime, true)} min={start} max={end || 1} step={1} value={currentTime} disabled={start === end} onChange={event => seek(Number(event.target.value))} />
            <div className="ops-timeline-labels"><span>{formatTime(start)}</span><span>缺口用“缺”标记；时间轴不补值</span><span>{formatTime(end)}</span></div>
          </div>
          <div className="ops-playback-controls">
            <Button icon={<StepBackwardOutlined />} aria-label="上一条记录" disabled={!records.some(item => item.time < currentTime)} onClick={() => seek(latestRecordBefore(records, currentTime, false)?.time ?? start)} />
            <Button type="primary" icon={playing ? <PauseCircleOutlined /> : <PlayCircleOutlined />} disabled={start === end} onClick={togglePlay}>{playing ? '暂停' : currentTime >= end ? '重新播放' : '播放'}</Button>
            <Button icon={<StepForwardOutlined />} aria-label="下一条记录" disabled={currentTime >= end} onClick={() => seek(records.find(item => item.time > currentTime)?.time ?? end)} />
            <Select aria-label="回放倍速" className="ops-speed-select" value={speed} onChange={setSpeed} options={[1, 4, 16, 60].map(value => ({ value, label: `${value}× 倍速` }))} />
            <Input aria-label="定位历史时间" type="datetime-local" step={1} value={jump} onChange={event => { setJump(event.target.value); setJumpError(''); }} className="ops-jump-input" />
            <Button onClick={locateTime}>定位时间</Button>
          </div>
          {jumpError ? <p role="alert" className="ops-field-error">{jumpError}</p> : null}
          <div className="ops-current-event" role="status"><StatusBadge status={current && isGap(current) ? 'gap' : current?.event === 'warning' ? 'warning' : 'simulated'} /><span>{current?.message || '请选择记录'}</span></div>
        </> : <EmptyState title={rangeError ? '请修正查询时间' : '当前条件下没有历史记录'} description={rangeError || '历史记录不会从设备最新值反向生成。可以调整设备或时间范围，或前往运行视图体验演示数据。'} action={<div className="ops-inline-actions">{projectHistory.length && !allRecords.length ? <Button onClick={() => { selectDevice(projectHistory[0].deviceId); setRange('all'); }}>选择有记录的设备</Button> : <Button onClick={() => { setRange('all'); resetPlayback(); }}>查看全部时间</Button>}<Button type="primary" onClick={() => navigate(devices.length ? 'live' : 'devices', { projectId })}>{devices.length ? '进入运行视图' : '管理设备'}</Button></div>} />}
      </Panel>
      <Panel title="来源与场景版本" className="ops-history-context">
        <dl className="ops-definition-list">
          <div><dt>设备</dt><dd>{device?.name || (activeDeviceId ? '已移除设备' : '未选择')}</dd></div>
          <div><dt>记录来源</dt><dd><StatusBadge status="simulated" label="本地 UI 演示" /></dd></div>
          <div><dt>接入配置</dt><dd>{source?.name || '未关联数据源'}{source ? <span className="muted"> · {source.protocol}</span> : null}</dd></div>
          <div><dt>Topic</dt><dd className="ops-wrap-value">{device?.topic || '—'}</dd></div>
          <div><dt>采集语义</dt><dd>只显示已存示例记录，不代表真实 MQTT 采集。</dd></div>
        </dl>
        <div className="ops-context-divider" />
        <label className="ops-field"><span>参考发布版本</span><Select aria-label="历史参考场景版本" value={selectedVersion?.id} placeholder="当前项目暂无发布版本" options={versions.map(item => ({ value: item.id, label: `${item.name} / v${item.version}` }))} onChange={setVersionId} /></label>
        {selectedVersion ? <dl className="ops-definition-list ops-version-details"><div><dt>场景修订</dt><dd>r{selectedVersion.revision}</dd></div><div><dt>发布时间</dt><dd>{formatTime(selectedVersion.createdAt, true)}</dd></div><div><dt>发布状态</dt><dd><StatusBadge status={selectedVersion.status} /></dd></div><div><dt>模型 / 绑定</dt><dd>{selectedVersion.sceneSnapshot.entities.length} / {selectedVersion.sceneSnapshot.bindings.length}</dd></div></dl> : <p className="muted">尚无场景发布快照；历史查询仍可独立使用。</p>}
        <p className="ops-note">历史契约未记录对应场景版本。此处只供参考，不声称已还原当时的三维状态。</p>
        <div className="ops-inline-actions"><Button disabled={!device} onClick={() => navigate('devices', { projectId, deviceId: activeDeviceId })}>设备详情</Button><Button disabled={!selectedVersion} onClick={() => selectedVersion && navigate('publish', { projectId, publicationId: selectedVersion.id, sceneId: selectedVersion.sceneId })}>查看发布快照</Button></div>
      </Panel>
    </div>
    <Panel title="采样与事件记录" extra={<div className="ops-inline-actions"><span className="muted">{tableRecords.length} 条</span><Button type="text" size="small" aria-pressed={eventsOnly} onClick={() => setEventsOnly(value => !value)}>{eventsOnly ? '显示全部采样' : '只看事件与缺口'}</Button></div>}>
      <Table<HistoryRecord> size="small" rowKey="id" dataSource={tableRecords} scroll={{ x: 760 }} pagination={{ pageSize: 8, showSizeChanger: false, hideOnSinglePage: true }} locale={{ emptyText: '当前筛选条件下没有记录' }} rowClassName={item => item.id === current?.id ? 'ops-row-selected' : ''} columns={[
        { title: '记录时间', dataIndex: 'time', width: 160, render: (value: number) => formatTime(value, true) },
        { title: '事件', key: 'event', width: 120, render: (_, item) => <StatusBadge status={isGap(item) ? 'gap' : item.event === 'warning' ? 'warning' : 'simulated'} label={isGap(item) ? '采集缺口' : item.event === 'warning' ? '阈值事件' : '演示采样'} /> },
        { title: `${metricNames[metric]}（${metricUnits[metric]}）`, key: 'value', width: 140, render: (_, item) => isGap(item) ? '— 未采集' : item[metric] },
        { title: '记录说明', dataIndex: 'message' },
        { title: '操作', key: 'action', width: 90, render: (_, item) => <Button type="link" size="small" onClick={() => seek(item.time)}>定位</Button> },
      ]} />
    </Panel>
    <DemoHint>全部历史与事件为 UI 演示。回放只推进已有记录时间，不请求设备、不生成真实历史，不填补采集缺口。</DemoHint>
  </div>;
}
