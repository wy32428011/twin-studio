import { copyJson, mapJsonFields, readJsonPath } from './mapping';
import type { FieldMapping, JsonValue } from './mapping';

export type DataOrigin = 'static' | 'sample' | 'unverified' | 'simulation' | 'device' | 'business-api';
export type DataStatus = 'loading' | 'ready' | 'empty' | 'error';
export type TimeBasis = 'event' | 'received' | 'unknown';
export type Freshness = 'fresh' | 'stale' | 'unknown';
export type DataValidity = 'valid' | 'invalid' | 'conflicting' | 'unknown';
export type ConnectionStatus = 'unknown' | 'connecting' | 'connected' | 'disconnected' | 'error';

export type QueryMode = 'realtime' | 'history';
export interface QueryDefinition {
  source: string;
  query: string;
  /** 仅显式 realtime 参与实时过期判断；history 和未指定不推断。 */
  mode?: QueryMode;
  params?: JsonValue;
}

/** session 必须由调用方在身份变化时更换；不要传入凭据本身。 */
export interface RuntimeScope { project: string; session: string }
export interface AdapterContext { scope: RuntimeScope; signal: AbortSignal; timeCursorUtcMs?: number | null }
export interface AdapterResult {
  data: JsonValue;
  origin: DataOrigin;
  eventTimeUtcMs?: number | null;
  receivedTimeUtcMs?: number | null;
  timeBasis?: TimeBasis;
  validity?: DataValidity;
  /** 来源只能提示过期或未知，不能据此宣称数据新鲜。 */
  freshnessHint?: 'stale' | 'unknown';
  connection?: ConnectionStatus;
}
export interface AdapterObserver {
  next(result: AdapterResult): void;
  error(error: unknown): void;
  connection(status: ConnectionStatus): void;
}
export type Unsubscribe = () => void;
/** 实际连接、历史查询和协议由注入的 adapter 实现并自行管理。 */
export interface DataAdapter {
  snapshot(query: QueryDefinition, context: AdapterContext): Promise<AdapterResult> | AdapterResult;
  subscribe?(query: QueryDefinition, context: AdapterContext, observer: AdapterObserver): Unsubscribe | Promise<Unsubscribe>;
}
export interface DataState {
  status: DataStatus;
  data: JsonValue | null;
  origin: DataOrigin;
  eventTimeUtcMs: number | null;
  receivedTimeUtcMs: number | null;
  timeBasis: TimeBasis;
  freshness: Freshness;
  validity: DataValidity;
  connection: ConnectionStatus;
  error: string | null;
}
export type DataListener = (state: DataState) => void;
export interface QueryHandle {
  getState(): DataState;
  setQuery(query: QueryDefinition): void;
  release(): void;
}
export interface RuntimeOptions {
  scope: RuntimeScope;
  adapters: Readonly<Record<string, DataAdapter>>;
  /** 不配置时不推断数据新鲜度。 */
  staleAfterMs?: number;
  timeCursorUtcMs?: number | null;
}

interface Entry {
  key: string;
  query: QueryDefinition;
  controller: AbortController;
  generation: number;
  revision: number;
  references: number;
  listeners: Set<DataListener>;
  state: DataState;
  unsubscribe?: Unsubscribe;
  staleTimer?: ReturnType<typeof setTimeout>;
  freshnessHint?: 'stale' | 'unknown';
}

const origins: readonly DataOrigin[] = ['static', 'sample', 'unverified', 'simulation', 'device', 'business-api'];
const connections: readonly ConnectionStatus[] = ['unknown', 'connecting', 'connected', 'disconnected', 'error'];
const validities: readonly DataValidity[] = ['valid', 'invalid', 'conflicting', 'unknown'];
const timeBases: readonly TimeBasis[] = ['event', 'received', 'unknown'];
const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);
const timestamp = (value: number | null | undefined): number | null => {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || Math.abs(value) > 8_640_000_000_000_000) throw new Error('时间戳必须是有效的 UTC 毫秒。');
  return value;
};
const normalizeTimeCursor = (value: number | null | undefined): number | null => {
  if (value == null || typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (!Number.isSafeInteger(rounded) || Math.abs(rounded) > 8_640_000_000_000_000) return null;
  return rounded;
};

function canonical(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

function normalizeQuery(query: QueryDefinition): QueryDefinition {
  if (!query || typeof query.source !== 'string' || !query.source.trim() || typeof query.query !== 'string' || !query.query.trim()) throw new Error('数据源和查询标识不能为空。');
  if (query.mode !== undefined && query.mode !== 'realtime' && query.mode !== 'history') throw new Error('查询模式无效。');
  return { source: query.source, query: query.query, ...(query.mode === undefined ? {} : { mode: query.mode }), ...(query.params === undefined ? {} : { params: copyJson(query.params) }) };
}

function initialState(): DataState {
  return { status: 'loading', data: null, origin: 'unverified', eventTimeUtcMs: null, receivedTimeUtcMs: null, timeBasis: 'unknown', freshness: 'unknown', validity: 'unknown', connection: 'unknown', error: null };
}

export class DashboardDataRuntime {
  private readonly scope: RuntimeScope;
  private readonly adapters: Map<string, DataAdapter>;
  private readonly staleAfterMs?: number;
  private readonly entries = new Map<string, Entry>();
  private timeCursorUtcMs: number | null;
  private disposed = false;
  private nextGeneration = 0;

  constructor(options: RuntimeOptions) {
    if (!options.scope?.project?.trim() || !options.scope?.session?.trim()) throw new Error('必须指定项目和用户会话。');
    if (options.staleAfterMs !== undefined && (!Number.isFinite(options.staleAfterMs) || options.staleAfterMs < 0)) throw new Error('过期时间必须是非负毫秒数。');
    this.scope = { project: options.scope.project, session: options.scope.session };
    this.adapters = new Map(Object.entries(options.adapters));
    this.staleAfterMs = options.staleAfterMs;
    this.timeCursorUtcMs = normalizeTimeCursor(options.timeCursorUtcMs);
  }

  getTimeCursor(): number | null {
    return this.timeCursorUtcMs;
  }

  /** 更新历史回放时间游标并通知 history 模式监听器；不修改 query.params，也不中断实时订阅。 */
  setTimeCursor(utcMs: number | null): void {
    const next = normalizeTimeCursor(utcMs);
    if (this.timeCursorUtcMs === next) return;
    this.timeCursorUtcMs = next;
    if (this.disposed) return;
    for (const entry of this.entries.values()) {
      if (entry.query.mode === 'history') {
        this.notify(entry);
      }
    }
  }

  private key(query: QueryDefinition): string {
    return JSON.stringify([this.scope.project, this.scope.session, query.source, query.query, query.mode ?? null, query.params === undefined ? null : canonical(query.params), query.params !== undefined]);
  }

  private ttlFreshness(entry: Entry): Freshness {
    const state = entry.state;
    const when = state.timeBasis === 'event' ? state.eventTimeUtcMs : state.timeBasis === 'received' ? state.receivedTimeUtcMs : null;
    const age = when === null ? null : Date.now() - when;
    const eligible = entry.query.mode === 'realtime' && state.origin !== 'static' && state.origin !== 'sample';
    return !eligible || age === null || age < 0 || this.staleAfterMs === undefined ? 'unknown' : age > this.staleAfterMs ? 'stale' : 'fresh';
  }

  private view(entry: Entry): DataState {
    const state = entry.state;
    const ttl = this.ttlFreshness(entry);
    const freshness: Freshness = entry.freshnessHint === 'stale' || ttl === 'stale' ? 'stale' : entry.freshnessHint === 'unknown' ? 'unknown' : ttl;
    return { ...state, freshness, data: state.data === null ? null : copyJson(state.data) };
  }

  private scheduleStale(entry: Entry): void {
    if (entry.staleTimer !== undefined) clearTimeout(entry.staleTimer);
    entry.staleTimer = undefined;
    if (entry.freshnessHint === 'stale' || this.ttlFreshness(entry) !== 'fresh' || this.staleAfterMs === undefined) return;
    const when = entry.state.timeBasis === 'event' ? entry.state.eventTimeUtcMs : entry.state.receivedTimeUtcMs;
    if (when === null) return;
    const generation = entry.generation;
    // 超长 TTL 分段等待，避免 setTimeout 的 32 位上限导致立即触发。
    const delay = Math.min(2_147_483_647, Math.max(1, when + this.staleAfterMs - Date.now() + 1));
    entry.staleTimer = setTimeout(() => {
      entry.staleTimer = undefined;
      if (!this.active(entry, generation)) return;
      if (this.view(entry).freshness === 'stale') this.notify(entry);
      else this.scheduleStale(entry);
    }, delay);
  }

  private notify(entry: Entry): void {
    for (const listener of [...entry.listeners]) {
      if (!entry.listeners.has(listener)) continue;
      try { listener(this.view(entry)); } catch (error) { console.error('大屏数据监听器异常：', error); }
    }
  }

  private active(entry: Entry, generation: number): boolean {
    return !this.disposed && !entry.controller.signal.aborted && entry.generation === generation && this.entries.get(entry.key) === entry;
  }

  private accept(entry: Entry, result: AdapterResult): void {
    if (!result || !origins.includes(result.origin)) throw new Error('数据来源无效。');
    const data = copyJson(result.data);
    const eventTimeUtcMs = timestamp(result.eventTimeUtcMs);
    const receivedTimeUtcMs = timestamp(result.receivedTimeUtcMs);
    const timeBasis = result.timeBasis ?? 'unknown';
    const validity = result.validity ?? 'unknown';
    const connection = result.connection ?? entry.state.connection;
    if (!timeBases.includes(timeBasis) || !validities.includes(validity) || !connections.includes(connection)) throw new Error('数据状态元信息无效。');
    if (result.freshnessHint !== undefined && result.freshnessHint !== 'stale' && result.freshnessHint !== 'unknown') throw new Error('新鲜度提示无效。');
    if ((timeBasis === 'event' && eventTimeUtcMs === null) || (timeBasis === 'received' && receivedTimeUtcMs === null)) throw new Error('时间依据缺少对应的时间戳。');
    entry.freshnessHint = result.freshnessHint;
    entry.state = { status: data === null || (Array.isArray(data) && data.length === 0) ? 'empty' : 'ready', data, origin: result.origin, eventTimeUtcMs, receivedTimeUtcMs, timeBasis, freshness: 'unknown', validity, connection, error: null };
    entry.revision += 1;
    this.scheduleStale(entry);
    this.notify(entry);
  }

  private fail(entry: Entry, error: unknown): void {
    entry.revision += 1;
    entry.state = { ...entry.state, status: 'error', error: errorMessage(error) };
    this.notify(entry);
  }

  private acquire(queryInput: QueryDefinition): Entry {
    if (this.disposed) throw new Error('数据运行时已释放。');
    const query = normalizeQuery(queryInput);
    const key = this.key(query);
    const existing = this.entries.get(key);
    if (existing) { existing.references += 1; return existing; }
    const adapter = this.adapters.get(query.source);
    if (!adapter) throw new Error(`未注册数据源：${query.source}`);
    const entry: Entry = { key, query, controller: new AbortController(), generation: ++this.nextGeneration, revision: 0, references: 1, listeners: new Set(), state: initialState() };
    this.entries.set(key, entry);
    const generation = entry.generation;
    const active = () => this.active(entry, generation);
    // 订阅先于快照，以免快照期间漏掉推送；新推送不得被较旧快照覆盖。
    const context = (): AdapterContext => ({ scope: { ...this.scope }, signal: entry.controller.signal, timeCursorUtcMs: this.timeCursorUtcMs });
    const queryCopy = (): QueryDefinition => normalizeQuery(entry.query);
    const revision = entry.revision;
    try {
      if (adapter.subscribe) {
        const subscription = adapter.subscribe(queryCopy(), context(), {
          next: result => { if (active()) { try { this.accept(entry, result); } catch (error) { this.fail(entry, error); } } },
          error: error => { if (active()) this.fail(entry, error); },
          connection: status => {
            if (!active()) return;
            if (!connections.includes(status)) { this.fail(entry, new Error('连接状态无效。')); return; }
            if (entry.state.connection === status) return;
            entry.state = { ...entry.state, connection: status };
            this.notify(entry);
          },
        });
        Promise.resolve(subscription).then(unsubscribe => {
          if (typeof unsubscribe !== 'function') { if (active()) this.fail(entry, new Error('订阅必须返回退订函数。')); return; }
          if (active()) entry.unsubscribe = unsubscribe;
          else { try { unsubscribe(); } catch (error) { console.error('大屏数据退订失败：', error); } }
        }, error => { if (active()) this.fail(entry, error); });
      }
      Promise.resolve(adapter.snapshot(queryCopy(), context())).then(result => {
        if (active() && entry.revision === revision) { try { this.accept(entry, result); } catch (error) { this.fail(entry, error); } }
      }, error => { if (active() && entry.revision === revision) this.fail(entry, error); });
    } catch (error) { if (active()) this.fail(entry, error); }
    return entry;
  }

  private relinquish(entry: Entry): void {
    entry.references -= 1;
    if (entry.references > 0) return;
    this.entries.delete(entry.key);
    entry.generation += 1;
    if (entry.staleTimer !== undefined) clearTimeout(entry.staleTimer);
    entry.staleTimer = undefined;
    entry.controller.abort();
    entry.listeners.clear();
    if (entry.unsubscribe) { try { entry.unsubscribe(); } catch (error) { console.error('大屏数据退订失败：', error); } }
  }

  /** 每次调用创建一个引用；切换查询会释放旧引用。 */
  listen(query: QueryDefinition, listener: DataListener): QueryHandle {
    let entry = this.acquire(query);
    let released = false;
    const deliver: DataListener = state => listener(state);
    entry.listeners.add(deliver);
    try { deliver(this.view(entry)); } catch (error) { console.error('大屏数据监听器异常：', error); }
    return {
      getState: () => { if (released || this.disposed) throw new Error('查询引用已释放。'); return this.view(entry); },
      setQuery: next => {
        if (released || this.disposed) throw new Error('查询引用已释放。');
        const normalized = normalizeQuery(next);
        if (this.key(normalized) === entry.key) return;
        const replacement = this.acquire(normalized);
        entry.listeners.delete(deliver);
        this.relinquish(entry);
        entry = replacement;
        entry.listeners.add(deliver);
        try { deliver(this.view(entry)); } catch (error) { console.error('大屏数据监听器异常：', error); }
      },
      release: () => {
        if (released) return;
        released = true;
        if (this.disposed) return;
        entry.listeners.delete(deliver);
        this.relinquish(entry);
      },
    };
  }

  /** 单次请求与监听共享引用；取消仅释放此请求自己的引用。 */
  request(query: QueryDefinition, signal?: AbortSignal): Promise<DataState> {
    if (signal?.aborted) return Promise.reject(new Error('请求已取消。'));
    return new Promise((resolve, reject) => {
      let handle: QueryHandle | undefined;
      let finished = false;
      const finish = (state?: DataState) => {
        if (finished) return;
        finished = true;
        signal?.removeEventListener('abort', cancel);
        handle?.release();
        if (state) resolve(state); else reject(new Error('请求已取消。'));
      };
      const cancel = () => finish();
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        handle = this.listen(query, state => { if (state.status !== 'loading') finish(state); });
        if (finished) handle.release();
      } catch (error) {
        signal?.removeEventListener('abort', cancel);
        reject(error);
      }
    });
  }

  dispose(): void {
    if (this.disposed) return;
    // 先禁止重入和新查询，再通知等待中的请求并释放本运行时资源。
    this.disposed = true;
    for (const entry of this.entries.values()) this.fail(entry, new Error('数据运行时已释放。'));
    for (const entry of [...this.entries.values()]) { entry.references = 1; this.relinquish(entry); }
  }
}

export interface StaticAdapterOptions {
  origin?: 'static' | 'sample' | 'simulation' | 'unverified';
  /** 可按查询标识配置安全路径和字段映射；未配置时返回完整数据。 */
  queries?: Readonly<Record<string, { path?: string; fields?: FieldMapping }>>;
}

export function createStaticAdapter(input: unknown, options: StaticAdapterOptions = {}): DataAdapter {
  const data = copyJson(input);
  const origin = options.origin ?? 'static';
  if (!(['static', 'sample', 'simulation', 'unverified'] as const).includes(origin)) throw new Error('静态数据来源无效。');
  const configs = options.queries === undefined ? undefined : copyJson(options.queries);
  return {
    snapshot(query, context) {
      if (context.signal.aborted) throw new Error('请求已取消。');
      let value = copyJson(data);
      if (configs !== undefined) {
        if (!configs || Array.isArray(configs) || typeof configs !== 'object' || !Object.prototype.hasOwnProperty.call(configs, query.query)) throw new Error(`未定义静态查询：${query.query}`);
        const config = configs[query.query];
        if (!config || Array.isArray(config) || typeof config !== 'object') throw new Error('静态查询配置无效。');
        if (config.path !== undefined) {
          if (typeof config.path !== 'string') throw new Error('静态查询路径无效。');
          value = readJsonPath(value, config.path);
        }
        if (config.fields !== undefined) {
          if (!config.fields || Array.isArray(config.fields) || typeof config.fields !== 'object') throw new Error('静态字段映射无效。');
          value = mapJsonFields(value, config.fields as FieldMapping);
        }
      }
      return { data: value, origin, timeBasis: 'unknown', validity: 'unknown', connection: 'unknown' };
    },
  };
}
