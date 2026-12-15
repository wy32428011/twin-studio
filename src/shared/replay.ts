import type {
  HistoryCheckpoint,
  HistoryEvent,
  HistoryPage,
  HistoryQuery,
  Id,
  JsonValue,
  Quat,
  SceneVersionRecord,
  Vec3
} from './types';

export type ReplayQuality = 'recorded' | 'unknown' | 'invalid' | 'conflict';
export type ReplayVisualStatus = 'normal' | 'running' | 'warning' | 'alarm' | 'offline' | 'unknown';
export type ReplaySourceKind = 'device' | 'simulation' | 'unverified';
export type ReplayTimeBasis = 'source' | 'received';

export interface ReplayVisualMapping {
  status: ReplayVisualStatus;
  color: string;
  label: string;
}

export interface ReplayField<T> {
  value: T | null;
  quality: ReplayQuality;
  eventTimeUtcMs: number | null;
  timeBasis: ReplayTimeBasis | null;
  sourceKind: ReplaySourceKind | null;
  interpolated?: boolean;
}

export interface ReplayDevice {
  deviceId: string;
  sourceKind: ReplaySourceKind;
  sourceId: string | null;
  entityId: Id | null;
  state: ReplayField<JsonValue>;
  position: ReplayField<Vec3> & { coordinateSpace: 'scene-meters' | 'unknown' };
  rotation: ReplayField<Quat> & { coordinateSpace: 'scene-meters' | 'unknown' };
  alarm?: ReplayField<JsonValue>;
  visualStatus?: ReplayVisualStatus;
}

export interface ReplayDataset {
  query: HistoryQuery;
  events: HistoryEvent[];
  versions: SceneVersionRecord[];
  checkpoints: HistoryCheckpoint[];
  coverageStatus: HistoryPage['coverageStatus'];
  coverage: HistoryPage['coverage'];
  gaps: HistoryPage['gaps'];
}

export interface ReplayFrame {
  timeUtcMs: number;
  sceneVersionId: Id | null;
  fidelity: 'full' | 'current-scene' | 'unknown';
  devices: Record<string, ReplayDevice>;
  warnings: string[];
}

const REPLAY_VISUAL_MAP: Record<ReplayVisualStatus, ReplayVisualMapping> = {
  normal: { status: 'normal', color: '#1677ff', label: '正常' },
  running: { status: 'running', color: '#52c41a', label: '运行中' },
  warning: { status: 'warning', color: '#faad14', label: '预警' },
  alarm: { status: 'alarm', color: '#ff4d4f', label: '告警' },
  offline: { status: 'offline', color: '#595959', label: '离线' },
  unknown: { status: 'unknown', color: '#8c8c8c', label: '未知' }
};

function extractStateToken(value: JsonValue): string | boolean | null {
  if (typeof value === 'string') return value.trim().toLowerCase();
  if (typeof value === 'boolean') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of ['status', 'state', 'flowStatus', 'mode']) {
      const candidate = value[key];
      if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim().toLowerCase();
    }
    if (typeof value.running === 'boolean') return value.running;
    if (typeof value.online === 'boolean') return value.online;
  }
  return null;
}

function isHonestRecordedField(field: {
  quality?: ReplayQuality;
  sourceKind?: ReplaySourceKind | null;
  timeBasis?: ReplayTimeBasis | null;
}): boolean {
  return field.quality === 'recorded' && field.sourceKind !== 'unverified' && field.timeBasis !== 'received';
}

export function resolveReplayVisualState(device: {
  sourceKind?: ReplaySourceKind | null;
  state?: {
    value?: JsonValue | null;
    quality?: ReplayQuality;
    sourceKind?: ReplaySourceKind | null;
    timeBasis?: ReplayTimeBasis | null;
  };
  alarm?: {
    value?: JsonValue | null;
    quality?: ReplayQuality;
    sourceKind?: ReplaySourceKind | null;
    timeBasis?: ReplayTimeBasis | null;
  };
  dataQuality?: {
    value?: 'recorded' | 'unknown' | 'invalid' | null;
    quality?: ReplayQuality;
    sourceKind?: ReplaySourceKind | null;
    timeBasis?: ReplayTimeBasis | null;
  };
}): ReplayVisualMapping {
  if (device.sourceKind === 'unverified') {
    return REPLAY_VISUAL_MAP.unknown;
  }
  if (device.dataQuality && (!isHonestRecordedField(device.dataQuality) || device.dataQuality.value !== 'recorded')) {
    return REPLAY_VISUAL_MAP.unknown;
  }
  if (device.alarm) {
    if (
      device.alarm.quality === 'conflict' ||
      device.alarm.quality === 'invalid' ||
      device.alarm.sourceKind === 'unverified' ||
      device.alarm.timeBasis === 'received'
    ) {
      return REPLAY_VISUAL_MAP.unknown;
    }
    if (
      isHonestRecordedField(device.alarm) &&
      device.alarm.value &&
      typeof device.alarm.value === 'object' &&
      !Array.isArray(device.alarm.value) &&
      device.alarm.value.active === true
    ) {
      return device.alarm.value.severity === 'warning' ? REPLAY_VISUAL_MAP.warning : REPLAY_VISUAL_MAP.alarm;
    }
  }
  if (!device.state || !isHonestRecordedField(device.state) || device.state.value === null || device.state.value === undefined) {
    return REPLAY_VISUAL_MAP.unknown;
  }
  const token = extractStateToken(device.state.value);
  if (token === false) return REPLAY_VISUAL_MAP.offline;
  if (token === true) return REPLAY_VISUAL_MAP.running;
  if (typeof token !== 'string') return REPLAY_VISUAL_MAP.unknown;
  if (['offline', 'disconnected', 'stopped', '离线', '停机'].includes(token)) return REPLAY_VISUAL_MAP.offline;
  if (['alarm', 'error', 'fault', 'jammed', 'overload', 'overheat', 'triggered', '故障', '告警'].includes(token)) return REPLAY_VISUAL_MAP.alarm;
  if (['warning', 'warn', 'hold', 'charging', 'maintenance', 'bypassed', '维护', '预警'].includes(token)) return REPLAY_VISUAL_MAP.warning;
  if (['running', 'active', 'moving', 'picking', 'inbound', 'outbound', 'online', '运行', '运行中'].includes(token)) return REPLAY_VISUAL_MAP.running;
  if (['normal', 'idle', 'ok', 'ready', 'standby', 'stored', 'full', '正常', '待机'].includes(token)) return REPLAY_VISUAL_MAP.normal;
  return REPLAY_VISUAL_MAP.unknown;
}
