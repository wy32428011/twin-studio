import type { TwinBridge } from '../../../../shared/bridge';
import type { HistoryPage, HistoryQuery, JsonValue, Result } from '../../../../shared/types';
import { copyJson, readJsonPath } from '../../../../ui/dashboard/data/mapping';
import type { AdapterContext, AdapterResult, ConnectionStatus, DataAdapter, QueryDefinition } from '../../../../ui/dashboard/data/runtime';
import type { LiveDevice, RealtimeState } from '../runtime/useRealtime';

/** session 是 DashboardDataRuntime 的身份会话，不是凭据；sourceSessionId 是观测所属的实时会话。 */
export interface DashboardLiveSnapshot {
  projectId: string;
  sceneId: string;
  session: string;
  sourceSessionId: string;
  simulationSessionId?: string | null;
  simulationActive?: boolean;
  status: RealtimeState['status'];
  devices: LiveDevice[];
}

export type DashboardLiveOwner = symbol;

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 1024) throw new Error(`${name} 必须是非空字符串。`);
  return value;
}

/** 仅保存当前所有者的快照；旧所有者清理时不能注销新所有者。 */
export class DashboardLiveSnapshotStore {
  private current: { owner: DashboardLiveOwner; snapshot: DashboardLiveSnapshot } | null = null;
  private listeners = new Set<() => void>();

  publish(owner: DashboardLiveOwner, snapshot: DashboardLiveSnapshot): void {
    if (typeof owner !== 'symbol') throw new Error('必须提供 owner token。');
    const projectId = requiredString(snapshot.projectId, 'projectId');
    const sceneId = requiredString(snapshot.sceneId, 'sceneId');
    const session = requiredString(snapshot.session, 'session');
    const sourceSessionId = requiredString(snapshot.sourceSessionId, 'sourceSessionId');
    const simulationSessionId =
      snapshot.simulationSessionId !== undefined && snapshot.simulationSessionId !== null
        ? requiredString(snapshot.simulationSessionId, 'simulationSessionId')
        : null;
    const simulationActive = Boolean(snapshot.simulationActive);
    if (!Array.isArray(snapshot.devices)) throw new Error('实时设备列表无效。');
    if (snapshot.status && (snapshot.status.projectId !== projectId || snapshot.status.sceneId !== sceneId)) throw new Error('实时连接状态不属于当前项目和场景。');
    // 筛除宿主状态切换期间尚未清空的旧观测，且不保留调用方的可变引用。
    const devices = snapshot.devices.filter(
      (item) =>
        item.observation.projectId === projectId &&
        item.observation.sceneId === sceneId &&
        (item.observation.sessionId === sourceSessionId ||
          (Boolean(simulationSessionId) && item.observation.sessionId === simulationSessionId))
    );
    const status = snapshot.status?.sessionId === sourceSessionId ? snapshot.status : null;
    const safe = copyJson({
      projectId,
      sceneId,
      session,
      sourceSessionId,
      simulationSessionId,
      simulationActive,
      status,
      devices
    }) as unknown as DashboardLiveSnapshot;
    this.current = { owner, snapshot: safe };
    this.notify();
  }

  unregister(owner: DashboardLiveOwner): void {
    if (this.current?.owner !== owner) return;
    this.current = null;
    this.notify();
  }

  getSnapshot(): DashboardLiveSnapshot | null {
    return this.current ? copyJson(this.current.snapshot) as unknown as DashboardLiveSnapshot : null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      if (!this.listeners.has(listener)) continue;
      try { listener(); } catch (error) { console.error('大屏实时快照监听失败：', error); }
    }
  }
}

function paramsOf(query: QueryDefinition, mode: 'realtime' | 'history', keys: string[]): Record<string, JsonValue> {
  if (query.mode !== undefined && query.mode !== mode) throw new Error(`查询模式必须为 ${mode}。`);
  const params = query.params;
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('query.params 必须是对象。');
  if (Object.keys(params).some(key => !keys.includes(key))) throw new Error('query.params 包含不支持的参数。');
  return params;
}

function scopedParams(query: QueryDefinition, context: AdapterContext, mode: 'realtime' | 'history', keys: string[]) {
  const params = paramsOf(query, mode, keys);
  const projectId = requiredString(context.scope.project, 'project');
  const sceneId = requiredString(params.sceneId, 'sceneId');
  requiredString(context.scope.session, 'session');
  if (context.signal.aborted) throw new Error('请求已取消。');
  return { params, projectId, sceneId };
}

function connectionOf(snapshot: DashboardLiveSnapshot): ConnectionStatus {
  const status = snapshot.status;
  if (status && status.sessionId === snapshot.sourceSessionId) {
    return status.state === 'reconnecting' ? 'connecting' : status.state;
  }
  if (snapshot.simulationActive) return 'connected';
  return 'unknown';
}

function liveResult(store: DashboardLiveSnapshotStore, query: QueryDefinition, context: AdapterContext): AdapterResult {
  const { params, projectId, sceneId } = scopedParams(query, context, 'realtime', ['sceneId', 'bindingId', 'deviceId', 'fieldPath']);
  const bindingId = requiredString(params.bindingId, 'bindingId');
  const deviceId = requiredString(params.deviceId, 'deviceId');
  const fieldPath = requiredString(params.fieldPath, 'fieldPath');
  const snapshot = store.getSnapshot();
  if (!snapshot || snapshot.projectId !== projectId || snapshot.sceneId !== sceneId || snapshot.session !== context.scope.session) throw new Error('当前身份、项目和场景没有已发布的活动实时会话。');
  const candidates = snapshot.devices.filter(item => item.observation.bindingId === bindingId && item.observation.deviceId === deviceId);
  if (candidates.length > 1) throw new Error('实时设备存在多个候选，无法确定数据来源。');
  if (!candidates.length) return { data: null, origin: 'unverified', validity: 'unknown', connection: connectionOf(snapshot), timeBasis: 'unknown' };
  const device = candidates[0];
  const observation = device.observation;
  if (device.conflicting) throw new Error('实时设备来源冲突，不能选择可信数据。');
  const value = observation.state === undefined || observation.state === null ? null : readJsonPath(observation.state, fieldPath);
  const eventTimeUtcMs = observation.eventTimeUtcMs;
  const receivedTimeUtcMs = observation.receivedTimeUtcMs;
  return {
    data: { value, sourceKind: observation.sourceKind, eventTimeUtcMs, receivedTimeUtcMs, expired: device.expired, conflicting: device.conflicting, status: snapshot.status ? copyJson(snapshot.status) : null },
    origin: observation.sourceKind,
    eventTimeUtcMs,
    receivedTimeUtcMs,
    timeBasis: eventTimeUtcMs !== null && eventTimeUtcMs <= receivedTimeUtcMs ? 'event' : 'received',
    validity: device.expired || observation.sourceKind === 'unverified' ? 'unknown' : 'valid',
    connection: connectionOf(snapshot),
  };
}

/** 只读取宿主发布的快照；退订不会影响宿主实时会话。 */
export function createDashboardRealtimeAdapter(store: DashboardLiveSnapshotStore): DataAdapter {
  return {
    snapshot: (query, context) => liveResult(store, query, context),
    subscribe(query, context, observer) {
      // 订阅前验证参数，状态变化时先清除旧值，避免错误保留跨会话数据。
      scopedParams(query, context, 'realtime', ['sceneId', 'bindingId', 'deviceId', 'fieldPath']);
      requiredString((query.params as Record<string, JsonValue>).bindingId, 'bindingId');
      requiredString((query.params as Record<string, JsonValue>).deviceId, 'deviceId');
      requiredString((query.params as Record<string, JsonValue>).fieldPath, 'fieldPath');
      let active = true;
      const update = () => {
        if (!active || context.signal.aborted) return;
        try { observer.next(liveResult(store, query, context)); }
        catch (error) {
          observer.next({ data: null, origin: 'unverified', validity: 'unknown', connection: 'unknown', timeBasis: 'unknown' });
          observer.error(error);
        }
      };
      const unsubscribe = store.subscribe(update);
      const cleanup = () => { if (!active) return; active = false; unsubscribe(); context.signal.removeEventListener('abort', cleanup); };
      context.signal.addEventListener('abort', cleanup, { once: true });
      if (context.signal.aborted) cleanup();
      return cleanup;
    },
  };
}

type HistoryReader = Pick<TwinBridge['history'], 'getCapabilities' | 'startQuery' | 'readPage' | 'cancel'>;

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
}

function utc(value: JsonValue | undefined, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || Math.abs(value) > 8_640_000_000_000_000) throw new Error(`${name} 必须是有效 UTC 毫秒整数。`);
  return value;
}

/** 注入的 bridge 仅具备历史只读查询能力；每次查询最多读取 10 页和 1000 条事件。 */
export function createDashboardHistoryAdapter(history: HistoryReader): DataAdapter {
  if (!history || typeof history.getCapabilities !== 'function' || typeof history.startQuery !== 'function' || typeof history.readPage !== 'function' || typeof history.cancel !== 'function') throw new Error('必须注入完整的历史只读接口。');
  return {
    async snapshot(query, context) {
      const { params, projectId, sceneId } = scopedParams(query, context, 'history', ['sceneId', 'deviceId', 'startUtcMs', 'endUtcMsExclusive']);
      const deviceId = requiredString(params.deviceId, 'deviceId');
      const startUtcMs = utc(params.startUtcMs, 'startUtcMs');
      const endUtcMsExclusive = utc(params.endUtcMsExclusive, 'endUtcMsExclusive');
      if (startUtcMs >= endUtcMsExclusive) throw new Error('历史范围必须为非空半开区间。');
      const request: HistoryQuery = { projectId, sceneId, deviceIds: [deviceId], startUtcMs, endUtcMsExclusive };
      const signal = context.signal;
      const checkAbort = () => { if (signal.aborted) throw new Error('请求已取消。'); };
      const capabilities = unwrap(await history.getCapabilities(projectId, sceneId));
      checkAbort();
      if (capabilities.projectId !== projectId || capabilities.sceneId !== sceneId || capabilities.sourceId !== 'local-sqlite') throw new Error('历史能力范围不匹配。');
      if (capabilities.state === 'unavailable' || !capabilities.permissions.canRead) throw new Error(`本地历史不可用：${capabilities.reason ?? '无读取权限'}`);
      let queryId: string | undefined;
      let cancellation: Promise<{ error: unknown } | null> | undefined;
      const cancel = () => {
        if (!queryId) return;
        // 立即处理拒绝，避免 abort 与仍在进行的 readPage 并发时产生未处理拒绝。
        if (!cancellation) cancellation = Promise.resolve().then(() => history.cancel(queryId!)).then(result => { unwrap(result); return null; }, error => ({ error })).catch(error => ({ error }));
      };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        checkAbort();
        queryId = requiredString(unwrap(await history.startQuery(request)).queryId, 'queryId');
        if (signal.aborted) cancel();
        checkAbort();
        let cursor: string | undefined;
        let pages = 0;
        let truncated = false;
        const cursors = new Set<string>();
        const events: JsonValue[] = [];
        let metadata: JsonValue = null;
        do {
          const page: HistoryPage = unwrap(await history.readPage(queryId, cursor));
          checkAbort();
          if (page.queryId !== queryId) throw new Error('历史分页句柄不匹配。');
          pages += 1;
          if (pages === 1) metadata = copyJson({ coverageStatus: page.coverageStatus, coverage: page.coverage, gaps: page.gaps, databaseVersion: page.databaseVersion, auditRecorded: page.auditRecorded });
          for (const event of page.events) {
            if (event.projectId !== projectId || event.sceneId !== sceneId || event.deviceId !== deviceId || event.eventTimeUtcMs < startUtcMs || event.eventTimeUtcMs >= endUtcMsExclusive) throw new Error('历史事件超出查询范围。');
            if (events.length >= 1000) { truncated = true; break; }
            events.push(copyJson(event));
          }
          if (truncated) break;
          if (page.nextCursor === null) break;
          if (typeof page.nextCursor !== 'string' || !page.nextCursor || cursors.has(page.nextCursor)) throw new Error('历史分页游标无效或重复。');
          cursors.add(page.nextCursor);
          cursor = page.nextCursor;
          if (pages >= 10) { truncated = true; break; }
        } while (true);
        checkAbort();
        return {
          data: copyJson({ events, metadata: { query: request, capabilities: { state: capabilities.state, knownEventRange: capabilities.knownEventRange, coverage: capabilities.coverage, baseline: capabilities.baseline, timeBases: capabilities.timeBases }, page: metadata, pagesRead: pages, truncated, truncationReason: truncated ? '达到分页或事件数量上限，返回的事件不完整。' : null } }),
          origin: 'unverified', validity: 'unknown', connection: 'unknown', timeBasis: 'unknown',
        };
      } finally {
        signal.removeEventListener('abort', cancel);
        cancel();
        if (cancellation) {
          const failure = await cancellation;
          if (failure) throw failure.error;
        }
      }
    },
  };
}
