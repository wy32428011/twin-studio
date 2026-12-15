import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import type { DatabaseSync, SQLOutputValue, StatementSync } from 'node:sqlite';
import { HistoryAuditCursorSchema, HistoryQuerySchema, ProjectAssetSchema, SceneDocumentSchema } from '../../../shared/schema';
import type {
  HistoryArchiveSummary,
  HistoryAuditCursor,
  HistoryAuditEntry,
  HistoryAuditPage,
  HistoryCheckpoint,
  HistoryEvent,
  HistoryPage,
  HistoryQuery,
  JsonValue,
  SceneVersionRecord
} from '../../../shared/types';
import { HISTORY_PAGE_SIZE as PAGE_SIZE, HISTORY_PAGE_EVENT_BYTES as PAGE_EVENT_BYTES, HISTORY_MAX_EVENT_BYTES as MAX_EVENT_BYTES } from './protocol';
import type {
  CaptureStart,
  HistoryCapabilitySummary,
  HistoryObjectRemoval,
  HistoryPurgeCommit,
  HistoryWorkerCommand,
  HistoryWorkerOptions,
  HistoryWorkerRequest,
  HistoryWorkerResponse
} from './protocol';

type Row = Record<string, SQLOutputValue>;
type SqliteConstructor = typeof import('node:sqlite').DatabaseSync;
type Interval = { startUtcMs: number; endUtcMsExclusive: number };
type Field = Record<string, JsonValue>;
type DeviceState = Map<string, { entityId: string | null; fields: Map<string, Field> }>;

interface QuerySnapshot {
  connection: DatabaseSync;
  databaseVersion: number;
  query: HistoryQuery;
  coverage: Interval[];
  gaps: Interval[];
  versions: SceneVersionRecord[];
  checkpoints: HistoryCheckpoint[];
  cursors: Map<string, { time: number; rowId: number }>;
  cursorKeys: Map<string, string>;
}

class HistoryError extends Error {
  constructor(readonly code: string, message: string, readonly detail?: string) {
    super(message);
    this.name = 'HistoryError';
  }
}

const SCHEMA_VERSION = 3;
const CLEANUP_SCHEMA = `CREATE TABLE history_object_cleanup (
  scene_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0),
  PRIMARY KEY (scene_id, sha256)
) STRICT;`;
const BUSY_TIMEOUT_MS = 5000;
const MAX_QUERIES = 32;
const AUDIT_PAGE_SIZE = 50;
const MAX_AUDIT_QUERY_BYTES = 20 * 1024 * 1024;
const EVENT_KINDS = new Set(['state', 'position', 'rotation', 'alarm', 'spawn', 'despawn', 'quality']);
const SOURCE_KINDS = new Set(['device', 'simulation', 'unverified']);
const QUALITIES = new Set(['recorded', 'unknown', 'invalid']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EVENT_KEYS = new Set([
  'eventId', 'projectId', 'sceneId', 'sceneVersionId', 'sourceId', 'sourceKind', 'sourceEventId',
  'sourceSequence', 'deviceId', 'entityId', 'eventTimeUtcMs', 'receivedTimeUtcMs', 'timeBasis', 'kind', 'payload', 'quality'
]);

function errorInfo(error: unknown): { code: string; message: string; detail?: string } {
  if (error instanceof HistoryError) {
    return error.detail === undefined
      ? { code: error.code, message: error.message }
      : { code: error.code, message: error.message, detail: error.detail };
  }
  if (error instanceof Error) {
    const sqlite = error as Error & { code?: unknown; errcode?: unknown; errstr?: unknown };
    const detail = [error.message,
      typeof sqlite.code === 'string' ? `code=${sqlite.code}` : '',
      typeof sqlite.errcode === 'number' ? `sqlite=${sqlite.errcode}` : '',
      typeof sqlite.errstr === 'string' ? sqlite.errstr : ''].filter(Boolean).join('; ');
    const isSqlite = (typeof sqlite.code === 'string' && sqlite.code.startsWith('ERR_SQLITE')) || typeof sqlite.errcode === 'number';
    return isSqlite
      ? { code: 'HISTORY_SQLITE_ERROR', message: '历史数据库操作失败。', detail }
      : { code: 'HISTORY_INTERNAL_ERROR', message: '历史 worker 操作失败。', detail };
  }
  return { code: 'HISTORY_INTERNAL_ERROR', message: '历史 worker 操作失败。', detail: String(error) };
}

function fail(code: string, message: string, detail?: string): never {
  throw new HistoryError(code, message, detail);
}

function stringValue(value: unknown, name: string, max = 4096): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || value.includes('\0')) {
    return fail('HISTORY_INVALID_ARGUMENT', `${name} 无效。`);
  }
  return value;
}

function timeValue(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    return fail('HISTORY_INVALID_ARGUMENT', `${name} 必须是安全整数毫秒。`);
  }
  return value;
}

function rowString(row: Row | undefined, key: string): string {
  const value = row?.[key];
  if (typeof value !== 'string') return fail('HISTORY_DATABASE_INVALID', '历史数据库字段无效。', key);
  return value;
}

function rowNumber(row: Row | undefined, key: string): number {
  const value = row?.[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    return fail('HISTORY_DATABASE_INVALID', '历史数据库数值字段无效。', key);
  }
  return value;
}

function nullableNumber(row: Row | undefined, key: string): number | null {
  if (row?.[key] === null) return null;
  return rowNumber(row, key);
}

function parseJson<T>(text: string, label: string): T {
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    return fail('HISTORY_DATABASE_INVALID', `${label} 不是有效 JSON。`, error instanceof Error ? error.message : String(error));
  }
}

// 仅接受 JSON 数据；这样不会把 Buffer、二进制视图或非有限数字写入历史库。
function jsonText(value: unknown, label: string, allowEventOptionals = false): string {
  const seen = new Set<object>();
  const visit = (item: unknown, depth: number): void => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return;
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (typeof item !== 'object' || ArrayBuffer.isView(item) || item instanceof ArrayBuffer) {
      return fail('HISTORY_INVALID_ARGUMENT', `${label} 必须是 JSON 数据。`);
    }
    if (seen.has(item)) return fail('HISTORY_INVALID_ARGUMENT', `${label} 不能包含循环引用。`);
    seen.add(item);
    if (Array.isArray(item)) {
      for (const entry of item) visit(entry, depth + 1);
    } else {
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) {
        return fail('HISTORY_INVALID_ARGUMENT', `${label} 必须是普通 JSON 对象。`);
      }
      for (const [key, entry] of Object.entries(item)) {
        if (['__proto__', 'prototype', 'constructor'].includes(key.toLowerCase())) return fail('HISTORY_INVALID_ARGUMENT', `${label} 包含不安全的对象键。`);
        if (entry === undefined && allowEventOptionals && depth === 0 &&
            (key === 'sourceEventId' || key === 'sourceSequence' || key === 'entityId')) continue;
        visit(entry, depth + 1);
      }
    }
    seen.delete(item);
  };
  visit(value, 0);
  const text = JSON.stringify(value);
  if (text === undefined) return fail('HISTORY_INVALID_ARGUMENT', `${label} 必须是 JSON 数据。`);
  return text;
}

function canonicalJson(value: unknown): string {
  const sorted = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sorted);
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([key, entry]) => [key, sorted(entry)]));
    }
    return item;
  };
  return JSON.stringify(sorted(value));
}

// 无法识别普通文本中的任意秘密，主线程仍须在发送前完成脱敏。
function rejectObviousCredentials(value: unknown): void {
  const sensitive = /^(?:password|passwd|pwd|passphrase|secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|api[_-]?key|private[_-]?key|access[_-]?key[_-]?id|secret[_-]?access[_-]?key|credential|credentials|credential[_-]?ref|authorization|cookie)$/i;
  const visit = (item: unknown): void => {
    if (typeof item === 'string') {
      if (/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/i.test(item)) {
        return fail('HISTORY_SENSITIVE_DATA', '历史数据包含带用户信息的 URL，拒绝写入。');
      }
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(item)) {
        let url: URL;
        try { url = new URL(item); } catch {
          return fail('HISTORY_SENSITIVE_DATA', '历史数据包含无法确认凭据状态的 URL。');
        }
        if (url.username || url.password || [...url.searchParams].some(([key, entry]) => sensitive.test(key) && entry !== '')) {
          return fail('HISTORY_SENSITIVE_DATA', '历史数据的 URL 含有凭据信息，拒绝写入。');
        }
      }
      return;
    }
    if (!item || typeof item !== 'object') return;
    if (Array.isArray(item)) {
      for (const entry of item) visit(entry);
      return;
    }
    for (const [key, entry] of Object.entries(item as Record<string, unknown>)) {
      if (sensitive.test(key) && entry !== undefined && entry !== null && entry !== '') {
        return fail('HISTORY_SENSITIVE_DATA', '历史数据包含未脱敏的凭据字段，拒绝写入。', key);
      }
      visit(entry);
    }
  };
  visit(value);
}

function queryValue(value: unknown, projectId: string): HistoryQuery {
  const parsed = HistoryQuerySchema.safeParse(value);
  if (!parsed.success) {
    return fail('HISTORY_INVALID_QUERY', '历史查询参数无效。', parsed.error.issues.map((issue) => issue.message).join('; '));
  }
  if (parsed.data.projectId !== projectId) return fail('HISTORY_PROJECT_MISMATCH', '历史查询不属于当前项目。');
  rejectObviousCredentials(parsed.data);
  return parsed.data;
}

function validateEvent(value: HistoryEvent, projectId: string, sceneId: string): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fail('HISTORY_INVALID_EVENT', '历史事件无效。');
  }
  for (const key of Object.keys(value)) {
    if (!EVENT_KEYS.has(key)) return fail('HISTORY_INVALID_EVENT', '历史事件包含未知字段。', key);
  }
  stringValue(value.eventId, 'eventId', 300);
  if (value.projectId !== projectId || value.sceneId !== sceneId) {
    return fail('HISTORY_PROJECT_MISMATCH', '历史事件与采集会话的项目或场景不一致。');
  }
  if (value.sceneVersionId !== null) stringValue(value.sceneVersionId, 'sceneVersionId');
  stringValue(value.sourceId, 'sourceId', 300);
  stringValue(value.deviceId, 'deviceId', 300);
  if (value.sourceEventId !== undefined) stringValue(value.sourceEventId, 'sourceEventId', 300);
  if (value.sourceSequence !== undefined) stringValue(value.sourceSequence, 'sourceSequence', 300);
  if (value.entityId !== undefined) stringValue(value.entityId, 'entityId');
  timeValue(value.eventTimeUtcMs, 'eventTimeUtcMs');
  timeValue(value.receivedTimeUtcMs, 'receivedTimeUtcMs');
  if ((value.timeBasis !== undefined && value.timeBasis !== 'source' && value.timeBasis !== 'received') ||
      (value.timeBasis === 'received' && (value.eventTimeUtcMs !== value.receivedTimeUtcMs || value.quality === 'recorded'))) {
    return fail('HISTORY_INVALID_EVENT', '接收时间记录不能冒充已确认的设备发生时间。');
  }
  if (!SOURCE_KINDS.has(value.sourceKind) || !EVENT_KINDS.has(value.kind) || !QUALITIES.has(value.quality)) {
    return fail('HISTORY_INVALID_EVENT', '历史事件的来源、类型或质量无效。');
  }
  if (!Object.prototype.hasOwnProperty.call(value, 'payload') || value.payload === undefined) {
    return fail('HISTORY_INVALID_EVENT', '历史事件缺少 payload。');
  }
  const text = jsonText(value, '历史事件', true);
  rejectObviousCredentials(value);
  return text;
}

function indexedEvent(row: Row, projectId: string, sceneId: string): { event: HistoryEvent; quality: HistoryEvent['quality'] } {
  const event = parseJson<HistoryEvent>(rowString(row, 'event_json'), '历史事件');
  if (!event || event.projectId !== projectId || event.sceneId !== sceneId ||
      event.projectId !== rowString(row, 'project_id') || event.sceneId !== rowString(row, 'scene_id') ||
      event.eventId !== rowString(row, 'event_id') || event.sourceId !== rowString(row, 'source_id') ||
      event.sourceKind !== rowString(row, 'source_kind') || (event.sourceEventId ?? null) !== row.source_event_id ||
      event.deviceId !== rowString(row, 'device_id') || event.kind !== rowString(row, 'event_kind') ||
      event.eventTimeUtcMs !== rowNumber(row, 'event_time_ms') || event.receivedTimeUtcMs !== rowNumber(row, 'received_time_ms')) {
    return fail('HISTORY_DATABASE_INVALID', '历史事件记录与索引不一致。');
  }
  validateEvent(event, projectId, sceneId);
  const quality = rowString(row, 'effective_quality');
  if (!QUALITIES.has(quality)) return fail('HISTORY_DATABASE_INVALID', '历史事件质量无效。');
  if (!eventPayloadValid(event) && quality !== 'invalid') return fail('HISTORY_DATABASE_INVALID', '历史事件内容无效但未标记为无效。');
  return { event, quality: quality as HistoryEvent['quality'] };
}

function eventPayloadValid(event: HistoryEvent): boolean {
  if (event.kind !== 'state' && event.kind !== 'position' && event.kind !== 'rotation' &&
      event.kind !== 'quality' && event.kind !== 'alarm' && event.kind !== 'spawn') return true;
  const payload = event.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const keys = Object.keys(payload);
  if (event.kind === 'state') {
    return keys.length === 1 && keys[0] === 'value';
  }
  if (event.kind === 'quality') {
    return keys.every((key) => key === 'status' || key === 'reason') &&
      typeof payload.status === 'string' && QUALITIES.has(payload.status) &&
      (payload.reason === undefined || typeof payload.reason === 'string');
  }
  if (event.kind === 'alarm') {
    return keys.every((key) => key === 'active' || key === 'code' || key === 'message' || key === 'severity') &&
      typeof payload.active === 'boolean' && typeof payload.code === 'string' &&
      (payload.message === undefined || typeof payload.message === 'string') &&
      (payload.severity === undefined || payload.severity === 'warning' || payload.severity === 'error');
  }
  if (event.kind === 'spawn') {
    return typeof payload.assetId === 'string' && UUID_PATTERN.test(payload.assetId);
  }
  if (keys.some((key) => key !== 'value' && key !== 'coordinateSpace') ||
      (payload.coordinateSpace !== 'scene-meters' && payload.coordinateSpace !== 'unknown')) return false;
  const vector = payload.value;
  const length = event.kind === 'position' ? 3 : 4;
  return Array.isArray(vector) && vector.length === length &&
    vector.every((part) => typeof part === 'number' && Number.isFinite(part)) &&
    (length !== 4 || Math.hypot(...(vector as number[])) > 1e-12);
}

function assetIds(value: unknown): Set<string> {
  const result = new Set<string>();
  const visit = (item: unknown, key = ''): void => {
    if (/assetid$/i.test(key) && typeof item === 'string' && item) result.add(item);
    if (/assetids$/i.test(key) && Array.isArray(item)) {
      for (const id of item) if (typeof id === 'string' && id) result.add(id);
    }
    if (Array.isArray(item)) item.forEach((entry) => visit(entry));
    else if (item && typeof item === 'object') {
      for (const [childKey, child] of Object.entries(item)) visit(child, key === 'modelParameters' ? '' : childKey);
    }
  };
  visit(value);
  return result;
}

// 场景参数允许任意 JSON；非标准键中的字符串也可能间接引用资源。
function containsAssetReference(value: unknown, assetId: string): boolean {
  if (typeof value === 'string') return value.includes(assetId);
  if (Array.isArray(value)) return value.some((entry) => containsAssetReference(entry, assetId));
  return !!value && typeof value === 'object' &&
    Object.values(value as Record<string, unknown>).some((entry) => containsAssetReference(entry, assetId));
}

function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = intervals.filter((item) => item.startUtcMs < item.endUtcMsExclusive)
    .sort((a, b) => a.startUtcMs - b.startUtcMs || a.endUtcMsExclusive - b.endUtcMsExclusive);
  const result: Interval[] = [];
  for (const item of sorted) {
    const last = result[result.length - 1];
    if (last && item.startUtcMs <= last.endUtcMsExclusive) {
      last.endUtcMsExclusive = Math.max(last.endUtcMsExclusive, item.endUtcMsExclusive);
    } else {
      result.push({ ...item });
    }
  }
  return result;
}

function affectsDevices(idsJson: string | null, selected: string[] | undefined): boolean {
  if (selected && selected.length === 0) return false;
  if (idsJson === null || selected === undefined) return true;
  const ids = parseJson<unknown>(idsJson, '清理设备列表');
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
    return fail('HISTORY_DATABASE_INVALID', '清理设备列表无效。');
  }
  const selectedSet = new Set(selected);
  return ids.some((id) => selectedSet.has(id));
}

function deviceFilter(query: HistoryQuery): { sql: string; values: string[] } {
  // json_each 使用一个绑定参数，避免 10000 个设备 ID 超过 SQLite 变量上限。
  return query.deviceIds === undefined
    ? { sql: '', values: [] }
    : { sql: ' AND device_id IN (SELECT value FROM json_each(?))', values: [JSON.stringify(query.deviceIds)] };
}

class HistoryDatabaseWorker {
  private readonly queries = new Map<string, QuerySnapshot>();
  private readonly statements = new WeakMap<DatabaseSync, Map<string, StatementSync>>();
  private database: DatabaseSync | null = null;
  private unusable = false;
  private disposed = false;

  private stmt(db: DatabaseSync, sql: string): StatementSync {
    let cache = this.statements.get(db);
    if (!cache) {
      cache = new Map();
      this.statements.set(db, cache);
    }
    let statement = cache.get(sql);
    if (!statement) {
      statement = db.prepare(sql);
      cache.set(sql, statement);
    }
    return statement;
  }

  constructor(private readonly options: HistoryWorkerOptions, private readonly Sqlite: SqliteConstructor) {}

  initialize(): void {
    const db = new this.Sqlite(this.options.databasePath, {
      readOnly: !this.options.writable,
      timeout: BUSY_TIMEOUT_MS,
      enableForeignKeyConstraints: true
    });
    this.database = db;
    db.exec('PRAGMA trusted_schema = OFF');
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    const version = rowNumber(db.prepare('PRAGMA user_version').get(), 'user_version');
    const meta = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'history_meta'").get();
    if (!meta) {
      const existing = db.prepare("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get();
      if (!this.options.writable || version !== 0 || existing) {
        return fail('HISTORY_DATABASE_VERSION', '数据库不是可识别的历史数据库，拒绝创建或重置。');
      }
      this.createSchema(db);
    }
    this.validateMetadata(db);
    this.validateSchema(db);
    if (this.options.writable) {
      const mode = rowString(db.prepare('PRAGMA journal_mode = WAL').get(), 'journal_mode').toLowerCase();
      if (mode !== 'wal') return fail('HISTORY_WAL_UNAVAILABLE', '无法为历史数据库启用 WAL。', mode);
      db.exec('PRAGMA synchronous = NORMAL');
      db.exec('PRAGMA temp_store = MEMORY');
      this.write(() => {
        // 崩溃后的场景版本同样只能持续至最后一次确认，不能延伸到重启之后。
        const interrupted = db.prepare('SELECT scene_version_id, last_heartbeat_ms FROM capture_sessions WHERE stopped_ms IS NULL AND scene_version_id IS NOT NULL').all();
        for (const session of interrupted) {
          const versionId = rowString(session, 'scene_version_id');
          const row = db.prepare('SELECT * FROM scene_versions WHERE scene_version_id = ? AND effective_to_ms IS NULL').get(versionId);
          if (row) {
            const old = parseJson<SceneVersionRecord>(rowString(row, 'record_json'), '场景版本');
            const end = Math.max(rowNumber(session, 'last_heartbeat_ms'), rowNumber(row, 'effective_from_ms') + 1);
            db.prepare('UPDATE scene_versions SET effective_to_ms = ?, record_json = ? WHERE scene_version_id = ?')
              .run(end, JSON.stringify({ ...old, effectiveToUtcMs: end }), versionId);
          }
        }
        // 意外退出后只使用最后确认时间，不用重启时刻补造在线区间。
        db.exec("UPDATE coverage_segments SET end_ms = last_heartbeat_ms, close_reason = 'recovered' WHERE end_ms IS NULL");
        db.exec("UPDATE capture_sessions SET stopped_ms = last_heartbeat_ms, stop_reason = 'recovered' WHERE stopped_ms IS NULL");
      });
    } else {
      db.exec('PRAGMA query_only = ON');
    }
  }

  private createSchema(db: DatabaseSync): void {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`
        CREATE TABLE history_meta (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          schema_version INTEGER NOT NULL,
          project_id TEXT NOT NULL
        ) STRICT;
      `);
      db.prepare('INSERT INTO history_meta (singleton, schema_version, project_id) VALUES (1, ?, ?)')
        .run(SCHEMA_VERSION, this.options.projectId);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      this.validateMetadata(db);
      db.exec(`
        CREATE TABLE capture_sessions (
          session_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          scene_id TEXT NOT NULL,
          scene_name TEXT NOT NULL,
          scene_version_id TEXT,
          started_ms INTEGER NOT NULL,
          last_heartbeat_ms INTEGER NOT NULL,
          stopped_ms INTEGER,
          stop_reason TEXT
        ) STRICT;
        CREATE INDEX capture_sessions_scene ON capture_sessions(scene_id, started_ms);
        CREATE TABLE coverage_segments (
          segment_id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL REFERENCES capture_sessions(session_id),
          scene_id TEXT NOT NULL,
          start_ms INTEGER NOT NULL,
          last_heartbeat_ms INTEGER NOT NULL,
          end_ms INTEGER,
          close_reason TEXT
        ) STRICT;
        CREATE UNIQUE INDEX coverage_one_open ON coverage_segments(session_id) WHERE end_ms IS NULL;
        CREATE INDEX coverage_scene_time ON coverage_segments(scene_id, start_ms, end_ms);
        CREATE TABLE scene_versions (
          scene_version_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          scene_id TEXT NOT NULL,
          effective_from_ms INTEGER NOT NULL,
          effective_to_ms INTEGER,
          record_json TEXT NOT NULL
        ) STRICT;
        CREATE INDEX scene_versions_scene_time ON scene_versions(scene_id, effective_from_ms, effective_to_ms);
        CREATE TABLE scene_version_assets (
          scene_version_id TEXT NOT NULL REFERENCES scene_versions(scene_version_id),
          asset_id TEXT NOT NULL,
          PRIMARY KEY (scene_version_id, asset_id)
        ) STRICT;
        CREATE INDEX scene_version_assets_asset ON scene_version_assets(asset_id);
        CREATE TABLE history_events (
          row_id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL REFERENCES capture_sessions(session_id),
          project_id TEXT NOT NULL,
          scene_id TEXT NOT NULL,
          event_id TEXT NOT NULL,
          source_id TEXT NOT NULL,
          source_kind TEXT NOT NULL,
          source_event_id TEXT,
          device_id TEXT NOT NULL,
          event_kind TEXT NOT NULL,
          event_time_ms INTEGER NOT NULL,
          received_time_ms INTEGER NOT NULL,
          effective_quality TEXT NOT NULL,
          event_json TEXT NOT NULL,
          canonical_json TEXT NOT NULL
        ) STRICT;
        CREATE INDEX events_scene_time ON history_events(scene_id, event_time_ms, row_id);
        CREATE INDEX events_scene_device_time ON history_events(scene_id, device_id, event_time_ms, row_id);
        CREATE INDEX events_source_identity ON history_events(scene_id, source_id, source_kind, device_id, event_kind, source_event_id);
        CREATE INDEX events_conflicts ON history_events(scene_id, device_id, event_kind, event_time_ms);
        CREATE INDEX events_session_time ON history_events(session_id, event_time_ms, row_id);
        CREATE TABLE history_checkpoints (
          row_id INTEGER PRIMARY KEY AUTOINCREMENT,
          checkpoint_id TEXT NOT NULL UNIQUE,
          session_id TEXT NOT NULL REFERENCES capture_sessions(session_id),
          project_id TEXT NOT NULL,
          scene_id TEXT NOT NULL,
          scene_version_id TEXT,
          time_ms INTEGER NOT NULL,
          state_json TEXT NOT NULL,
          quality TEXT NOT NULL,
          watermarks_json TEXT NOT NULL,
          valid INTEGER NOT NULL CHECK (valid IN (0, 1))
        ) STRICT;
        CREATE INDEX checkpoints_scene_time ON history_checkpoints(scene_id, valid, time_ms, row_id);
        CREATE INDEX checkpoints_session_time ON history_checkpoints(session_id, valid, time_ms, row_id);
        CREATE TABLE history_gaps (
          gap_id INTEGER PRIMARY KEY AUTOINCREMENT,
          scene_id TEXT NOT NULL,
          start_ms INTEGER NOT NULL,
          end_ms INTEGER NOT NULL,
          device_ids_json TEXT,
          deleted_count INTEGER NOT NULL,
          created_ms INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX gaps_scene_time ON history_gaps(scene_id, start_ms, end_ms);
        CREATE TABLE history_audit (
          audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
          action TEXT NOT NULL,
          time_ms INTEGER NOT NULL,
          project_id TEXT NOT NULL,
          scene_id TEXT NOT NULL,
          query_json TEXT NOT NULL,
          affected_count INTEGER
        ) STRICT;
        CREATE INDEX audit_scene_time ON history_audit(scene_id, time_ms);
        ${CLEANUP_SCHEMA}
      `);
      db.exec('COMMIT');
    } catch (error) {
      try {
        if (db.isTransaction) db.exec('ROLLBACK');
      } catch (rollbackError) {
        return fail('HISTORY_ROLLBACK_FAILED', '创建历史数据库失败，回滚也失败。', `${errorInfo(error).detail ?? String(error)}; ${errorInfo(rollbackError).detail ?? String(rollbackError)}`);
      }
      throw error;
    }
  }

  private validateMetadata(db: DatabaseSync): void {
    const version = rowNumber(db.prepare('PRAGMA user_version').get(), 'user_version');
    if (version !== 1 && version !== 2 && version !== SCHEMA_VERSION) {
      return fail('HISTORY_DATABASE_VERSION', '不支持此历史数据库版本。', String(version));
    }
    const rows = db.prepare('SELECT singleton, schema_version, project_id FROM history_meta').all();
    if (rows.length !== 1 || rowNumber(rows[0], 'singleton') !== 1 || rowNumber(rows[0], 'schema_version') !== version) {
      return fail('HISTORY_DATABASE_VERSION', '历史数据库版本元数据无效。');
    }
    if (rowString(rows[0], 'project_id') !== this.options.projectId) {
      return fail('HISTORY_PROJECT_MISMATCH', '历史数据库不属于当前项目。');
    }
  }

  private validateSchema(db: DatabaseSync): void {
    const unsafe = db.prepare("SELECT name FROM sqlite_schema WHERE type IN ('trigger', 'view') LIMIT 1").get();
    if (unsafe) return fail('HISTORY_DATABASE_INVALID', '历史数据库包含不受支持的触发器或视图。');
    const names = ['history_meta', 'capture_sessions', 'coverage_segments', 'scene_versions', 'scene_version_assets',
      'history_events', 'history_checkpoints', 'history_gaps', 'history_audit'];
    for (const name of names) {
      if (!db.prepare("SELECT 1 AS present FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name)) {
        return fail('HISTORY_DATABASE_INVALID', '历史数据库表结构不完整。', name);
      }
    }
    for (const sql of [
      'SELECT session_id, project_id, scene_id, scene_name, scene_version_id, started_ms, last_heartbeat_ms, stopped_ms, stop_reason FROM capture_sessions LIMIT 0',
      'SELECT segment_id, session_id, scene_id, start_ms, last_heartbeat_ms, end_ms, close_reason FROM coverage_segments LIMIT 0',
      'SELECT scene_version_id, project_id, scene_id, effective_from_ms, effective_to_ms, record_json FROM scene_versions LIMIT 0',
      'SELECT scene_version_id, asset_id FROM scene_version_assets LIMIT 0',
      'SELECT row_id, session_id, project_id, scene_id, event_id, source_id, source_kind, source_event_id, device_id, event_kind, event_time_ms, received_time_ms, effective_quality, event_json, canonical_json FROM history_events LIMIT 0',
      'SELECT row_id, checkpoint_id, session_id, project_id, scene_id, scene_version_id, time_ms, state_json, quality, watermarks_json, valid FROM history_checkpoints LIMIT 0',
      'SELECT gap_id, scene_id, start_ms, end_ms, device_ids_json, deleted_count, created_ms FROM history_gaps LIMIT 0',
      'SELECT audit_id, action, time_ms, project_id, scene_id, query_json, affected_count FROM history_audit LIMIT 0'
    ]) db.prepare(sql).all();
    if (rowNumber(db.prepare('PRAGMA user_version').get(), 'user_version') >= 2) {
      db.prepare('SELECT scene_id, sha256, size FROM history_object_cleanup LIMIT 0').all();
    }
  }

  private db(): DatabaseSync {
    if (this.disposed || !this.database || this.unusable) {
      return fail('HISTORY_DATABASE_UNAVAILABLE', '历史数据库连接不可用。');
    }
    return this.database;
  }

  private write<T>(operation: () => T): T {
    if (!this.options.writable) return fail('HISTORY_READ_ONLY', '历史数据库以只读模式打开。');
    const db = this.db();
    db.exec('BEGIN IMMEDIATE');
    try {
      // 每个写事务都重新检查身份和版本，避免向其他项目或未知版本写入。
      this.validateMetadata(db);
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        if (db.isTransaction) db.exec('ROLLBACK');
      } catch (rollbackError) {
        this.unusable = true;
        return fail('HISTORY_ROLLBACK_FAILED', '历史数据库事务回滚失败，连接已停用。', `${errorInfo(error).detail ?? String(error)}; ${errorInfo(rollbackError).detail ?? String(rollbackError)}`);
      }
      throw error;
    }
  }

  private upgradeSchema(db: DatabaseSync): void {
    const version = rowNumber(db.prepare('PRAGMA user_version').get(), 'user_version');
    if (version === 1) db.exec(CLEANUP_SCHEMA);
    if (version < SCHEMA_VERSION) db.exec(`UPDATE history_meta SET schema_version = ${SCHEMA_VERSION}; PRAGMA user_version = ${SCHEMA_VERSION}`);
  }

  private session(sessionId: string, requireOpen = true): Row {
    stringValue(sessionId, 'sessionId');
    const row = this.db().prepare('SELECT * FROM capture_sessions WHERE session_id = ?').get(sessionId);
    if (!row) return fail('HISTORY_SESSION_NOT_FOUND', '采集会话不存在。');
    if (rowString(row, 'project_id') !== this.options.projectId) return fail('HISTORY_PROJECT_MISMATCH', '采集会话不属于当前项目。');
    if (requireOpen && row.stopped_ms !== null) return fail('HISTORY_SESSION_CLOSED', '采集会话已结束。');
    return row;
  }

  private validateSessionTime(row: Row, time: number): void {
    if (time < rowNumber(row, 'last_heartbeat_ms')) {
      return fail('HISTORY_TIME_OUT_OF_ORDER', '采集连接时间早于最后一次确认时间。');
    }
  }

  private saveVersion(version: SceneVersionRecord, sceneId: string): void {
    const db = this.db();
    if (!version || typeof version !== 'object' || Array.isArray(version)) return fail('HISTORY_INVALID_VERSION', '场景版本无效。');
    stringValue(version.sceneVersionId, 'sceneVersionId');
    if (version.projectId !== this.options.projectId || version.sceneId !== sceneId ||
        !version.scene || version.scene.projectId !== this.options.projectId || version.scene.sceneId !== sceneId ||
        version.scene.schemaVersion !== 1 || !Array.isArray(version.assets)) {
      return fail('HISTORY_INVALID_VERSION', '场景版本与当前项目或场景不一致。');
    }
    const from = timeValue(version.effectiveFromUtcMs, 'effectiveFromUtcMs');
    const to = version.effectiveToUtcMs === null ? null : timeValue(version.effectiveToUtcMs, 'effectiveToUtcMs');
    if (to !== null && to <= from) return fail('HISTORY_INVALID_VERSION', '场景版本时间区间无效。');
    if (!SceneDocumentSchema.safeParse(version.scene).success || version.assets.some((asset) => !ProjectAssetSchema.safeParse(asset).success)) {
      return fail('HISTORY_INVALID_VERSION', '场景版本或资产清单不符合项目数据结构。');
    }
    const text = jsonText(version, '场景版本');
    rejectObviousCredentials(version);
    if (version.scene.mqtt.enabled || version.scene.mqtt.simulator.enabled || version.scene.mqtt.url ||
        version.scene.mqtt.username || version.scene.mqtt.credentialRef !== null) {
      return fail('HISTORY_SENSITIVE_DATA', '场景版本包含实时 MQTT 连接或未脱敏凭据。');
    }
    for (const asset of version.assets) stringValue(asset?.assetId, 'assetId');
    if (new Set(version.assets.map((asset) => asset.assetId)).size !== version.assets.length) {
      return fail('HISTORY_INVALID_VERSION', '场景版本包含重复资产 ID。');
    }
    const existing = db.prepare('SELECT * FROM scene_versions WHERE scene_version_id = ?').get(version.sceneVersionId);
    if (existing) {
      const old = parseJson<SceneVersionRecord>(rowString(existing, 'record_json'), '场景版本');
      if (old.effectiveFromUtcMs !== rowNumber(existing, 'effective_from_ms') ||
          old.effectiveToUtcMs !== nullableNumber(existing, 'effective_to_ms')) {
        return fail('HISTORY_DATABASE_INVALID', '场景版本记录与索引不一致。');
      }
      if (canonicalJson({ ...old, effectiveToUtcMs: null }) !== canonicalJson({ ...version, effectiveToUtcMs: null })) {
        return fail('HISTORY_VERSION_CONFLICT', '同一场景版本 ID 对应不同内容。');
      }
      const oldTo = nullableNumber(existing, 'effective_to_ms');
      if (oldTo !== null && to !== null && oldTo !== to) return fail('HISTORY_VERSION_CONFLICT', '场景版本结束时间冲突。');
      if (oldTo === null && to !== null) {
        db.prepare('UPDATE scene_versions SET effective_to_ms = ?, record_json = ? WHERE scene_version_id = ?')
          .run(to, JSON.stringify({ ...old, effectiveToUtcMs: to }), version.sceneVersionId);
      }
      return;
    }
    const open = db.prepare('SELECT * FROM scene_versions WHERE scene_id = ? AND effective_to_ms IS NULL').all(sceneId);
    if (open.length > 1) return fail('HISTORY_DATABASE_INVALID', '场景存在多个未结束的版本。');
    if (open.length === 1 && rowNumber(open[0], 'effective_from_ms') < from) {
      const previous = parseJson<SceneVersionRecord>(rowString(open[0], 'record_json'), '场景版本');
      db.prepare('UPDATE scene_versions SET effective_to_ms = ?, record_json = ? WHERE scene_version_id = ?')
        .run(from, JSON.stringify({ ...previous, effectiveToUtcMs: from }), rowString(open[0], 'scene_version_id'));
    }
    const overlap = db.prepare(`SELECT scene_version_id FROM scene_versions
      WHERE scene_id = ? AND (? IS NULL OR effective_from_ms < ?) AND (effective_to_ms IS NULL OR effective_to_ms > ?) LIMIT 1`)
      .get(sceneId, to, to, from);
    if (overlap) return fail('HISTORY_VERSION_CONFLICT', '场景版本时间区间重叠。', rowString(overlap, 'scene_version_id'));
    db.prepare(`INSERT INTO scene_versions
      (scene_version_id, project_id, scene_id, effective_from_ms, effective_to_ms, record_json) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(version.sceneVersionId, this.options.projectId, sceneId, from, to, text);
    const insert = db.prepare('INSERT INTO scene_version_assets (scene_version_id, asset_id) VALUES (?, ?)');
    for (const id of assetIds(version)) insert.run(version.sceneVersionId, id);
  }

  private startCapture(capture: CaptureStart): void {
    if (!capture || typeof capture !== 'object') return fail('HISTORY_INVALID_ARGUMENT', '采集会话无效。');
    stringValue(capture.sessionId, 'sessionId');
    stringValue(capture.sceneId, 'sceneId');
    stringValue(capture.sceneName, 'sceneName', 200);
    rejectObviousCredentials(capture.sceneName);
    const time = timeValue(capture.startedAtUtcMs, 'startedAtUtcMs');
    this.write(() => {
      const db = this.db();
      if (db.prepare('SELECT 1 AS present FROM capture_sessions WHERE session_id = ?').get(capture.sessionId)) {
        return fail('HISTORY_SESSION_EXISTS', '采集会话 ID 已存在。');
      }
      if (capture.version !== null) {
        this.saveVersion(capture.version, capture.sceneId);
        const version = db.prepare('SELECT effective_from_ms, effective_to_ms FROM scene_versions WHERE scene_version_id = ?')
          .get(capture.version.sceneVersionId);
        const end = nullableNumber(version, 'effective_to_ms');
        if (time < rowNumber(version, 'effective_from_ms') || (end !== null && time >= end)) {
          return fail('HISTORY_INVALID_VERSION', '采集开始时间不在场景版本的有效区间内。');
        }
      } else {
        // 关闭版本记录时必须结束此前的有效区间，不能沿用旧版本覆盖未知时期。
        const openVersions = db.prepare('SELECT * FROM scene_versions WHERE scene_id = ? AND effective_to_ms IS NULL').all(capture.sceneId);
        for (const row of openVersions) {
          const old = parseJson<SceneVersionRecord>(rowString(row, 'record_json'), '场景版本');
          const end = Math.max(time, rowNumber(row, 'effective_from_ms') + 1);
          db.prepare('UPDATE scene_versions SET effective_to_ms = ?, record_json = ? WHERE scene_version_id = ?')
            .run(end, JSON.stringify({ ...old, effectiveToUtcMs: end }), rowString(row, 'scene_version_id'));
        }
      }
      db.prepare(`INSERT INTO capture_sessions
        (session_id, project_id, scene_id, scene_name, scene_version_id, started_ms, last_heartbeat_ms) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(capture.sessionId, this.options.projectId, capture.sceneId, capture.sceneName, capture.version?.sceneVersionId ?? null, time, time);
      // 开始采集并不证明设备全集或设备初始状态，初始 checkpoint 必须是 partial。
      db.prepare(`INSERT INTO history_checkpoints
        (checkpoint_id, session_id, project_id, scene_id, scene_version_id, time_ms, state_json, quality, watermarks_json, valid)
        VALUES (?, ?, ?, ?, ?, ?, '{}', 'partial', '{}', 1)`)
        .run(randomUUID(), capture.sessionId, this.options.projectId, capture.sceneId, capture.version?.sceneVersionId ?? null, time);
    });
  }

  private coverageCommand(kind: 'openCoverage' | 'heartbeat' | 'closeCoverage' | 'stopCapture', sessionId: string, rawTime: number): number {
    const time = timeValue(rawTime, 'timeUtcMs');
    return this.write(() => {
      const db = this.db();
      const session = this.session(sessionId);
      const previousHeartbeat = rowNumber(session, 'last_heartbeat_ms');
      this.validateSessionTime(session, time);
      const open = db.prepare('SELECT * FROM coverage_segments WHERE session_id = ? AND end_ms IS NULL').get(sessionId);
      if (kind === 'openCoverage') {
        if (open) return fail('HISTORY_COVERAGE_ALREADY_OPEN', '采集覆盖段已经打开。');
        db.prepare('INSERT INTO coverage_segments (session_id, scene_id, start_ms, last_heartbeat_ms) VALUES (?, ?, ?, ?)')
          .run(sessionId, rowString(session, 'scene_id'), time, time);
      } else if (kind === 'closeCoverage') {
        if (!open) return fail('HISTORY_COVERAGE_NOT_OPEN', '没有可关闭的采集覆盖段。');
        db.prepare("UPDATE coverage_segments SET last_heartbeat_ms = ?, end_ms = ?, close_reason = 'closed' WHERE segment_id = ?")
          .run(time, time, rowNumber(open, 'segment_id'));
        // 明确断连后，已有的后续聚合状态不能继续被当作可信起点。
        db.prepare('UPDATE history_checkpoints SET valid = 0 WHERE scene_id = ? AND time_ms >= ?')
          .run(rowString(session, 'scene_id'), time);
      } else if (kind === 'heartbeat' && open) {
        db.prepare('UPDATE coverage_segments SET last_heartbeat_ms = ? WHERE segment_id = ?')
          .run(time, rowNumber(open, 'segment_id'));
      } else if (kind === 'stopCapture' && open) {
        db.prepare("UPDATE coverage_segments SET last_heartbeat_ms = ?, end_ms = ?, close_reason = 'stopped' WHERE segment_id = ?")
          .run(time, time, rowNumber(open, 'segment_id'));
      }
      if (kind === 'stopCapture') {
        const versionId = session.scene_version_id;
        if (typeof versionId === 'string') {
          const row = db.prepare('SELECT * FROM scene_versions WHERE scene_version_id = ? AND effective_to_ms IS NULL').get(versionId);
          if (row) {
            const old = parseJson<SceneVersionRecord>(rowString(row, 'record_json'), '场景版本');
            const end = Math.max(time, rowNumber(row, 'effective_from_ms') + 1);
            db.prepare('UPDATE scene_versions SET effective_to_ms = ?, record_json = ? WHERE scene_version_id = ?')
              .run(end, JSON.stringify({ ...old, effectiveToUtcMs: end }), versionId);
          }
        }
        db.prepare("UPDATE capture_sessions SET last_heartbeat_ms = ?, stopped_ms = ?, stop_reason = 'stopped' WHERE session_id = ?")
          .run(time, time, sessionId);
      } else {
        // open/close 本身也是会话仍存活的确认，不推断之后的时间。
        db.prepare('UPDATE capture_sessions SET last_heartbeat_ms = ? WHERE session_id = ?').run(time, sessionId);
      }
      return kind === 'openCoverage' ? rowNumber(session, 'started_ms') : previousHeartbeat;
    });
  }

  private initialEventQuality(event: HistoryEvent, sceneId: string): HistoryEvent['quality'] {
    if (!eventPayloadValid(event)) return 'invalid';
    if (event.kind !== 'spawn' && event.kind !== 'despawn') return event.quality;
    if (!event.entityId || !UUID_PATTERN.test(event.entityId)) return 'invalid';
    if (event.kind === 'despawn') return event.quality;
    if (!event.sceneVersionId || !UUID_PATTERN.test(event.sceneVersionId)) {
      return event.quality === 'invalid' ? 'invalid' : 'unknown';
    }
    const db = this.db();
    const row = this.stmt(db, `SELECT * FROM scene_versions WHERE scene_version_id = ? AND project_id = ? AND scene_id = ?
      AND effective_from_ms <= ? AND (effective_to_ms IS NULL OR effective_to_ms > ?)`)
      .get(event.sceneVersionId, this.options.projectId, sceneId, event.eventTimeUtcMs, event.eventTimeUtcMs);
    if (!row) return event.quality === 'invalid' ? 'invalid' : 'unknown';
    const version = parseJson<SceneVersionRecord>(rowString(row, 'record_json'), '场景版本');
    if (!version || !version.scene || !Array.isArray(version.scene.entities) || !Array.isArray(version.assets) ||
        version.sceneVersionId !== event.sceneVersionId || version.projectId !== this.options.projectId || version.sceneId !== sceneId ||
        version.effectiveFromUtcMs !== rowNumber(row, 'effective_from_ms') ||
        version.effectiveToUtcMs !== nullableNumber(row, 'effective_to_ms') ||
        !SceneDocumentSchema.safeParse(version.scene).success || version.assets.some((asset) => !ProjectAssetSchema.safeParse(asset).success)) {
      return fail('HISTORY_DATABASE_INVALID', '无法验证生命周期事件的场景版本。');
    }
    const payload = event.payload as Record<string, JsonValue>;
    const assetId = payload.assetId as string;
    const entity = version.scene.entities.find((item) => item.entityId === event.entityId);
    if (!entity || entity.assetId !== assetId || !version.assets.some((asset) => asset.assetId === assetId)) {
      return event.quality === 'invalid' ? 'invalid' : 'unknown';
    }
    if (!db.prepare('SELECT 1 AS present FROM scene_version_assets WHERE scene_version_id = ? AND asset_id = ?')
      .get(event.sceneVersionId, assetId)) {
      return fail('HISTORY_DATABASE_INVALID', '生命周期事件的资源引用索引不完整。');
    }
    return event.quality;
  }

  private append(sessionId: string, events: HistoryEvent[]): number | null {
    if (!Array.isArray(events)) return fail('HISTORY_INVALID_ARGUMENT', '历史事件列表无效。');
    return this.write(() => {
      const db = this.db();
      const session = this.session(sessionId);
      const sceneId = rowString(session, 'scene_id');
      const previousHeartbeat = rowNumber(session, 'last_heartbeat_ms');
      if (events.length) this.upgradeSchema(db);
      const hadSimulation = events.some((event) => event.sourceKind === 'simulation') &&
        !!db.prepare("SELECT 1 AS present FROM history_events WHERE session_id = ? AND source_kind = 'simulation' LIMIT 1").get(sessionId);
      let addedSimulation = false;
      let earliest: number | null = null;
      for (const event of events) {
        const text = validateEvent(event, this.options.projectId, sceneId);
        const eventQuality = this.initialEventQuality(event, sceneId);
        const sourceEventId = event.sourceEventId || null;
        const canDeduplicateSource = sourceEventId !== null && event.sourceKind === 'simulation' && event.timeBasis !== 'received';
        // 本地 ID 与接收时间每次都会变化，不能参与来源稳定事件 ID 的重复判定；仅在需要判重时计算规范 JSON。
        const canonical = canDeduplicateSource
          ? canonicalJson({ ...event, eventId: undefined, receivedTimeUtcMs: undefined })
          : '';
        let conflict = false;
        // 仅本应用按会话生成的模拟事件 ID 已知可靠；其他来源的 ID 只作为元数据保留。
        if (canDeduplicateSource) {
          const identity = [sceneId, event.sourceId, event.sourceKind, event.deviceId, event.kind, sourceEventId] as const;
          const duplicate = this.stmt(db, `SELECT 1 AS present FROM history_events
            WHERE scene_id = ? AND source_id = ? AND source_kind = ? AND device_id = ? AND event_kind = ?
              AND source_event_id = ? AND canonical_json = ? LIMIT 1`).get(...identity, canonical);
          if (duplicate) continue;
          const previous = db.prepare(`SELECT MIN(event_time_ms) AS first_time FROM history_events
            WHERE scene_id = ? AND source_id = ? AND source_kind = ? AND device_id = ? AND event_kind = ? AND source_event_id = ?`)
            .get(...identity);
          if (previous?.first_time !== null) {
            const previousTime = rowNumber(previous, 'first_time');
            earliest = earliest === null ? previousTime : Math.min(earliest, previousTime);
            db.prepare(`UPDATE history_events SET effective_quality = CASE WHEN effective_quality = 'invalid' THEN 'invalid' ELSE 'unknown' END
              WHERE scene_id = ? AND source_id = ? AND source_kind = ? AND device_id = ? AND event_kind = ? AND source_event_id = ?`)
              .run(...identity);
            conflict = true;
          }
        }
        const other = db.prepare(`SELECT 1 AS present FROM history_events
          WHERE scene_id = ? AND device_id = ? AND event_kind = ? AND event_time_ms = ?
            AND (source_kind = 'simulation') = (? = 'simulation') LIMIT 1`)
          .get(sceneId, event.deviceId, event.kind, event.eventTimeUtcMs, event.sourceKind);
        if (other) {
          db.prepare(`UPDATE history_events SET effective_quality = CASE WHEN effective_quality = 'invalid' THEN 'invalid' ELSE 'unknown' END
            WHERE scene_id = ? AND device_id = ? AND event_kind = ? AND event_time_ms = ?
              AND (source_kind = 'simulation') = (? = 'simulation')`)
            .run(sceneId, event.deviceId, event.kind, event.eventTimeUtcMs, event.sourceKind);
          conflict = true;
        }
        this.stmt(db, `INSERT INTO history_events
          (session_id, project_id, scene_id, event_id, source_id, source_kind, source_event_id, device_id, event_kind,
           event_time_ms, received_time_ms, effective_quality, event_json, canonical_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(sessionId, this.options.projectId, sceneId, event.eventId, event.sourceId, event.sourceKind,
            sourceEventId, event.deviceId, event.kind, event.eventTimeUtcMs, event.receivedTimeUtcMs,
            conflict && eventQuality !== 'invalid' ? 'unknown' : eventQuality, text, canonical);
        if (!hadSimulation && event.sourceKind === 'simulation') addedSimulation = true;
        earliest = earliest === null ? event.eventTimeUtcMs : Math.min(earliest, event.eventTimeUtcMs);
      }
      let confirmedFrom: number | null = null;
      if (events.length) {
        const received = Math.max(previousHeartbeat, ...events.map((event) => event.receivedTimeUtcMs));
        db.prepare('UPDATE capture_sessions SET last_heartbeat_ms = ? WHERE session_id = ?').run(received, sessionId);
        if (received > previousHeartbeat) confirmedFrom = previousHeartbeat;
      }
      if (earliest !== null) {
        // 迟到、同时间新增和冲突都可能改变其后的解释；保留原事件但使受影响 checkpoint 失效。
        db.prepare('UPDATE history_checkpoints SET valid = 0 WHERE scene_id = ? AND time_ms >= ?').run(sceneId, earliest);
        this.rebuildCheckpoint(sessionId, sceneId, earliest, rowNumber(session, 'started_ms'));
      }
      if (addedSimulation) confirmedFrom = rowNumber(session, 'started_ms');
      return earliest === null ? confirmedFrom : confirmedFrom === null ? earliest : Math.min(earliest, confirmedFrom);
    });
  }

  private rebuildCheckpoint(sessionId: string, sceneId: string, earliest: number, started: number): void {
    const db = this.db();
    const capture = this.session(sessionId, false);
    const captureVersionId = typeof capture.scene_version_id === 'string' ? capture.scene_version_id : null;
    const last = db.prepare('SELECT MAX(event_time_ms) AS last_time FROM history_events WHERE session_id = ?').get(sessionId);
    if (!last || last.last_time === null) return;
    const end = Math.max(started, rowNumber(last, 'last_time'));
    const base = db.prepare(`SELECT * FROM history_checkpoints WHERE session_id = ? AND valid = 1 AND time_ms < ?
      ORDER BY time_ms DESC, row_id DESC LIMIT 1`).get(sessionId, earliest);
    const state: DeviceState = new Map();
    const watermarks = new Map<string, string>();
    if (base) {
      const stored = parseJson<Record<string, Record<string, JsonValue>>>(rowString(base, 'state_json'), 'checkpoint 状态');
      for (const [deviceId, device] of Object.entries(stored)) {
        if (!device || typeof device !== 'object' || Array.isArray(device) ||
            (device.entityId !== null && typeof device.entityId !== 'string')) {
          return fail('HISTORY_DATABASE_INVALID', 'checkpoint 设备状态无效。');
        }
        const fields = new Map<string, Field>();
        for (const kind of ['state', 'position', 'rotation']) {
          const field = device[kind];
          if (field !== undefined) {
            if (!field || typeof field !== 'object' || Array.isArray(field)) {
              return fail('HISTORY_DATABASE_INVALID', 'checkpoint 字段无效。');
            }
            fields.set(kind, field as Field);
          }
        }
        state.set(deviceId, { entityId: device.entityId, fields });
      }
      const storedWatermarks = parseJson<Record<string, string>>(rowString(base, 'watermarks_json'), 'checkpoint 水位');
      for (const [key, marker] of Object.entries(storedWatermarks)) watermarks.set(key, marker);
    }
    const baseTime = base ? rowNumber(base, 'time_ms') : null;
    const gaps = baseTime === null
      ? db.prepare('SELECT * FROM history_gaps WHERE scene_id = ? AND start_ms <= ? ORDER BY start_ms, gap_id').all(sceneId, end)
      : db.prepare('SELECT * FROM history_gaps WHERE scene_id = ? AND end_ms > ? AND start_ms <= ? ORDER BY start_ms, gap_id').all(sceneId, baseTime, end);
    const disconnected = baseTime === null
      ? db.prepare("SELECT end_ms AS start_ms, NULL AS device_ids_json FROM coverage_segments WHERE session_id = ? AND close_reason = 'closed' AND end_ms <= ?").all(sessionId, end)
      : db.prepare("SELECT end_ms AS start_ms, NULL AS device_ids_json FROM coverage_segments WHERE session_id = ? AND close_reason = 'closed' AND end_ms > ? AND end_ms <= ?").all(sessionId, baseTime, end);
    gaps.push(...disconnected);
    gaps.sort((a, b) => rowNumber(a, 'start_ms') - rowNumber(b, 'start_ms'));
    let gapIndex = 0;
    const watermarkParts = (key: string): string[] => {
      const parts = parseJson<unknown>(key, 'checkpoint 水位键');
      if (!Array.isArray(parts) || parts.length !== 4 || parts.some((part) => typeof part !== 'string')) {
        return fail('HISTORY_DATABASE_INVALID', 'checkpoint 水位键无效。');
      }
      return parts as string[];
    };
    const applyGap = (gap: Row): void => {
      let affected: Set<string> | null = null;
      if (gap.device_ids_json !== null) {
        const ids = parseJson<unknown>(rowString(gap, 'device_ids_json'), '清理设备列表');
        if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) return fail('HISTORY_DATABASE_INVALID', '清理设备列表无效。');
        affected = new Set(ids as string[]);
      }
      if (affected === null) state.clear();
      else for (const id of affected) state.delete(id);
      for (const key of watermarks.keys()) {
        if (affected === null || affected.has(watermarkParts(key)[1])) watermarks.delete(key);
      }
    };
    const statement = baseTime === null
      ? db.prepare('SELECT * FROM history_events WHERE session_id = ? AND event_time_ms <= ? ORDER BY event_time_ms, row_id')
      : db.prepare('SELECT * FROM history_events WHERE session_id = ? AND event_time_ms > ? AND event_time_ms <= ? ORDER BY event_time_ms, row_id');
    const rows = baseTime === null ? statement.iterate(sessionId, end) : statement.iterate(sessionId, baseTime, end);
    for (const row of rows) {
      const { event, quality } = indexedEvent(row, this.options.projectId, sceneId);
      const time = event.eventTimeUtcMs;
      while (gapIndex < gaps.length && rowNumber(gaps[gapIndex], 'start_ms') <= time) applyGap(gaps[gapIndex++]);
      // 共享 checkpoint 以 deviceId 为键，无法同时保存真实/模拟两组值；模拟事件只保留在独立标识的事件流，不覆盖设备基准。
      if (event.sourceKind === 'simulation') continue;
      if (!captureVersionId || event.sceneVersionId !== captureVersionId) {
        // 版本未知的迟到事件不能映射到当前实体，也不能让旧字段继续被当作现值。
        state.delete(event.deviceId);
        for (const markerKey of watermarks.keys()) if (watermarkParts(markerKey)[1] === event.deviceId) watermarks.delete(markerKey);
        continue;
      }
      const key = JSON.stringify([event.sourceId, event.deviceId, event.kind, event.sourceKind]);
      if (quality === 'recorded' && (event.sourceSequence || event.sourceEventId)) {
        // 仅保存实际观察到的来源标识，不推断序号连续性或跨事件因果顺序。
        watermarks.set(key, JSON.stringify({ sourceSequence: event.sourceSequence ?? null, sourceEventId: event.sourceEventId ?? null }));
      } else {
        watermarks.delete(key);
      }
      if (event.kind === 'spawn' || event.kind === 'despawn') {
        // 生命周期事件不在 checkpoint 的字段结构中，旧生命周期的值不能跨越该边界沿用。
        state.delete(event.deviceId);
        for (const markerKey of watermarks.keys()) {
          if (watermarkParts(markerKey)[1] === event.deviceId) watermarks.delete(markerKey);
        }
        continue;
      }
      if (event.kind === 'quality') {
        const payload = event.payload;
        const status = quality === 'recorded' && eventPayloadValid(event) && payload && typeof payload === 'object' && !Array.isArray(payload)
          ? payload.status : quality === 'invalid' ? 'invalid' : 'unknown';
        // 质量事件只表达质量；它不能把缺失或未知的历史字段重新证明为 recorded。
        const device = state.get(event.deviceId);
        if (device && status !== 'recorded') for (const [kind, field] of device.fields) {
          device.fields.set(kind, { ...field, quality: status === 'invalid' ? 'invalid' : 'unknown' });
        }
        continue;
      }
      if (event.kind !== 'state' && event.kind !== 'position' && event.kind !== 'rotation') continue;
      let device = state.get(event.deviceId);
      const entityConflictKey = JSON.stringify(['', event.deviceId, '@entity', '']);
      if (!device) {
        device = { entityId: event.entityId ?? null, fields: new Map() };
        state.set(event.deviceId, device);
      } else if (event.entityId && device.entityId && event.entityId !== device.entityId) {
        device.entityId = null;
        watermarks.set(entityConflictKey, 'conflict');
      } else if (event.entityId && device.entityId === null && !watermarks.has(entityConflictKey)) {
        device.entityId = event.entityId;
      }
      const previous = device.fields.get(event.kind);
      if (previous && previous.eventTimeUtcMs === time) {
        // 相同事件时间不能证明先后；保留一个已观察值但明确标记未知。
        device.fields.set(event.kind, { ...previous, quality: 'unknown' });
        for (const markerKey of watermarks.keys()) {
          const parts = watermarkParts(markerKey);
          if (parts[1] === event.deviceId && parts[2] === event.kind) watermarks.delete(markerKey);
        }
        continue;
      }
      if (!eventPayloadValid(event)) {
        if (previous) device.fields.set(event.kind, {
          ...previous, quality: quality === 'unknown' ? 'unknown' : 'invalid', eventTimeUtcMs: time, sourceKind: event.sourceKind, timeBasis: event.timeBasis ?? 'source'
        });
        continue;
      }
      const payload = event.payload as Record<string, JsonValue>;
      if (event.kind === 'state') {
        device.fields.set('state', { value: payload.value, quality, eventTimeUtcMs: time, sourceKind: event.sourceKind, timeBasis: event.timeBasis ?? 'source' });
      } else {
        device.fields.set(event.kind, {
          value: payload.value, coordinateSpace: payload.coordinateSpace,
          quality, eventTimeUtcMs: time, sourceKind: event.sourceKind, timeBasis: event.timeBasis ?? 'source'
        });
      }
    }
    while (gapIndex < gaps.length) applyGap(gaps[gapIndex++]);
    const versionRows = db.prepare(`SELECT scene_version_id, record_json FROM scene_versions WHERE scene_id = ? AND effective_from_ms <= ?
      AND (effective_to_ms IS NULL OR effective_to_ms > ?) LIMIT 2`).all(sceneId, end, end);
    const versionId = versionRows.length === 1 ? rowString(versionRows[0], 'scene_version_id') : null;
    const version = versionRows.length === 1 ? parseJson<SceneVersionRecord>(rowString(versionRows[0], 'record_json'), '场景版本') : null;
    const entities = new Set(version?.scene.entities.map((entity) => entity.entityId) ?? []);
    const stateJson = JSON.stringify(Object.fromEntries([...state].map(([deviceId, device]) => [deviceId, {
      entityId: device.entityId && entities.has(device.entityId) ? device.entityId : null,
      ...Object.fromEntries(device.fields)
    }])));
    db.prepare(`INSERT INTO history_checkpoints
      (checkpoint_id, session_id, project_id, scene_id, scene_version_id, time_ms, state_json, quality, watermarks_json, valid)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'partial', ?, 1)`)
      .run(randomUUID(), sessionId, this.options.projectId, sceneId, versionId, end, stateJson, JSON.stringify(Object.fromEntries(watermarks)));
  }

  private snapshotMetadata(db: DatabaseSync, query: HistoryQuery): Pick<QuerySnapshot, 'coverage' | 'gaps' | 'versions' | 'checkpoints'> {
    // 采集器连接或 heartbeat 不能证明消息完整，故本地 MQTT 的覆盖始终未知。
    const coverage: Interval[] = [];
    const beforeFirstConnection = db.prepare(`SELECT s.started_ms, COALESCE(s.stopped_ms, s.last_heartbeat_ms) AS confirmed_end,
      MIN(c.start_ms) AS first_connection FROM capture_sessions s
      LEFT JOIN coverage_segments c ON c.session_id = s.session_id
      WHERE s.scene_id = ? AND s.started_ms < ? AND COALESCE(s.stopped_ms, s.last_heartbeat_ms) > ?
        AND NOT EXISTS (SELECT 1 FROM history_events e WHERE e.session_id = s.session_id AND e.source_kind = 'simulation')
      GROUP BY s.session_id, s.started_ms, s.stopped_ms, s.last_heartbeat_ms LIMIT 50001`)
      .all(query.sceneId, query.endUtcMsExclusive, query.startUtcMs)
      .map((row) => ({
        startUtcMs: Math.max(query.startUtcMs, rowNumber(row, 'started_ms')),
        endUtcMsExclusive: Math.min(query.endUtcMsExclusive, row.first_connection === null
          ? rowNumber(row, 'confirmed_end') : rowNumber(row, 'first_connection'))
      }));
    const disconnected = db.prepare(`SELECT closed_ms, next_start_ms, session_end_ms FROM (
      SELECT c.end_ms AS closed_ms, c.close_reason,
        LEAD(c.start_ms) OVER (PARTITION BY c.session_id ORDER BY c.start_ms, c.segment_id) AS next_start_ms,
        COALESCE(s.stopped_ms, s.last_heartbeat_ms) AS session_end_ms
      FROM coverage_segments c JOIN capture_sessions s ON s.session_id = c.session_id WHERE c.scene_id = ?
        AND NOT EXISTS (SELECT 1 FROM history_events e WHERE e.session_id = s.session_id AND e.source_kind = 'simulation')
    ) WHERE close_reason = 'closed' AND closed_ms < ? AND COALESCE(next_start_ms, session_end_ms) > ? LIMIT 50001`)
      .all(query.sceneId, query.endUtcMsExclusive, query.startUtcMs)
      .map((row) => ({
        startUtcMs: Math.max(query.startUtcMs, rowNumber(row, 'closed_ms')),
        endUtcMsExclusive: Math.min(query.endUtcMsExclusive,
          row.next_start_ms === null ? rowNumber(row, 'session_end_ms') : rowNumber(row, 'next_start_ms'))
      }));
    const stopped = db.prepare(`SELECT previous_end, started_ms FROM (
      SELECT started_ms, MAX(COALESCE(stopped_ms, 9007199254740991)) OVER (
        ORDER BY started_ms, session_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ) AS previous_end FROM capture_sessions WHERE scene_id = ?
    ) WHERE previous_end IS NOT NULL AND previous_end < started_ms AND previous_end < ? AND started_ms > ? LIMIT 50001`)
      .all(query.sceneId, query.endUtcMsExclusive, query.startUtcMs)
      .map((row) => ({ startUtcMs: Math.max(query.startUtcMs, rowNumber(row, 'previous_end')),
        endUtcMsExclusive: Math.min(query.endUtcMsExclusive, rowNumber(row, 'started_ms')) }));
    const removedRows = db.prepare('SELECT * FROM history_gaps WHERE scene_id = ? AND start_ms < ? AND end_ms > ? LIMIT 50001')
      .all(query.sceneId, query.endUtcMsExclusive, query.startUtcMs);
    if (beforeFirstConnection.length > 50_000 || disconnected.length > 50_000 || stopped.length > 50_000 || removedRows.length > 50_000) {
      return fail('HISTORY_QUERY_LIMIT', '所选范围的缺口过多，请缩小范围。');
    }
    const removed = removedRows
      .filter((row) => affectsDevices(row.device_ids_json === null ? null : rowString(row, 'device_ids_json'), query.deviceIds))
      .map((row) => ({
        startUtcMs: Math.max(query.startUtcMs, rowNumber(row, 'start_ms')),
        endUtcMsExclusive: Math.min(query.endUtcMsExclusive, rowNumber(row, 'end_ms'))
      }));
    const gaps = mergeIntervals([...beforeFirstConnection, ...disconnected, ...stopped, ...removed]);
    const versionRows = db.prepare(`SELECT * FROM scene_versions WHERE scene_id = ? AND effective_from_ms < ?
      AND (effective_to_ms IS NULL OR effective_to_ms > ?) ORDER BY effective_from_ms, scene_version_id LIMIT 10001`)
      .all(query.sceneId, query.endUtcMsExclusive, query.startUtcMs);
    if (versionRows.length > 10_000 || gaps.length > 50_000) return fail('HISTORY_QUERY_LIMIT', '所选范围的场景版本或缺口过多，请缩小范围。');
    const versions = versionRows.map((row) => {
      const version = parseJson<SceneVersionRecord>(rowString(row, 'record_json'), '场景版本');
      if (!version || typeof version !== 'object' || version.projectId !== this.options.projectId || version.sceneId !== query.sceneId ||
          version.sceneVersionId !== rowString(row, 'scene_version_id') ||
          version.effectiveFromUtcMs !== rowNumber(row, 'effective_from_ms') ||
          version.effectiveToUtcMs !== nullableNumber(row, 'effective_to_ms') ||
          (version.effectiveToUtcMs !== null && version.effectiveToUtcMs <= version.effectiveFromUtcMs) ||
          !SceneDocumentSchema.safeParse(version.scene).success || version.scene.projectId !== version.projectId || version.scene.sceneId !== version.sceneId ||
          !Array.isArray(version.assets) || version.assets.some((asset) => !ProjectAssetSchema.safeParse(asset).success) ||
          new Set(version.assets.map((asset) => asset.assetId)).size !== version.assets.length ||
          version.scene.mqtt.enabled || version.scene.mqtt.url || version.scene.mqtt.username ||
          version.scene.mqtt.credentialRef !== null || version.scene.mqtt.simulator.enabled) {
        return fail('HISTORY_DATABASE_INVALID', '场景版本记录、清单或脱敏状态无效。');
      }
      rejectObviousCredentials(version);
      if (version.effectiveToUtcMs === null) {
        // 只读打开崩溃或意外退出的历史库时不能假定版本仍在运行，只覆盖最后一次可证明的采集心跳。
        const confirmed = db.prepare('SELECT MAX(last_heartbeat_ms) AS last_time FROM capture_sessions WHERE scene_version_id = ?')
          .get(version.sceneVersionId);
        if (!confirmed || confirmed.last_time === null) return fail('HISTORY_DATABASE_INVALID', '未结束的场景版本没有可验证的采集会话。');
        const last = rowNumber(confirmed, 'last_time');
        if (last < version.effectiveFromUtcMs || last >= Number.MAX_SAFE_INTEGER) return fail('HISTORY_DATABASE_INVALID', '场景版本的确认时间无效。');
        return { ...version, effectiveToUtcMs: Math.max(version.effectiveFromUtcMs + 1, last + 1) };
      }
      return version;
    });
    const checkpointRow = db.prepare(`SELECT * FROM history_checkpoints WHERE scene_id = ? AND valid = 1 AND time_ms < ?
      ORDER BY time_ms DESC, row_id DESC LIMIT 1`).get(query.sceneId, query.startUtcMs);
    const checkpoints: HistoryCheckpoint[] = [];
    if (checkpointRow) {
      const checkpointTime = rowNumber(checkpointRow, 'time_ms');
      const interveningGaps = db.prepare('SELECT * FROM history_gaps WHERE scene_id = ? AND start_ms < ? AND end_ms > ?')
        .all(query.sceneId, query.startUtcMs, checkpointTime);
      const disconnectedAfterCheckpoint = db.prepare(`SELECT 1 AS present FROM coverage_segments
        WHERE scene_id = ? AND close_reason = 'closed' AND end_ms > ? AND end_ms < ? LIMIT 1`)
        .get(query.sceneId, checkpointTime, query.startUtcMs);
      const stoppedAfterCheckpoint = db.prepare(`SELECT 1 AS present FROM capture_sessions
        WHERE scene_id = ? AND stopped_ms >= ? AND stopped_ms < ? LIMIT 1`)
        .get(query.sceneId, checkpointTime, query.startUtcMs);
      if (!disconnectedAfterCheckpoint && !stoppedAfterCheckpoint && !interveningGaps.some((row) => affectsDevices(row.device_ids_json === null ? null : rowString(row, 'device_ids_json'), query.deviceIds))) {
        const state = parseJson<Record<string, JsonValue>>(rowString(checkpointRow, 'state_json'), 'checkpoint 状态');
        jsonText(state, 'checkpoint 状态');
        rejectObviousCredentials(state);
        const selected = query.deviceIds === undefined ? null : new Set(query.deviceIds);
        const filteredState = selected === null ? state : Object.fromEntries(Object.entries(state).filter(([device]) => selected.has(device)));
        const versionId = checkpointRow.scene_version_id;
        if (versionId !== null && typeof versionId !== 'string') return fail('HISTORY_DATABASE_INVALID', 'checkpoint 场景版本无效。');
        const quality = rowString(checkpointRow, 'quality');
        if (quality !== 'partial' && quality !== 'complete') return fail('HISTORY_DATABASE_INVALID', 'checkpoint 质量无效。');
        checkpoints.push({
          checkpointId: rowString(checkpointRow, 'checkpoint_id'), projectId: this.options.projectId,
          sceneId: query.sceneId, sceneVersionId: versionId, timeUtcMs: checkpointTime,
          // 数据库保留来源标识作为观测证据，但协议未证明它们是可比较的全来源因果水位。
          state: filteredState, quality, sourceWatermarks: {}
        });
      }
    }
    return { coverage, gaps, versions, checkpoints };
  }

  private closeSnapshot(snapshot: QuerySnapshot): void {
    let failure: unknown;
    try {
      if (snapshot.connection.isTransaction) snapshot.connection.exec('ROLLBACK');
    } catch (error) { failure = error; }
    try {
      if (snapshot.connection.isOpen) snapshot.connection.close();
    } catch (error) {
      if (failure) return fail('HISTORY_CLOSE_FAILED', '关闭查询快照失败。', `${errorInfo(failure).detail ?? String(failure)}; ${errorInfo(error).detail ?? String(error)}`);
      failure = error;
    }
    if (failure) throw failure;
  }

  private startQuery(queryId: string, rawQuery: HistoryQuery): void {
    stringValue(queryId, 'queryId');
    const query = queryValue(rawQuery, this.options.projectId);
    if (this.queries.has(queryId)) return fail('HISTORY_QUERY_EXISTS', '查询 ID 已存在。');
    if (this.queries.size >= MAX_QUERIES) return fail('HISTORY_QUERY_LIMIT', '打开的历史查询过多，请先取消其他查询。');
    // 在固定查询快照之前记录同一监视连接的版本，避免漏掉并发提交。
    const databaseVersion = rowNumber(this.db().prepare('PRAGMA data_version').get(), 'data_version');
    const connection = new this.Sqlite(this.options.databasePath, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
    const snapshot: QuerySnapshot = { connection, databaseVersion, query, coverage: [], gaps: [], versions: [], checkpoints: [], cursors: new Map(), cursorKeys: new Map() };
    try {
      connection.exec('PRAGMA trusted_schema = OFF');
      connection.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
      connection.exec('PRAGMA query_only = ON');
      connection.exec('BEGIN');
      // 立即读取元数据，固定 WAL 快照，而不是等到首次分页才建立快照。
      this.validateMetadata(connection);
      this.validateSchema(connection);
      Object.assign(snapshot, this.snapshotMetadata(connection, query));
      this.queries.set(queryId, snapshot);
    } catch (error) {
      try { this.closeSnapshot(snapshot); } catch (closeError) {
        if (connection.isOpen) this.queries.set(queryId, snapshot);
        return fail('HISTORY_CLOSE_FAILED', '创建查询失败且快照关闭失败。', `${errorInfo(error).detail ?? String(error)}; ${errorInfo(closeError).detail ?? String(closeError)}`);
      }
      throw error;
    }
  }

  private auditRead(rawQuery: HistoryQuery): void {
    const query = queryValue(rawQuery, this.options.projectId);
    this.write(() => this.db().prepare(`INSERT INTO history_audit
      (action, time_ms, project_id, scene_id, query_json, affected_count) VALUES ('read', ?, ?, ?, ?, NULL)`)
      .run(Date.now(), this.options.projectId, query.sceneId, JSON.stringify(query)));
  }

  private readPage(queryId: string, cursor?: string): Omit<HistoryPage, 'auditRecorded'> {
    stringValue(queryId, 'queryId');
    const snapshot = this.queries.get(queryId);
    if (!snapshot) return fail('HISTORY_QUERY_NOT_FOUND', '历史查询不存在或已经取消。');
    let position: { time: number; rowId: number } | undefined;
    if (cursor !== undefined) {
      stringValue(cursor, 'cursor');
      position = snapshot.cursors.get(cursor);
      if (!position) return fail('HISTORY_CURSOR_INVALID', '历史查询游标不存在或不属于该查询。');
    }
    const filter = deviceFilter(snapshot.query);
    const keyset = position ? ' AND (event_time_ms > ? OR (event_time_ms = ? AND row_id > ?))' : '';
    const values: (string | number)[] = [snapshot.query.sceneId, snapshot.query.startUtcMs, snapshot.query.endUtcMsExclusive, ...filter.values];
    if (position) values.push(position.time, position.time, position.rowId);
    const rows = snapshot.connection.prepare(`SELECT row_id, project_id, scene_id, event_id, source_id, source_kind, source_event_id,
      device_id, event_kind, event_time_ms, received_time_ms, effective_quality, event_json FROM history_events
      WHERE scene_id = ? AND event_time_ms >= ? AND event_time_ms < ?${filter.sql}${keyset}
      ORDER BY event_time_ms, row_id LIMIT ${PAGE_SIZE + 1}`).iterate(...values);
    const events: HistoryEvent[] = [];
    let eventBytes = 0;
    let last: { time: number; rowId: number } | null = null;
    let hasMore = false;
    for (const row of rows) {
      const text = rowString(row, 'event_json');
      const bytes = Buffer.byteLength(text, 'utf8');
      if (bytes > MAX_EVENT_BYTES) return fail('HISTORY_EVENT_TOO_LARGE', '历史记录中的单条事件超过 64 MiB，无法安全读取。');
      if (events.length === PAGE_SIZE || (events.length > 0 && eventBytes + bytes > PAGE_EVENT_BYTES)) {
        hasMore = true;
        break;
      }
      const { event, quality } = indexedEvent(row, this.options.projectId, snapshot.query.sceneId);
      events.push({ ...event, quality });
      eventBytes += bytes;
      last = { time: rowNumber(row, 'event_time_ms'), rowId: rowNumber(row, 'row_id') };
    }
    let nextCursor: string | null = null;
    if (hasMore && last) {
      const key = `${last.time}:${last.rowId}`;
      nextCursor = snapshot.cursorKeys.get(key) ?? randomUUID();
      snapshot.cursorKeys.set(key, nextCursor);
      snapshot.cursors.set(nextCursor, last);
    }
    const first = cursor === undefined;
    return {
      queryId, databaseVersion: snapshot.databaseVersion, coverageStatus: 'unknown', events, eventBytes, nextCursor,
      coverage: first ? snapshot.coverage : [], gaps: first ? snapshot.gaps : [],
      versions: first ? snapshot.versions : [], checkpoints: first ? snapshot.checkpoints : []
    };
  }

  private cancelQuery(queryId: string): void {
    stringValue(queryId, 'queryId');
    const snapshot = this.queries.get(queryId);
    if (!snapshot) return;
    try {
      this.closeSnapshot(snapshot);
    } finally {
      // 关闭失败时保留仍打开的连接，供 dispose 再次清理。
      if (!snapshot.connection.isOpen) this.queries.delete(queryId);
    }
  }

  private capabilities(sceneId: string): HistoryCapabilitySummary {
    if (!UUID_PATTERN.test(sceneId)) return fail('HISTORY_INVALID_ARGUMENT', '场景 ID 无效。');
    const db = this.db();
    db.exec('BEGIN');
    try {
      this.validateMetadata(db);
      this.validateSchema(db);
      const first = db.prepare('SELECT event_time_ms FROM history_events WHERE project_id = ? AND scene_id = ? ORDER BY event_time_ms, row_id LIMIT 1').get(this.options.projectId, sceneId);
      const last = db.prepare('SELECT event_time_ms FROM history_events WHERE project_id = ? AND scene_id = ? ORDER BY event_time_ms DESC, row_id DESC LIMIT 1').get(this.options.projectId, sceneId);
      const start = first ? rowNumber(first, 'event_time_ms') : null;
      const end = last ? rowNumber(last, 'event_time_ms') : null;
      if ((start === null) !== (end === null) || (end !== null && end >= Number.MAX_SAFE_INTEGER)) {
        return fail('HISTORY_DATABASE_INVALID', '历史事件范围无法安全表示。');
      }
      const result: HistoryCapabilitySummary = {
        schemaVersion: rowNumber(db.prepare('PRAGMA user_version').get(), 'user_version'),
        knownEventRange: start === null || end === null ? null : { startUtcMs: start, endUtcMsExclusive: end + 1 },
        recordedVersions: rowNumber(db.prepare('SELECT COUNT(*) AS total FROM scene_versions WHERE project_id = ? AND scene_id = ?').get(this.options.projectId, sceneId), 'total')
      };
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { if (db.isTransaction) db.exec('ROLLBACK'); } catch (rollbackError) {
        this.unusable = true;
        return fail('HISTORY_ROLLBACK_FAILED', '读取来源能力失败且事务无法关闭，连接已停用。', errorInfo(rollbackError).detail);
      }
      throw error;
    }
  }

  private listAudit(sceneId: string, rawCursor?: HistoryAuditCursor): HistoryAuditPage {
    stringValue(sceneId, 'sceneId');
    const cursor = rawCursor === undefined ? undefined : HistoryAuditCursorSchema.parse(rawCursor);
    const db = this.db();
    const condition = cursor ? ' AND (time_ms, audit_id) < (?, ?)' : '';
    const values: Array<string | number> = [MAX_AUDIT_QUERY_BYTES, this.options.projectId, sceneId];
    if (cursor) values.push(cursor.timeUtcMs, cursor.auditId);
    values.push(AUDIT_PAGE_SIZE + 1);
    const rows = db.prepare(`SELECT audit_id, action, time_ms, project_id, scene_id, affected_count,
      length(CAST(query_json AS BLOB)) AS query_bytes,
      CASE WHEN length(CAST(query_json AS BLOB)) <= ? THEN query_json ELSE NULL END AS query_json
      FROM history_audit WHERE project_id = ? AND scene_id = ?${condition}
      ORDER BY time_ms DESC, audit_id DESC LIMIT ?`).iterate(...values);
    const entries: HistoryAuditEntry[] = [];
    let hasMore = false;
    for (const row of rows) {
      if (entries.length === AUDIT_PAGE_SIZE) { hasMore = true; break; }
      const id = rowNumber(row, 'audit_id');
      const time = rowNumber(row, 'time_ms');
      const action = rowString(row, 'action');
      const count = nullableNumber(row, 'affected_count');
      const size = rowNumber(row, 'query_bytes');
      if (id <= 0 || size < 0 || size > MAX_AUDIT_QUERY_BYTES || rowString(row, 'project_id') !== this.options.projectId ||
          rowString(row, 'scene_id') !== sceneId || !['read', 'remove', 'purge'].includes(action) ||
          (action === 'read' ? count !== null : count === null || count < 0)) {
        return fail('HISTORY_DATABASE_INVALID', '历史审计记录的索引或内容无效。');
      }
      if (action === 'purge') {
        const details = parseJson<Record<string, unknown>>(rowString(row, 'query_json'), '历史清空审计');
        if (!details || details.projectId !== this.options.projectId || details.sceneId !== sceneId || Object.keys(details).length !== 4 ||
            typeof details.checkpointCount !== 'number' || !Number.isSafeInteger(details.checkpointCount) || details.checkpointCount < 0 ||
            typeof details.versionCount !== 'number' || !Number.isSafeInteger(details.versionCount) || details.versionCount < 0) {
          return fail('HISTORY_DATABASE_INVALID', '历史清空审计与索引不一致。');
        }
        entries.push({ cursor: { timeUtcMs: time, auditId: id }, action, affectedCount: count!,
          checkpointCount: details.checkpointCount, versionCount: details.versionCount });
        continue;
      }
      const result = HistoryQuerySchema.safeParse(parseJson<unknown>(rowString(row, 'query_json'), '历史审计查询'));
      if (!result.success || result.data.projectId !== this.options.projectId || result.data.sceneId !== sceneId) {
        return fail('HISTORY_DATABASE_INVALID', '历史审计查询与索引不一致。');
      }
      entries.push({
        cursor: { timeUtcMs: time, auditId: id }, action: action as 'read' | 'remove',
        startUtcMs: result.data.startUtcMs, endUtcMsExclusive: result.data.endUtcMsExclusive,
        deviceCount: result.data.deviceIds?.length ?? null, affectedCount: count
      });
    }
    return { entries, nextCursor: hasMore ? entries[entries.length - 1].cursor : null };
  }

  private listArchives(currentSceneIds: string[]): HistoryArchiveSummary[] {
    if (!Array.isArray(currentSceneIds)) return fail('HISTORY_INVALID_ARGUMENT', '当前场景列表无效。');
    for (const id of currentSceneIds) stringValue(id, 'sceneId');
    const current = new Set(currentSceneIds);
    const db = this.db();
    this.validateMetadata(db);
    const cleanup = rowNumber(db.prepare('PRAGMA user_version').get(), 'user_version') >= 2;
    const rows = db.prepare(`SELECT s.scene_id,
      COALESCE((SELECT scene_name FROM capture_sessions n WHERE n.scene_id = s.scene_id ORDER BY started_ms DESC, rowid DESC LIMIT 1), '') AS scene_name,
      (SELECT MIN(event_time_ms) FROM history_events e WHERE e.scene_id = s.scene_id) AS event_start,
      (SELECT MAX(event_time_ms) FROM history_events e WHERE e.scene_id = s.scene_id) AS event_end,
      (SELECT COUNT(*) FROM scene_versions v WHERE v.scene_id = s.scene_id) AS version_count,
      ${cleanup ? '(SELECT COUNT(*) FROM history_object_cleanup c WHERE c.scene_id = s.scene_id)' : '0'} AS pending_count
      FROM (SELECT scene_id FROM capture_sessions UNION SELECT scene_id FROM scene_versions
        UNION SELECT scene_id FROM history_events UNION SELECT scene_id FROM history_gaps
        ${cleanup ? 'UNION SELECT scene_id FROM history_object_cleanup' : ''}
        UNION SELECT scene_id FROM history_audit WHERE project_id = ?) s ORDER BY s.scene_id`).all(this.options.projectId);
    return rows.map((row) => {
      const firstEvent = nullableNumber(row, 'event_start');
      const lastEvent = nullableNumber(row, 'event_end');
      // 归档范围取实际存在的事件，不把采集器在线时间冒充来源数据覆盖。
      return {
        sceneId: rowString(row, 'scene_id'), sceneName: rowString(row, 'scene_name'),
        deleted: !current.has(rowString(row, 'scene_id')), startUtcMs: firstEvent,
        endUtcMsExclusive: lastEvent === null ? null : lastEvent + 1, versionCount: rowNumber(row, 'version_count'),
        pendingObjectCount: rowNumber(row, 'pending_count')
      };
    });
  }

  private removeRange(rawQuery: HistoryQuery): boolean {
    const query = queryValue(rawQuery, this.options.projectId);
    return this.write(() => {
      const db = this.db();
      const filter = deviceFilter(query);
      const result = db.prepare(`DELETE FROM history_events WHERE scene_id = ? AND event_time_ms >= ? AND event_time_ms < ?${filter.sql}`)
        .run(query.sceneId, query.startUtcMs, query.endUtcMsExclusive, ...filter.values);
      const count = Number(result.changes);
      if (!Number.isSafeInteger(count)) return fail('HISTORY_DATABASE_INVALID', '删除事件数量超出安全范围。');
      if (count > 0) {
        db.prepare(`INSERT INTO history_gaps (scene_id, start_ms, end_ms, device_ids_json, deleted_count, created_ms)
          VALUES (?, ?, ?, ?, ?, ?)`).run(query.sceneId, query.startUtcMs, query.endUtcMsExclusive,
          query.deviceIds === undefined ? null : JSON.stringify(query.deviceIds), count, Date.now());
        // checkpoint 聚合多个设备，无法只失效其中一部分，故保守失效整个相关场景。
        db.prepare('UPDATE history_checkpoints SET valid = 0 WHERE scene_id = ? AND time_ms >= ?')
          .run(query.sceneId, query.startUtcMs);
      }
      db.prepare(`INSERT INTO history_audit (action, time_ms, project_id, scene_id, query_json, affected_count)
        VALUES ('remove', ?, ?, ?, ?, ?)`).run(Date.now(), this.options.projectId, query.sceneId, JSON.stringify(query), count);
      return count > 0;
    });
  }

  private *validatedVersions(db: DatabaseSync): Generator<SceneVersionRecord> {
    const orphan = db.prepare(`SELECT 1 AS present FROM scene_version_assets a
      LEFT JOIN scene_versions v ON v.scene_version_id = a.scene_version_id
      WHERE v.scene_version_id IS NULL LIMIT 1`).get();
    if (orphan) return fail('HISTORY_DATABASE_INVALID', '历史资源引用包含无效的场景版本。');
    const references = db.prepare('SELECT asset_id FROM scene_version_assets WHERE scene_version_id = ?');
    for (const row of db.prepare('SELECT scene_version_id, project_id, scene_id, effective_from_ms, effective_to_ms, record_json FROM scene_versions').iterate()) {
      const versionId = rowString(row, 'scene_version_id');
      const version = parseJson<SceneVersionRecord>(rowString(row, 'record_json'), '场景版本');
      if (!version || version.projectId !== this.options.projectId || version.projectId !== rowString(row, 'project_id') ||
          version.sceneId !== rowString(row, 'scene_id') || version.sceneVersionId !== versionId ||
          version.effectiveFromUtcMs !== rowNumber(row, 'effective_from_ms') ||
          version.effectiveToUtcMs !== nullableNumber(row, 'effective_to_ms') ||
          !version.scene || version.scene.projectId !== version.projectId || version.scene.sceneId !== version.sceneId ||
          !Array.isArray(version.assets) || !SceneDocumentSchema.safeParse(version.scene).success ||
          version.assets.some((asset) => !ProjectAssetSchema.safeParse(asset).success)) {
        return fail('HISTORY_DATABASE_INVALID', '场景版本记录无效，无法确认资源引用。');
      }
      rejectObviousCredentials(version);
      if (version.scene.mqtt.enabled || version.scene.mqtt.url || version.scene.mqtt.username || version.scene.mqtt.credentialRef !== null || version.scene.mqtt.simulator.enabled) {
        return fail('HISTORY_SENSITIVE_DATA', '历史场景包含未脱敏的实时连接，不能确认资源引用。');
      }
      const expected = assetIds(version);
      const actual = new Set(references.all(versionId).map((item) => rowString(item, 'asset_id')));
      if (expected.size !== actual.size || [...expected].some((id) => !actual.has(id))) {
        return fail('HISTORY_DATABASE_INVALID', '历史资源引用索引与场景版本不一致。', versionId);
      }
      yield version;
    }
  }

  private purgeScene(sceneId: string): HistoryPurgeCommit {
    if (!UUID_PATTERN.test(sceneId)) return fail('HISTORY_INVALID_ARGUMENT', '场景 ID 无效。');
    return this.write(() => {
      const db = this.db();
      this.validateSchema(db);
      if (this.queries.size || db.prepare('SELECT 1 FROM capture_sessions WHERE stopped_ms IS NULL LIMIT 1').get()) {
        return fail('HISTORY_IN_USE', '请先关闭历史查询并停止项目历史采集。');
      }
      const candidates = new Map<string, number>();
      const retained = new Set<string>();
      const sizes = new Map<string, number>();
      const versionIds = new Set<string>();
      const targetAssetIds = new Set<string>();
      const retainedVersions: SceneVersionRecord[] = [];
      for (const version of this.validatedVersions(db)) {
        const available = new Set(version.assets.map((asset) => asset.assetId));
        if ([...assetIds(version)].some((id) => !available.has(id))) {
          return fail('HISTORY_DATABASE_INVALID', '历史版本的资源清单不完整，未清理。');
        }
        if (version.sceneId === sceneId) {
          versionIds.add(version.sceneVersionId);
          for (const id of available) targetAssetIds.add(id);
        } else retainedVersions.push(version);
        for (const asset of version.assets) for (const file of asset.files) {
          if (sizes.has(file.sha256) && sizes.get(file.sha256) !== file.size) return fail('HISTORY_DATABASE_INVALID', '历史资源摘要对应的大小不一致。');
          sizes.set(file.sha256, file.size);
          if (version.sceneId === sceneId) candidates.set(file.sha256, file.size);
          else retained.add(file.sha256);
        }
      }
      for (const version of retainedVersions) {
        const available = new Set(version.assets.map((asset) => asset.assetId));
        for (const id of targetAssetIds) {
          if (!available.has(id) && (containsAssetReference(version.scene, id) || version.assets.some((asset) => containsAssetReference(asset.metadata, id)))) {
            return fail('HISTORY_ASSET_REFERENCE_UNKNOWN', '其他历史版本存在无法确定的资源引用，未清理。');
          }
        }
      }
      for (const table of ['coverage_segments', 'history_events', 'history_checkpoints']) {
        const mismatch = db.prepare(`SELECT 1 FROM ${table} x LEFT JOIN capture_sessions s ON s.session_id = x.session_id
          WHERE (x.scene_id = ? OR s.scene_id = ?) AND (s.session_id IS NULL OR x.scene_id != s.scene_id OR s.project_id != ?) LIMIT 1`)
          .get(sceneId, sceneId, this.options.projectId);
        if (mismatch) return fail('HISTORY_DATABASE_INVALID', '历史记录与采集场景不一致，未清理。');
      }
      for (const table of ['capture_sessions', 'history_checkpoints']) {
        if (db.prepare(`SELECT 1 FROM ${table} WHERE scene_id = ? AND project_id != ? LIMIT 1`).get(sceneId, this.options.projectId)) {
          return fail('HISTORY_DATABASE_INVALID', '历史记录不属于当前项目，未清理。');
        }
        if (db.prepare(`SELECT 1 FROM ${table} x JOIN scene_versions v ON v.scene_version_id = x.scene_version_id
          WHERE v.scene_id = ? AND x.scene_id != ? LIMIT 1`).get(sceneId, sceneId)) {
          return fail('HISTORY_DATABASE_INVALID', '其他场景引用了待清理版本，未清理。');
        }
      }
      for (const row of db.prepare('SELECT * FROM history_events WHERE scene_id = ?').iterate(sceneId)) {
        const { event } = indexedEvent(row, this.options.projectId, sceneId);
        if (event.sceneVersionId !== null && !versionIds.has(event.sceneVersionId)) {
          return fail('HISTORY_DATABASE_INVALID', '历史事件的场景版本不一致，未清理。');
        }
      }
      if (db.prepare(`SELECT 1 FROM history_events e JOIN scene_versions v
          ON v.scene_version_id = json_extract(e.event_json, '$.sceneVersionId')
          WHERE v.scene_id = ? AND e.scene_id != ? LIMIT 1`).get(sceneId, sceneId)) {
        return fail('HISTORY_DATABASE_INVALID', '其他场景事件引用了待清理版本，未清理。');
      }
      this.upgradeSchema(db);
      for (const row of db.prepare('SELECT sha256, size FROM history_object_cleanup WHERE scene_id = ?').iterate(sceneId)) {
        const hash = rowString(row, 'sha256');
        const size = rowNumber(row, 'size');
        if (!/^[0-9a-f]{64}$/.test(hash) || size < 0 || (sizes.has(hash) && sizes.get(hash) !== size)) {
          return fail('HISTORY_DATABASE_INVALID', '待清理历史资源记录无效，未清理。');
        }
        candidates.set(hash, size);
      }
      const remove = (table: string): number => {
        const count = Number(db.prepare(`DELETE FROM ${table} WHERE scene_id = ?`).run(sceneId).changes);
        if (!Number.isSafeInteger(count) || count < 0) return fail('HISTORY_DATABASE_INVALID', '清理数量超出安全范围。');
        return count;
      };
      const events = remove('history_events');
      const checkpoints = remove('history_checkpoints');
      remove('coverage_segments');
      remove('capture_sessions');
      db.prepare('DELETE FROM scene_version_assets WHERE scene_version_id IN (SELECT scene_version_id FROM scene_versions WHERE scene_id = ?)').run(sceneId);
      const versions = remove('scene_versions');
      remove('history_gaps');
      const objects: HistoryObjectRemoval[] = [];
      const insert = db.prepare('INSERT OR REPLACE INTO history_object_cleanup (scene_id, sha256, size) VALUES (?, ?, ?)');
      const keep = db.prepare('DELETE FROM history_object_cleanup WHERE scene_id = ? AND sha256 = ?');
      for (const [sha256, size] of candidates) {
        if (retained.has(sha256)) { keep.run(sceneId, sha256); continue; }
        insert.run(sceneId, sha256, size);
        objects.push({ sha256, size });
      }
      db.prepare(`INSERT INTO history_audit (action, time_ms, project_id, scene_id, query_json, affected_count)
        VALUES ('purge', ?, ?, ?, ?, ?)`).run(Date.now(), this.options.projectId, sceneId,
        JSON.stringify({ projectId: this.options.projectId, sceneId, checkpointCount: checkpoints, versionCount: versions }), events);
      return { events, checkpoints, versions, objects };
    });
  }

  private completeObjectRemoval(sceneId: string, hashes: string[]): void {
    if (!UUID_PATTERN.test(sceneId) || !Array.isArray(hashes) || hashes.some((hash) => typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))) {
      return fail('HISTORY_INVALID_ARGUMENT', '历史资源清理结果无效。');
    }
    this.write(() => {
      const statement = this.db().prepare('DELETE FROM history_object_cleanup WHERE scene_id = ? AND sha256 = ?');
      for (const hash of hashes) statement.run(sceneId, hash);
    });
  }

  private hasAssetReferences(assetId: string): boolean {
    stringValue(assetId, 'assetId');
    const db = this.db();
    db.exec('BEGIN');
    try {
      this.validateMetadata(db);
      for (const version of this.validatedVersions(db)) {
        if (!assetIds(version).has(assetId) && (containsAssetReference(version.scene, assetId) ||
            version.assets.some((asset) => containsAssetReference(asset.metadata, assetId)))) {
          return fail('HISTORY_ASSET_REFERENCE_UNKNOWN', '历史场景存在无法确定的资源引用，拒绝判定为未引用。', version.sceneVersionId);
        }
      }
      const found = !!db.prepare('SELECT 1 AS present FROM scene_version_assets WHERE asset_id = ? LIMIT 1').get(assetId);
      db.exec('COMMIT');
      return found;
    } catch (error) {
      try { if (db.isTransaction) db.exec('ROLLBACK'); } catch (rollbackError) {
        this.unusable = true;
        return fail('HISTORY_ROLLBACK_FAILED', '检查资源引用失败且事务回滚失败，连接已停用。',
          `${errorInfo(error).detail ?? String(error)}; ${errorInfo(rollbackError).detail ?? String(rollbackError)}`);
      }
      throw error;
    }
  }

  private getAssetFile(sceneVersionId: string, assetId: string, relativePath: string): { path: string; sha256: string; size: number } {
    stringValue(sceneVersionId, 'sceneVersionId');
    stringValue(assetId, 'assetId');
    stringValue(relativePath, 'relativePath', 2048);
    if (relativePath.includes('\\') || relativePath.startsWith('/') || relativePath.split('/').some((part) => !part || part === '.' || part === '..')) {
      return fail('HISTORY_INVALID_PATH', '历史资源路径无效。');
    }
    const db = this.db();
    this.validateMetadata(db);
    const row = db.prepare('SELECT * FROM scene_versions WHERE scene_version_id = ? AND project_id = ?').get(sceneVersionId, this.options.projectId);
    if (!row) return fail('HISTORY_VERSION_NOT_FOUND', '历史场景版本不存在。');
    const version = parseJson<SceneVersionRecord>(rowString(row, 'record_json'), '场景版本');
    if (version.sceneVersionId !== sceneVersionId || version.projectId !== this.options.projectId ||
        !version.scene || !SceneDocumentSchema.safeParse(version.scene).success ||
        version.sceneId !== rowString(row, 'scene_id') || version.scene.projectId !== version.projectId || version.scene.sceneId !== version.sceneId ||
        version.effectiveFromUtcMs !== rowNumber(row, 'effective_from_ms') || version.effectiveToUtcMs !== nullableNumber(row, 'effective_to_ms') ||
        !Array.isArray(version.assets) || version.assets.some((asset) => !ProjectAssetSchema.safeParse(asset).success)) {
      return fail('HISTORY_DATABASE_INVALID', '历史场景版本记录无效。');
    }
    rejectObviousCredentials(version);
    if (version.scene.mqtt.enabled || version.scene.mqtt.url || version.scene.mqtt.username || version.scene.mqtt.credentialRef !== null || version.scene.mqtt.simulator.enabled) {
      return fail('HISTORY_SENSITIVE_DATA', '历史场景包含未脱敏的实时连接。');
    }
    const asset = version.assets.find((item) => item.assetId === assetId);
    if (asset?.kind === 'script' || /\.(?:js|mjs|cjs|html?|svg|wasm|exe|dll|bat|cmd|ps1|sh|php|py|jar|com|scr)$/i.test(relativePath)) {
      return fail('HISTORY_EXECUTABLE_ASSET', '历史资源不能包含可执行文件。');
    }
    const member = asset?.files.find((item) => item.path === `assets/packages/${assetId}/${relativePath}`);
    if (!member || !db.prepare('SELECT 1 AS present FROM scene_version_assets WHERE scene_version_id = ? AND asset_id = ?').get(sceneVersionId, assetId)) {
      return fail('HISTORY_ASSET_NOT_FOUND', '历史资源不属于该场景版本。');
    }
    return member;
  }

  dispatch(command: HistoryWorkerCommand): unknown {
    if (!command || typeof command !== 'object' || typeof command.kind !== 'string') {
      return fail('HISTORY_INVALID_COMMAND', '历史 worker 命令无效。');
    }
    switch (command.kind) {
      case 'startCapture': this.startCapture(command.capture); return null;
      case 'openCoverage': case 'heartbeat': case 'closeCoverage': case 'stopCapture':
        return this.coverageCommand(command.kind, command.sessionId, command.timeUtcMs);
      case 'append': return this.append(command.sessionId, command.events);
      case 'startQuery': this.startQuery(command.queryId, command.query); return null;
      case 'dataVersion': return rowNumber(this.db().prepare('PRAGMA data_version').get(), 'data_version');
      case 'capabilities': return this.capabilities(command.sceneId);
      case 'auditRead': this.auditRead(command.query); return null;
      case 'readPage': return this.readPage(command.queryId, command.cursor);
      case 'cancelQuery': this.cancelQuery(command.queryId); return null;
      case 'listArchives': return this.listArchives(command.currentSceneIds);
      case 'listAudit': return this.listAudit(command.sceneId, command.cursor);
      case 'removeRange': return this.removeRange(command.query);
      case 'purgeScene': return this.purgeScene(command.sceneId);
      case 'completeObjectRemoval': this.completeObjectRemoval(command.sceneId, command.sha256); return null;
      case 'hasAssetReferences': return this.hasAssetReferences(command.assetId);
      case 'getAssetFile': return this.getAssetFile(command.sceneVersionId, command.assetId, command.relativePath);
      case 'dispose': this.dispose(); return null;
      default: return fail('HISTORY_INVALID_COMMAND', '不支持的历史 worker 命令。');
    }
  }

  dispose(): void {
    const failures: string[] = [];
    for (const snapshot of this.queries.values()) {
      try { this.closeSnapshot(snapshot); } catch (error) { failures.push(errorInfo(error).detail ?? String(error)); }
    }
    this.queries.clear();
    const db = this.database;
    this.disposed = true;
    this.database = null;
    if (db) {
      try { if (db.isOpen && db.isTransaction) db.exec('ROLLBACK'); } catch (error) { failures.push(errorInfo(error).detail ?? String(error)); }
      try { if (db.isOpen) db.close(); } catch (error) { failures.push(errorInfo(error).detail ?? String(error)); }
    }
    if (failures.length) return fail('HISTORY_CLOSE_FAILED', '关闭历史数据库资源失败。', failures.join('; '));
  }
}

async function main(): Promise<void> {
  if (!parentPort) throw new Error('History worker requires a parent port');
  const port = parentPort;
  let worker: HistoryDatabaseWorker | undefined;
  try {
    const options = workerData as HistoryWorkerOptions;
    if (!options || typeof options !== 'object' || typeof options.writable !== 'boolean') {
      return fail('HISTORY_INVALID_OPTIONS', '历史 worker 配置无效。');
    }
    stringValue(options.projectId, 'projectId');
    stringValue(options.databasePath, 'databasePath', 32767);
    if (!isAbsolute(options.databasePath) || options.databasePath === ':memory:') {
      return fail('HISTORY_INVALID_OPTIONS', '历史数据库必须使用绝对文件路径。');
    }
    // 动态加载确保 Electron 不支持 node:sqlite 时也能通过 fatal 返回具体错误。
    let Sqlite: SqliteConstructor;
    try { ({ DatabaseSync: Sqlite } = await import('node:sqlite')); }
    catch (error) {
      return fail('HISTORY_SQLITE_UNAVAILABLE', '当前 Electron 未提供可用的内置 SQLite，无法启用本地历史。', error instanceof Error ? error.message : String(error));
    }
    worker = new HistoryDatabaseWorker(options, Sqlite);
    worker.initialize();
    port.on('message', (request: HistoryWorkerRequest) => {
      const id = request && typeof request.id === 'string' ? request.id : '';
      let response: HistoryWorkerResponse;
      let close = false;
      try {
        stringValue(id, 'request.id');
        close = request.command?.kind === 'dispose';
        response = { kind: 'response', id, ok: true, value: worker!.dispatch(request.command) };
      } catch (error) {
        response = { kind: 'response', id, ok: false, error: errorInfo(error) };
      }
      port.postMessage(response);
      if (close) port.close();
    });
    port.postMessage({ kind: 'ready' } satisfies HistoryWorkerResponse);
  } catch (error) {
    let info = errorInfo(error);
    if (worker) {
      try { worker.dispose(); } catch (closeError) {
        info = { code: 'HISTORY_CLOSE_FAILED', message: '历史 worker 初始化及资源关闭失败。', detail: `${info.detail ?? info.message}; ${errorInfo(closeError).detail ?? String(closeError)}` };
      }
    }
    port.postMessage({ kind: 'fatal', error: info } satisfies HistoryWorkerResponse);
    port.close();
  }
}

void main();
