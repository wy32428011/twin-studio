import { sha256 } from '@noble/hashes/sha2';
import type { AssetResolver, SceneRuntimeApi } from '../shared/engine';
import type { JsonValue, ProjectAsset, SceneDocument, SceneEntity } from '../shared/types';
import { modelScriptValues, resolveModelParameters } from './capabilities';

const MAX_SCRIPT_BYTES = 64 * 1024;

export async function loadModelScript(asset: ProjectAsset, resolve: AssetResolver, signal: AbortSignal): Promise<string> {
  const entry = asset.files.find((file) => file.path === asset.entry);
  if (asset.kind !== 'script' || !/\.(?:js|mjs)$/i.test(asset.entry) || !entry || entry.size > MAX_SCRIPT_BYTES) {
    throw new Error('参数脚本资源无效或超过 64 KiB');
  }
  const boundedSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const response = await fetch(resolve(asset, asset.entry), { signal: boundedSignal, redirect: 'error', cache: 'no-store' });
  if (!response.ok || !response.body) throw new Error(`无法读取参数脚本（HTTP ${response.status}）`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > MAX_SCRIPT_BYTES || size > entry.size) throw new Error('参数脚本大小与资源清单不一致');
      chunks.push(item.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const digest = [...sha256(bytes)].map((value) => value.toString(16).padStart(2, '0')).join('');
  if (size !== entry.size || digest !== entry.sha256) throw new Error('参数脚本内容与资源清单不一致');
  let source: string;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('参数脚本不是有效的 UTF-8 文本'); }
  if (!/^﻿?\/\/ twin-studio:model-parameters-v1(?:\r?\n|$)/.test(source)) {
    throw new Error('脚本未声明 Twin Studio 参数脚本 v1；未知旧脚本不兼容');
  }
  return source;
}

export function runModelScript(
  source: string, parameters: Record<string, number | string | null>, message: JsonValue, signal: AbortSignal
): Promise<Record<string, number | string | null>> {
  if (signal.aborted) return Promise.reject(new DOMException('脚本执行已取消', 'AbortError'));
  const input = JSON.stringify({ parameters, message });
  if (input.length > 128 * 1024) return Promise.reject(new Error('脚本输入超过大小限制'));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./model-script.worker.ts', import.meta.url), { type: 'module' });
    let settled = false;
    const finish = (error?: Error, value?: Record<string, number | string | null>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      worker.terminate();
      if (error) reject(error);
      else resolve(value!);
    };
    const abort = () => finish(new DOMException('脚本执行已取消', 'AbortError'));
    const timer = setTimeout(() => finish(new Error('参数脚本超时，已终止')), 5000);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<{ ok: boolean; output?: string; message?: string }>) => {
      if (!event.data.ok || typeof event.data.output !== 'string') return finish(new Error(event.data.message ?? '参数脚本执行失败'));
      try {
        const value: unknown = JSON.parse(event.data.output);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('参数脚本返回值必须是对象');
        const entries = Object.entries(value);
        if (entries.length > 64 || entries.some(([key, item]) => !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key) ||
          ['constructor', 'prototype'].includes(key.toLowerCase()) ||
          !(item === null || typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item))))) {
          throw new Error('参数脚本返回了不受支持的字段或值');
        }
        finish(undefined, Object.fromEntries(entries) as Record<string, number | string | null>);
      } catch (error) { finish(error instanceof Error ? error : new Error('参数脚本返回值无效')); }
    };
    worker.onerror = () => finish(new Error('参数脚本解释器运行失败'));
    worker.onmessageerror = () => finish(new Error('参数脚本结果无法传输'));
    worker.postMessage({ source, input });
    if (signal.aborted) abort();
  });
}

export interface ModelScriptStatus {
  entityId: string;
  entityName: string;
  scriptName: string;
  sha256: string;
  authorized: boolean;
  state: 'disabled' | 'loading' | 'waiting' | 'running' | 'error';
  message: string;
}

interface ScriptEntry {
  entity: SceneEntity;
  script: ProjectAsset | undefined;
  model: ProjectAsset | undefined;
  source: string | null;
  status: ModelScriptStatus;
  version: number;
  lastKey: string | null;
  pending: { message: JsonValue; expiresAt: number; version: number } | null;
  timer: ReturnType<typeof setTimeout> | null;
  loading: AbortController | null;
  running: AbortController | null;
}

export class ModelScriptSession {
  private readonly entries = new Map<string, ScriptEntry>();
  private disposed = false;

  constructor(
    scene: SceneDocument, private readonly assets: ProjectAsset[], private readonly runtime: SceneRuntimeApi,
    private readonly resolve: AssetResolver, private readonly canApply: () => boolean,
    private readonly onChange: (statuses: ModelScriptStatus[]) => void
  ) {
    for (const entity of scene.entities) {
      const scriptId = entity.parameters.scriptAssetId;
      if (entity.kind !== 'model' || typeof scriptId !== 'string') continue;
      const script = assets.find((item) => item.assetId === scriptId && item.kind === 'script');
      const model = assets.find((item) => item.assetId === entity.assetId && item.kind === 'model');
      const file = script?.files.find((item) => item.path === script.entry);
      this.entries.set(entity.entityId, {
        entity: structuredClone(entity), script, model, source: null, version: 0, lastKey: null,
        pending: null, timer: null, loading: null, running: null,
        status: { entityId: entity.entityId, entityName: entity.name, scriptName: script?.name ?? '脚本资源不可用',
          sha256: file?.sha256 ?? '', authorized: false, state: 'disabled', message: '未授权，脚本不会运行。' }
      });
    }
  }

  statuses(): ModelScriptStatus[] { return [...this.entries.values()].map((entry) => ({ ...entry.status })); }
  private emit(): void { if (!this.disposed) this.onChange(this.statuses()); }

  async enable(entityId: string): Promise<void> {
    const entry = this.entries.get(entityId);
    if (this.disposed || !this.canApply() || !entry || !entry.script || !entry.model) throw new Error('模型或脚本资源不可用');
    if ([...this.entries.values()].filter((item) => item.source || item.loading).length >= 8 && !entry.source && !entry.loading) {
      throw new Error('同时授权的模型脚本不能超过 8 个');
    }
    this.disable(entityId);
    const version = ++entry.version;
    const controller = new AbortController();
    entry.loading = controller;
    entry.status = { ...entry.status, state: 'loading', authorized: false, message: '正在校验脚本内容。' };
    this.emit();
    try {
      const parameters = resolveModelParameters(entry.model, entry.entity.parameters.modelParameters, this.assets);
      if (!parameters.pack || parameters.incompatible.length) throw new Error('模型参数不可用或包含不兼容值');
      const source = await loadModelScript(entry.script, this.resolve, controller.signal);
      if (this.disposed || entry.version !== version) return;
      if (!this.canApply()) { this.disable(entityId); return; }
      entry.source = source;
      entry.status = { ...entry.status, state: 'waiting', authorized: true, message: '已授权，等待有效设备消息。' };
      this.emit();
    } catch (error) {
      if (this.disposed || entry.version !== version || controller.signal.aborted) return;
      entry.status = { ...entry.status, state: 'error', authorized: false, message: error instanceof Error ? error.message : '脚本校验失败' };
      this.emit();
      throw error;
    } finally {
      if (entry.loading === controller) entry.loading = null;
    }
  }

  disable(entityId: string): void {
    const entry = this.entries.get(entityId);
    if (!entry) return;
    entry.version++;
    entry.loading?.abort();
    entry.running?.abort();
    if (entry.timer) clearTimeout(entry.timer);
    entry.loading = null;
    entry.running = null;
    entry.timer = null;
    entry.pending = null;
    entry.source = null;
    entry.lastKey = null;
    if (this.canApply()) this.runtime.clearTransientModelParameters(entityId);
    entry.status = { ...entry.status, state: 'disabled', authorized: false, message: '未授权，脚本不会运行。' };
    this.emit();
  }

  update(entityId: string, message: JsonValue | null, expiresAt: number | null): void {
    const entry = this.entries.get(entityId);
    if (!entry?.source || this.disposed) return;
    if (!message || expiresAt === null || Date.now() >= expiresAt || !this.canApply()) {
      if (entry.lastKey !== null || entry.pending || entry.running || entry.timer) {
        entry.version++;
        entry.running?.abort();
        if (entry.timer) clearTimeout(entry.timer);
        entry.running = null;
        entry.timer = null;
        entry.pending = null;
        entry.lastKey = null;
        if (this.canApply()) this.runtime.clearTransientModelParameters(entityId);
        entry.status = { ...entry.status, state: 'waiting', message: '已授权，等待有效设备消息。' };
        this.emit();
      }
      return;
    }
    const key = JSON.stringify(message);
    if (key === entry.lastKey) return;
    entry.lastKey = key;
    entry.version++;
    entry.pending = { message, expiresAt, version: entry.version };
    this.schedule(entry);
  }

  private schedule(entry: ScriptEntry): void {
    if (entry.timer || entry.running || !entry.pending || !entry.source) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.run(entry);
    }, 250);
  }

  private async run(entry: ScriptEntry): Promise<void> {
    const task = entry.pending;
    const source = entry.source;
    const model = entry.model;
    if (!task || !source || !model || this.disposed || !this.canApply() || Date.now() >= task.expiresAt) return;
    entry.pending = null;
    const controller = new AbortController();
    entry.running = controller;
    entry.status = { ...entry.status, state: 'running', message: '正在受限环境中处理消息。' };
    this.emit();
    try {
      const baseline = resolveModelParameters(model, entry.entity.parameters.modelParameters, this.assets);
      if (!baseline.pack || baseline.incompatible.length) throw new Error('模型参数不可用或包含不兼容值');
      const changes = await runModelScript(source, Object.fromEntries(baseline.values), task.message, controller.signal);
      if (this.disposed || controller.signal.aborted || entry.version !== task.version || !this.canApply() || Date.now() >= task.expiresAt) return;
      const values = modelScriptValues(model, entry.entity.parameters.modelParameters, this.assets, changes);
      await this.runtime.setTransientModelParameters(entry.entity.entityId, values);
      if (this.disposed || controller.signal.aborted || entry.version !== task.version || !this.canApply() || Date.now() >= task.expiresAt) {
        if (this.canApply()) this.runtime.clearTransientModelParameters(entry.entity.entityId);
        return;
      }
      entry.status = { ...entry.status, state: 'waiting', message: '已应用当前有效消息的参数结果。' };
      this.emit();
    } catch (error) {
      if (!this.disposed && !controller.signal.aborted && entry.version === task.version) {
        if (this.canApply()) this.runtime.clearTransientModelParameters(entry.entity.entityId);
        entry.status = { ...entry.status, state: 'error', message: error instanceof Error ? error.message : '参数脚本执行失败' };
        this.emit();
      }
    } finally {
      if (entry.running === controller) entry.running = null;
      this.schedule(entry);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const id of this.entries.keys()) this.disable(id);
  }
}
