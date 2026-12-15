import type { ReplayDataset } from '@shared/replay';
import type { HistoryCheckpoint, HistoryEvent, HistoryPage, HistoryQuery, SceneVersionRecord } from '@shared/types';
import { BridgeError } from '../../store/app';

type Interval = { startUtcMs: number; endUtcMsExclusive: number };

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

export type HistoryTimeZone = 'local' | number;

export function toTimeInput(value: number, zone: HistoryTimeZone = 'local'): string {
  const date = new Date(zone === 'local' ? value : value + zone * 60_000);
  const year = zone === 'local' ? date.getFullYear() : date.getUTCFullYear();
  const month = zone === 'local' ? date.getMonth() : date.getUTCMonth();
  const day = zone === 'local' ? date.getDate() : date.getUTCDate();
  const hour = zone === 'local' ? date.getHours() : date.getUTCHours();
  const minute = zone === 'local' ? date.getMinutes() : date.getUTCMinutes();
  const second = zone === 'local' ? date.getSeconds() : date.getUTCSeconds();
  const millisecond = zone === 'local' ? date.getMilliseconds() : date.getUTCMilliseconds();
  return `${pad(year, 4)}-${pad(month + 1)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}.${pad(millisecond, 3)}`;
}

export function parseTimeInput(value: string, zone: HistoryTimeZone = 'local'): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second = '0', fraction = ''] = match;
  const parts = [Number(year), Number(month), Number(day), Number(hour), Number(minute), Number(second), Number(fraction.padEnd(3, '0'))];
  const date = new Date(0);
  if (zone === 'local') {
    date.setFullYear(parts[0], parts[1] - 1, parts[2]);
    date.setHours(parts[3], parts[4], parts[5], parts[6]);
    if (date.getFullYear() !== parts[0] || date.getMonth() !== parts[1] - 1 || date.getDate() !== parts[2] ||
        date.getHours() !== parts[3] || date.getMinutes() !== parts[4] || date.getSeconds() !== parts[5] || date.getMilliseconds() !== parts[6]) return null;
  } else {
    date.setUTCFullYear(parts[0], parts[1] - 1, parts[2]);
    date.setUTCHours(parts[3], parts[4], parts[5], parts[6]);
    if (date.getUTCFullYear() !== parts[0] || date.getUTCMonth() !== parts[1] - 1 || date.getUTCDate() !== parts[2] ||
        date.getUTCHours() !== parts[3] || date.getUTCMinutes() !== parts[4] || date.getUTCSeconds() !== parts[5] || date.getUTCMilliseconds() !== parts[6]) return null;
  }
  const timestamp = date.getTime() - (zone === 'local' ? 0 : zone * 60_000);
  return Number.isSafeInteger(timestamp) && Number.isFinite(new Date(timestamp).getTime()) ? timestamp : null;
}

export function timeZoneName(zone: HistoryTimeZone = 'local'): string {
  return zone === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone || '系统本地时区' : timeOffset(0, zone);
}

export function timeOffset(value: number, zone: HistoryTimeZone = 'local'): string {
  const offset = zone === 'local' ? -new Date(value).getTimezoneOffset() : zone;
  const sign = offset < 0 ? '−' : '+';
  const absolute = Math.abs(offset);
  return `UTC${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

export function formatTime(value: number, zone: HistoryTimeZone = 'local'): string {
  const shifted = zone === 'local' ? value : value + zone * 60_000;
  if (!Number.isFinite(value) || !Number.isFinite(new Date(shifted).getTime())) return '时间未知';
  return toTimeInput(value, zone).replace('T', ' ');
}

export function formatTimeWithZone(value: number, zone: HistoryTimeZone = 'local'): string {
  const time = formatTime(value, zone);
  return time === '时间未知' ? time : `${time} ${timeOffset(value, zone)}`;
}

export function makeRange(projectId: string, sceneId: string, start: string, end: string, zone: HistoryTimeZone = 'local'): HistoryQuery {
  const startUtcMs = parseTimeInput(start, zone);
  const endUtcMsExclusive = parseTimeInput(end, zone);
  if (startUtcMs === null || endUtcMsExclusive === null) {
    throw new Error('请输入所选时区内有效的起止时间；夏令时跳过的本地时刻不能使用。');
  }
  if (startUtcMs >= endUtcMsExclusive) throw new Error('结束时间必须晚于开始时间。');
  return { projectId, sceneId, startUtcMs, endUtcMsExclusive };
}

export function convertRangeTimeZone(start: string, end: string, from: HistoryTimeZone, to: HistoryTimeZone,
  exact?: { startUtcMs: number; endUtcMsExclusive: number }): { start: string; end: string; startUtcMs: number; endUtcMsExclusive: number } {
  const startUtcMs = exact?.startUtcMs ?? parseTimeInput(start, from);
  const endUtcMsExclusive = exact?.endUtcMsExclusive ?? parseTimeInput(end, from);
  if (startUtcMs === null || endUtcMsExclusive === null || startUtcMs >= endUtcMsExclusive) {
    throw new Error('切换时区前，请先填写有效的起止时间，且结束时间须晚于开始时间。');
  }
  const nextStart = toTimeInput(startUtcMs, to);
  const nextEnd = toTimeInput(endUtcMsExclusive, to);
  if (parseTimeInput(nextStart, to) === null || parseTimeInput(nextEnd, to) === null) {
    throw new Error('所选时区中的时间超出输入框支持的范围。');
  }
  return { start: nextStart, end: nextEnd, startUtcMs, endUtcMsExclusive };
}

export function errorText(error: unknown): string {
  if (error instanceof BridgeError) return [error.message, error.detail, `错误代码：${error.code}`].filter(Boolean).join(' ');
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
    const detail = 'detail' in error && typeof error.detail === 'string' ? error.detail : '';
    const code = 'code' in error && typeof error.code === 'string' ? `错误代码：${error.code}` : '';
    return [error.message, detail, code].filter(Boolean).join(' ');
  }
  return typeof error === 'string' ? error : '发生未知错误，请重试。';
}

function mergeIntervals(ranges: Interval[], query: HistoryQuery): Interval[] {
  const clipped = ranges.map((range) => {
    if (!Number.isSafeInteger(range.startUtcMs) || !Number.isSafeInteger(range.endUtcMsExclusive) || range.startUtcMs >= range.endUtcMsExclusive) {
      throw new Error('历史服务返回了无效的时间区间。');
    }
    return {
      startUtcMs: Math.max(query.startUtcMs, range.startUtcMs),
      endUtcMsExclusive: Math.min(query.endUtcMsExclusive, range.endUtcMsExclusive)
    };
  }).filter((range) => range.startUtcMs < range.endUtcMsExclusive)
    .sort((a, b) => a.startUtcMs - b.startUtcMs || a.endUtcMsExclusive - b.endUtcMsExclusive);
  const merged: Interval[] = [];
  for (const range of clipped) {
    const last = merged[merged.length - 1];
    if (last && range.startUtcMs <= last.endUtcMsExclusive) last.endUtcMsExclusive = Math.max(last.endUtcMsExclusive, range.endUtcMsExclusive);
    else merged.push({ ...range });
  }
  return merged;
}

function addUnique<T>(target: Map<string, T>, values: T[], key: (value: T) => string, label: string): void {
  for (const value of values) {
    const id = key(value);
    const previous = target.get(id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(value)) throw new Error(`历史查询中同一${label}的数据不一致，不能合并。`);
    target.set(id, value);
  }
}

export function assembleDataset(query: HistoryQuery, pages: HistoryPage[]): ReplayDataset {
  const selectedDevices = query.deviceIds === undefined ? null : new Set(query.deviceIds);
  const events: HistoryEvent[] = [];
  const versions = new Map<string, SceneVersionRecord>();
  const checkpoints = new Map<string, HistoryCheckpoint>();
  const coverage: Interval[] = [];
  const gaps: Interval[] = [];
  let status: HistoryPage['coverageStatus'] = 'verified';
  for (const page of pages) {
    if (page.coverageStatus === 'unknown') status = 'unknown';
    else if (page.coverageStatus === 'partial' && status === 'verified') status = 'partial';
    for (const event of page.events) {
      if (event.projectId !== query.projectId || event.sceneId !== query.sceneId ||
          (selectedDevices !== null && !selectedDevices.has(event.deviceId)) ||
          !Number.isSafeInteger(event.eventTimeUtcMs) || event.eventTimeUtcMs < query.startUtcMs || event.eventTimeUtcMs >= query.endUtcMsExclusive) {
        throw new Error('历史服务返回了不属于所选项目、场景或时间范围的事件。');
      }
      // 无法从接口判断来源 ID 是否可靠，因此保留每一条接收记录。
      events.push(event);
    }
    for (const version of page.versions) {
      if (version.projectId !== query.projectId || version.sceneId !== query.sceneId || version.scene.projectId !== query.projectId || version.scene.sceneId !== query.sceneId) {
        throw new Error('历史场景版本不属于所选项目或场景。');
      }
    }
    for (const checkpoint of page.checkpoints) {
      if (checkpoint.projectId !== query.projectId || checkpoint.sceneId !== query.sceneId ||
          (selectedDevices !== null && Object.keys(checkpoint.state).some((deviceId) => !selectedDevices.has(deviceId)))) {
        throw new Error('历史设备快照不属于所选项目、场景或设备范围。');
      }
    }
    addUnique(versions, page.versions, (version) => version.sceneVersionId, '场景版本');
    addUnique(checkpoints, page.checkpoints, (checkpoint) => checkpoint.checkpointId, '设备快照');
    coverage.push(...page.coverage);
    gaps.push(...page.gaps);
  }
  events.sort((a, b) => a.eventTimeUtcMs - b.eventTimeUtcMs);
  return {
    query, events, versions: [...versions.values()], checkpoints: [...checkpoints.values()], coverageStatus: status,
    coverage: status === 'unknown' ? [] : mergeIntervals(coverage, query), gaps: mergeIntervals(gaps, query)
  };
}
