import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Alert, Button, Empty, Tag } from 'antd';
import type { ReplayDataset, ReplayDevice, ReplayField, ReplayFrame } from '@shared/replay';
import type { HistoryEvent, JsonValue } from '@shared/types';
import { isRingBufferDataset } from '../runtime/SimulationRingBuffer';
import { EVENT_LABELS } from './HistoryTimeline';
import { formatTimeWithZone, timeZoneName } from './historyUtils';
import type { HistoryTimeZone } from './historyUtils';

interface HistoryInfoProps {
  sceneName: string;
  exitLabel: string;
  timeZone: HistoryTimeZone;
  dataset: ReplayDataset | null;
  frame: ReplayFrame | null;
  seeking: boolean;
  queryLoading: boolean;
  dataChange: 'changed' | 'possible' | null;
  auditRecorded: boolean | null;
  monitorError: string | null;
  exiting: boolean;
  switching: boolean;
  fallbackAllowed: boolean;
  error: string | null;
  onSeek: (timeUtcMs: number) => void;
  onRefresh: () => void;
  onAllowFallback: () => void;
  onExit: () => void;
}

type ListItem = { kind: 'event'; time: number; event: HistoryEvent; index: number } |
  { kind: 'gap'; time: number; end: number; index: number };

const EVENT_PAGE_SIZE = 30;

function sourceLabel(source: HistoryEvent['sourceKind'] | null): string {
  if (source === 'simulation') return '模拟历史';
  if (source === 'unverified') return '来源未验证';
  return source === 'device' ? '设备来源' : '来源未知';
}

function fieldText<T>(field: ReplayField<T>, format: (value: T) => string): string {
  if (field.timeBasis === 'received') return '未知（仅记录接收时刻）';
  if (field.quality === 'conflict') return '未知（来源冲突）';
  if (field.quality === 'invalid') return '未知（数据无效）';
  if (field.quality !== 'recorded' || field.value === null) return '未知';
  return format(field.value);
}

function valueText(value: JsonValue): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function DeviceDetails({ device }: { device: ReplayDevice }) {
  const position = device.position.coordinateSpace === 'unknown' && device.position.quality === 'recorded'
    ? '未知（坐标系不明）' : fieldText(device.position, (value) => `X ${value[0].toFixed(3)}  Y ${value[1].toFixed(3)}  Z ${value[2].toFixed(3)}`);
  const rotation = device.rotation.coordinateSpace === 'unknown' && device.rotation.quality === 'recorded'
    ? '未知（坐标系不明）' : fieldText(device.rotation, (value) => `[${value.map((n) => Number(n.toFixed(3))).join(', ')}]`);
  const alarmText = device.alarm ? fieldText(device.alarm, valueText) : null;
  return <article className="history-device">
    <div className="history-device-title"><strong>{device.deviceId}</strong><Tag color={device.sourceKind === 'simulation' ? 'gold' : undefined}>{sourceLabel(device.sourceKind)}</Tag>{device.visualStatus && <Tag>{device.visualStatus}</Tag>}</div>
    <dl><dt>来源 ID</dt><dd>{device.sourceId === null ? '快照来源未知' : device.sourceId}</dd>
      <dt>状态</dt><dd>{fieldText(device.state, valueText)} <small>{sourceLabel(device.state.sourceKind)}</small></dd>
      <dt>位置</dt><dd>{position} <small>{sourceLabel(device.position.sourceKind)}{device.position.interpolated ? '（插值）' : ''}</small></dd>
      <dt>旋转</dt><dd>{rotation} <small>{sourceLabel(device.rotation.sourceKind)}{device.rotation.interpolated ? '（插值）' : ''}</small></dd>
      {device.alarm && alarmText && <><dt>告警</dt><dd>{alarmText} <small>{sourceLabel(device.alarm.sourceKind)}</small></dd></>}</dl>
  </article>;
}

export function HistoryInfo({ sceneName, exitLabel, timeZone, dataset, frame, seeking, queryLoading, dataChange, auditRecorded, monitorError, exiting, switching, fallbackAllowed, error, onSeek, onRefresh, onAllowFallback, onExit }: HistoryInfoProps) {
  const [eventPage, setEventPage] = useState(1);
  const formatZoneTime = (value: number) => formatTimeWithZone(value, timeZone);
  const [pageInput, setPageInput] = useState('1');
  const items = useMemo(() => {
    const list: ListItem[] = (dataset?.events ?? []).map((event, index) => ({ kind: 'event', time: event.eventTimeUtcMs, event, index }));
    (dataset?.gaps ?? []).forEach((gap, index) => list.push({ kind: 'gap', time: gap.startUtcMs, end: gap.endUtcMsExclusive, index }));
    return list.sort((a, b) => b.time - a.time);
  }, [dataset]);
  const sameTimeCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const event of dataset?.events ?? []) counts.set(event.eventTimeUtcMs, (counts.get(event.eventTimeUtcMs) ?? 0) + 1);
    return counts;
  }, [dataset]);
  useEffect(() => { setEventPage(1); setPageInput('1'); }, [dataset]);
  const pageCount = Math.max(1, Math.ceil(items.length / EVENT_PAGE_SIZE));
  const page = Math.min(eventPage, pageCount);
  const visibleItems = items.slice((page - 1) * EVENT_PAGE_SIZE, page * EVENT_PAGE_SIZE);
  const devices = frame ? Object.entries(frame.devices) : [];

  function changePage(value: number) {
    setEventPage(value);
    setPageInput(String(value));
  }

  function jumpToPage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = Number(pageInput);
    if (Number.isSafeInteger(value) && value >= 1 && value <= pageCount) changePage(value);
  }

  return <aside className="history-info" aria-label="历史回放信息">
    <header className="history-info-heading"><div><h2>回放信息</h2><Tag color="gold">只读</Tag></div><Button type="primary" loading={exiting} disabled={switching} onClick={onExit}>{exitLabel}</Button></header>
    <div className="history-info-scroll">
      {error && <Alert type="error" showIcon title="历史操作未完成" description={error} className="history-alert" />}
      {queryLoading && <Alert type="info" showIcon title="正在查询历史" description="查询完成前保留上次可用的回放画面。" className="history-alert" />}
      {dataset && (dataChange || monitorError) && <Alert type="warning" showIcon title={dataChange === 'changed' ? '历史数据已更新' : dataChange === 'possible' ? '历史库可能已更新' : '无法确认历史库是否更新'} description={<div>当前回放仍使用此前的查询快照；{dataChange === 'changed' ? '变更可能影响所选范围或设备基准。' : dataChange === 'possible' ? '检测到其他数据库连接提交，但无法确定影响范围。' : monitorError}<br /><Button size="small" onClick={onRefresh} disabled={queryLoading || exiting}>重新查询当前范围</Button></div>} className="history-alert" />}
      {dataset && auditRecorded === false && <Alert type="info" showIcon title="本次只读查询未写入审计" description="项目只读，不能向项目历史数据库写入读取审计。" className="history-alert" />}
      {dataset && !dataset.events.length && !dataset.versions.length && !dataset.checkpoints.length && <Alert type="info" showIcon title="所选范围没有可回放的数据" description="没有查到历史事件、场景版本或设备快照；已知缺口仍会显示。可选择其他范围。" className="history-alert" />}
      <dl className="history-meta"><dt>场景</dt><dd>{sceneName}</dd><dt>历史来源</dt><dd>{isRingBufferDataset(dataset) ? '内存仿真缓存（未持久化）' : '本地记录'}</dd><dt>设备范围</dt><dd>{!dataset ? '尚未查询' : dataset.query.deviceIds === undefined ? '全部设备' : `指定 ${dataset.query.deviceIds.length} 个设备`}</dd><dt>记录覆盖</dt><dd>{!dataset ? '尚未查询' : dataset.coverageStatus === 'unknown' ? '未知' : dataset.coverageStatus === 'partial' ? '部分已知' : '已验证'}</dd><dt>读取审计</dt><dd>{!dataset ? '尚未查询' : isRingBufferDataset(dataset) ? '内存缓存，不写入数据库审计' : auditRecorded === true ? '已记录查询范围' : auditRecorded === false ? '只读，未记录' : '无历史数据库'}</dd><dt>显示时区</dt><dd>{timeZoneName(timeZone)}</dd></dl>
      <section className="history-info-section"><span className="history-section-label">当前历史时点</span>
        <strong className="history-current-time">{frame ? formatZoneTime(frame.timeUtcMs) : '尚未成功定位'}</strong>
        {seeking && <p className="history-hint">正在定位；视口和设备信息可能仍为上一次成功的画面。</p>}
        {!frame && dataset && !seeking && <p className="history-hint">当前没有可确认的回放画面；原有视口不会作为历史状态展示。</p>}
        {frame && <p className="history-hint">场景版本：{frame.sceneVersionId ?? '未知'}；还原质量：{frame.fidelity === 'full' ? '历史场景' : frame.fidelity === 'current-scene' ? '当前场景降级' : '未知'}</p>}
      </section>
      {fallbackAllowed && <Alert type="warning" showIcon title="已允许缺失版本时使用当前场景" description="实际降级时持续标注；没有可靠依据的字段仍为未知。" className="history-alert" />}
      {frame?.fidelity === 'current-scene' && <Alert type="warning" showIcon title="当前场景 + 历史设备数据" description="这是降级回放，不代表历史场景被完整还原。" className="history-alert" />}
      {frame?.warnings.map((warning, index) => <Alert key={`${index}-${warning}`} type="warning" showIcon title={warning} className="history-alert" />)}
      {dataset && !fallbackAllowed && <Button block onClick={onAllowFallback} disabled={queryLoading || exiting}>允许缺版本时使用当前场景</Button>}
      <section className="history-info-section"><h3>设备历史状态</h3>
        {devices.length ? devices.map(([key, device]) => <DeviceDetails key={key} device={device} />) : <p className="history-hint">没有可确认的设备状态；未记录或无法匹配的字段为未知。</p>}
      </section>
      <section className="history-info-section history-events"><div className="history-section-heading"><h3>事件与缺口</h3><span>{dataset ? `共 ${items.length} 条` : '所选时段'}</span></div>
        {items.length ? <><ul id="history-event-list" className="history-event-list">{visibleItems.map((item) => item.kind === 'gap' ? <li key={`gap-${item.index}`} className="history-event-card history-gap-card"><span className="history-gap-symbol" aria-hidden="true" />
          <div><strong>数据缺口</strong><p>{formatZoneTime(item.time)} 至 {formatZoneTime(item.end)}（结束不含）</p><p>此区间状态未知</p></div></li> : <li key={`event-${item.index}-${item.event.eventId}`} className="history-event-card">
          <button className="history-event-button" onClick={() => onSeek(item.time)} disabled={queryLoading || exiting}>
            <span className={item.event.kind === 'alarm' ? 'history-alarm-symbol' : 'history-dot-symbol'} aria-hidden="true">{item.event.kind === 'alarm' ? '▲' : '●'}</span>
            <span><strong>{EVENT_LABELS[item.event.kind]}</strong><small>{item.event.timeBasis === 'received' ? '接收时点（发生时间未知）' : '源事件时点'}：{formatZoneTime(item.time)}</small><span>{item.event.deviceId} · {sourceLabel(item.event.sourceKind)} · {item.event.quality === 'recorded' ? '已记录' : item.event.quality === 'invalid' ? '数据无效' : '质量未知'}</span></span>
          </button>
          <details><summary>查看来源和内容</summary><p>接收时间：{formatZoneTime(item.event.receivedTimeUtcMs)}</p><p>来源：{item.event.sourceId}；来源事件 ID：{item.event.sourceEventId ? `${item.event.sourceEventId}（可靠性未知）` : '未提供，保留接收记录'}</p>
            {(sameTimeCounts.get(item.time) ?? 0) > 1 && <p>同一时刻有多条事件，先后及因果关系未知。</p>}
            <pre>{JSON.stringify(item.event.payload, null, 2)}</pre></details>
        </li>)}</ul>{items.length > EVENT_PAGE_SIZE && <nav className="history-event-pagination" aria-label="事件与缺口分页">
          <Button size="small" aria-controls="history-event-list" disabled={page <= 1} onClick={() => changePage(page - 1)}>上一页</Button>
          <form onSubmit={jumpToPage}><input className="history-event-page-input" type="number" aria-label="事件与缺口页码" aria-controls="history-event-list" min={1} max={pageCount} step={1} required value={pageInput} onChange={(event) => setPageInput(event.target.value)} />
            <span> / {pageCount} 页</span><Button size="small" htmlType="submit">跳转</Button></form>
          <Button size="small" aria-controls="history-event-list" disabled={page >= pageCount} onClick={() => changePage(page + 1)}>下一页</Button>
        </nav>}</> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={dataset ? '所选范围暂无事件或已知缺口' : '查询后显示事件与缺口'} />}
        <p className="history-hint">事件列表支持键盘访问；告警同时使用三角形与文字标识。</p>
      </section>
    </div>
  </aside>;
}
