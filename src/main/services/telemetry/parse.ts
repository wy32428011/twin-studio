import { createHash, randomUUID } from 'node:crypto';
import { ApplicationError } from '../../../shared/errors';
import { MqttSettingsSchema } from '../../../shared/schema';
import { mapBinding, matchesTopic, pathSegments, scalar, validTopicFilter, valueAt } from '../../../shared/mqtt-fields';
import type { DeviceObservation, HistoryEvent, JsonValue, MqttSettings, Quat, Vec3 } from '../../../shared/types';

export { parsePayload } from '../../../shared/mqtt-fields';

export function validateSettings(raw: MqttSettings, mode: 'broker' | 'simulator'): MqttSettings {
  const settings = MqttSettingsSchema.parse(raw);
  if (settings.bindings.length > 1000 || settings.subscriptions.length > 1000) throw new ApplicationError('MQTT_LIMIT', '主题或设备绑定数量超过限制。');
  if (new Set(settings.bindings.map((binding) => binding.bindingId)).size !== settings.bindings.length) throw new ApplicationError('MQTT_INVALID_BINDING', '设备绑定 ID 重复。');
  if (mode === 'broker') {
    if (!settings.enabled) throw new ApplicationError('MQTT_DISABLED', '当前场景未启用 MQTT。');
    let url: URL;
    try { url = new URL(settings.url); } catch { throw new ApplicationError('MQTT_INVALID_URL', 'MQTT 地址无效。'); }
    if (!['mqtt:', 'mqtts:', 'ws:', 'wss:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) {
      throw new ApplicationError('MQTT_INVALID_URL', '只支持不包含凭据或查询参数的 mqtt、mqtts、ws、wss 地址。');
    }
    if (!settings.subscriptions.length || settings.subscriptions.some((topic) => !validTopicFilter(topic))) {
      throw new ApplicationError('MQTT_INVALID_TOPIC', '请至少配置一个有效的 MQTT 订阅主题。');
    }
  } else {
    if (!settings.simulator.enabled || !settings.simulator.deviceId || !validTopicFilter(settings.simulator.topic) || /[+#]/.test(settings.simulator.topic)) {
      throw new ApplicationError('MQTT_SIMULATOR_CONFIG', '模拟器需要启用、设备 ID 和具体主题；主题不能含通配符。');
    }
  }
  for (const binding of settings.bindings) {
    if (!binding.deviceId || !validTopicFilter(binding.topic)) throw new ApplicationError('MQTT_INVALID_BINDING', '设备绑定必须包含设备 ID 和有效主题。');
    for (const field of [binding.deviceIdPath, binding.statePath, binding.positionPath, binding.rotationPath, binding.timestampPath, binding.eventIdPath, binding.sequencePath]) {
      if (field) pathSegments(field);
    }
    if (!binding.statePath && !binding.positionPath && !binding.rotationPath) throw new ApplicationError('MQTT_INVALID_BINDING', '设备绑定至少需要一个状态、位置或旋转字段。');
  }
  return settings;
}

export interface NormalizedMessage { events: HistoryEvent[]; observations: DeviceObservation[]; eventTimeUtcMs: number | null; timeUnknown: boolean; mixedTimes: boolean; timeAhead: boolean; }

export function normalizeMessage(projectId: string, sceneId: string, sessionId: string, sourceKind: 'simulation' | 'unverified',
  sourceScope: string, settings: MqttSettings, topic: string, payload: JsonValue, receivedTimeUtcMs: number): NormalizedMessage {
  const matched = settings.bindings.filter((binding) => {
    if (!matchesTopic(binding.topic, topic)) return false;
    if (!binding.deviceIdPath) return true;
    return scalar(valueAt(payload, binding.deviceIdPath)) === binding.deviceId;
  });
  if (!matched.length) throw new ApplicationError('MQTT_UNBOUND_MESSAGE', '消息主题或设备 ID 没有匹配的绑定。');
  const events: HistoryEvent[] = [];
  const observations: DeviceObservation[] = [];
  let normalizedBytes = 0;
  let mappedValues = 0;
  const times: number[] = [];
  let timeUnknown = false;
  let timeAhead = false;
  for (const binding of matched) {
    const mapped = mapBinding(binding, payload);
    const time = mapped.eventTimeUtcMs;
    if (time === null) timeUnknown = true;
    else { times.push(time); if (time > receivedTimeUtcMs) timeAhead = true; }
    const sourceEventId = mapped.sourceEventId;
    const sourceSequence = mapped.sourceSequence;
    const values: { kind: 'state' | 'position' | 'rotation'; payload: JsonValue }[] = [];
    if (mapped.state !== undefined) values.push({ kind: 'state', payload: { value: mapped.state } });
    if (mapped.position) values.push({ kind: 'position', payload: { value: mapped.position, coordinateSpace: binding.coordinateSpace } });
    if (mapped.rotationQuaternion) values.push({ kind: 'rotation', payload: { value: mapped.rotationQuaternion, coordinateSpace: binding.coordinateSpace } });
    const sourceId = `${sourceKind}:${createHash('sha256').update(`${sourceScope}\0${topic}\0${binding.bindingId}`).digest('hex')}`;
    const observation: DeviceObservation = {
      projectId, sceneId, sessionId, bindingId: binding.bindingId, deviceId: binding.deviceId, entityId: binding.entityId,
      sourceId, sourceKind, topic, receivedTimeUtcMs, eventTimeUtcMs: time, coordinateSpace: binding.coordinateSpace
    };
    for (const value of values) {
      normalizedBytes += Buffer.byteLength(JSON.stringify(value.payload), 'utf8');
      if (++mappedValues > 1000 || normalizedBytes > 4 * 1024 * 1024) {
        throw new ApplicationError('MQTT_MESSAGE_TOO_COMPLEX', '单条 MQTT 消息映射出的设备观测过多或过大。');
      }
      const field = value.payload as { value: JsonValue };
      if (value.kind === 'state') observation.state = field.value;
      else if (value.kind === 'position') observation.position = field.value as Vec3;
      else observation.rotationQuaternion = field.value as Quat;
    }
    observations.push(observation);
    for (const value of values) {
      events.push({ eventId: randomUUID(), projectId, sceneId, sceneVersionId: null, sourceId, sourceKind,
        ...(sourceEventId ? { sourceEventId } : {}), ...(sourceSequence ? { sourceSequence } : {}),
        deviceId: binding.deviceId, entityId: binding.entityId, eventTimeUtcMs: time ?? receivedTimeUtcMs, receivedTimeUtcMs,
        timeBasis: time === null ? 'received' : 'source',
        kind: value.kind, payload: value.payload, quality: time === null || time > receivedTimeUtcMs ? 'unknown' : 'recorded' });
    }
  }
  const mixedTimes = times.some((time) => time !== times[0]);
  return { events, observations, timeUnknown, mixedTimes, timeAhead, eventTimeUtcMs: !timeUnknown && !mixedTimes ? times[0] : null };
}

function setPath(target: Record<string, JsonValue>, expression: string, value: JsonValue): void {
  const parts = pathSegments(expression);
  let current: Record<string, JsonValue> = target;
  for (const part of parts.slice(0, -1)) {
    const existing = current[part];
    if (existing === undefined) current[part] = {};
    if (!current[part] || typeof current[part] !== 'object' || Array.isArray(current[part])) throw new ApplicationError('MQTT_SIMULATOR_CONFIG', '模拟器绑定字段路径相互冲突。');
    current = current[part] as Record<string, JsonValue>;
  }
  const leaf = parts[parts.length - 1];
  if (current[leaf] !== undefined && JSON.stringify(current[leaf]) !== JSON.stringify(value)) throw new ApplicationError('MQTT_SIMULATOR_CONFIG', '模拟器绑定字段路径相互冲突。');
  current[leaf] = value;
}

export function simulatorPayload(settings: MqttSettings, sequence: number, now: number): JsonValue {
  const simulator = settings.simulator;
  const bindings = settings.bindings.filter((binding) => binding.deviceId === simulator.deviceId && matchesTopic(binding.topic, simulator.topic));
  if (!bindings.length) throw new ApplicationError('MQTT_SIMULATOR_CONFIG', '模拟设备和主题没有匹配的场景绑定。');
  const payload: Record<string, JsonValue> = {};
  for (const binding of bindings) {
    if (binding.deviceIdPath) setPath(payload, binding.deviceIdPath, binding.deviceId);
    if (binding.timestampPath) setPath(payload, binding.timestampPath, binding.timestampFormat === 'unix-ms' ? now : binding.timestampFormat === 'unix-s' ? now / 1000 : new Date(now).toISOString());
    if (binding.statePath) setPath(payload, binding.statePath, 'simulation');
    if (binding.positionPath) setPath(payload, binding.positionPath, [Math.sin(sequence / 10), 0, Math.cos(sequence / 10)]);
    if (binding.rotationPath) setPath(payload, binding.rotationPath, [0, 0, 0, 1]);
    if (binding.eventIdPath) setPath(payload, binding.eventIdPath, `sim-${sequence}`);
    if (binding.sequencePath) setPath(payload, binding.sequencePath, sequence);
  }
  return payload;
}
