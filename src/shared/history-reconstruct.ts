import { z } from 'zod';
import { JsonValueSchema } from './schema';
import { parseGeneratorSnapshot } from './mqtt-fields';
import type { GeneratedModel } from './engine';
import type { HistoryCheckpoint, HistoryEvent, HistoryPage, JsonValue, Quat, SceneDocument, SceneEntity, SceneVersionRecord, Vec3 } from './types';

const time = z.number().int().safe();
const quality = z.enum(['recorded', 'unknown', 'invalid']);
const sourceKind = z.enum(['device', 'simulation', 'unverified']);
const timeBasis = z.enum(['source', 'received']).optional();
const scalar = z.object({ value: JsonValueSchema, quality, eventTimeUtcMs: time, sourceKind, timeBasis }).strict();
const position = z.object({
  value: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
  coordinateSpace: z.enum(['scene-meters', 'unknown']), quality, eventTimeUtcMs: time, sourceKind, timeBasis
}).strict();
const rotation = z.object({
  value: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]).refine((q) => Math.hypot(...q) > 1e-12),
  coordinateSpace: z.enum(['scene-meters', 'unknown']), quality, eventTimeUtcMs: time, sourceKind, timeBasis
}).strict();
const checkpointDevice = z.object({
  entityId: z.string().uuid().nullable(), state: scalar.optional(), position: position.optional(), rotation: rotation.optional()
}).strict();
const statePayload = z.object({ value: JsonValueSchema }).strict();
const coordinateSpace = z.enum(['scene-meters', 'unknown']).default('unknown');
const positionPayload = position.pick({ value: true, coordinateSpace: true }).extend({ coordinateSpace }).strict();
const rotationPayload = rotation.pick({ value: true, coordinateSpace: true }).extend({ coordinateSpace }).strict();
const qualityPayload = z.object({ status: quality, reason: z.string().optional() }).strict();
const alarmPayload = z.object({ active: z.boolean(), severity: z.enum(['warning', 'error']).optional(), code: z.string().min(1).max(300), message: z.string().max(2000).optional() }).strict();

export interface HistoricalField<T> {
  value: T;
  quality: 'recorded' | 'unknown' | 'invalid' | 'conflict';
  sourceKind: HistoryEvent['sourceKind'];
  eventTimeUtcMs: number;
  timeBasis?: 'source' | 'received';
  effectiveFromUtcMs: number;
  sourceId: string | null;
  entityId: string | null;
  sceneVersionId: string | null;
  coordinateSpace?: 'scene-meters' | 'unknown';
  interpolated?: boolean;
}

export interface ReconstructHistoryOptions {
  interpolate?: boolean;
}

export interface HistoricalDevice {
  deviceId: string;
  sourceKind: HistoryEvent['sourceKind'];
  sourceId: string | null;
  entityId: string | null;
  state?: HistoricalField<JsonValue>;
  position?: HistoricalField<[number, number, number]>;
  rotation?: HistoricalField<[number, number, number, number]>;
  presence?: HistoricalField<boolean>;
  alarm?: HistoricalField<JsonValue>;
  dataQuality?: HistoricalField<'recorded' | 'unknown' | 'invalid'>;
}

export interface HistoricalState {
  devices: HistoricalDevice[];
  checkpoint: HistoryCheckpoint | null;
  invalidCheckpointEntries: number;
  coverage: 'recorded' | 'gap' | 'unknown';
  version: SceneVersionRecord | null;
  versionMissingReason: string | null;
}

export interface HistoryReplayInput {
  events: HistoryEvent[];
  checkpoints: HistoryCheckpoint[];
  versions: SceneVersionRecord[];
  coverageStatus: HistoryPage['coverageStatus'];
  coverage: HistoryPage['coverage'];
  gaps: HistoryPage['gaps'];
  versionAvailable(version: SceneVersionRecord): boolean;
}

export function historyBaselineWarning(checkpoint: HistoryCheckpoint | null, invalidEntries: number): string {
  if (!checkpoint) return '当前时点没有可确认的设备基准；未记录字段为未知，场景默认位置不代表历史设备位置。';
  if (invalidEntries > 0) return `设备基准包含 ${invalidEntries} 条无法解析的设备状态；缺失、过期或未确认字段为未知，场景默认位置不代表历史设备位置。`;
  if (checkpoint.quality === 'partial') return '设备基准不完整；未记录字段为未知，场景默认位置不代表历史设备位置。';
  return '已读取设备基准；缺失、过期或未确认字段仍为未知，场景默认位置不代表这些设备的历史位置。';
}

export function historyCoverageAt(input: HistoryReplayInput, timestamp: number): HistoricalState['coverage'] {
  if (input.gaps.some((range) => range.startUtcMs <= timestamp && timestamp < range.endUtcMsExclusive)) return 'gap';
  if (input.coverageStatus !== 'unknown' && input.coverage.some((range) => range.startUtcMs <= timestamp && timestamp < range.endUtcMsExclusive)) return 'recorded';
  return 'unknown';
}

export function fieldIsCurrent(input: HistoryReplayInput, field: HistoricalField<unknown>, timestamp: number, deviceId?: string): boolean {
  if (field.timeBasis === 'received' || field.quality !== 'recorded' || field.sourceKind === 'unverified' || field.effectiveFromUtcMs > timestamp || field.eventTimeUtcMs > timestamp) return false;
  if (field.eventTimeUtcMs === timestamp && field.effectiveFromUtcMs <= timestamp) return historyCoverageAt(input, timestamp) !== 'gap';
  if (!deviceId || !field.sceneVersionId || !field.entityId) return false;
  const version = input.versions.find((item) => item.sceneVersionId === field.sceneVersionId);
  const bindings = version?.scene.mqtt.bindings.filter((binding) => binding.deviceId === deviceId && binding.entityId === field.entityId) ?? [];
  const ttlMs = bindings.length === 1 ? bindings[0].ttlMs : null;
  if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0 || timestamp - field.eventTimeUtcMs >= ttlMs) return false;
  return input.coverageStatus !== 'unknown' &&
    input.coverage.some((range) => range.startUtcMs <= field.effectiveFromUtcMs && timestamp < range.endUtcMsExclusive) &&
    !input.gaps.some((range) => range.startUtcMs <= timestamp && range.endUtcMsExclusive > field.effectiveFromUtcMs);
}

export function historicalGeneratorModels(
  input: HistoryReplayInput, version: SceneVersionRecord, entity: SceneEntity, devices: HistoricalDevice[], timestamp: number
): GeneratedModel[] {
  if (entity.kind !== 'model-generator' || devices.length !== 1) return [];
  const device = devices[0];
  const field = device.state;
  if (!device.sourceId || !field || field.entityId !== entity.entityId || field.sceneVersionId !== version.sceneVersionId ||
      !fieldIsCurrent(input, field, timestamp, device.deviceId)) return [];
  if (device.dataQuality && (device.dataQuality.value !== 'recorded' || !fieldIsCurrent(input, device.dataQuality, timestamp, device.deviceId))) return [];
  if (device.presence && (!device.presence.value || !fieldIsCurrent(input, device.presence, timestamp, device.deviceId))) return [];
  const bindings = version.scene.mqtt.bindings.filter((binding) => binding.entityId === entity.entityId && binding.deviceId === device.deviceId);
  if (bindings.length !== 1 || !bindings[0].statePath || bindings[0].coordinateSpace !== 'scene-meters') return [];
  return parseGeneratorSnapshot(entity.parameters, field.value);
}

function entityFor(event: HistoryEvent, version: SceneVersionRecord | null): string | null {
  if (!version || event.sceneVersionId !== version.sceneVersionId) return null;
  if (event.entityId) return version.scene.entities.some((entity) => entity.entityId === event.entityId) ? event.entityId : null;
  const matches = new Set(version.scene.mqtt.bindings.filter((binding) => binding.deviceId === event.deviceId).map((binding) => binding.entityId));
  return matches.size === 1 ? [...matches][0] : null;
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t
  ];
}

function slerpQuat(a: Quat, b: Quat, t: number): Quat {
  const lenA = Math.hypot(...a) || 1;
  const lenB = Math.hypot(...b) || 1;
  const ax = a[0] / lenA;
  const ay = a[1] / lenA;
  const az = a[2] / lenA;
  const aw = a[3] / lenA;
  let bx = b[0] / lenB;
  let by = b[1] / lenB;
  let bz = b[2] / lenB;
  let bw = b[3] / lenB;
  let dot = ax * bx + ay * by + az * bz + aw * bw;
  if (dot < 0) {
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
    dot = -dot;
  }
  if (dot > 0.9995) {
    const rx = ax + (bx - ax) * t;
    const ry = ay + (by - ay) * t;
    const rz = az + (bz - az) * t;
    const rw = aw + (bw - aw) * t;
    const norm = Math.hypot(rx, ry, rz, rw) || 1;
    return [rx / norm, ry / norm, rz / norm, rw / norm];
  }
  const theta0 = Math.acos(Math.min(1, Math.max(-1, dot)));
  const sinTheta0 = Math.sin(theta0);
  const s0 = Math.sin((1 - t) * theta0) / sinTheta0;
  const s1 = Math.sin(t * theta0) / sinTheta0;
  const rx = s0 * ax + s1 * bx;
  const ry = s0 * ay + s1 * by;
  const rz = s0 * az + s1 * bz;
  const rw = s0 * aw + s1 * bw;
  const norm = Math.hypot(rx, ry, rz, rw) || 1;
  return [rx / norm, ry / norm, rz / norm, rw / norm];
}

export function reconstructHistory(input: HistoryReplayInput, timestamp: number, options?: ReconstructHistoryOptions): HistoricalState {
  const matches = input.versions.filter((version) => version.effectiveFromUtcMs <= timestamp &&
    (version.effectiveToUtcMs === null || timestamp < version.effectiveToUtcMs));
  const version = matches.length === 1 ? matches[0] : null;
  const versionMissingReason = !version ? (matches.length ? '历史场景版本区间冲突' : '此时点缺少历史场景版本') :
    !input.versionAvailable(version) ? '历史场景版本所需资源缺失' : null;
  const checkpoint = [...input.checkpoints].reverse().find((item) => item.timeUtcMs <= timestamp &&
    (!version || item.sceneVersionId === version.sceneVersionId)) ?? null;
  const devices = new Map<string, HistoricalDevice>();
  const entityConflicts = new Set<string>();
  let invalidCheckpointEntries = 0;
  if (checkpoint) {
    for (const [deviceId, raw] of Object.entries(checkpoint.state)) {
      const parsed = checkpointDevice.safeParse(raw);
      if (!parsed.success) { invalidCheckpointEntries++; continue; }
      const item = parsed.data;
      const entityId = version && checkpoint.sceneVersionId === version.sceneVersionId &&
        item.entityId && version.scene.entities.some((entity) => entity.entityId === item.entityId) ? item.entityId : null;
      const make = <T>(field: { value: T; quality: HistoryEvent['quality']; eventTimeUtcMs: number; sourceKind: HistoryEvent['sourceKind']; timeBasis?: 'source' | 'received'; coordinateSpace?: 'scene-meters' | 'unknown' }): HistoricalField<T> => ({
        ...field, effectiveFromUtcMs: checkpoint.timeUtcMs, sourceId: null,
        entityId, sceneVersionId: checkpoint.sceneVersionId, quality: field.quality
      });
      const getDevice = (kind: HistoryEvent['sourceKind']): HistoricalDevice => {
        const key = JSON.stringify([kind, null, deviceId]);
        let device = devices.get(key);
        if (!device) { device = { deviceId, sourceKind: kind, sourceId: null, entityId }; devices.set(key, device); }
        return device;
      };
      if (item.state) getDevice(item.state.sourceKind).state = make(item.state);
      if (item.position) getDevice(item.position.sourceKind).position = make(item.position);
      if (item.rotation) getDevice(item.rotation.sourceKind).rotation = make(item.rotation);
      if (!item.state && !item.position && !item.rotation) getDevice('unverified');
    }
  }
  const assign = <K extends 'state' | 'position' | 'rotation' | 'presence' | 'alarm' | 'dataQuality'>(device: HistoricalDevice, key: K, field: NonNullable<HistoricalDevice[K]>): void => {
    const prior = device[key] as HistoricalField<unknown> | undefined;
    const next = field as HistoricalField<unknown>;
    if (prior && prior.eventTimeUtcMs > next.eventTimeUtcMs) return;
    if (prior && prior.eventTimeUtcMs === next.eventTimeUtcMs) {
      if (prior.quality === 'conflict' || JSON.stringify(prior.value) !== JSON.stringify(next.value)) next.quality = 'conflict';
      else if (prior.sourceId && next.sourceId) next.quality = 'unknown';
    }
    (device as unknown as Record<string, unknown>)[key] = next;
  };
  for (const event of input.events) {
    if (event.eventTimeUtcMs > timestamp) break;
    const deviceKey = JSON.stringify([event.sourceKind, event.sourceId, event.deviceId]);
    let device = devices.get(deviceKey);
    if (!device) { device = { deviceId: event.deviceId, sourceKind: event.sourceKind, sourceId: event.sourceId, entityId: null }; devices.set(deviceKey, device); }
    const entityId = entityFor(event, version);
    if (entityId && device.entityId && device.entityId !== entityId) {
      device.entityId = null;
      entityConflicts.add(deviceKey);
    } else if (entityId && !entityConflicts.has(deviceKey)) device.entityId = entityId;
    const fieldBase = {
      quality: event.quality === 'invalid' ? 'invalid' as const :
        checkpoint && event.eventTimeUtcMs <= checkpoint.timeUtcMs ? 'unknown' as const : event.quality,
      sourceKind: event.sourceKind, eventTimeUtcMs: event.eventTimeUtcMs, timeBasis: event.timeBasis ?? 'source',
      effectiveFromUtcMs: event.eventTimeUtcMs, sourceId: event.sourceId,
      entityId, sceneVersionId: event.sceneVersionId
    };
    if (event.kind === 'state') {
      const parsed = statePayload.safeParse(event.payload);
      if (!parsed.success) { if (device.state) device.state.quality = 'invalid'; continue; }
      assign(device, 'state', { ...fieldBase, value: parsed.data.value });
    } else if (event.kind === 'alarm') {
      assign(device, 'alarm', { ...fieldBase, quality: alarmPayload.safeParse(event.payload).success ? fieldBase.quality : 'unknown', value: event.payload });
    } else if (event.kind === 'spawn' || event.kind === 'despawn') {
      let valid = !!event.entityId && event.entityId === entityId;
      if (event.kind === 'spawn') {
        const payload = event.payload;
        const assetId = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload.assetId : null;
        const entity = version?.scene.entities.find((item) => item.entityId === event.entityId);
        valid = valid && typeof assetId === 'string' && entity?.assetId === assetId &&
          !!version?.assets.some((asset) => asset.assetId === assetId) && !!version && input.versionAvailable(version);
      }
      assign(device, 'presence', { ...fieldBase, quality: valid ? fieldBase.quality : 'unknown', entityId: valid ? entityId : null, value: event.kind === 'spawn' });
    } else if (event.kind === 'quality') {
      const parsed = qualityPayload.safeParse(event.payload);
      const value = parsed.success ? parsed.data.status : 'invalid';
      assign(device, 'dataQuality', { ...fieldBase, quality: parsed.success ? fieldBase.quality : 'invalid', value });
      if (value !== 'recorded') {
        for (const field of [device.state, device.position, device.rotation, device.alarm, device.presence]) {
          if (field && field.eventTimeUtcMs <= event.eventTimeUtcMs) field.quality = value;
        }
      }
    } else if (event.kind === 'position' || event.kind === 'rotation') {
      const schema = event.kind === 'position' ? positionPayload : rotationPayload;
      const parsed = schema.safeParse(event.payload);
      if (!parsed.success) {
        const prior = event.kind === 'position' ? device.position : device.rotation;
        if (prior) prior.quality = 'invalid';
        continue;
      }
      if (event.kind === 'position') assign(device, 'position', { ...fieldBase, ...parsed.data } as HistoricalField<[number, number, number]>);
      else assign(device, 'rotation', { ...fieldBase, ...parsed.data } as HistoricalField<[number, number, number, number]>);
    }
  }
  const observations = new Map<string, HistoricalField<unknown>[]>();
  for (const device of devices.values()) {
    for (const key of ['state', 'position', 'rotation', 'presence', 'alarm', 'dataQuality'] as const) {
      const field = device[key];
      if (!field) continue;
      const identity = JSON.stringify([device.sourceKind, device.deviceId, key, field.eventTimeUtcMs]);
      const group = observations.get(identity) ?? [];
      group.push(field);
      observations.set(identity, group);
    }
  }
  for (const group of observations.values()) {
    if (group.length > 1 && new Set(group.map((field) => JSON.stringify(field.value))).size > 1) {
      for (const field of group) field.quality = 'conflict';
    }
  }
  const coverage = historyCoverageAt(input, timestamp);
  if (options?.interpolate === true && version && !versionMissingReason && coverage === 'recorded' && input.coverageStatus !== 'unknown') {
    for (const device of devices.values()) {
      if (device.sourceKind === 'unverified' || device.sourceId === null) continue;
      if (device.dataQuality && (device.dataQuality.value !== 'recorded' || !fieldIsCurrent(input, device.dataQuality, timestamp, device.deviceId))) {
        continue;
      }
      for (const kind of ['position', 'rotation'] as const) {
        const prev = device[kind];
        if (!prev || prev.quality !== 'recorded' || prev.timeBasis === 'received' || prev.sourceKind === 'unverified' ||
            prev.coordinateSpace !== 'scene-meters' || prev.sceneVersionId !== version.sceneVersionId ||
            !prev.entityId || prev.eventTimeUtcMs >= timestamp || !fieldIsCurrent(input, prev, timestamp, device.deviceId)) {
          continue;
        }
        const bindings = version.scene.mqtt.bindings.filter((binding) => binding.deviceId === device.deviceId && binding.entityId === prev.entityId);
        const ttlMs = bindings.length === 1 ? bindings[0].ttlMs : null;
        if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) continue;

        let nextEventTime: number | null = null;
        const nextMatches: HistoryEvent[] = [];
        const otherSourceEventTimes = new Set<number>();
        let degraded = false;
        for (const event of input.events) {
          if (event.eventTimeUtcMs <= prev.eventTimeUtcMs) continue;
          if (nextEventTime !== null && event.eventTimeUtcMs > nextEventTime) break;
          if (event.sourceKind !== device.sourceKind || event.deviceId !== device.deviceId) continue;
          if (event.kind === 'quality') {
            const parsedQuality = qualityPayload.safeParse(event.payload);
            if (!parsedQuality.success || parsedQuality.data.status !== 'recorded' || event.quality !== 'recorded') {
              degraded = true;
              break;
            }
          }
          if (event.eventTimeUtcMs <= timestamp) continue;
          if (event.kind === kind) {
            if (event.sourceId === device.sourceId) {
              if (nextEventTime === null) nextEventTime = event.eventTimeUtcMs;
              if (event.eventTimeUtcMs === nextEventTime) nextMatches.push(event);
            } else {
              otherSourceEventTimes.add(event.eventTimeUtcMs);
            }
          }
        }
        if (degraded || nextMatches.length !== 1 || nextEventTime === null || otherSourceEventTimes.has(nextEventTime)) continue;
        const next = nextMatches[0];
        if (next.quality !== 'recorded' || next.timeBasis === 'received' || next.sourceKind === 'unverified' ||
            next.sceneVersionId !== version.sceneVersionId || entityFor(next, version) !== prev.entityId) {
          continue;
        }
        if (next.eventTimeUtcMs - prev.eventTimeUtcMs > ttlMs) continue;
        const continuous = input.coverage.some((range) => range.startUtcMs <= prev.effectiveFromUtcMs && next.eventTimeUtcMs < range.endUtcMsExclusive) &&
          !input.gaps.some((gap) => gap.startUtcMs <= next.eventTimeUtcMs && gap.endUtcMsExclusive > prev.effectiveFromUtcMs);
        if (!continuous) continue;
        const alpha = (timestamp - prev.eventTimeUtcMs) / (next.eventTimeUtcMs - prev.eventTimeUtcMs);
        if (!(alpha > 0 && alpha < 1)) continue;

        if (kind === 'position') {
          const parsedNext = positionPayload.safeParse(next.payload);
          if (!parsedNext.success || parsedNext.data.coordinateSpace !== 'scene-meters') continue;
          device.position = { ...prev, value: lerpVec3(prev.value as Vec3, parsedNext.data.value, alpha), interpolated: true };
        } else {
          const parsedNext = rotationPayload.safeParse(next.payload);
          if (!parsedNext.success || parsedNext.data.coordinateSpace !== 'scene-meters') continue;
          device.rotation = { ...prev, value: slerpQuat(prev.value as Quat, parsedNext.data.value, alpha), interpolated: true };
        }
      }
    }
  }
  return { devices: [...devices.values()], checkpoint, invalidCheckpointEntries, coverage, version, versionMissingReason };
}

export function sceneForReplay(version: SceneVersionRecord): SceneDocument {
  return version.scene;
}
