import { pathSegments, valueAt } from '../../../shared/mqtt-fields';
import type { JsonValue } from '../../../shared/types';

export type { JsonValue } from '../../../shared/types';

export interface JsonLimits {
  maxDepth?: number;
  maxNodes?: number;
  maxBytes?: number;
}

const blockedKeys = new Set(['__proto__', 'prototype', 'constructor']);
const defaults = { maxDepth: 64, maxNodes: 100_000, maxBytes: 1024 * 1024 };

/** 仅接受普通 JSON 数据，返回与输入完全隔离的副本。 */
export function copyJson(input: unknown, limits: JsonLimits = {}): JsonValue {
  const options = { ...defaults, ...limits };
  for (const limit of Object.values(options)) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('JSON 限制必须是正整数。');
  }
  let nodes = 0;
  const ancestors = new Set<object>();
  const copy = (value: unknown, depth: number): JsonValue => {
    if (++nodes > options.maxNodes || depth > options.maxDepth) throw new Error('JSON 数据过大或嵌套过深。');
    if (typeof value === 'string' && value.length > options.maxBytes) throw new Error('JSON 字符串超过大小限制。');
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'object' || value === null) throw new Error('数据包含非 JSON 值。');
    if (ancestors.has(value)) throw new Error('JSON 数据不能包含循环引用。');
    const array = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) throw new Error('数据必须是普通 JSON 对象或数组。');
    ancestors.add(value);
    try {
      const descriptors = Object.getOwnPropertyDescriptors(value);
      if (Object.getOwnPropertySymbols(value).length) throw new Error('JSON 数据不能包含 symbol 属性。');
      if (array) {
        const result: JsonValue[] = [];
        for (let i = 0; i < (value as unknown[]).length; i += 1) {
          const descriptor = descriptors[String(i)];
          if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) throw new Error('JSON 数组不能包含空项或访问器。');
          result.push(copy(descriptor.value, depth + 1));
        }
        if (Object.keys(descriptors).some(key => key !== 'length' && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= result.length))) throw new Error('JSON 数组不能包含额外属性。');
        return result;
      }
      const result: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
      for (const [key, descriptor] of Object.entries(descriptors)) {
        if (key.length > options.maxBytes) throw new Error('JSON 对象键超过大小限制。');
        if (blockedKeys.has(key)) throw new Error('JSON 数据包含不安全的对象键。');
        if (!descriptor.enumerable || !('value' in descriptor)) throw new Error('JSON 对象不能包含隐藏属性或访问器。');
        result[key] = copy(descriptor.value, depth + 1);
      }
      return result;
    } finally {
      ancestors.delete(value);
    }
  };
  const result = copy(input, 0);
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength > options.maxBytes) throw new Error('JSON 数据超过大小限制。');
  return result;
}

/** 路径只支持 mqtt-fields 的点路径、数组下标和 JSON Pointer；缺失字段报错。 */
export function readJsonPath(input: JsonValue, path: string): JsonValue {
  pathSegments(path);
  const value = valueAt(input, path);
  if (value === undefined) throw new Error(`JSON 字段不存在：${path}`);
  return copyJson(value);
}

export type FieldMapping = Readonly<Record<string, string>>;

/** 将输出字段名映射到输入路径，不执行表达式。 */
export function mapJsonFields(input: unknown, fields: FieldMapping, limits?: JsonLimits): JsonValue {
  const data = copyJson(input, limits);
  const safeFields = copyJson(fields, limits);
  if (!safeFields || Array.isArray(safeFields) || typeof safeFields !== 'object') throw new Error('字段映射必须是对象。');
  const result: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
  for (const [key, path] of Object.entries(safeFields)) {
    if (typeof path !== 'string') throw new Error(`字段映射路径必须是字符串：${key}`);
    const value = valueAt(data, path);
    if (value === undefined) throw new Error(`JSON 字段不存在：${path}`);
    result[key] = value;
  }
  return copyJson(result, limits);
}
