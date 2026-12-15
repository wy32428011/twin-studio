import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Segmented, Select, Switch, Tag } from 'antd';
import { BackwardOutlined, ForwardOutlined, PauseOutlined, PlayCircleOutlined, RetweetOutlined } from '@ant-design/icons';
import type { ReplayDataset } from '@shared/replay';
import type { HistoryEvent } from '@shared/types';
import { formatTime, formatTimeWithZone, parseTimeInput, timeOffset, timeZoneName, toTimeInput } from './historyUtils';
import type { HistoryTimeZone } from './historyUtils';

export const EVENT_LABELS: Record<HistoryEvent['kind'], string> = {
  state: '状态事件',
  position: '位置事件',
  rotation: '旋转事件',
  alarm: '告警事件',
  spawn: '生成事件',
  despawn: '消失事件',
  quality: '数据质量事件'
};

interface TimelineProps {
  dataset: ReplayDataset | null;
  timeZone: HistoryTimeZone;
  position: number | null;
  playing: boolean;
  direction: 1 | -1;
  speed: number;
  interpolate: boolean;
  dataSourceKind?: 'sqlite' | 'ring-buffer' | null;
  canSwitchSource?: boolean;
  seeking: boolean;
  disabled: boolean;
  onChooseRange: () => void;
  onSeek: (timeUtcMs: number) => void;
  onTogglePlay: () => void;
  onToggleDirection: () => void;
  onSpeedChange: (speed: number) => void;
  onInterpolateChange: (next: boolean) => void;
  onSwitchSource?: (kind: 'sqlite' | 'ring-buffer') => void;
}

interface EventGroup {
  time: number;
  events: HistoryEvent[];
  alarm: boolean;
}

interface EventMarker {
  time: number;
  lastTime: number;
  timeCount: number;
  eventCount: number;
  firstKind: HistoryEvent['kind'];
  alarm: boolean;
}

const MARKER_SIZE = 26;
const MAX_MARKERS = 300;

export function HistoryTimeline({
  dataset,
  timeZone,
  position,
  playing,
  direction,
  speed,
  interpolate,
  dataSourceKind,
  canSwitchSource,
  seeking,
  disabled,
  onChooseRange,
  onSeek,
  onTogglePlay,
  onToggleDirection,
  onSpeedChange,
  onInterpolateChange,
  onSwitchSource
}: TimelineProps) {
  const formatZoneTime = (value: number) => formatTimeWithZone(value, timeZone);
  const formatZoneDate = (value: number) => formatTime(value, timeZone);
  const zoneOffset = (value: number) => timeOffset(value, timeZone);
  const [manualTime, setManualTime] = useState('');
  const [manualExact, setManualExact] = useState<number | null>(null);
  const previousTimeZone = useRef(timeZone);
  const [editingTime, setEditingTime] = useState(false);
  const [timeDirty, setTimeDirty] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const [focusedEvent, setFocusedEvent] = useState<string | null>(null);
  const [trackWidth, setTrackWidth] = useState(0);
  const trackRef = useRef<HTMLDivElement>(null);
  const query = dataset?.query;
  const first = query?.startUtcMs ?? 0;
  const end = query?.endUtcMsExclusive ?? 1;
  const groups = useMemo(() => {
    const byTime = new Map<number, EventGroup>();
    for (const event of dataset?.events ?? []) {
      let group = byTime.get(event.eventTimeUtcMs);
      if (!group) {
        group = { time: event.eventTimeUtcMs, events: [], alarm: false };
        byTime.set(event.eventTimeUtcMs, group);
      }
      group.events.push(event);
      if (event.kind === 'alarm') group.alarm = true;
    }
    return [...byTime.values()].sort((a, b) => a.time - b.time);
  }, [dataset]);
  const markers = useMemo(() => {
    const result: EventMarker[] = [];
    const width = Math.min(trackWidth || 1040, MARKER_SIZE * MAX_MARKERS);
    for (const group of groups) {
      const previous = result[result.length - 1];
      if (previous && ((group.time - previous.time) / (end - first)) * width < MARKER_SIZE) {
        previous.lastTime = group.time;
        previous.timeCount += 1;
        previous.eventCount += group.events.length;
        previous.alarm ||= group.alarm;
      } else {
        result.push({
          time: group.time,
          lastTime: group.time,
          timeCount: 1,
          eventCount: group.events.length,
          firstKind: group.events[0].kind,
          alarm: group.alarm
        });
      }
    }
    return result;
  }, [groups, first, end, trackWidth]);

  useEffect(() => {
    const element = trackRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setTrackWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [dataset]);

  useEffect(() => {
    setTimeDirty(false);
    setInputError(null);
    setFocusedEvent(null);
  }, [dataset]);

  useEffect(() => {
    const previous = previousTimeZone.current;
    if (previous === timeZone) return;
    previousTimeZone.current = timeZone;
    const value = manualExact ?? parseTimeInput(manualTime, previous);
    if (value !== null) {
      const converted = toTimeInput(value, timeZone);
      if (parseTimeInput(converted, timeZone) !== null) {
        setManualTime(converted);
        setManualExact(value);
        setInputError(null);
      } else {
        setManualTime('');
        setManualExact(null);
        setTimeDirty(false);
        setInputError('定位时点超出所选时区的输入范围，请重新输入。');
      }
    } else if (timeDirty) {
      setManualExact(null);
      setInputError('定位时点无效，请按所选时区重新输入。');
    }
  }, [timeZone]);

  useEffect(() => {
    if (!editingTime && !timeDirty && position !== null) {
      setManualTime(toTimeInput(position, timeZone));
      setManualExact(position);
    }
  }, [editingTime, position, timeDirty, timeZone]);

  function submitTime(event: FormEvent) {
    event.preventDefault();
    if (!dataset) return;
    const value = manualExact ?? parseTimeInput(manualTime, timeZone);
    if (value === null || value < dataset.query.startUtcMs || value >= dataset.query.endUtcMsExclusive) {
      setInputError('请输入所选时区和查询范围内的有效时间；结束时间不包含在范围内。');
      return;
    }
    setInputError(null);
    setManualExact(value);
    setTimeDirty(false);
    onSeek(value);
  }

  const last = Math.max(first, end - 1);
  const current = position === null ? first : Math.min(last, Math.max(first, position));
  const relative = (time: number) => Math.min(100, Math.max(0, ((time - first) / (end - first)) * 100));
  let lower = 0;
  let upper = groups.length;
  while (lower < upper) {
    const middle = Math.floor((lower + upper) / 2);
    if (groups[middle].time <= current) lower = middle + 1;
    else upper = middle;
  }
  const previous = groups[groups[lower - 1]?.time === current ? lower - 2 : lower - 1];
  const next = groups[lower];
  const hasReplayData = !!dataset && (dataset.events.length > 0 || dataset.versions.length > 0 || dataset.checkpoints.length > 0);
  const controlsDisabled = disabled || !hasReplayData || position === null;

  return (
    <section className="history-timeline" aria-label="历史时间轴">
      <div className="history-timeline-header">
        <div className="history-timeline-title">
          <h2>时光回溯</h2>
          <Tag color={dataSourceKind === 'ring-buffer' ? 'cyan' : 'gold'}>
            {dataSourceKind === 'ring-buffer' ? '内存仿真缓存 · 未持久化' : '历史回放 · 只读'}
          </Tag>
          <span>{query ? `${formatZoneTime(first)} 至 ${formatZoneTime(end)}（结束不含）` : '尚未加载可回放区间，可从时间范围筛选或运行仿真'}</span>
        </div>
        <div className="history-timeline-actions">
          {canSwitchSource && onSwitchSource && (
            <Segmented
              size="small"
              aria-label="回放数据来源"
              value={dataSourceKind ?? 'sqlite'}
              disabled={disabled}
              onChange={(val) => onSwitchSource(val as 'sqlite' | 'ring-buffer')}
              options={[
                { value: 'sqlite', label: '本地记录' },
                { value: 'ring-buffer', label: '内存仿真缓存' }
              ]}
            />
          )}
          <Button onClick={onChooseRange} disabled={disabled}>
            时间范围与筛选
          </Button>
        </div>
      </div>
      <div className="history-controls">
        <Button
          type="primary"
          icon={playing ? <PauseOutlined /> : <PlayCircleOutlined />}
          aria-label={playing ? '暂停回放' : '播放回放'}
          disabled={controlsDisabled || first === last}
          onClick={onTogglePlay}
        >
          {playing ? '暂停' : '播放'}
        </Button>
        <Select<number>
          aria-label="播放速度"
          value={speed}
          disabled={controlsDisabled}
          onChange={onSpeedChange}
          options={[0.25, 0.5, 1, 2, 4].map((value) => ({ value, label: `${value}×` }))}
          className="history-speed"
        />
        <Button icon={<RetweetOutlined />} disabled={controlsDisabled} onClick={onToggleDirection}>
          {direction === 1 ? '正放' : '倒放'}
        </Button>
        <Button icon={<BackwardOutlined />} disabled={controlsDisabled || !previous} onClick={() => previous && onSeek(previous.time)}>
          上一事件
        </Button>
        <Button icon={<ForwardOutlined />} disabled={controlsDisabled || !next} onClick={() => next && onSeek(next.time)}>
          下一事件
        </Button>
        <label className="history-interpolate-toggle">
          <span>平滑插值</span>
          <Switch
            size="small"
            aria-label="平滑插值"
            checked={interpolate}
            disabled={controlsDisabled}
            onChange={onInterpolateChange}
          />
        </label>
        <form className="history-time-form" onSubmit={submitTime}>
          <label htmlFor="history-current-time">定位时点</label>
          <input
            className="history-text-input"
            id="history-current-time"
            aria-label={`定位时点（${timeZoneName(timeZone)}）`}
            type="datetime-local"
            step="0.001"
            value={manualTime}
            disabled={controlsDisabled}
            onFocus={() => setEditingTime(true)}
            onBlur={() => setEditingTime(false)}
            onChange={(event) => {
              setManualTime(event.target.value);
              setManualExact(null);
              setTimeDirty(true);
            }}
          />
          <Button htmlType="submit" disabled={controlsDisabled}>
            定位
          </Button>
        </form>
        <span className="history-play-state" role="status">
          {seeking ? '正在定位' : playing ? (direction === 1 ? '正向播放中' : '倒放中') : '已暂停'}
        </span>
      </div>
      {inputError && (
        <div className="history-inline-error" role="alert">
          {inputError}
        </div>
      )}
      {dataset && query ? (
        <>
          <div className="history-track-area" ref={trackRef}>
            <div className="history-track-base" aria-hidden="true" />
            {dataset.coverageStatus !== 'unknown' &&
              dataset.coverage.map((range) => (
                <div
                  key={`${range.startUtcMs}-${range.endUtcMsExclusive}`}
                  className="history-track-covered"
                  style={{ left: `${relative(range.startUtcMs)}%`, width: `${relative(range.endUtcMsExclusive) - relative(range.startUtcMs)}%` }}
                  aria-hidden="true"
                />
              ))}
            {dataset.gaps.map((gap) => (
              <div
                key={`${gap.startUtcMs}-${gap.endUtcMsExclusive}`}
                className="history-track-gap"
                style={{ left: `${relative(gap.startUtcMs)}%`, width: `${relative(gap.endUtcMsExclusive) - relative(gap.startUtcMs)}%` }}
                title={`数据缺口：${formatZoneTime(gap.startUtcMs)} 至 ${formatZoneTime(gap.endUtcMsExclusive)}（结束不含）`}
                aria-hidden="true"
              />
            ))}
            <input
              className="history-track-slider"
              type="range"
              min={first}
              max={last}
              step="1"
              value={current}
              disabled={controlsDisabled}
              aria-label="拖动或使用方向键定位历史时点"
              aria-valuetext={`${formatZoneTime(current)}，结束时间不包含`}
              onChange={(event) => onSeek(Number(event.target.value))}
            />
            {markers.map((marker) => {
              const label =
                marker.timeCount > 1
                  ? `${formatZoneTime(marker.time)} 至 ${formatZoneTime(marker.lastTime)}，${marker.timeCount} 个时点、${marker.eventCount} 条事件${marker.alarm ? '，含告警' : ''}；点击定位首个时点，其余事件可在列表查看。`
                  : `${formatZoneTime(marker.time)}，${marker.eventCount > 1 ? `${marker.eventCount} 条事件，顺序未知` : EVENT_LABELS[marker.firstKind]}${marker.alarm ? '，含告警' : ''}`;
              return (
                <button
                  key={marker.time}
                  className={`history-event-marker ${marker.alarm ? 'history-event-alarm' : ''}`}
                  style={{ left: `${relative(marker.time)}%` }}
                  aria-label={label}
                  title={label}
                  disabled={controlsDisabled}
                  onClick={() => onSeek(marker.time)}
                  onMouseEnter={() => setFocusedEvent(label)}
                  onMouseLeave={() => setFocusedEvent(null)}
                  onFocus={() => setFocusedEvent(label)}
                  onBlur={() => setFocusedEvent(null)}
                >
                  <span aria-hidden="true">{marker.alarm ? '▲' : '●'}</span>
                </button>
              );
            })}
            <div className="history-track-cursor" style={{ left: `${relative(current)}%` }} aria-hidden="true">
              <span>{formatZoneDate(current).slice(11, 23)}</span>
            </div>
          </div>
          <div className="history-track-ticks">
            <span>
              {formatZoneDate(first)}
              <small>{zoneOffset(first)}</small>
            </span>
            <span>{formatZoneDate(first + Math.floor((end - first) / 2))}</span>
            <span>
              {formatZoneDate(end)}
              <small>结束不含 · {zoneOffset(end)}</small>
            </span>
          </div>
          <div className="history-track-legend">
            <span>
              <i className="history-legend-line" />
              已验证的记录覆盖
            </span>
            <span>
              <i className="history-legend-gap" />
              数据缺口
            </span>
            <span>
              <i className="history-legend-dot" />
              事件
            </span>
            <span>
              <i className="history-legend-alarm">▲</i>
              告警事件
            </span>
            <strong>
              {dataset.coverageStatus === 'unknown'
                ? '覆盖未知，不能认定已完整记录'
                : dataset.coverageStatus === 'partial'
                  ? '覆盖部分已知'
                  : '覆盖已验证'}
            </strong>
          </div>
          <div className="history-event-focus" aria-live="polite">
            {focusedEvent ??
              (markers.length < groups.length
                ? '相邻标记已合并；点击定位首个时点，完整事件可在列表分页查看。'
                : '事件标记可用鼠标或键盘访问；同一时刻的事件不推断先后。')}
          </div>
        </>
      ) : (
        <div className="history-no-timeline">
          当前暂无已加载的历史范围；可点击右上角“时间范围与筛选”手动查询本地记录，或在运行预览中启动仿真生成缓存。
        </div>
      )}
    </section>
  );
}
