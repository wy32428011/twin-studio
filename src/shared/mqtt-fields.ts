import { ApplicationError } from './errors';
import { ModelGeneratorParametersSchema } from './schema';
import type { GeneratedModel } from './engine';
import type { DeviceBinding, JsonValue, Quat, Vec3 } from './types';

const blocked = new Set(['__proto__', 'prototype', 'constructor']);
const PATH_CACHE_LIMIT = 2048;
const pathCache = new Map<string, readonly string[]>();

export function validTopicFilter(filter: string): boolean {
  if (!filter || new TextEncoder().encode(filter).byteLength > 1000 || filter.includes('\0')) return false;
  const parts = filter.split('/');
  return parts.every((part, index) => (!part.includes('#') || (part === '#' && index === parts.length - 1)) && (!part.includes('+') || part === '+'));
}

export function matchesTopic(filter: string, topic: string): boolean {
  if (topic.startsWith('$') && (filter.startsWith('#') || filter.startsWith('+'))) return false;
  const parts = filter.split('/');
  const levels = topic.split('/');
  for (let index = 0; index < parts.length; index += 1) {
    if (parts[index] === '#') return true;
    if (index >= levels.length || (parts[index] !== '+' && parts[index] !== levels[index])) return false;
  }
  return parts.length === levels.length;
}

export function pathSegments(expression: string): readonly string[] {
  if (!expression || expression.length > 300) throw new ApplicationError('MQTT_INVALID_PATH', '设备字段路径为空或过长。');
  const cached = pathCache.get(expression);
  if (cached) return cached;
  const value = expression.startsWith('$.') ? expression.slice(2) : expression;
  const segments = value.startsWith('/')
    ? value.slice(1).split('/').map((part) => {
      if (/~(?:[^01]|$)/.test(part)) throw new ApplicationError('MQTT_INVALID_PATH', 'JSON Pointer 转义无效。');
      return part.replace(/~1/g, '/').replace(/~0/g, '~');
    })
    : value.replace(/\[(\d+)\]/g, '.$1').split('.');
  if (segments.length > 32 || segments.some((part) => !part || blocked.has(part) || /[\u0000-\u001f]/.test(part))) {
    throw new ApplicationError('MQTT_INVALID_PATH', '设备字段路径无效。');
  }
  const frozen = Object.freeze(segments);
  if (pathCache.size >= PATH_CACHE_LIMIT) pathCache.clear();
  pathCache.set(expression, frozen);
  return frozen;
}

export function valueAt(payload: JsonValue, expression: string): JsonValue | undefined {
  let current: JsonValue | undefined = payload;
  for (const part of pathSegments(expression)) {
    if (!current || typeof current !== 'object' || !Object.prototype.hasOwnProperty.call(current, part)) return undefined;
    current = (current as Record<string, JsonValue>)[part];
  }
  return current;
}

export function parsePayload(data: Uint8Array): JsonValue {
  if (data.byteLength > 1024 * 1024) throw new ApplicationError('MQTT_MESSAGE_TOO_LARGE', 'MQTT 消息超过大小限制。');
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) as unknown; }
  catch { throw new ApplicationError('MQTT_INVALID_MESSAGE', 'MQTT 消息不是有效的 UTF-8 JSON。'); }
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const entry = pending.pop()!;
    if (++count > 100_000 || entry.depth > 64) throw new ApplicationError('MQTT_MESSAGE_TOO_COMPLEX', 'MQTT 消息结构过大或嵌套过深。');
    if (entry.value && typeof entry.value === 'object') {
      if (Array.isArray(entry.value)) {
        for (const child of entry.value) pending.push({ value: child, depth: entry.depth + 1 });
      } else {
        for (const [key, child] of Object.entries(entry.value)) {
          if (blocked.has(key)) throw new ApplicationError('MQTT_INVALID_MESSAGE', 'MQTT 消息包含不安全的对象键。');
          pending.push({ value: child, depth: entry.depth + 1 });
        }
      }
    }
  }
  return value as JsonValue;
}

export function eventTimestamp(value: JsonValue | undefined, format: DeviceBinding['timestampFormat']): number | null {
  if (format === 'iso-utc') {
    if (typeof value !== 'string') return null;
    const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
    if (!parts || parts[3] === '-00:00') return null;
    const zone = parts[3];
    const hours = zone === 'Z' ? 0 : Number(zone.slice(1, 3));
    const minutes = zone === 'Z' ? 0 : Number(zone.slice(4, 6));
    if (hours > 14 || minutes > 59 || (hours === 14 && minutes !== 0)) return null;
    const offsetMinutes = zone === 'Z' ? 0 : (zone[0] === '+' ? 1 : -1) * (hours * 60 + minutes);
    const ms = Date.parse(value);
    if (!Number.isSafeInteger(ms)) return null;
    const local = new Date(ms + offsetMinutes * 60_000);
    if (!Number.isFinite(local.getTime())) return null;
    return local.toISOString() === `${parts[1]}.${(parts[2] ?? '').padEnd(3, '0')}Z` ? ms : null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const scaled = format === 'unix-s' ? value * 1000 : value;
  const ms = format === 'unix-s' ? Math.round(scaled) : scaled;
  return Number.isSafeInteger(ms) && Math.abs(ms) <= 8_640_000_000_000_000 ? ms : null;
}

export function scalar(value: JsonValue | undefined): string | undefined {
  if (typeof value === 'string' && value.length && value.length <= 300) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return undefined;
}

export interface MappedValues {
  eventTimeUtcMs: number | null;
  sourceEventId?: string;
  sourceSequence?: string;
  state?: JsonValue;
  position?: Vec3;
  rotationQuaternion?: Quat;
}

export function mapBinding(binding: DeviceBinding, payload: JsonValue): MappedValues {
  const time = binding.timestampPath ? eventTimestamp(valueAt(payload, binding.timestampPath), binding.timestampFormat) : null;
  const sourceEventId = binding.eventIdPath ? scalar(valueAt(payload, binding.eventIdPath)) : undefined;
  const sourceSequence = binding.sequencePath ? scalar(valueAt(payload, binding.sequencePath)) : undefined;
  if ((binding.eventIdPath && !sourceEventId) || (binding.sequencePath && !sourceSequence)) {
    throw new ApplicationError('MQTT_INVALID_MESSAGE', '消息中的事件 ID 或序号与绑定配置不匹配。');
  }
  const result: MappedValues = { eventTimeUtcMs: time, ...(sourceEventId ? { sourceEventId } : {}), ...(sourceSequence ? { sourceSequence } : {}) };
  if (binding.statePath) {
    const value = valueAt(payload, binding.statePath);
    if (value === undefined) throw new ApplicationError('MQTT_INVALID_MESSAGE', '消息缺少绑定的状态字段。');
    result.state = value;
  }
  for (const [kind, expression, length] of [['position', binding.positionPath, 3], ['rotation', binding.rotationPath, 4]] as const) {
    if (!expression) continue;
    const value = valueAt(payload, expression);
    if (!Array.isArray(value) || value.length !== length || value.some((part) => typeof part !== 'number' || !Number.isFinite(part)) ||
        (kind === 'rotation' && Math.hypot(...value as number[]) < 1e-12)) {
      throw new ApplicationError('MQTT_INVALID_MESSAGE', `消息中的${kind === 'position' ? '位置' : '旋转'}字段无效。`);
    }
    if (kind === 'position') result.position = value as Vec3;
    else result.rotationQuaternion = value as Quat;
  }
  return result;
}

export function parseGeneratorSnapshot(parameters: unknown, value: JsonValue): GeneratedModel[] {
  const config = ModelGeneratorParametersSchema.parse(parameters);
  for (const path of [config.idPath, config.positionPath, config.rotationPath, config.scalePath]) if (path) pathSegments(path);
  if (!Array.isArray(value)) throw new ApplicationError('GENERATOR_INVALID_SNAPSHOT', '生成器状态字段必须是对象数组快照。');
  if (value.length > config.maxInstances) throw new ApplicationError('GENERATOR_LIMIT', '生成器快照超过配置的实例数量上限。');
  const ids = new Set<string>();
  const tuple = (item: JsonValue, path: string, length: number, label: string): number[] => {
    const result = valueAt(item, path);
    if (!Array.isArray(result) || result.length !== length || result.some((part) => typeof part !== 'number' || !Number.isFinite(part))) {
      throw new ApplicationError('GENERATOR_INVALID_SNAPSHOT', `生成器快照中的${label}无效。`);
    }
    return result as number[];
  };
  return value.map((item) => {
    const id = scalar(valueAt(item, config.idPath));
    if (!id || !id.trim() || ids.has(id)) throw new ApplicationError('GENERATOR_INVALID_SNAPSHOT', '生成器快照中的实例编号缺失或重复。');
    ids.add(id);
    const position = tuple(item, config.positionPath, 3, '位置') as Vec3;
    const rotationQuaternion = config.rotationPath ? tuple(item, config.rotationPath, 4, '旋转') as Quat : [0, 0, 0, 1] as Quat;
    const scale = config.scalePath ? tuple(item, config.scalePath, 3, '缩放') as Vec3 : [1, 1, 1] as Vec3;
    if (Math.hypot(...rotationQuaternion) < 1e-12) throw new ApplicationError('GENERATOR_INVALID_SNAPSHOT', '生成器快照中的旋转四元数不能为零。');
    return { id, transform: { position, rotationQuaternion, scale } };
  });
}
