import { ZipArchive } from 'archiver';
import { dialog } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ApplicationError } from '../../../shared/errors';
import { HISTORY_BUNDLE_MANIFEST, HistoryBundleManifestSchema, type HistoryBundleManifest } from '../../../shared/history-bundle';
import { HistoryQuerySchema, ProjectAssetSchema, SceneDocumentSchema } from '../../../shared/schema';
import type { HistoryEvent, HistoryExportOptions, HistoryExportResult, HistoryQuery, ProjectAsset, SceneVersionRecord } from '../../../shared/types';
import type { MainServicesContext } from '../../context';
import { copyFileExclusive, digestFile, isMissing, linkOrCopyFile } from '../../util/files';
import { containsRemovedReference, editorCadEntityIds, offlineMqtt, publicAsset, publishedResources, removedCadReferences, validateModelFile, withoutEditorCad } from '../export/dependencies';
import { VIEWER_RUNTIME_VERSION } from '../../../viewer/manifest';
import { pathsOverlap } from '../export/files';
import { assertNoSensitiveData } from './snapshot';
import type { HistoryService } from './service';

const MAX_EVENTS = 200_000;
const MAX_VERSIONS = 10_000;
const MAX_ENTRIES = 4095;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 120 * 1024 * 1024;
const executable = /\.(?:js|mjs|cjs|html?|svg|wasm|exe|dll|bat|cmd|ps1|sh|php|py|jar|com|scr)$/i;
const Options = z.object({
  projectId: z.string().uuid(), sceneId: z.string().uuid(), startUtcMs: z.number().int().safe(),
  endUtcMsExclusive: z.number().int().safe(), deviceIds: z.array(z.string().min(1).max(300)).max(10_000).optional(),
  includeSceneVersions: z.boolean()
}).strict().refine((item) => item.startUtcMs < item.endUtcMsExclusive);

type TargetStat = { dev: number; ino: number; size: number; mtimeMs: number } | null;
type FileIdentity = { dev: number; ino: number };
type StageFileIdentity = FileIdentity & { size: number; mtimeMs: number };
interface ExportFile { path: string; sha256: string; size: number; source?: string; bytes?: Buffer; model?: { asset: ProjectAsset; path: string } }

function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) throw new ApplicationError('HISTORY_EXPORT_CANCELLED', '历史导出已取消。');
}
function hash(bytes: Buffer): string { return createHash('sha256').update(bytes).digest('hex'); }

function waitForQueryPage<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      reject(new ApplicationError('HISTORY_EXPORT_CANCELLED', '历史导出已取消。'));
    };
    signal.addEventListener('abort', abort, { once: true });
    request.then(
      (value) => { signal.removeEventListener('abort', abort); resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', abort); reject(error); }
    );
    if (signal.aborted) abort();
  });
}

async function waitForDialog<T>(show: () => Promise<T>, signal: AbortSignal): Promise<T> {
  checkAbort(signal);
  try {
    const result = await show();
    checkAbort(signal);
    return result;
  } catch (error) {
    checkAbort(signal);
    throw error;
  }
}

async function rememberStageFile(stage: string, name: string, files: Map<string, StageFileIdentity>): Promise<void> {
  const stat = await fs.lstat(path.join(stage, name));
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('临时文件不是普通文件。');
  files.set(name, { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs });
}

async function cleanupStage(stage: string, identity: FileIdentity | null, files: Map<string, StageFileIdentity>): Promise<void> {
  const assertStage = async (): Promise<void> => {
    const stat = await fs.lstat(stage);
    if (!identity || stat.isSymbolicLink() || !stat.isDirectory() || stat.dev !== identity.dev || stat.ino !== identity.ino) {
      throw new Error('临时目录身份已改变。');
    }
  };
  const assertFile = async (name: string): Promise<void> => {
    const expected = files.get(name);
    const stat = await fs.lstat(path.join(stage, name));
    if (!expected || stat.isSymbolicLink() || !stat.isFile() || stat.dev !== expected.dev || stat.ino !== expected.ino ||
        stat.size !== expected.size || stat.mtimeMs !== expected.mtimeMs) {
      throw new Error(`临时目录包含未知或已改变的文件：${name}`);
    }
  };
  await assertStage();
  const entries = await fs.readdir(stage);
  for (const name of entries) await assertFile(name);
  for (const name of entries) {
    await assertStage();
    await assertFile(name);
    await fs.unlink(path.join(stage, name));
  }
  await assertStage();
  await fs.rmdir(stage);
}

async function targetStat(target: string): Promise<TargetStat> {
  try {
    const stat = await fs.lstat(target);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new ApplicationError('HISTORY_EXPORT_TARGET', '导出目标必须是普通文件，不能为符号链接。');
    return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs };
  } catch (error) { if (isMissing(error)) return null; throw error; }
}
function sameTarget(a: TargetStat, b: TargetStat): boolean {
  return a === null ? b === null : b !== null && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

interface HistoryCad { entities: Set<string>; removed: Set<string>; exclusiveDevices: Set<string>; sharedDevices: Set<string>; ambiguousDevices: Set<string> }

function publishFullVersions(query: HistoryQuery, versions: SceneVersionRecord[],
  cad: ReadonlyMap<string, HistoryCad>): SceneVersionRecord[] {
  if (!versions.length || versions.length > MAX_VERSIONS) throw new ApplicationError('HISTORY_VERSION_INCOMPLETE', '所选范围缺少可用场景版本，不能导出完整历史包。');
  if (new Set(versions.map((version) => version.sceneVersionId)).size !== versions.length) throw new ApplicationError('HISTORY_VERSION_INVALID', '历史版本 ID 重复。');
  const published = versions.map((version) => {
    const parsed = SceneDocumentSchema.safeParse(version.scene);
    if (!z.string().uuid().safeParse(version.sceneVersionId).success || version.projectId !== query.projectId || version.sceneId !== query.sceneId ||
        !Number.isSafeInteger(version.effectiveFromUtcMs) || (version.effectiveToUtcMs !== null &&
        (!Number.isSafeInteger(version.effectiveToUtcMs) || version.effectiveToUtcMs <= version.effectiveFromUtcMs)) ||
        !parsed.success || version.scene.projectId !== query.projectId || version.scene.sceneId !== query.sceneId ||
        !Array.isArray(version.assets) || version.assets.some((asset) => !ProjectAssetSchema.safeParse(asset).success) ||
        version.scene.mqtt.enabled || version.scene.mqtt.url || version.scene.mqtt.username ||
        version.scene.mqtt.credentialRef !== null || version.scene.mqtt.simulator.enabled) {
      throw new ApplicationError('HISTORY_VERSION_INVALID', '历史场景版本、资源清单或脱敏状态无效。');
    }
    // 从该修订的公开场景遍历其不可变清单，序列化和文件解析共用同一依赖集合。
    const drawing = cad.get(version.sceneVersionId);
    const entities = drawing?.entities ?? new Set<string>();
    const scene = withoutEditorCad(parsed.data, entities);
    const published = publishedResources(parsed.data, { ...scene, mqtt: offlineMqtt(scene.mqtt.bindings) }, version, publicAsset, entities, drawing?.removed);
    return { ...version, ...published };
  });
  const sorted = [...versions].sort((a, b) => a.effectiveFromUtcMs - b.effectiveFromUtcMs);
  let boundary = query.startUtcMs;
  for (const version of sorted) {
    const start = Math.max(version.effectiveFromUtcMs, query.startUtcMs);
    const end = Math.min(version.effectiveToUtcMs ?? query.endUtcMsExclusive, query.endUtcMsExclusive);
    if (end <= start) continue;
    if (start > boundary) throw new ApplicationError('HISTORY_VERSION_INCOMPLETE', '所选时间范围存在未知场景版本，不能导出完整历史包。');
    if (start < boundary) throw new ApplicationError('HISTORY_VERSION_OVERLAP', '所选时间范围存在重叠的场景版本，不能导出完整历史包。');
    boundary = end;
  }
  if (boundary < query.endUtcMsExclusive) throw new ApplicationError('HISTORY_VERSION_INCOMPLETE', '所选时间范围存在未知场景版本，不能导出完整历史包。');
  return published;
}

function historyCad(versions: SceneVersionRecord[]): Map<string, HistoryCad> {
  const byVersion = new Map<string, HistoryCad>();
  for (const version of versions) {
    const entities = editorCadEntityIds(version.scene);
    const removed = removedCadReferences(version.scene, entities, version);
    if (!removed.size) continue;
    const exclusiveDevices = new Set<string>();
    const sharedDevices = new Set<string>();
    const ambiguousDevices = new Set<string>();
    const surviving = new Map<string, string | null>(); // null 表示对应多个不同实体。
    for (const { entityId, deviceId } of version.scene.mqtt.bindings) {
      if (entities.has(entityId)) exclusiveDevices.add(deviceId);
      else if (!surviving.has(deviceId)) surviving.set(deviceId, entityId);
      else if (surviving.get(deviceId) !== entityId) surviving.set(deviceId, null);
    }
    for (const [deviceId, entityId] of surviving) {
      if (!exclusiveDevices.delete(deviceId)) continue;
      sharedDevices.add(deviceId);
      if (entityId !== null) ambiguousDevices.add(deviceId);
    }
    byVersion.set(version.sceneVersionId, { entities, removed, exclusiveDevices, sharedDevices, ambiguousDevices });
  }
  return byVersion;
}

function hasSceneReference(value: unknown): boolean {
  if (typeof value === 'string') return /\bentity:[\da-f-]{36}\b|\bassets\/packages\/[\da-f-]{36}\b|"[\w-]*(?:asset|entity|binding)ids?"\s*:/i.test(value);
  if (Array.isArray(value)) return value.some(hasSceneReference);
  return !!value && typeof value === 'object' && Object.entries(value).some(([key, child]) =>
    (/(?:asset|entity|binding)ids?$/i.test(key) && child != null) || hasSceneReference(child));
}

function publicEvent(event: HistoryEvent, cad: HistoryCad | undefined, full: boolean): HistoryEvent | null {
  if (!cad) return event;
  if (!event.entityId && cad.exclusiveDevices.has(event.deviceId)) return null;
  if (containsRemovedReference(event, cad.removed)) {
    // 质量失效作用于整台设备，即使来源事件标注了图纸实体。仅保留影响共享设备的失效状态。
    const payload = event.payload;
    const status = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload.status : undefined;
    if (event.kind !== 'quality' || !cad.sharedDevices.has(event.deviceId) || (status !== 'unknown' && status !== 'invalid')) return null;
    const { entityId: _entityId, ...withoutEntity } = event;
    const invalidation: HistoryEvent = { ...withoutEntity, payload: { status }, quality: full && event.quality === 'recorded' ? 'unknown' : event.quality };
    return containsRemovedReference(invalidation, cad.removed) ? null : invalidation;
  }
  // 同一设备原本绑到多个实体。保留设备观测及 quality 对先前字段的失效作用，避免裁剪后将观测认作唯一模型的确证状态。
  if (full && !event.entityId && cad.ambiguousDevices.has(event.deviceId) && event.quality === 'recorded') return { ...event, quality: 'unknown' };
  return event;
}

// 与 Viewer 的 JSON 复杂度限制保持一致，避免导出无法导入的包。
function validateJsonComplexity(value: unknown): void {
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const entry = pending.pop()!;
    if (++count > 2_000_000 || entry.depth > 64) throw new ApplicationError('HISTORY_EXPORT_TOO_LARGE', '历史 JSON 数据过大或嵌套过深。');
    if (entry.value && typeof entry.value === 'object') {
      for (const child of Object.values(entry.value)) pending.push({ value: child, depth: entry.depth + 1 });
    }
  }
}

async function zip(stage: string, files: ExportFile[], manifest: Buffer, signal: AbortSignal): Promise<string> {
  const destination = path.join(stage, 'history.zip');
  const output = createWriteStream(destination, { flags: 'wx', mode: 0o600 });
  // 不压缩可以保证 Viewer 的压缩比限制，也避免将合法数据误认为压缩炸弹。
  const archive = new ZipArchive({ store: true });
  await new Promise<void>((resolve, reject) => {
    let finished = false;
    const complete = (error?: Error): void => {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', abort);
      if (error) { archive.abort(); output.destroy(); reject(error); }
      else resolve();
    };
    const abort = (): void => complete(new ApplicationError('HISTORY_EXPORT_CANCELLED', '历史导出已取消。'));
    signal.addEventListener('abort', abort, { once: true });
    output.on('close', () => complete());
    output.on('error', complete);
    archive.on('error', complete);
    archive.on('warning', complete);
    archive.pipe(output);
    for (const file of files) archive.append(file.bytes ?? createReadStream(file.source!), { name: file.path, mode: 0o644 });
    archive.append(manifest, { name: HISTORY_BUNDLE_MANIFEST, mode: 0o644 });
    void archive.finalize().catch(complete);
    if (signal.aborted) abort();
  });
  return destination;
}

async function commit(staged: string, target: string, expected: TargetStat): Promise<string | null> {
  const stagedStat = await fs.lstat(staged);
  if (stagedStat.isSymbolicLink() || !stagedStat.isFile()) throw new ApplicationError('HISTORY_EXPORT_INVALID_STAGE', '历史包暂存文件不安全。');
  if (!sameTarget(await targetStat(target), expected)) throw new ApplicationError('HISTORY_EXPORT_TARGET_CHANGED', '导出期间目标发生变化，未覆盖原文件。');
  let backup: string | null = null;
  if (expected) {
    const backupRoot = await fs.mkdtemp(path.join(path.dirname(target), '.twin-history-backup-'));
    const backupPath = path.join(backupRoot, 'original.zip');
    try { await fs.rename(target, backupPath); }
    catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      try { await fs.rmdir(backupRoot); }
      catch (cleanupError) {
        throw new ApplicationError('HISTORY_EXPORT_CLEANUP_REQUIRED', '无法备份原文件，备份目录未能安全清理。',
          `${detail}；备份目录：${backupRoot}；${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
      }
      throw new ApplicationError('HISTORY_EXPORT_COMMIT_FAILED', '无法备份原文件，未提交历史包。', detail);
    }
    backup = backupPath;
    try {
      if (!sameTarget(await targetStat(backup), expected)) throw new Error('目标在备份期间发生变化');
    } catch (error) {
      throw new ApplicationError('HISTORY_EXPORT_RESTORE_REQUIRED', '目标在备份期间发生变化，未提交历史包。', `保留的文件：${backup}；${error instanceof Error ? error.message : String(error)}`);
    }
  }
  let linked = false;
  try {
    await linkOrCopyFile(staged, target, stagedStat, { onCreated: () => { linked = true; } });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (backup) throw new ApplicationError('HISTORY_EXPORT_RESTORE_REQUIRED', '历史包未能安全提交，原文件已保留在备份中，请检查目标并手动恢复。', `备份：${backup}；目标：${target}；${detail}`);
    if (linked) throw new ApplicationError('HISTORY_EXPORT_OUTPUT_UNCERTAIN', '历史包目标已创建，但无法确认内容，请检查。', `${target}；${detail}`);
    throw new ApplicationError('HISTORY_EXPORT_COMMIT_FAILED', '无法安全创建历史包目标，未覆盖已有文件。', detail);
  }
  return backup;
}

export type HistoryExportPhase = 'running' | 'dialog' | 'committing';

export async function exportHistory(service: HistoryService, context: MainServicesContext, raw: HistoryExportOptions, signal: AbortSignal,
  setPhase: (phase: HistoryExportPhase) => void): Promise<HistoryExportResult | null> {
  const options = Options.parse(raw);
  const query = HistoryQuerySchema.parse({ projectId: options.projectId, sceneId: options.sceneId, startUtcMs: options.startUtcMs,
    endUtcMsExclusive: options.endUtcMsExclusive, ...(options.deviceIds === undefined ? {} : { deviceIds: options.deviceIds }) });
  const session = await context.requireProject(query.projectId);
  const root = await fs.realpath(session.rootPath);
  const { queryId } = await service.startQuery(query);
  let queryOpen = true;
  let stage: string | null = null;
  let stageIdentity: FileIdentity | null = null;
  const stageFiles = new Map<string, StageFileIdentity>();
  let primaryError: unknown;
  let result: HistoryExportResult | null = null;
  try {
    const events: HistoryEvent[] = [];
    let drawings = new Map<string, HistoryCad>();
    let byId = new Map<string, Pick<SceneVersionRecord, 'effectiveFromUtcMs' | 'effectiveToUtcMs'>>();
    const unversionedExclusions = new Set<string>();
    const selectedDevices = query.deviceIds === undefined ? null : new Set(query.deviceIds);
    let cursor: string | undefined;
    let first = true;
    let versions: SceneVersionRecord[] = [];
    let coverageStatus: 'verified' | 'partial' | 'unknown' = 'unknown';
    let coverage: HistoryBundleManifest['coverage'] = [];
    let gaps: HistoryBundleManifest['gaps'] = [];
    do {
      checkAbort(signal);
      const page = await waitForQueryPage(service.readPage(queryId, cursor), signal);
      if (page.queryId !== queryId || page.events.some((event) => !event || event.projectId !== query.projectId || event.sceneId !== query.sceneId ||
          !Number.isSafeInteger(event.eventTimeUtcMs) || event.eventTimeUtcMs < query.startUtcMs || event.eventTimeUtcMs >= query.endUtcMsExclusive ||
          (selectedDevices !== null && !selectedDevices.has(event.deviceId)))) {
        throw new ApplicationError('HISTORY_QUERY_SCOPE_MISMATCH', '历史查询返回了不属于授权范围的事件，已停止导出。');
      }
      if (first) {
        drawings = historyCad(page.versions);
        byId = new Map(page.versions.map((version) => [version.sceneVersionId, {
          effectiveFromUtcMs: version.effectiveFromUtcMs, effectiveToUtcMs: version.effectiveToUtcMs
        }]));
        if (options.includeSceneVersions) versions = publishFullVersions(query, page.versions, drawings);
        else for (const drawing of drawings.values()) for (const id of drawing.removed) unversionedExclusions.add(id);
        coverageStatus = page.coverageStatus; coverage = page.coverage; gaps = page.gaps;
        first = false;
      }
      for (const event of page.events) {
        const versionId = event.sceneVersionId;
        const version = versionId ? byId.get(versionId) : undefined;
        if (!version || event.eventTimeUtcMs < version.effectiveFromUtcMs ||
            (version.effectiveToUtcMs !== null && event.eventTimeUtcMs >= version.effectiveToUtcMs)) {
          if (options.includeSceneVersions) throw new ApplicationError('HISTORY_VERSION_INCOMPLETE', '历史事件的运行版本未知或与事件时间不一致，不能导出完整历史包。');
          // 纯设备观测可独立交付。缺少当时修订时不能认证场景生命周期或实体身份。
          if (event.kind === 'spawn' || event.kind === 'despawn') continue;
          const { entityId: _entityId, ...observation } = event;
          if (!hasSceneReference(observation) && !containsRemovedReference(observation, unversionedExclusions)) events.push(observation);
          continue;
        }
        const published = publicEvent(event, drawings.get(versionId!), options.includeSceneVersions);
        if (published) events.push(published);
      }
      if (events.length > MAX_EVENTS) throw new ApplicationError('HISTORY_EXPORT_TOO_LARGE', '所选范围的公开事件超过离线 Viewer 限制。');
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    if (!events.length && !versions.length) throw new ApplicationError('HISTORY_EMPTY', '所选范围没有可公开的设备事件。');
    assertNoSensitiveData(events);
    assertNoSensitiveData(versions);
    // 契约没有授予范围前设备状态，故不导出查询返回的较早 checkpoint。
    const checkpoints: never[] = [];
    for (const value of [events, checkpoints, versions]) validateJsonComplexity(value);
    const files: ExportFile[] = [
      { path: 'events.json', bytes: Buffer.from(JSON.stringify(events)), sha256: '', size: 0 },
      { path: 'checkpoints.json', bytes: Buffer.from(JSON.stringify(checkpoints)), sha256: '', size: 0 },
      { path: 'versions.json', bytes: Buffer.from(JSON.stringify(versions)), sha256: '', size: 0 }
    ];
    for (const file of files) { file.size = file.bytes!.length; file.sha256 = hash(file.bytes!); }
    for (const version of versions) for (const asset of version.assets) for (const file of asset.files) {
      checkAbort(signal);
      if (asset.kind === 'script' || executable.test(file.path) || file.path.split('/').some((part) =>
        ['__proto__', 'prototype', 'constructor'].includes(part.toLowerCase()) || /%(?:2e|2f|5c)/i.test(part))) {
        throw new ApplicationError('HISTORY_EXECUTABLE_ASSET', '历史包不能包含可执行或不安全的资源路径。');
      }
      const prefix = `assets/packages/${asset.assetId}/`;
      if (!file.path.startsWith(prefix)) throw new ApplicationError('HISTORY_ASSET_INVALID', '历史资源路径不属于对应资产。');
      const source = await service.resolveHistoricalAsset(query.projectId, version.sceneVersionId, asset.assetId, file.path.slice(prefix.length));
      files.push({ path: `versions/${version.sceneVersionId}/${file.path}`, source, sha256: file.sha256, size: file.size,
        model: /\.(?:gltf|glb)$/i.test(file.path) ? { asset, path: file.path } : undefined });
    }
    if (files.length > MAX_ENTRIES || files.some((file) => file.size > MAX_ENTRY_BYTES) ||
        files.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_BYTES || new Set(files.map((file) => file.path)).size !== files.length) {
      throw new ApplicationError('HISTORY_EXPORT_TOO_LARGE', '历史包文件数量、大小或路径不满足离线 Viewer 的限制。');
    }
    const manifest: HistoryBundleManifest = HistoryBundleManifestSchema.parse({
      format: 'twin-studio/history-bundle', schemaVersion: 1, projectId: query.projectId, sceneId: query.sceneId,
      startUtcMs: query.startUtcMs, endUtcMsExclusive: query.endUtcMsExclusive, createdAt: new Date().toISOString(),
      fidelity: options.includeSceneVersions ? 'full' : 'device-data-only',
      ...(options.includeSceneVersions ? { minViewerRuntime: Number(VIEWER_RUNTIME_VERSION) } : {}), coverageStatus, coverage, gaps,
      eventsPath: 'events.json', checkpointsPath: 'checkpoints.json', versionsPath: 'versions.json',
      files: files.map(({ path: memberPath, size, sha256 }) => ({ path: memberPath, size, sha256 }))
    });
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    if (manifestBytes.length > 4 * 1024 * 1024) throw new ApplicationError('HISTORY_EXPORT_TOO_LARGE', '历史包清单过大。');
    // 数据和依赖已固定，先释放查询；关闭失败时尚未触及用户目标。
    await service.cancelExportQuery(queryId);
    queryOpen = false;
    checkAbort(signal);
    const window = context.getWindow();
    if (!window || window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用，无法选择历史包保存位置。');
    setPhase('dialog');
    let answer: Electron.SaveDialogReturnValue;
    try {
      answer = await waitForDialog(() => dialog.showSaveDialog(window, { title: '导出离线历史包', defaultPath: `history-${query.sceneId}.zip`,
        filters: [{ name: 'ZIP', extensions: ['zip'] }], properties: ['createDirectory', 'showOverwriteConfirmation'] }), signal);
    } finally { setPhase('running'); }
    if (answer.canceled || !answer.filePath) return null;
    const chosen = /\.zip$/i.test(answer.filePath) ? answer.filePath : `${answer.filePath}.zip`;
    const parent = await fs.realpath(path.dirname(chosen));
    checkAbort(signal);
    if (parent.split(/[\\/]+/).some((part) => /^\.twin-(?:history|viewer)-(?:stage|backup)-/i.test(part))) {
      throw new ApplicationError('HISTORY_EXPORT_TARGET', '导出目标不能位于历史或 Viewer 暂存、备份目录中。', parent);
    }
    const target = path.join(parent, path.basename(chosen));
    if (pathsOverlap(root, target)) throw new ApplicationError('HISTORY_EXPORT_TARGET', '导出目标不能位于项目内或覆盖项目目录。');
    const expected = await targetStat(target);
    checkAbort(signal);
    if (expected) {
      setPhase('dialog');
      let confirm: Electron.MessageBoxReturnValue;
      try {
        confirm = await waitForDialog(() => dialog.showMessageBox(window, { type: 'warning', title: '确认替换历史包',
          message: '目标文件已存在，是否替换？', detail: '新文件完整准备成功后才会提交，原文件将保留在同级备份目录。',
          buttons: ['取消', '替换'], defaultId: 0, cancelId: 0, noLink: true }), signal);
      } finally { setPhase('running'); }
      if (confirm.response !== 1) return null;
    }
    checkAbort(signal);
    stage = await fs.mkdtemp(path.join(parent, '.twin-history-stage-'));
    const stageStat = await fs.lstat(stage);
    if (stageStat.isSymbolicLink() || !stageStat.isDirectory()) throw new ApplicationError('HISTORY_EXPORT_INVALID_STAGE', '历史包暂存目录不安全。');
    stageIdentity = { dev: stageStat.dev, ino: stageStat.ino };
    for (const file of files) if (file.source) {
      checkAbort(signal);
      const name = randomUUID();
      const copy = path.join(stage, name);
      await copyFileExclusive(file.source, copy);
      await rememberStageFile(stage, name, stageFiles);
      const actual = await digestFile(copy);
      if (actual.sha256 !== file.sha256 || actual.size !== file.size) throw new ApplicationError('HISTORY_ASSET_CHANGED', '历史资源在导出期间改变，未替换原文件。');
      if (file.model) {
        try { await validateModelFile(copy, file.model.asset, file.model.path, file.size, signal); }
        catch (error) { checkAbort(signal); throw error; }
      }
      file.source = copy;
    }
    const staged = await zip(stage, files, manifestBytes, signal);
    await rememberStageFile(stage, 'history.zip', stageFiles);
    const zipStat = await fs.stat(staged);
    if (!zipStat.isFile() || zipStat.size > 128 * 1024 * 1024) {
      throw new ApplicationError('HISTORY_EXPORT_TOO_LARGE', '生成的历史 ZIP 超过离线 Viewer 的 128 MiB 限制，未替换原目标。');
    }
    checkAbort(signal);
    const reopened = await context.requireProject(query.projectId);
    if (reopened.rootPath !== session.rootPath) throw new ApplicationError('PROJECT_CHANGED', '导出期间项目已改变。');
    checkAbort(signal);
    setPhase('committing');
    const backup = await commit(staged, target, expected);
    result = { path: target, backupPath: backup, temporaryPath: null };
    return result;
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    let queryCleanupError: unknown;
    let stageCleanupError: unknown;
    try { if (queryOpen) await service.cancelExportQuery(queryId); }
    catch (error) { queryCleanupError = error; }
    // 查询初始化失败会被同一 Promise 在读取和关闭时重抛，不应误报为独立清理故障。
    if (queryCleanupError === primaryError) queryCleanupError = undefined;
    if (stage) {
      try { await cleanupStage(stage, stageIdentity, stageFiles); }
      catch (error) { stageCleanupError = error; }
    }
    if (result && stageCleanupError && stage) result.temporaryPath = stage;
    if (queryCleanupError || (stageCleanupError && !result)) {
      const describe = (error: unknown): string => error instanceof ApplicationError
        ? [error.message, error.detail].filter(Boolean).join('：') : error instanceof Error ? error.message : String(error);
      const details = [primaryError ? describe(primaryError) : '', queryCleanupError ? `查询清理：${describe(queryCleanupError)}` : '',
        stageCleanupError && stage ? `暂存：${stage}；${describe(stageCleanupError)}` : ''].filter(Boolean).join('；');
      throw new ApplicationError('HISTORY_EXPORT_CLEANUP_REQUIRED', '历史导出未能安全清理，请检查保留的资源。', details);
    }
  }
}
