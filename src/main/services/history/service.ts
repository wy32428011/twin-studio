import { dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { z } from 'zod';
import { IPC } from '../../../shared/channels';
import { ApplicationError } from '../../../shared/errors';
import { AssetManifestSchema, HistoryAuditCursorSchema, HistoryQuerySchema, HistorySettingsSchema, MqttSettingsSchema, ProjectAssetSchema, SceneDocumentSchema } from '../../../shared/schema';
import type { HistoryArchiveSummary, HistoryAuditCursor, HistoryAuditPage, HistoryCapabilities, HistoryEvent, HistoryExportOptions, HistoryExportResult, HistoryPage, HistoryPurgeResult, HistoryQuery, HistorySettings, HistoryStorageStatus, MqttSettings, ProjectAsset, ProjectSession, SceneDocument, SceneVersionRecord } from '../../../shared/types';
import type { MainServicesContext } from '../../context';
import { atomicWrite, digest, isMissing, jsonBytes, parseJson, projectPath, readProjectFile, validateRelativePath } from '../../util/files';
import { assertLocalDatabaseLocation, closeHistoryWorkers, getHistoryWorker, HistoryWorkerHost } from './host';
import { assertNoSensitiveData, checkAssetContents, prepareSceneVersion, removeHistoricalObject } from './snapshot';
import { HISTORY_PAGE_SIZE, HISTORY_PAGE_EVENT_BYTES, HISTORY_MAX_EVENT_BYTES, type HistoryCapabilitySummary, type HistoryPurgeCommit } from './protocol';
import { exportHistory, type HistoryExportPhase } from './export';

const Id = z.string().uuid();
const DEFAULT_SETTINGS: HistorySettings = { localEnabled: false, recordSimulation: true, recordSceneVersions: true, retentionDays: null };
const SETTINGS_FILE = 'history/settings.json';
const MAX_QUEUED_MESSAGES = 1000;

function settingsSignature(settings: MqttSettings): string {
  const parsed = MqttSettingsSchema.parse(settings);
  // 用户名与凭据引用不属于运行绑定版本，且用户名可能仅在本次连接内存中存在。
  return JSON.stringify({ ...parsed, username: '', credentialRef: null });
}

function describeExport(outcome: PromiseSettledResult<HistoryExportResult | null>): string {
  if (outcome.status === 'fulfilled') {
    if (!outcome.value) return '历史包导出已取消，未生成目标。';
    const result = outcome.value;
    return [`历史包已导出：${result.path}`, result.backupPath ? `原文件备份：${result.backupPath}` : '',
      result.temporaryPath ? `未清理的暂存目录：${result.temporaryPath}` : ''].filter(Boolean).join('；');
  }
  if (outcome.reason instanceof ApplicationError && outcome.reason.code === 'HISTORY_EXPORT_CANCELLED') return '历史包导出已取消。';
  const detail = outcome.reason instanceof ApplicationError ? [outcome.reason.message, outcome.reason.detail].filter(Boolean).join('：') :
    outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
  return `历史包导出未完成：${detail}`;
}

interface Recorder {
  projectId: string;
  sceneId: string;
  sessionId: string;
  generation: number;
  session: ProjectSession;
  scene: SceneDocument;
  runtimeAssets: ProjectAsset[];
  versionId: string | null;
  startedAt: number;
  settings: HistorySettings;
  mqttSignature: string;
  worker: HistoryWorkerHost;
  connected: boolean;
  queue: Promise<void>;
  pending: number;
  failure: unknown;
  failureAt: number | null;
  timer: ReturnType<typeof setInterval> | null;
}

interface ExportTask {
  operationId: string;
  projectId: string;
  phase: HistoryExportPhase;
  controller: AbortController;
  done: Promise<PromiseSettledResult<HistoryExportResult | null>>;
}

interface QueryHandle {
  query: HistoryQuery;
  worker: Promise<{ host: HistoryWorkerHost | null; started: boolean }>;
  initializationHost?: HistoryWorkerHost;
  generation: number;
  cancelled: boolean;
  cancellation: AbortController;
  auditPromise?: Promise<boolean>;
  closePromise?: Promise<void>;
}

export interface ActiveConnection { connected: boolean; settings: MqttSettings; }

export class HistoryService {
  private readonly recorders = new Map<string, Recorder>();
  private readonly queries = new Map<string, QueryHandle>();
  private readonly operations = new Map<string, Promise<void>>();
  private readonly exports = new Map<string, Set<ExportTask>>();
  private readonly exportNotices = new Map<string, { projectId: string; message: string }>();
  private readonly closingProjects = new Set<string>();
  private readonly closingSessions = new Map<string, ProjectSession>();
  private readonly authorizedSessions = new Map<string, ProjectSession>();
  private readonly generations = new Map<string, number>();
  private readonly assetOperations = new Map<string, Set<Promise<unknown>>>();
  private readonly purgingProjects = new Set<string>();
  private disposed = false;

  constructor(
    private readonly context: MainServicesContext,
    private readonly activeConnection: (projectId: string, sceneId: string) => ActiveConnection | null,
    private readonly reportError: (projectId: string, sceneId: string, message: string, recordingSessionId: string) => void
  ) {}

  private key(projectId: string, sceneId: string): string { return `${projectId}:${sceneId}`; }
  private notifyChange(projectId: string, sceneId: string, fromUtcMs: number): void {
    if (this.disposed || this.closingProjects.has(projectId)) return;
    try { this.context.emit(IPC.historyChanged, { projectId, sceneId, fromUtcMs }); }
    catch (error) { console.error('发送历史变更通知失败。', error); }
  }
  private generation(projectId: string): number { return this.generations.get(projectId) ?? 0; }
  private assertCurrent(projectId: string, expected: number): void {
    if (this.disposed || this.closingProjects.has(projectId) || this.generation(projectId) !== expected) {
      throw new ApplicationError('PROJECT_CLOSING', '项目已关闭或会话已更换。');
    }
  }

  private async project(projectId: string, writable = false, expected = this.generation(projectId)): Promise<ProjectSession> {
    Id.parse(projectId);
    this.assertCurrent(projectId, expected);
    const session = await this.context.requireProject(projectId);
    this.assertCurrent(projectId, expected);
    if (session.project.projectId !== projectId) throw new ApplicationError('PROJECT_ID_MISMATCH', '项目 ID 与当前授权会话不一致。');
    this.usedProjects.add(projectId);
    this.authorizedSessions.set(projectId, session);
    if (writable && session.readOnly) throw new ApplicationError('PROJECT_READ_ONLY', '当前项目只读，不能修改历史。');
    return session;
  }

  private async serialized<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.operations.get(key) ?? Promise.resolve();
    const result = previous.then(action, action);
    const settled = result.then(() => undefined, () => undefined);
    this.operations.set(key, settled);
    try { return await result; }
    finally { if (this.operations.get(key) === settled) this.operations.delete(key); }
  }

  private async settingsSnapshot(session: ProjectSession): Promise<{ settings: HistorySettings; hash: string | null }> {
    try {
      const bytes = await readProjectFile(session.rootPath, SETTINGS_FILE, 1024 * 1024);
      const parsed = HistorySettingsSchema.safeParse(parseJson(bytes, '历史设置'));
      if (!parsed.success) throw new ApplicationError('HISTORY_INVALID_SETTINGS', '历史设置损坏，不能自动覆盖。');
      return { settings: parsed.data, hash: digest(bytes) };
    } catch (error) {
      if (isMissing(error)) return { settings: { ...DEFAULT_SETTINGS }, hash: null };
      throw error;
    }
  }

  async getSettings(projectId: string): Promise<HistorySettings> {
    const requestGeneration = this.generation(projectId);
    const result = await this.settingsSnapshot(await this.project(projectId, false, requestGeneration));
    this.assertCurrent(projectId, requestGeneration);
    return result.settings;
  }

  async getCapabilities(projectId: string, sceneId: string): Promise<HistoryCapabilities> {
    return this.trackAssetOperation(projectId, async () => {
      Id.parse(sceneId);
      const session = await this.project(projectId);
      let summary: HistoryCapabilitySummary | null = null;
      let state: HistoryCapabilities['state'] = 'empty';
      let reason: string | null = null;
      try {
        const host = await getHistoryWorker(session, false);
        if (host) { summary = await host.request<HistoryCapabilitySummary>({ kind: 'capabilities', sceneId }); state = 'ready'; }
      } catch (error) {
        state = 'unavailable';
        reason = error instanceof Error ? error.message : '无法读取本地历史来源。';
      }
      return {
        sourceId: 'local-sqlite', projectId, sceneId, state, reason,
        schemaVersion: summary?.schemaVersion ?? null,
        knownEventRange: summary?.knownEventRange ?? null,
        recordedVersions: summary?.recordedVersions ?? (state === 'empty' ? 0 : null),
        timestampResolutionMs: 1, sourceTimePrecision: 'unknown', timeBases: ['source', 'received'],
        baseline: 'partial', sceneVersions: true, bindingVersions: 'scene-version', coverage: 'unknown',
        stableSourceEventIds: 'simulation-only', sourceSequences: 'unverified',
        pagination: { kind: 'snapshot-cursor', maxEventsPerPage: HISTORY_PAGE_SIZE, targetPageBytes: HISTORY_PAGE_EVENT_BYTES, maxEventBytes: HISTORY_MAX_EVENT_BYTES },
        permissions: { canRead: state !== 'unavailable', canWriteProject: !session.readOnly,
          readAudit: state === 'unavailable' ? 'unavailable' : !summary ? 'no-database' : session.readOnly ? 'read-only' : 'required' }
      } satisfies HistoryCapabilities;
    });
  }

  async getStorageStatus(projectId: string): Promise<HistoryStorageStatus> {
    const requestGeneration = this.generation(projectId);
    const session = await this.project(projectId, false, requestGeneration);
    const root = await fs.realpath(session.rootPath);
    const [locationError, space] = await Promise.all([
      (async () => {
        try { await assertLocalDatabaseLocation(root); return null; }
        catch (error) {
          if (error instanceof ApplicationError && error.code === 'HISTORY_LOCATION_UNVERIFIED') return error.message;
          throw error;
        }
      })(),
      (async () => {
        try {
          const stats = await fs.statfs(root, { bigint: true });
          if (stats.bsize <= 0n || stats.bavail < 0n) throw new Error('项目卷返回了无效的可用空间。');
          return { availableBytes: (stats.bavail * stats.bsize).toString(), spaceError: null };
        } catch (error) {
          return { availableBytes: null, spaceError: error instanceof Error ? error.message : String(error) };
        }
      })()
    ]);
    return this.context.withProjectLock(projectId, async () => {
      const current = await this.project(projectId, false, requestGeneration);
      if (current.rootPath !== session.rootPath) throw new ApplicationError('PROJECT_CHANGED', '存储预检期间项目已改变，请重试。');
      return { readOnly: current.readOnly, locationError, ...space };
    });
  }

  async setSettings(projectId: string, input: HistorySettings): Promise<HistorySettings> {
    const requestGeneration = this.generation(projectId);
    const settings = HistorySettingsSchema.parse(input);
    return this.context.withProjectLock(projectId, async () => {
      const session = await this.project(projectId, true, requestGeneration);
      if (settings.localEnabled) await assertLocalDatabaseLocation(session.rootPath);
      const current = await this.settingsSnapshot(session);
      if (JSON.stringify(current.settings) !== JSON.stringify(settings)) {
        const active = [...this.recorders.values()].filter((recorder) => recorder.projectId === projectId);
        if (!settings.localEnabled) {
          await this.stopProjectRecorders(projectId);
          await atomicWrite(session.rootPath, SETTINGS_FILE, jsonBytes(settings), current.hash);
        } else if (active.length && current.settings.recordSceneVersions !== settings.recordSceneVersions) {
          const toRotate: Recorder[] = [];
          for (const recorder of active) {
            if (recorder.failure) continue;
            if (settings.recordSceneVersions) {
              await prepareSceneVersion(session, recorder.scene, recorder.runtimeAssets, 0);
            }
            toRotate.push(recorder);
          }
          await atomicWrite(session.rootPath, SETTINGS_FILE, jsonBytes(settings), current.hash);
          for (const recorder of toRotate) {
            const key = this.key(recorder.projectId, recorder.sceneId);
            if (this.recorders.get(key) !== recorder) continue;
            const minStartUtcMs = Math.max(Date.now(), recorder.startedAt + 1);
            await this.stopRecorder(key);
            await this.startRecorderLocked(session, recorder.scene, recorder.runtimeAssets, settings, requestGeneration, minStartUtcMs);
          }
          // 模拟记录选项只影响之后的消息，保留期限不会触发自动清理。
          for (const recorder of active) {
            const currentRecorder = this.recorders.get(this.key(recorder.projectId, recorder.sceneId));
            if (currentRecorder) currentRecorder.settings = { ...settings };
          }
        } else {
          await atomicWrite(session.rootPath, SETTINGS_FILE, jsonBytes(settings), current.hash);
          // 模拟记录选项只影响之后的消息，保留期限不会触发自动清理。
          for (const recorder of active) recorder.settings = { ...settings };
        }
      }
      return settings;
    });
  }

  private stopFailedRecorder(recorder: Recorder): void {
    const key = this.key(recorder.projectId, recorder.sceneId);
    void this.serialized(key, async () => {
      if (this.recorders.get(key) !== recorder || this.closingProjects.has(recorder.projectId)) return;
      await this.context.withProjectLock(recorder.projectId, async () => {
        if (this.recorders.get(key) === recorder) await this.stopRecorder(key, true);
      });
    }).catch((error: unknown) => {
      if (!this.closingProjects.has(recorder.projectId) && !(error instanceof ApplicationError && error.code === 'PROJECT_NOT_AUTHORIZED')) {
        this.reportError(recorder.projectId, recorder.sceneId, `无法结束失败的历史采集：${error instanceof Error ? error.message : String(error)}`, recorder.sessionId);
      }
    });
  }

  private enqueue(recorder: Recorder, action: () => Promise<number | null>): Promise<void> {
    recorder.pending += 1;
    const result = recorder.queue.then(async () => {
      if (recorder.failure) throw new ApplicationError('HISTORY_CAPTURE_FAILED', '历史采集已停止，消息未写入。');
      let session = this.closingSessions.get(recorder.projectId) ?? recorder.session;
      if (!this.closingProjects.has(recorder.projectId) && !this.disposed) {
        try { session = await this.project(recorder.projectId, false, recorder.generation); }
        catch (error) {
          // 项目在此次授权 await 期间进入关闭时，只排空早已登记的采集任务。
          if (!(this.closingProjects.has(recorder.projectId) || this.disposed) ||
              !(error instanceof ApplicationError) || error.code !== 'PROJECT_CLOSING') throw error;
          session = this.closingSessions.get(recorder.projectId) ?? session;
        }
      }
      recorder.session = session;
      if (session.readOnly) {
        // 关闭时发现项目已变只读：丢弃尚未写入的待处理消息，绝不继续写只读项目。
        if (this.closingProjects.has(recorder.projectId) || this.disposed) return;
        throw new ApplicationError('PROJECT_READ_ONLY', '只读项目不能继续写入历史。');
      }
      if (recorder.failure) throw new ApplicationError('HISTORY_CAPTURE_FAILED', '历史采集已停止，消息未写入。');
      const fromUtcMs = await action();
      if (fromUtcMs !== null) this.notifyChange(recorder.projectId, recorder.sceneId, fromUtcMs);
    });
    recorder.queue = result.catch((error: unknown) => {
      if (!recorder.failure) {
        recorder.failure = error;
        recorder.failureAt = Date.now();
        if (recorder.timer) clearInterval(recorder.timer);
        recorder.timer = null;
        this.reportError(recorder.projectId, recorder.sceneId, `历史采集失败，后续数据未记录：${error instanceof Error ? error.message : String(error)}`, recorder.sessionId);
        this.stopFailedRecorder(recorder);
      }
    }).finally(() => { recorder.pending -= 1; });
    return result;
  }

  private async startRecorderLocked(
    session: ProjectSession,
    scene: SceneDocument,
    runtimeAssets: ProjectAsset[],
    settings: HistorySettings,
    requestGeneration: number,
    minStartUtcMs?: number
  ): Promise<void> {
    const projectId = session.project.projectId;
    const summary = session.project.scenes.find((item) => item.sceneId === scene.sceneId);
    if (!summary) throw new ApplicationError('SCENE_NOT_FOUND', '运行场景不在当前项目中。');
    if (!settings.localEnabled) throw new ApplicationError('HISTORY_DISABLED', '本地历史采集尚未启用。');
    await assertLocalDatabaseLocation(session.rootPath);
    const key = this.key(projectId, scene.sceneId);
    await this.stopRecorder(key);
    const worker = await getHistoryWorker(session, true);
    if (!worker) throw new ApplicationError('HISTORY_DATABASE_UNAVAILABLE', '无法创建历史数据库。');
    // 在固定资源前先确认数据库可用，避免孤立对象被误认为有效历史。
    await worker.request({ kind: 'hasAssetReferences', assetId: randomUUID() });
    // 快照准备期间不采集；只有资源固定完成之后的生效时刻才可证明。
    let version: SceneVersionRecord | null = settings.recordSceneVersions ? await prepareSceneVersion(session, scene, runtimeAssets, 0) : null;
    if (minStartUtcMs !== undefined) {
      while (Date.now() < minStartUtcMs) {
        await new Promise((resolve) => setTimeout(resolve, Math.max(1, minStartUtcMs - Date.now())));
      }
    }
    const startedAt = Date.now();
    if (version) version = { ...version, effectiveFromUtcMs: startedAt };
    const sessionId = randomUUID();
    await worker.request({ kind: 'startCapture', capture: { sessionId, sceneId: scene.sceneId, sceneName: summary.name, startedAtUtcMs: startedAt, version } });
    this.notifyChange(projectId, scene.sceneId, Number.MIN_SAFE_INTEGER);
    const recorder: Recorder = {
      projectId, sceneId: scene.sceneId, sessionId, generation: requestGeneration, session,
      scene: structuredClone(scene), runtimeAssets: structuredClone(runtimeAssets),
      versionId: version?.sceneVersionId ?? null,
      startedAt, settings: { ...settings }, mqttSignature: settingsSignature(scene.mqtt),
      worker, connected: false, queue: Promise.resolve(), pending: 0, failure: null, failureAt: null, timer: null
    };
    this.recorders.set(key, recorder);
    const connection = this.activeConnection(projectId, scene.sceneId);
    try {
      if (connection?.connected && settingsSignature(connection.settings) === recorder.mqttSignature) {
        recorder.connected = true;
        await this.enqueue(recorder, () => worker.request<number | null>({ kind: 'openCoverage', sessionId, timeUtcMs: Date.now() }));
      }
    } catch (error) {
      try { await this.stopRecorder(key, true); } catch (closeError) {
        throw new ApplicationError('HISTORY_START_FAILED', '历史采集启动失败且结束会话也失败。', `${String(error)}; ${String(closeError)}`);
      }
      throw error;
    }
    recorder.timer = setInterval(() => {
      if (recorder.failure || this.recorders.get(key) !== recorder) return;
      void this.enqueue(recorder, () => worker.request<number | null>({ kind: 'heartbeat', sessionId, timeUtcMs: Date.now() })).catch(() => {});
    }, 5000);
  }

  async startRecording(projectId: string, input: SceneDocument, loadedAssets: ProjectAsset[]): Promise<void> {
    const requestGeneration = this.generation(projectId);
    const scene = SceneDocumentSchema.parse(input);
    const runtimeAssets = z.array(ProjectAssetSchema).max(50_000).parse(loadedAssets);
    if (new Set(runtimeAssets.map((asset) => asset.assetId)).size !== runtimeAssets.length) {
      throw new ApplicationError('HISTORY_RUNTIME_ASSETS_INVALID', '运行时资源清单包含重复 ID。');
    }
    if (scene.projectId !== projectId) throw new ApplicationError('HISTORY_PROJECT_MISMATCH', '场景不属于当前项目。');
    const key = this.key(projectId, scene.sceneId);
    return this.serialized(key, () => this.context.withProjectLock(projectId, async () => {
      const session = await this.project(projectId, true, requestGeneration);
      const settings = (await this.settingsSnapshot(session)).settings;
      await this.startRecorderLocked(session, scene, runtimeAssets, settings, requestGeneration);
    }));
  }

  isRecording(projectId: string, sceneId: string): boolean {
    const recorder = this.recorders.get(this.key(projectId, sceneId));
    return Boolean(recorder && !recorder.failure);
  }

  async ensureRecordingForSimulation(projectId: string, input: SceneDocument, loadedAssets?: ProjectAsset[]): Promise<boolean> {
    const requestGeneration = this.generation(projectId);
    const scene = SceneDocumentSchema.parse(input);
    if (scene.projectId !== projectId) throw new ApplicationError('HISTORY_PROJECT_MISMATCH', '场景不属于当前项目。');
    const parsedAssets = loadedAssets !== undefined ? z.array(ProjectAssetSchema).max(50_000).parse(loadedAssets) : undefined;
    if (parsedAssets && new Set(parsedAssets.map((asset) => asset.assetId)).size !== parsedAssets.length) {
      throw new ApplicationError('HISTORY_RUNTIME_ASSETS_INVALID', '运行时资源清单包含重复 ID。');
    }
    const key = this.key(projectId, scene.sceneId);
    return this.serialized(key, () => this.context.withProjectLock(projectId, async () => {
      const session = await this.project(projectId, true, requestGeneration);
      const summary = session.project.scenes.find((item) => item.sceneId === scene.sceneId);
      if (!summary) throw new ApplicationError('SCENE_NOT_FOUND', '运行场景不在当前项目中。');
      await assertLocalDatabaseLocation(session.rootPath);
      const current = await this.settingsSnapshot(session);
      const nextSettings: HistorySettings = {
        localEnabled: true,
        recordSimulation: true,
        recordSceneVersions: current.settings.localEnabled ? current.settings.recordSceneVersions : true,
        retentionDays: current.settings.retentionDays
      };
      if (JSON.stringify(current.settings) !== JSON.stringify(nextSettings)) {
        await atomicWrite(session.rootPath, SETTINGS_FILE, jsonBytes(nextSettings), current.hash);
      }
      const existing = this.recorders.get(key);
      if (existing && !existing.failure) {
        existing.settings = { ...nextSettings };
        return true;
      }
      const runtimeAssets = parsedAssets ?? AssetManifestSchema.parse(
        parseJson(await readProjectFile(session.rootPath, 'assets/manifest.json'), '资源清单')
      ).assets;
      await this.startRecorderLocked(session, scene, runtimeAssets, nextSettings, requestGeneration);
      return true;
    }));
  }

  private async stopRecorder(key: string, ignoreCaptureFailure = false): Promise<void> {
    const recorder = this.recorders.get(key);
    if (!recorder) return;
    this.recorders.delete(key);
    if (recorder.timer) clearInterval(recorder.timer);
    recorder.timer = null;
    await recorder.queue;
    const session = this.closingProjects.has(recorder.projectId) || this.disposed
      ? this.closingSessions.get(recorder.projectId) ?? recorder.session
      : await this.project(recorder.projectId, false, recorder.generation);
    // 项目转为只读时不再写入结束标记；下次可写打开时仅按最后心跳恢复。
    if (!session.readOnly) {
      const fromUtcMs = await recorder.worker.request<number>({ kind: 'stopCapture', sessionId: recorder.sessionId, timeUtcMs: recorder.failureAt ?? Date.now() });
      this.notifyChange(recorder.projectId, recorder.sceneId, fromUtcMs);
    }
    if (recorder.failure && !ignoreCaptureFailure) throw recorder.failure;
  }

  async stopRecording(projectId: string, sceneId: string): Promise<void> {
    const requestGeneration = this.generation(projectId);
    Id.parse(sceneId);
    await this.project(projectId, false, requestGeneration);
    const key = this.key(projectId, sceneId);
    await this.serialized(key, () => this.context.withProjectLock(projectId, () => {
      this.assertCurrent(projectId, requestGeneration);
      return this.stopRecorder(key);
    }));
  }

  private async stopProjectRecorders(projectId: string): Promise<void> {
    const keys = [...this.recorders.keys()].filter((key) => key.startsWith(`${projectId}:`));
    const results = await Promise.allSettled(keys.map((key) => this.stopRecorder(key)));
    const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failed) throw failed.reason;
  }

  connectionChanged(projectId: string, sceneId: string, connected: boolean, settings: MqttSettings): void {
    const recorder = this.recorders.get(this.key(projectId, sceneId));
    if (!recorder || recorder.failure) return;
    const matched = settingsSignature(settings) === recorder.mqttSignature;
    const next = connected && matched;
    if (connected && !matched) this.reportError(projectId, sceneId, '实时绑定与正在记录的运行场景版本不一致，已暂停关联记录。', recorder.sessionId);
    if (next === recorder.connected) return;
    recorder.connected = next;
    const kind = next ? 'openCoverage' : 'closeCoverage';
    void this.enqueue(recorder, () => recorder.worker.request<number | null>({ kind, sessionId: recorder.sessionId, timeUtcMs: Date.now() })).catch(() => {});
  }

  append(projectId: string, sceneId: string, settings: MqttSettings, events: HistoryEvent[]): void {
    const recorder = this.recorders.get(this.key(projectId, sceneId));
    if (!recorder || recorder.failure || !events.length) return;
    if (settingsSignature(settings) !== recorder.mqttSignature) {
      this.reportError(projectId, sceneId, '实时绑定与历史场景版本不一致，消息未记录。', recorder.sessionId);
      return;
    }
    const selected = events.filter((event) => event.sourceKind !== 'simulation' || recorder.settings.recordSimulation);
    if (!selected.length) return;
    if (recorder.pending >= MAX_QUEUED_MESSAGES) {
      recorder.failure = new ApplicationError('HISTORY_BACKPRESSURE', '采集写入速度不足，后续消息未记录。');
      recorder.failureAt = Date.now();
      if (recorder.timer) clearInterval(recorder.timer);
      recorder.timer = null;
      this.reportError(projectId, sceneId, '历史采集队列已满，已停止接受新记录；请检查磁盘和采样频率。', recorder.sessionId);
      this.stopFailedRecorder(recorder);
      return;
    }
    try { for (const event of selected) assertNoSensitiveData(event); }
    catch (error) {
      this.reportError(projectId, sceneId, `历史消息未记录：${error instanceof Error ? error.message : String(error)}`, recorder.sessionId);
      return;
    }
    const normalized = selected.map((event) => ({ ...event,
      sceneVersionId: event.eventTimeUtcMs >= recorder.startedAt && event.eventTimeUtcMs <= event.receivedTimeUtcMs ? recorder.versionId : null
    }));
    void this.enqueue(recorder, () => recorder.worker.request<number | null>({ kind: 'append', sessionId: recorder.sessionId, events: normalized })).catch(() => {});
  }

  appendSimulation(projectId: string, sceneId: string, events: HistoryEvent[]): void {
    const recorder = this.recorders.get(this.key(projectId, sceneId));
    if (!recorder || recorder.failure || !events.length) return;
    if (!recorder.settings.recordSimulation) return;
    const selected = events.filter((event) => event.sourceKind === 'simulation');
    if (!selected.length) return;
    if (recorder.pending >= MAX_QUEUED_MESSAGES) {
      recorder.failure = new ApplicationError('HISTORY_BACKPRESSURE', '采集写入速度不足，后续消息未记录。');
      recorder.failureAt = Date.now();
      if (recorder.timer) clearInterval(recorder.timer);
      recorder.timer = null;
      this.reportError(projectId, sceneId, '历史采集队列已满，已停止接受新记录；请检查磁盘和采样频率。', recorder.sessionId);
      this.stopFailedRecorder(recorder);
      return;
    }
    try { for (const event of selected) assertNoSensitiveData(event); }
    catch (error) {
      this.reportError(projectId, sceneId, `历史消息未记录：${error instanceof Error ? error.message : String(error)}`, recorder.sessionId);
      return;
    }
    const normalized = selected.map((event) => ({
      ...event,
      sceneVersionId: event.eventTimeUtcMs >= recorder.startedAt && event.eventTimeUtcMs <= event.receivedTimeUtcMs ? recorder.versionId : null
    }));
    void this.enqueue(recorder, () => recorder.worker.request<number | null>({ kind: 'append', sessionId: recorder.sessionId, events: normalized })).catch(() => {});
  }

  async startQuery(raw: HistoryQuery): Promise<{ queryId: string }> {
    const query = HistoryQuerySchema.parse(raw);
    const requestGeneration = this.generation(query.projectId);
    const session = await this.project(query.projectId, false, requestGeneration);
    this.assertCurrent(query.projectId, requestGeneration);
    this.assertNotPurging(query.projectId);
    if ([...this.queries.values()].filter((entry) => entry.query.projectId === query.projectId).length >= 32) {
      throw new ApplicationError('HISTORY_QUERY_LIMIT', '历史查询过多，请等待其他查询关闭；若关闭失败，请重新打开项目。');
    }
    const queryId = randomUUID();
    const handle: QueryHandle = { query, generation: requestGeneration, cancelled: false, cancellation: new AbortController(),
      worker: Promise.resolve({ host: null, started: false }) };
    // 先登记后启动异步 worker，关闭项目时可等待并清理迟到的初始化。
    this.queries.set(queryId, handle);
    handle.worker = Promise.resolve().then(async () => {
      const host = await getHistoryWorker(session, false);
      handle.initializationHost = host ?? undefined;
      if (!host || handle.cancelled || this.generation(query.projectId) !== requestGeneration || this.closingProjects.has(query.projectId)) {
        return { host, started: false };
      }
      await host.request({ kind: 'startQuery', queryId, query });
      return { host, started: true };
    });
    void handle.worker.catch(() => {});
    return { queryId };
  }

  private async auditQuery(handle: QueryHandle, host: HistoryWorkerHost): Promise<boolean> {
    if (!handle.auditPromise) {
      let entered = false;
      const operation = this.context.withProjectLock(handle.query.projectId, async () => {
        entered = true;
        if (handle.cancelled) throw new ApplicationError('HISTORY_QUERY_CANCELLED', '历史查询已取消。');
        const session = await this.project(handle.query.projectId, false, handle.generation);
        if (session.readOnly) return false;
        const before = await host.request<number>({ kind: 'dataVersion' });
        const writer = await getHistoryWorker(session, true);
        if (!writer) throw new ApplicationError('HISTORY_DATABASE_UNAVAILABLE', '历史数据库不可用。');
        await writer.request({ kind: 'dataVersion' });
        const after = await host.request<number>({ kind: 'dataVersion' });
        if (before !== after) this.notifyChange(handle.query.projectId, handle.query.sceneId, Number.MIN_SAFE_INTEGER);
        if (handle.cancelled) throw new ApplicationError('HISTORY_QUERY_CANCELLED', '历史查询已取消。');
        await writer.request({ kind: 'auditRead', query: handle.query });
        return true;
      });
      const signal = handle.cancellation.signal;
      // 关闭项目可能持锁等待导出；尚未取得锁的查询必须能先退出。
      const waiting = new Promise<boolean>((resolve, reject) => {
        const abort = () => { if (!entered) reject(new ApplicationError('HISTORY_QUERY_CANCELLED', '历史查询已取消。')); };
        signal.addEventListener('abort', abort, { once: true });
        operation.then(
          (value) => { signal.removeEventListener('abort', abort); resolve(value); },
          (error: unknown) => { signal.removeEventListener('abort', abort); reject(error); }
        );
        if (signal.aborted) abort();
      });
      handle.auditPromise = waiting.catch((error: unknown) => {
        if (error instanceof ApplicationError && ['HISTORY_QUERY_CANCELLED', 'PROJECT_CLOSING', 'PROJECT_NOT_AUTHORIZED'].includes(error.code)) throw error;
        throw new ApplicationError('HISTORY_AUDIT_FAILED', '读取历史前无法写入审计记录，未返回查询数据。', error instanceof Error ? error.message : String(error));
      });
    }
    return handle.auditPromise;
  }

  async readPage(queryId: string, cursor?: string): Promise<HistoryPage> {
    Id.parse(queryId);
    if (cursor !== undefined && (!cursor || cursor.length > 4000)) throw new ApplicationError('HISTORY_CURSOR_INVALID', '历史游标无效。');
    const handle = this.queries.get(queryId);
    if (!handle || handle.cancelled) throw new ApplicationError('HISTORY_QUERY_NOT_FOUND', '历史查询不存在或已取消。');
    await this.project(handle.query.projectId, false, handle.generation);
    const { host, started } = await handle.worker;
    if (handle.cancelled) throw new ApplicationError('HISTORY_QUERY_CANCELLED', '历史查询已取消。');
    this.assertCurrent(handle.query.projectId, handle.generation);
    if (!host) {
      if (cursor) throw new ApplicationError('HISTORY_CURSOR_INVALID', '空查询没有后续页。');
      return { queryId, databaseVersion: null, auditRecorded: null, coverageStatus: 'unknown', events: [], eventBytes: 0, nextCursor: null, coverage: [], gaps: [], versions: [], checkpoints: [] };
    }
    if (!started) throw new ApplicationError('HISTORY_QUERY_CANCELLED', '历史查询已取消。');
    const auditRecorded = await this.auditQuery(handle, host);
    if (handle.cancelled) throw new ApplicationError('HISTORY_QUERY_CANCELLED', '历史查询已取消。');
    this.assertCurrent(handle.query.projectId, handle.generation);
    const page = await host.request<Omit<HistoryPage, 'auditRecorded'>>({ kind: 'readPage', queryId, cursor });
    if (handle.cancelled) throw new ApplicationError('HISTORY_QUERY_CANCELLED', '历史查询已取消。');
    this.assertCurrent(handle.query.projectId, handle.generation);
    return { ...page, auditRecorded };
  }

  async dataVersion(projectId: string): Promise<number | null> {
    return this.trackAssetOperation(projectId, async () => {
      const session = await this.project(projectId);
      const host = await getHistoryWorker(session, false);
      return host ? host.request<number>({ kind: 'dataVersion' }) : null;
    });
  }

  private async closeQuery(queryId: string, handle: QueryHandle): Promise<void> {
    if (!handle.closePromise) {
      handle.cancelled = true;
      handle.cancellation.abort();
      handle.closePromise = (async () => {
        // 初始化失败也可能留下未关闭快照，仍向已取得的 worker 确认取消。
        const { host, started } = await handle.worker.catch(() => ({ host: handle.initializationHost ?? null, started: Boolean(handle.initializationHost) }));
        if (host && started) await host.request({ kind: 'cancelQuery', queryId });
      })();
    }
    const closing = handle.closePromise;
    try { await closing; }
    catch (error) {
      if (handle.closePromise === closing) handle.closePromise = undefined;
      throw error;
    }
    if (this.queries.get(queryId) === handle) this.queries.delete(queryId);
  }

  async cancelExportQuery(queryId: string): Promise<void> {
    Id.parse(queryId);
    const handle = this.queries.get(queryId);
    if (handle) await this.closeQuery(queryId, handle);
  }

  async cancel(queryId: string): Promise<void> {
    Id.parse(queryId);
    const handle = this.queries.get(queryId);
    if (!handle) return;
    await this.project(handle.query.projectId, false, handle.generation);
    await this.closeQuery(queryId, handle);
  }

  async listArchives(projectId: string): Promise<HistoryArchiveSummary[]> {
    return this.trackAssetOperation(projectId, async () => {
      const session = await this.project(projectId);
      const worker = await getHistoryWorker(session, false);
      if (!worker) return [];
      const archives = await worker.request<HistoryArchiveSummary[]>({ kind: 'listArchives', currentSceneIds: session.project.scenes.map((item) => item.sceneId) });
      const names = new Map(session.project.scenes.map((item) => [item.sceneId, item.name]));
      return archives.map((archive) => ({ ...archive, sceneName: archive.sceneName || names.get(archive.sceneId) || '' }));
    });
  }

  async listAudit(projectId: string, sceneId: string, cursor?: HistoryAuditCursor): Promise<HistoryAuditPage> {
    return this.trackAssetOperation(projectId, async () => {
      Id.parse(sceneId);
      const checkedCursor = cursor === undefined ? undefined : HistoryAuditCursorSchema.parse(cursor);
      const session = await this.project(projectId);
      const worker = await getHistoryWorker(session, false);
      if (!worker) return { entries: [], nextCursor: null };
      return worker.request({ kind: 'listAudit', sceneId, cursor: checkedCursor });
    });
  }

  async removeRange(raw: HistoryQuery): Promise<boolean> {
    const query = HistoryQuerySchema.parse(raw);
    const requestGeneration = this.generation(query.projectId);
    await this.project(query.projectId, true, requestGeneration);
    if (this.recorders.has(this.key(query.projectId, query.sceneId))) throw new ApplicationError('HISTORY_RECORDING_ACTIVE', '请先停止该场景的历史采集再清理。');
    const window = this.context.getWindow();
    if (!window || window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用，不能确认历史清理。');
    const result = await dialog.showMessageBox(window, {
      type: 'warning', title: '确认清理历史', message: '永久删除所选时间范围内的历史事件？',
      detail: '清理不可撤销。相关设备状态快照会失效，但其数据不会物理删除；场景版本和资源快照也会保留。', buttons: ['取消', '删除历史'], defaultId: 0, cancelId: 0, noLink: true
    });
    if (result.response !== 1) return false;
    return this.context.withProjectLock(query.projectId, async () => {
      const session = await this.project(query.projectId, true, requestGeneration);
      if (this.recorders.has(this.key(query.projectId, query.sceneId))) throw new ApplicationError('HISTORY_RECORDING_ACTIVE', '采集已重新开始，请停止后重试。');
      const existing = await getHistoryWorker(session, false);
      if (!existing) return false;
      await existing.request({ kind: 'listArchives', currentSceneIds: session.project.scenes.map((scene) => scene.sceneId) });
      const worker = await getHistoryWorker(session, true);
      if (!worker) throw new ApplicationError('HISTORY_DATABASE_UNAVAILABLE', '历史数据库不可用。');
      const removed = await worker.request<boolean>({ kind: 'removeRange', query });
      if (removed) this.notifyChange(query.projectId, query.sceneId, query.startUtcMs);
      return removed;
    });
  }

  private assertNotPurging(projectId: string): void {
    if (this.purgingProjects.has(projectId)) throw new ApplicationError('HISTORY_CLEANUP_ACTIVE', '项目正在清空历史，请等待操作结束。');
  }

  async purgeScene(projectId: string, sceneId: string): Promise<HistoryPurgeResult | null> {
    Id.parse(sceneId);
    const requestGeneration = this.generation(projectId);
    const initial = await this.project(projectId, true, requestGeneration);
    this.assertNotPurging(projectId);
    const window = this.context.getWindow();
    if (!window || window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用，不能确认历史清理。');
    const confirmation = await dialog.showMessageBox(window, {
      type: 'warning', title: '确认清空场景历史', message: '永久清空该场景全部时间的历史？',
      detail: `场景：${initial.project.scenes.find((scene) => scene.sceneId === sceneId)?.name ?? '已归档场景'}\n场景 ID：${sceneId}\n删除事件、设备快照、场景版本与采集记录，并清理其他历史版本未引用的资源快照。当前场景、项目资源和审计保留；已有导出、备份及磁盘残留不会安全擦除。首次操作将旧历史库升级为版本 3，旧版应用不能再读取。`,
      buttons: ['保留历史', '清空场景历史'], defaultId: 0, cancelId: 0, noLink: true
    });
    if (confirmation.response !== 1) return null;
    return this.context.withProjectLock(projectId, async () => {
      const session = await this.project(projectId, true, requestGeneration);
      this.assertNotPurging(projectId);
      if ([...this.recorders.values()].some((entry) => entry.projectId === projectId) ||
          [...this.queries.values()].some((entry) => entry.query.projectId === projectId) ||
          this.exports.get(projectId)?.size || this.assetOperations.get(projectId)?.size) {
        throw new ApplicationError('HISTORY_IN_USE', '请先停止项目历史采集、关闭回放与查询，并等待资源读取或历史导出结束。');
      }
      this.purgingProjects.add(projectId);
      try {
        const existing = await getHistoryWorker(session, false);
        if (!existing) return { events: 0, checkpoints: 0, versions: 0, objectsRemoved: 0, objectsPending: 0, warning: null };
        await existing.request({ kind: 'listArchives', currentSceneIds: session.project.scenes.map((scene) => scene.sceneId) });
        const worker = await getHistoryWorker(session, true);
        if (!worker) throw new ApplicationError('HISTORY_DATABASE_UNAVAILABLE', '历史数据库不可用。');
        const committed = await worker.request<HistoryPurgeCommit>({ kind: 'purgeScene', sceneId });
        this.notifyChange(projectId, sceneId, Number.MIN_SAFE_INTEGER);
        const completed: string[] = [];
        let objectsRemoved = 0;
        let warning: string | null = null;
        for (const object of committed.objects) {
          try {
            this.assertCurrent(projectId, requestGeneration);
            if (await removeHistoricalObject(session.rootPath, object)) objectsRemoved += 1;
            completed.push(object.sha256);
          } catch (error) {
            warning = `历史记录已清空，但资源快照清理未完成：${error instanceof Error ? error.message : String(error)} 请再次确认清空以重试。`;
            break;
          }
        }
        let objectsPending = committed.objects.length - completed.length;
        if (completed.length) {
          try { await worker.request({ kind: 'completeObjectRemoval', sceneId, sha256: completed }); }
          catch (error) {
            objectsPending = committed.objects.length;
            warning = `历史记录已清空，但未能确认资源清理结果：${error instanceof Error ? error.message : String(error)} 待处理记录已保留，请再次确认清空以重试。`;
          }
        }
        return { events: committed.events, checkpoints: committed.checkpoints, versions: committed.versions, objectsRemoved, objectsPending, warning };
      } finally { this.purgingProjects.delete(projectId); }
    });
  }

  hasActiveExports(): boolean { return this.exports.size > 0 || this.exportNotices.size > 0; }

  async exportOffline(options: HistoryExportOptions, operationId: string): Promise<HistoryExportResult | null> {
    Id.parse(operationId);
    this.assertCurrent(options.projectId, this.generation(options.projectId));
    this.assertNotPurging(options.projectId);
    const active = [...this.exports.values()].flatMap((set) => [...set]);
    if (active.some((task) => task.operationId === operationId) || this.exportNotices.has(operationId)) {
      throw new ApplicationError('HISTORY_EXPORT_OPERATION_EXISTS', '历史导出任务标识已在使用。');
    }
    if (active.some((task) => task.projectId === options.projectId) || [...this.exportNotices.values()].some((notice) => notice.projectId === options.projectId)) {
      throw new ApplicationError('HISTORY_EXPORT_IN_PROGRESS', '当前项目已有未完成或未确认的历史导出。');
    }
    if (active.length + this.exportNotices.size >= 64) throw new ApplicationError('HISTORY_EXPORT_LIMIT', '未确认的历史导出任务过多。');
    const task: ExportTask = {
      operationId, projectId: options.projectId, phase: 'running', controller: new AbortController(),
      done: Promise.resolve({ status: 'fulfilled', value: null })
    };
    const set = this.exports.get(options.projectId) ?? new Set<ExportTask>();
    set.add(task);
    this.exports.set(options.projectId, set);
    const work = exportHistory(this, this.context, options, task.controller.signal, (phase) => { task.phase = phase; });
    task.done = work.then(
      (value) => {
        const outcome = { status: 'fulfilled', value } as const;
        this.exportNotices.set(operationId, { projectId: task.projectId, message: describeExport(outcome) });
        return outcome;
      },
      (reason: unknown) => {
        const outcome = { status: 'rejected', reason } as const;
        this.exportNotices.set(operationId, { projectId: task.projectId, message: describeExport(outcome) });
        return outcome;
      }
    );
    try {
      const outcome = await task.done;
      if (outcome.status === 'rejected') throw outcome.reason;
      return outcome.value;
    } finally { set.delete(task); if (!set.size) this.exports.delete(options.projectId); }
  }

  cancelExport(projectId: string, operationId: string): 'requested' | 'target-dialog' | 'committing' | 'not-found' {
    const task = [...(this.exports.get(projectId) ?? [])].find((item) => item.operationId === operationId);
    if (!task) return 'not-found';
    if (task.phase === 'dialog') return 'target-dialog';
    if (task.phase === 'committing') return 'committing';
    task.controller.abort();
    return 'requested';
  }

  acknowledgeExport(projectId: string, operationId: string): void {
    if ([...(this.exports.get(projectId) ?? [])].some((task) => task.operationId === operationId)) {
      throw new ApplicationError('HISTORY_EXPORT_IN_PROGRESS', '历史导出尚未结束，不能确认结果。');
    }
    if (this.exportNotices.get(operationId)?.projectId === projectId) this.exportNotices.delete(operationId);
  }

  async settleExportsAfterRendererFailure(): Promise<string[]> {
    const pending = [...this.exports.values()].flatMap((set) => [...set]);
    for (const task of pending) if (task.phase !== 'committing') task.controller.abort();
    const outcomes = await Promise.all(pending.map((task) => task.done));
    const reports = new Map([...this.exportNotices.entries()].map(([id, notice]) => [id, notice.message]));
    pending.forEach((task, index) => reports.set(task.operationId, describeExport(outcomes[index])));
    this.exportNotices.clear();
    return [...reports.values()];
  }

  private async trackAssetOperation<T>(projectId: string, action: () => Promise<T>): Promise<T> {
    if (this.closingProjects.has(projectId)) throw new ApplicationError('PROJECT_CLOSING', '项目正在关闭。');
    this.assertNotPurging(projectId);
    const requestGeneration = this.generation(projectId);
    const operation = action();
    const set = this.assetOperations.get(projectId) ?? new Set<Promise<unknown>>();
    set.add(operation);
    this.assetOperations.set(projectId, set);
    try {
      const result = await operation;
      this.assertCurrent(projectId, requestGeneration);
      return result;
    } finally { set.delete(operation); if (!set.size) this.assetOperations.delete(projectId); }
  }

  async hasHistoricalAssetReferences(projectId: string, assetId: string): Promise<boolean> {
    return this.trackAssetOperation(projectId, async () => {
      Id.parse(assetId);
      const session = await this.project(projectId);
      const worker = await getHistoryWorker(session, false);
      if (!worker) return false;
      return worker.request<boolean>({ kind: 'hasAssetReferences', assetId });
    });
  }

  async resolveHistoricalAsset(projectId: string, sceneVersionId: string, assetId: string, relativePath: string): Promise<string> {
    return this.trackAssetOperation(projectId, async () => {
      Id.parse(sceneVersionId); Id.parse(assetId); validateRelativePath(relativePath);
      const session = await this.project(projectId);
      const worker = await getHistoryWorker(session, false);
      if (!worker) throw new ApplicationError('HISTORY_ASSET_NOT_FOUND', '历史数据库不存在。');
      const member = await worker.request<{ path: string; sha256: string; size: number }>({ kind: 'getAssetFile', sceneVersionId, assetId, relativePath });
      const file = await projectPath(session.rootPath, `history/objects/${member.sha256}`);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size !== member.size) throw new ApplicationError('HISTORY_ASSET_CHANGED', '历史资源快照不存在或已损坏。');
      const { digestFile } = await import('../../util/files');
      const actual = await digestFile(file);
      if (actual.sha256 !== member.sha256 || actual.size !== member.size) throw new ApplicationError('HISTORY_ASSET_CHANGED', '历史资源快照摘要不匹配。');
      await checkAssetContents(file);
      return file;
    });
  }

  beginClose(projectId: string, closingSession: ProjectSession): void {
    if (closingSession.project.projectId.toLowerCase() !== projectId.toLowerCase()) throw new ApplicationError('HISTORY_PROJECT_MISMATCH', '关闭会话与历史项目不一致。');
    this.closingSessions.set(projectId, closingSession);
    if (this.closingProjects.has(projectId)) return;
    this.generations.set(projectId, this.generation(projectId) + 1);
    this.closingProjects.add(projectId);
  }

  async closeProject(projectId: string, closingSession: ProjectSession): Promise<void> {
    this.beginClose(projectId, closingSession);
    const exportTasks = [...(this.exports.get(projectId) ?? [])];
    for (const task of exportTasks) task.controller.abort();
    const errors: unknown[] = [];
    try { await this.stopProjectRecorders(projectId); } catch (error) { errors.push(error); }
    for (const [queryId, handle] of this.queries) {
      if (handle.query.projectId !== projectId) continue;
      try { await this.closeQuery(queryId, handle); }
      catch (error) { errors.push(error); }
    }
    await Promise.allSettled([...(this.assetOperations.get(projectId) ?? [])]);
    try {
      await closeHistoryWorkers(projectId);
      for (const [queryId, handle] of this.queries) if (handle.query.projectId === projectId && handle.cancelled) this.queries.delete(queryId);
    } catch (error) { errors.push(error); }
    const exportResults = await Promise.all(exportTasks.map((task) => task.done));
    for (const outcome of exportResults) {
      if (outcome.status === 'rejected' && outcome.reason instanceof ApplicationError &&
          ['HISTORY_EXPORT_RESTORE_REQUIRED', 'HISTORY_EXPORT_OUTPUT_UNCERTAIN', 'HISTORY_EXPORT_CLEANUP_REQUIRED'].includes(outcome.reason.code)) {
        errors.push(outcome.reason);
      } else if (outcome.status === 'fulfilled' && outcome.value && (outcome.value.backupPath || outcome.value.temporaryPath)) {
        const result = outcome.value;
        errors.push(new ApplicationError('HISTORY_EXPORT_ATTENTION', '历史包已导出，请检查保留的文件。',
          [`导出：${result.path}`, result.backupPath ? `备份：${result.backupPath}` : '', result.temporaryPath ? `暂存：${result.temporaryPath}` : ''].filter(Boolean).join('；')));
      }
    }
    this.usedProjects.delete(projectId);
    this.authorizedSessions.delete(projectId);
    this.closingSessions.delete(projectId);
    this.closingProjects.delete(projectId);
    if (errors.length) throw errors[0];
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const projects = new Set([...this.recorders.values()].map((recorder) => recorder.projectId));
    for (const handle of this.queries.values()) projects.add(handle.query.projectId);
    // 除录制和查询外，资产保护也可能打开只读 worker。
    for (const projectId of this.usedProjects) projects.add(projectId);
    const results = await Promise.allSettled([...projects].map(async (projectId) => {
      let session: ProjectSession | undefined;
      try { session = await this.context.requireProject(projectId); }
      catch {
        // 没有最新授权状态时，不能把旧的可写状态延续到关闭阶段。
        const cached = this.authorizedSessions.get(projectId);
        if (cached) session = { ...cached, readOnly: true };
      }
      if (!session) { await closeHistoryWorkers(projectId); return; }
      await this.closeProject(projectId, session);
    }));
    const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failed) throw failed.reason;
  }

  private readonly usedProjects = new Set<string>();
  markProjectUsed(projectId: string): void { this.usedProjects.add(projectId); }
}
