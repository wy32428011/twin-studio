import { randomUUID } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { app, dialog } from 'electron';
import { ZipArchive } from 'archiver';
import { z } from 'zod';
import { assertSceneSupported } from '../../../engine/capabilities';
import { IPC } from '../../../shared/channels';
import { DashboardDocumentSchema, type DashboardDocument } from '../../../shared/dashboard';
import {
  FORBIDDEN_CONTROL_DASHBOARD_TYPES,
  SAFE_STATIC_DASHBOARD_TYPES,
  SCENE_LINKED_EXTRA_DASHBOARD_TYPES,
  classifyDashboardCompatibilityMode,
  collectDashboardReferencedSceneIds,
  dashboardWidgetKey
} from '../../../shared/dashboard-policy';
import { ApplicationError } from '../../../shared/errors';
import { AssetManifestSchema, ProjectDocumentSchema, SceneDocumentSchema } from '../../../shared/schema';
import type { ExportOptions, OperationProgress, ProjectAsset, SceneDocument, ViewerExportResult } from '../../../shared/types';
import type { ExportMainService, MainServicesContext } from '../../context';
import { VIEWER_RUNTIME_VERSION, ViewerManifestSchema, type ViewerDashboardItem, type ViewerManifest } from '../../../viewer/manifest';
import { isMissing, linkOrCopyFile, validateRelativePath } from '../../util/files';
import { editorCadEntityIds, exportedAsset, exportedScene, publishedResources, validateAssetDependencies, withoutEditorCad } from './dependencies';
import { checkCancelled, digest, hashAndCopy, pathsOverlap, readProjectFile, safeRelative } from './files';

const MAX_JSON = 64 * 1024 * 1024;
const MAX_DASHBOARD_INDEX_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 50_000;
const DashboardIndexSchema = z.object({
  format: z.literal('twin-studio/dashboards'),
  schemaVersion: z.literal(1),
  projectId: z.string().uuid(),
  dashboards: z.array(z.string().uuid()).max(10_000)
}).strict();

function validateDashboardForViewerExport(
  doc: DashboardDocument,
  includeMqttBindings: boolean,
  selectedSceneIds: ReadonlySet<string>,
  selectedDashboardIds: ReadonlySet<string>
): void {
  const issues: string[] = [];
  for (const source of doc.sources) {
    if (source.kind === 'platform-query') {
      issues.push(`数据源「${source.name || source.id}」为 platform-query，离线 Viewer 不支持中台查询源`);
    } else if (source.kind === 'static' && source.referenceId !== undefined) {
      issues.push(`静态数据源「${source.name || source.id}」包含外部引用，不能导出到离线 Viewer`);
    } else if (source.kind === 'desktop-mqtt' && !includeMqttBindings) {
      issues.push(`数据源「${source.name || source.id}」依赖实时 MQTT 绑定，请勾选“包含设备绑定映射”后再导出`);
    }
  }
  for (const query of doc.queries) {
    if (query.shape === 'mediaRef') {
      issues.push(`查询「${query.name || query.id}」（shape=mediaRef）不受离线 Viewer 支持`);
    }
    if (query.mode === 'live' && !includeMqttBindings) {
      issues.push(`实时查询「${query.name || query.id}」依赖 MQTT 绑定，请勾选“包含设备绑定映射”后再导出`);
    }
  }
  for (const ref of collectDashboardReferencedSceneIds(doc)) {
    if (!selectedSceneIds.has(ref.sceneId.toLowerCase())) {
      issues.push(`大屏引用的场景（${ref.sceneId}）未包含在本次导出的场景列表中`);
    }
  }
  for (const widget of doc.widgets) {
    const key = dashboardWidgetKey(widget.type, widget.variant);
    if (FORBIDDEN_CONTROL_DASHBOARD_TYPES.has(key)) {
      issues.push(`组件「${widget.name || key}」（${key}）属于设备回控组件，只读 Viewer 永久禁止导出`);
    } else if (!SAFE_STATIC_DASHBOARD_TYPES.has(key) && !SCENE_LINKED_EXTRA_DASHBOARD_TYPES.has(key)) {
      issues.push(`组件「${widget.name || key}」（${key}）不在只读 Viewer 大屏白名单中`);
    }
  }
  for (const rule of doc.rules) {
    for (const action of rule.actions) {
      if (action.type === 'switchDashboard' && typeof action.dashboardId === 'string') {
        if (!selectedDashboardIds.has(action.dashboardId.toLowerCase())) {
          issues.push(`联动切换大屏动作引用的目标大屏（${action.dashboardId}）未包含在本次导出列表中`);
        }
      }
    }
  }
  if (issues.length > 0) {
    throw new ApplicationError(
      'EXPORT_VIEWER_UNSUPPORTED',
      `大屏「${doc.name}」包含离线 Viewer 不支持的内容。`,
      issues.slice(0, 5).join('；')
    );
  }
}

type Task = { operationId: string; projectId: string; phase: 'running' | 'target' | 'committing'; controller: AbortController; done: Promise<ViewerExportResult | null> };
type TargetInfo = { path: string; existing: { dev: number; ino: number; size: number; mtimeMs: number; isDirectory: boolean } | null };

function parseJson(data: Buffer, name: string): unknown {
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)) as unknown; } catch (error) {
    throw new ApplicationError('EXPORT_INVALID_DOCUMENT', '项目文件不是有效的 JSON。', `${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (++count > 2_000_000 || item.depth > 64) throw new ApplicationError('EXPORT_INVALID_DOCUMENT', '项目文件结构过大或嵌套过深。', name);
    if (!item.value || typeof item.value !== 'object') continue;
    for (const [key, child] of Object.entries(item.value)) {
      if (!Array.isArray(item.value) && ['__proto__', 'prototype', 'constructor'].includes(key.toLowerCase())) {
        throw new ApplicationError('EXPORT_INVALID_DOCUMENT', '项目文件包含不安全的对象键。', name);
      }
      pending.push({ value: child, depth: item.depth + 1 });
    }
  }
  return value;
}

function failSchema(name: string, issues: { message: string }[]): never {
  throw new ApplicationError('EXPORT_INVALID_DOCUMENT', '项目文件校验失败，无法导出。', `${name}: ${issues.slice(0, 5).map((issue) => issue.message).join('；')}`);
}

function sameTarget(a: TargetInfo['existing'], b: TargetInfo['existing']): boolean {
  return a === null ? b === null : b !== null && a.dev === b.dev && a.ino === b.ino &&
    a.size === b.size && a.mtimeMs === b.mtimeMs && a.isDirectory === b.isDirectory;
}

async function targetStat(target: string): Promise<TargetInfo['existing']> {
  try {
    const stat = await fs.lstat(target);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
      throw new ApplicationError('EXPORT_INVALID_TARGET', '导出目标不能是符号链接或特殊文件。', target);
    }
    return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, isDirectory: stat.isDirectory() };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function waitForDialog<T>(show: () => Promise<T>, signal: AbortSignal, onDialog: (open: boolean) => void): Promise<T> {
  checkCancelled(signal);
  onDialog(true);
  try {
    const value = await show();
    checkCancelled(signal);
    return value;
  } catch (error) {
    checkCancelled(signal);
    throw error;
  } finally {
    onDialog(false);
  }
}

async function withSnapshotLock<T>(context: MainServicesContext, projectId: string, signal: AbortSignal, action: () => Promise<T>): Promise<T> {
  checkCancelled(signal);
  let entered = false;
  const operation = context.withProjectLock(projectId, async () => {
    entered = true;
    checkCancelled(signal);
    return action();
  });
  return await new Promise<T>((resolve, reject) => {
    // 项目关闭时可能持锁等待任务结束。尚未进入锁的导出必须先退出等待，避免互相等待。
    const abort = (): void => { if (!entered) reject(new ApplicationError('EXPORT_CANCELLED', '导出已取消。')); };
    signal.addEventListener('abort', abort, { once: true });
    operation.then(
      (value) => { signal.removeEventListener('abort', abort); resolve(value); },
      (error: unknown) => { signal.removeEventListener('abort', abort); reject(error); }
    );
    if (signal.aborted) abort();
  });
}

async function chooseTarget(context: MainServicesContext, projectId: string, root: string, format: ExportOptions['format'], signal: AbortSignal, onDialog: (open: boolean) => void): Promise<TargetInfo | null> {
  const window = context.getWindow();
  let selected: string;
  if (format === 'directory') {
    const options: Electron.OpenDialogOptions = {
      title: '选择 Viewer 导出位置（将在其中创建项目专用文件夹）',
      properties: ['openDirectory', 'createDirectory']
    };
    const answer = await waitForDialog(() => window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options), signal, onDialog);
    if (answer.canceled || !answer.filePaths[0]) return null;
    selected = path.join(answer.filePaths[0], `viewer-${projectId}`);
  } else {
    const options: Electron.SaveDialogOptions = {
      title: '导出 Viewer ZIP', defaultPath: `viewer-${projectId}.zip`,
      filters: [{ name: 'ZIP', extensions: ['zip'] }], properties: ['createDirectory', 'showOverwriteConfirmation']
    };
    const answer = await waitForDialog(() => window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options), signal, onDialog);
    if (answer.canceled || !answer.filePath) return null;
    selected = /\.zip$/i.test(answer.filePath) ? answer.filePath : `${answer.filePath}.zip`;
  }
  const parent = await fs.realpath(path.dirname(selected));
  checkCancelled(signal);
  if (parent.split(/[\\/]+/).some((part) => /^\.twin-(?:viewer|history)-(?:stage|backup)-/i.test(part))) {
    throw new ApplicationError('EXPORT_INVALID_TARGET', '导出目标不能位于 Viewer 或历史包的暂存、备份目录中。', parent);
  }
  const target = path.join(parent, path.basename(selected));
  if (pathsOverlap(root, target)) {
    throw new ApplicationError('EXPORT_INVALID_TARGET', '导出目标不能位于项目内，也不能覆盖项目目录。', target);
  }
  const existing = await targetStat(target);
  checkCancelled(signal);
  if (existing) {
    if (existing.isDirectory !== (format === 'directory')) {
      throw new ApplicationError('EXPORT_INVALID_TARGET', '目标类型与导出格式不匹配。', target);
    }
    const options: Electron.MessageBoxOptions = {
      type: 'warning', buttons: ['取消', '替换'], defaultId: 0, cancelId: 0, noLink: true,
      title: '确认替换已有导出', message: '目标已经存在，是否替换？',
      detail: `新导出准备完成后才会替换；原目标会保留在同级备份目录中。\n${target}`
    };
    checkCancelled(signal);
    const answer = await waitForDialog(() => window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options), signal, onDialog);
    if (answer.response !== 1) return null;
  }
  return { path: target, existing };
}

async function copyRuntime(destination: string, signal: AbortSignal): Promise<{ files: string[]; supportsBake: boolean }> {
  const appViewerRoot = path.join(app.getAppPath(), 'out', 'viewer');
  const fallbackViewerRoot = path.resolve(__dirname, '..', 'viewer');
  const root = (await fs.stat(path.join(appViewerRoot, 'index.html')).then((stat) => stat.isFile(), () => false))
    ? appViewerRoot
    : fallbackViewerRoot;
  const copied: string[] = [];
  let index: string;
  try { index = await fs.readFile(path.join(root, 'index.html'), 'utf8'); } catch {
    throw new ApplicationError('VIEWER_BUILD_MISSING', '未找到独立 Viewer 构建产物。', '请在项目中运行 npm run build，确保 out/viewer/index.html 已生成，然后重试。');
  }
  const script = index.match(/<script\b[^>]*type=["']module["'][^>]*src=["'](\.\/assets\/[^"']+\.js)["']/i)?.[1];
  const runtimeVersion = index.match(/<meta\b[^>]*\bname=["']twin-viewer-runtime["'][^>]*\bcontent=["']([^"']+)["']/i)?.[1];
  if (!/name=["']twin-viewer-format["'][^>]*content=["']1["']/i.test(index) || runtimeVersion !== VIEWER_RUNTIME_VERSION || !script || !safeRelative(script.slice(2))) {
    throw new ApplicationError('VIEWER_BUILD_INCOMPATIBLE', 'Viewer 构建产物缺失或版本不兼容。', '请重新执行 npm run build 后重试。');
  }
  try {
    const stat = await fs.stat(path.join(root, ...script.slice(2).split('/')));
    if (!stat.isFile() || stat.size === 0) throw new Error('入口脚本无效');
  } catch {
    throw new ApplicationError('VIEWER_BUILD_MISSING', '独立 Viewer 入口脚本缺失。', '请重新执行 npm run build，确保 out/viewer 完整生成后重试。');
  }
  const walk = async (source: string, relative: string): Promise<void> => {
    const entries = await fs.readdir(source, { withFileTypes: true });
    for (const entry of entries) {
      checkCancelled(signal);
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (!safeRelative(name) || name === 'viewer-manifest.json' || name.startsWith('scenes/') ||
          name.startsWith('dashboards/') || name.startsWith('assets/packages/') || name.startsWith('assets/content/')) {
        throw new ApplicationError('VIEWER_BUILD_INCOMPATIBLE', 'Viewer 构建产物包含冲突或不安全的路径。', name);
      }
      const from = path.join(source, entry.name);
      const to = path.join(destination, ...name.split('/'));
      if (entry.isSymbolicLink()) throw new ApplicationError('VIEWER_BUILD_INCOMPATIBLE', 'Viewer 构建产物不能包含符号链接。', name);
      if (entry.isDirectory()) {
        await fs.mkdir(to, { recursive: true });
        await walk(from, name);
      } else if (entry.isFile()) {
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs.copyFile(from, to, fs.constants.COPYFILE_EXCL);
        copied.push(name);
      } else {
        throw new ApplicationError('VIEWER_BUILD_INCOMPATIBLE', 'Viewer 构建产物包含特殊文件。', name);
      }
    }
  };
  await walk(root, '');
  return { files: copied, supportsBake: /name=["']twin-viewer-bake["'][^>]*content=["']1["']/i.test(index) };
}

function packageLayout(assets: ProjectAsset[]): { files: ViewerManifest['files']; copies: { asset: ProjectAsset; file: ProjectAsset['files'][number]; target: string }[] } {
  const mappings: ViewerManifest['files'] = {};
  const copies: { asset: ProjectAsset; file: ProjectAsset['files'][number]; target: string }[] = [];
  const contentTargets = new Map<string, string>();
  for (const asset of assets) {
    const prefix = `assets/packages/${asset.assetId}/`;
    const files = [...asset.files].sort((a, b) => a.path.localeCompare(b.path));
    const packageIdentity = digest(JSON.stringify(files.map((file) => [file.path.slice(prefix.length), file.sha256, file.size])));
    const mapping: Record<string, string> = {};
    for (const file of files) {
      const relative = file.path.slice(prefix.length);
      let target: string;
      if (files.length === 1) {
        // 扩展名参与身份，避免相同字节因不同 MIME/加载器语义而被误合并。
        const identity = `${file.sha256}:${file.size}:${path.posix.extname(relative).toLowerCase()}`;
        target = contentTargets.get(identity) ?? `assets/content/${file.sha256}/${path.posix.basename(relative)}`;
        contentTargets.set(identity, target);
      } else {
        // 整包相同才复用目录，以保留 glTF 对相邻贴图和缓冲区的相对引用。
        target = `assets/packages/${packageIdentity}/${relative}`;
      }
      mapping[file.path] = target;
      copies.push({ asset, file, target });
    }
    mappings[asset.assetId] = mapping;
  }
  return { files: mappings, copies };
}

async function zipDirectory(source: string, target: string, signal: AbortSignal, contents: { files: StagedFile[] }, progress: (done: number, total: number) => void): Promise<void> {
  checkCancelled(signal);
  const archive = new ZipArchive({ zlib: { level: 6 } });
  const output = createWriteStream(target, { flags: 'wx' });
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (error) {
        archive.abort();
        output.destroy();
        reject(error);
      } else resolve();
    };
    const abort = (): void => finish(new ApplicationError('EXPORT_CANCELLED', '导出已取消。'));
    signal.addEventListener('abort', abort, { once: true });
    output.on('close', () => finish());
    output.on('error', finish);
    archive.on('error', finish);
    archive.on('warning', finish);
    archive.on('progress', (value) => progress(value.entries.processed, value.entries.total));
    archive.pipe(output);
    for (const file of contents.files) archive.file(path.join(source, ...file.relative.split('/')), { name: file.relative });
    void archive.finalize().catch(finish);
    if (signal.aborted) abort();
  });
}

interface StagedFile {
  relative: string;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

async function stagedDirectory(root: string, expected: ReadonlySet<string>, signal: AbortSignal): Promise<{ directories: string[]; files: StagedFile[] }> {
  const directories: string[] = [];
  const files: StagedFile[] = [];
  const walk = async (relative: string): Promise<void> => {
    checkCancelled(signal);
    const directory = relative ? path.join(root, ...relative.split('/')) : root;
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      checkCancelled(signal);
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      validateRelativePath(name);
      const source = path.join(root, ...name.split('/'));
      const stat = await fs.lstat(source);
      if (stat.isSymbolicLink()) throw new ApplicationError('EXPORT_INVALID_STAGE', '导出暂存区包含不安全的链接。', name);
      if (stat.isDirectory()) {
        directories.push(name);
        await walk(name);
      } else if (stat.isFile()) {
        files.push({ relative: name, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs });
      } else throw new ApplicationError('EXPORT_INVALID_STAGE', '导出暂存区包含特殊文件。', name);
    }
  };
  await walk('');
  checkCancelled(signal);
  const actual = new Set(files.map((file) => file.relative));
  const missing = [...expected].find((file) => !actual.has(file));
  const extra = files.find((file) => !expected.has(file.relative));
  if (missing || extra) throw new ApplicationError('EXPORT_INVALID_STAGE', '导出暂存文件与预期清单不一致。', missing ? `缺少：${missing}` : `额外文件：${extra?.relative}`);
  const index = files.findIndex((file) => file.relative === 'index.html');
  if (index < 0) throw new ApplicationError('VIEWER_BUILD_MISSING', '导出暂存区缺少 Viewer 入口。');
  files.push(...files.splice(index, 1));
  return { directories, files };
}

async function verifyStagedFiles(root: string, files: StagedFile[], signal: AbortSignal): Promise<void> {
  for (const file of files) {
    checkCancelled(signal);
    const stat = await fs.lstat(path.join(root, ...file.relative.split('/')));
    if (stat.isSymbolicLink() || !stat.isFile() || stat.dev !== file.dev || stat.ino !== file.ino ||
        stat.size !== file.size || stat.mtimeMs !== file.mtimeMs || stat.ctimeMs !== file.ctimeMs) {
      throw new ApplicationError('EXPORT_INVALID_STAGE', '打包期间暂存文件发生变化。', file.relative);
    }
  }
}

async function publishDirectory(staged: string, target: string, contents: Awaited<ReturnType<typeof stagedDirectory>>): Promise<void> {
  let created = false;
  const owned = new Map<string, { dev: number; ino: number }>();
  const targetPath = (relative: string): string => relative ? path.join(target, ...relative.split('/')) : target;
  const assertOwned = async (relative: string): Promise<void> => {
    let current = '';
    const parts = relative ? relative.split('/') : [];
    for (let index = 0; index <= parts.length; index += 1) {
      if (index) current = current ? `${current}/${parts[index - 1]}` : parts[index - 1];
      const expected = owned.get(current);
      const stat = await fs.lstat(targetPath(current));
      if (!expected || stat.isSymbolicLink() || !stat.isDirectory() || stat.dev !== expected.dev || stat.ino !== expected.ino) {
        throw new ApplicationError('EXPORT_TARGET_CHANGED', '导出目录在提交期间发生变化。', targetPath(current));
      }
    }
  };
  try {
    await fs.mkdir(target);
    created = true;
    const root = await fs.lstat(target);
    if (root.isSymbolicLink() || !root.isDirectory()) throw new ApplicationError('EXPORT_TARGET_CHANGED', '导出目录不是安全的普通目录。', target);
    owned.set('', { dev: root.dev, ino: root.ino });
    for (const relative of contents.directories) {
      const parent = path.posix.dirname(relative) === '.' ? '' : path.posix.dirname(relative);
      await assertOwned(parent);
      await fs.mkdir(targetPath(relative));
      const stat = await fs.lstat(targetPath(relative));
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new ApplicationError('EXPORT_TARGET_CHANGED', '导出目录在提交期间发生变化。', targetPath(relative));
      owned.set(relative, { dev: stat.dev, ino: stat.ino });
      await assertOwned(parent);
    }
    for (const file of contents.files) {
      const parent = path.posix.dirname(file.relative) === '.' ? '' : path.posix.dirname(file.relative);
      await assertOwned(parent);
      const source = path.join(staged, ...file.relative.split('/'));
      try {
        await linkOrCopyFile(source, targetPath(file.relative), file);
      } catch (error) {
        if (error instanceof ApplicationError || (error as NodeJS.ErrnoException).code) throw error;
        throw new ApplicationError('EXPORT_INVALID_STAGE', '导出暂存文件在提交期间发生变化。', file.relative);
      }
      await assertOwned(parent);
    }
  } catch (error) {
    if (created) throw new ApplicationError('EXPORT_PARTIAL_TARGET', '导出目录未能完整提交，已保留以供检查。', `${target}；${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

async function commitTarget(staged: string, target: TargetInfo, format: ExportOptions['format'], contents: Awaited<ReturnType<typeof stagedDirectory>> | null): Promise<string | null> {
  const stagedStat = await fs.lstat(staged);
  if (stagedStat.isSymbolicLink() || (format === 'directory' ? !stagedStat.isDirectory() : !stagedStat.isFile())) {
    throw new ApplicationError('EXPORT_INVALID_STAGE', '导出暂存目标的类型与所选格式不一致。');
  }
  if ((format === 'directory') !== Boolean(contents)) throw new ApplicationError('EXPORT_INVALID_STAGE', '导出暂存清单与所选格式不一致。');
  if (!sameTarget(await targetStat(target.path), target.existing)) {
    throw new ApplicationError('EXPORT_TARGET_CHANGED', '导出期间目标发生变化，未覆盖任何目标文件。');
  }
  let backup: string | null = null;
  if (target.existing) {
    const backupRoot = await fs.mkdtemp(path.join(path.dirname(target.path), '.twin-viewer-backup-'));
    const backupPath = path.join(backupRoot, `${randomUUID()}-${path.basename(target.path)}`);
    try { await fs.rename(target.path, backupPath); }
    catch (error) {
      let detail = error instanceof Error ? error.message : String(error);
      try { await fs.rmdir(backupRoot); }
      catch (cleanupError) { detail += `；备份目录未清理：${backupRoot}；${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`; }
      throw new ApplicationError('EXPORT_COMMIT_FAILED', '无法备份原目标，未提交新导出。', detail);
    }
    backup = backupPath;
    try {
      if (!sameTarget(await targetStat(backup), target.existing)) throw new Error('目标在备份期间发生变化');
    } catch (error) {
      throw new ApplicationError('EXPORT_RESTORE_REQUIRED', '目标在备份期间发生变化，未提交新导出。', `保留的目标：${backup}；${error instanceof Error ? error.message : String(error)}`);
    }
  }
  try {
    if (contents) await publishDirectory(staged, target.path, contents);
    else {
      let linked = false;
      try {
        await linkOrCopyFile(staged, target.path, stagedStat, { onCreated: () => { linked = true; } });
      } catch (error) {
        if (linked) {
          throw new ApplicationError('EXPORT_OUTPUT_UNCERTAIN', '导出目标已创建，但无法确认内容，请检查。', `${target.path}；${error instanceof Error ? error.message : String(error)}`);
        }
        throw error;
      }
    }
  } catch (error) {
    const detail = error instanceof ApplicationError ? [error.message, error.detail].filter(Boolean).join('：') : error instanceof Error ? error.message : String(error);
    if (backup) throw new ApplicationError('EXPORT_RESTORE_REQUIRED', '导出未完成，原目标已保留在备份中，请检查目标并手动恢复。', `备份：${backup}；${detail}`);
    if (error instanceof ApplicationError && ['EXPORT_PARTIAL_TARGET', 'EXPORT_OUTPUT_UNCERTAIN'].includes(error.code)) throw error;
    throw new ApplicationError('EXPORT_COMMIT_FAILED', '无法安全创建导出目标，未覆盖已有内容。', detail);
  }
  return backup;
}

export function registerExportServices(context: MainServicesContext): ExportMainService {
  const tasks = new Map<string, Task>();
  const notices = new Map<string, { projectId: string; message: string }>();
  let disposed = false;

  function describe(task: Task, outcome: PromiseSettledResult<ViewerExportResult | null>): string {
    if (outcome.status === 'fulfilled') {
      if (!outcome.value) return `导出 ${task.operationId} 已取消。`;
      const result = outcome.value;
      return [`导出 ${task.operationId} 已完成：${result.path}`, result.backupPath ? `原目标备份：${result.backupPath}` : '', result.temporaryPath ? `未清理的临时目录：${result.temporaryPath}` : ''].filter(Boolean).join('；');
    }
    const error = outcome.reason;
    if (error instanceof ApplicationError && error.code === 'EXPORT_CANCELLED') return `导出 ${task.operationId} 已取消。`;
    const detail = error instanceof ApplicationError ? [error.message, error.detail].filter(Boolean).join('：') : error instanceof Error ? error.message : String(error);
    return `导出 ${task.operationId} 未完成：${detail}`;
  }

  async function exportViewer(options: ExportOptions, task: Task): Promise<ViewerExportResult | null> {
    const signal = task.controller.signal;
    const progress = (phase: string, completed: number, total: number, message: string): void => {
      const data: OperationProgress = { operationId: task.operationId, phase, completed, total, message };
      context.emit(IPC.exportProgress, data);
    };
    let stage: string | null = null;
    let stageIdentity: { dev: number; ino: number } | null = null;
    let primaryError: unknown;
    let result: ViewerExportResult | null = null;
    try {
      if (context.isDirty()) throw new ApplicationError('EXPORT_UNSAVED_CHANGES', '请先保存或放弃未保存的场景更改，再导出 Viewer。');
      const requestedDashboardIds = options?.dashboardIds ?? [];
      const requestedPrimaryDashboardId = options?.primaryDashboardId ?? null;
      if (!options || typeof options.projectId !== 'string' || !Array.isArray(options.sceneIds) ||
          !options.sceneIds.length || options.sceneIds.some((id) => typeof id !== 'string') ||
          new Set(options.sceneIds).size !== options.sceneIds.length || !options.sceneIds.includes(options.entrySceneId) ||
          (options.format !== 'directory' && options.format !== 'zip') || typeof options.includeMqttBindings !== 'boolean' ||
          !Array.isArray(requestedDashboardIds) || requestedDashboardIds.length > 500 ||
          requestedDashboardIds.some((id) => typeof id !== 'string') ||
          new Set(requestedDashboardIds.map((id) => id.toLowerCase())).size !== requestedDashboardIds.length ||
          (requestedPrimaryDashboardId !== null && (typeof requestedPrimaryDashboardId !== 'string' ||
            !requestedDashboardIds.some((id) => id.toLowerCase() === requestedPrimaryDashboardId.toLowerCase())))) {
        throw new ApplicationError('EXPORT_INVALID_SELECTION', '请选择至少一个场景，且入口场景与可选主大屏必须属于所选范围。');
      }
      if (requestedDashboardIds.length > 0 && context.isDashboardDirty()) {
        throw new ApplicationError('EXPORT_UNSAVED_CHANGES', '请先保存或放弃未保存的大屏更改，再导出包含大屏的 Viewer。');
      }
      const session = await context.requireProject(options.projectId);
      const root = await fs.realpath(session.rootPath);
      const selected = new Set(options.sceneIds);
      if (session.project.scenes.filter((scene) => selected.has(scene.sceneId)).length !== selected.size) {
        throw new ApplicationError('EXPORT_INVALID_SELECTION', '所选场景不属于当前项目。');
      }
      checkCancelled(signal);
      // 原生对话框与覆盖确认必须发生在项目锁之外，避免阻塞其他项目操作。
      const target = await chooseTarget(context, options.projectId, root, options.format, signal, (open) => {
        task.phase = open ? 'target' : 'running';
        if (!signal.aborted) progress(open ? 'target' : 'prepare', 0, 1, open ? '请在系统窗口中选择或确认目标' : '正在检查导出目标');
      });
      checkCancelled(signal);
      if (!target) {
        progress('cancelled', 0, 0, '已取消导出');
        return null;
      }
      progress('prepare', 0, 1, '正在准备导出目录');
      stage = await fs.mkdtemp(path.join(path.dirname(target.path), '.twin-viewer-stage-'));
      const stageStat = await fs.lstat(stage);
      stageIdentity = { dev: stageStat.dev, ino: stageStat.ino };
      const packageRoot = path.join(stage, 'package');
      await fs.mkdir(packageRoot);
      progress('runtime', 0, 1, '正在准备独立 Viewer');
      const runtime = await copyRuntime(packageRoot, signal);
      const expectedFiles = new Set(runtime.files);
      progress('runtime', 1, 1, 'Viewer 已准备');

      await withSnapshotLock(context, options.projectId, signal, async () => {
        checkCancelled(signal);
        const locked = await context.requireProject(options.projectId);
        if (context.isDirty() || (requestedDashboardIds.length > 0 && context.isDashboardDirty()) || await fs.realpath(locked.rootPath) !== root) {
          throw new ApplicationError('EXPORT_PROJECT_CHANGED', '导出前项目或未保存状态发生变化，请保存后重试。');
        }
        progress('validate', 0, 1, '正在验证项目与场景');
        const projectBytes = await readProjectFile(root, 'project.json', MAX_JSON);
        const projectResult = ProjectDocumentSchema.safeParse(parseJson(projectBytes, 'project.json'));
        if (!projectResult.success) failSchema('project.json', projectResult.error.issues);
        const project = projectResult.data;
        if (project.projectId !== options.projectId || locked.project.projectId !== project.projectId || locked.project.revision !== project.revision) {
          throw new ApplicationError('EXPORT_PROJECT_CHANGED', '项目状态与磁盘版本不一致，请重新打开项目后重试。');
        }
        const summaries = project.scenes.filter((scene) => selected.has(scene.sceneId)).sort((a, b) => a.order - b.order);
        if (summaries.length !== selected.size) throw new ApplicationError('EXPORT_INVALID_SELECTION', '所选场景不属于当前项目。');
        const manifestBytes = await readProjectFile(root, project.assetManifest, MAX_JSON);
        const manifestResult = AssetManifestSchema.safeParse(parseJson(manifestBytes, project.assetManifest));
        if (!manifestResult.success) failSchema(project.assetManifest, manifestResult.error.issues);
        const manifest = manifestResult.data;
        if (manifest.projectId !== project.projectId) throw new ApplicationError('EXPORT_INVALID_DOCUMENT', '资源清单不属于当前项目。');
        const snapshots: { path: string; digest: string }[] = [
          { path: 'project.json', digest: digest(projectBytes) },
          { path: project.assetManifest, digest: digest(manifestBytes) }
        ];
        const scenes: SceneDocument[] = [];
        const publicAssets = new Map<string, ProjectAsset>();
        for (const summary of summaries) {
          checkCancelled(signal);
          const bytes = await readProjectFile(root, summary.path, MAX_JSON);
          const parsed = SceneDocumentSchema.safeParse(parseJson(bytes, summary.path));
          if (!parsed.success) failSchema(summary.path, parsed.error.issues);
          if (parsed.data.projectId !== project.projectId || parsed.data.sceneId !== summary.sceneId) {
            throw new ApplicationError('EXPORT_INVALID_DOCUMENT', '场景 ID 或项目 ID 与索引不一致。', summary.path);
          }
          const cad = editorCadEntityIds(parsed.data);
          const publishable = withoutEditorCad(parsed.data, cad);
          try { assertSceneSupported(publishable); } catch (error) {
            throw new ApplicationError('EXPORT_VIEWER_UNSUPPORTED', '所选场景包含 Viewer 尚不支持的内容。', `${summary.name}: ${error instanceof Error ? error.message : String(error)}`);
          }
          const published = publishedResources(parsed.data, exportedScene(publishable, options.includeMqttBindings), manifest, exportedAsset, cad);
          const checked = SceneDocumentSchema.safeParse(published.scene);
          if (!checked.success) failSchema(summary.path, checked.error.issues);
          scenes.push(checked.data);
          for (const asset of published.assets) publicAssets.set(asset.assetId, asset);
          snapshots.push({ path: summary.path, digest: digest(bytes) });
        }
        if (!runtime.supportsBake && scenes.some((scene) => Object.keys(scene.lighting.bake).length > 0)) {
          throw new ApplicationError('VIEWER_BUILD_INCOMPATIBLE', '现有 Viewer 构建不支持烘焙光照，请先重新构建 Viewer。');
        }
        const exportedDashboards: DashboardDocument[] = [];
        const dashboardItems: ViewerDashboardItem[] = [];
        let resolvedPrimaryDashboardId: string | undefined;
        if (requestedDashboardIds.length > 0) {
          let indexBytes: Buffer;
          try {
            indexBytes = await readProjectFile(root, 'dashboards/index.json', MAX_DASHBOARD_INDEX_BYTES);
          } catch (error) {
            if (isMissing(error)) throw new ApplicationError('EXPORT_INVALID_SELECTION', '当前项目没有可导出的大屏。');
            throw error;
          }
          const parsedIndex = DashboardIndexSchema.safeParse(parseJson(indexBytes, 'dashboards/index.json'));
          if (!parsedIndex.success || parsedIndex.data.projectId.toLowerCase() !== project.projectId.toLowerCase()) {
            failSchema('dashboards/index.json', parsedIndex.success ? [{ message: '大屏索引不属于当前项目' }] : parsedIndex.error.issues);
          }
          snapshots.push({ path: 'dashboards/index.json', digest: digest(indexBytes) });
          const indexedByLower = new Map(parsedIndex.data.dashboards.map((item) => [item.toLowerCase(), item]));
          const selectedSceneIdSet = new Set(summaries.map((item) => item.sceneId.toLowerCase()));
          const canonicalDashboardIds: string[] = [];
          for (const rawDashId of requestedDashboardIds) {
            const indexed = indexedByLower.get(rawDashId.toLowerCase());
            if (!indexed) {
              throw new ApplicationError('EXPORT_INVALID_SELECTION', '所选大屏不属于当前项目。', rawDashId);
            }
            canonicalDashboardIds.push(indexed);
          }
          const selectedDashboardIdSet = new Set(canonicalDashboardIds.map((item) => item.toLowerCase()));
          resolvedPrimaryDashboardId = requestedPrimaryDashboardId
            ? canonicalDashboardIds.find((item) => item.toLowerCase() === requestedPrimaryDashboardId.toLowerCase())
            : canonicalDashboardIds[0];
          for (const dashId of canonicalDashboardIds) {
            checkCancelled(signal);
            const dashPath = `dashboards/${dashId}.json`;
            const dashBytes = await readProjectFile(root, dashPath, MAX_JSON);
            const parsedDash = DashboardDocumentSchema.safeParse(parseJson(dashBytes, dashPath));
            if (!parsedDash.success) failSchema(dashPath, parsedDash.error.issues);
            if (parsedDash.data.projectId.toLowerCase() !== project.projectId.toLowerCase() ||
                parsedDash.data.dashboardId.toLowerCase() !== dashId.toLowerCase()) {
              throw new ApplicationError('EXPORT_INVALID_DOCUMENT', '大屏 ID 或项目 ID 与索引不一致。', dashPath);
            }
            validateDashboardForViewerExport(parsedDash.data, options.includeMqttBindings, selectedSceneIdSet, selectedDashboardIdSet);
            snapshots.push({ path: dashPath, digest: digest(dashBytes) });
            exportedDashboards.push(parsedDash.data);
            const compatibilityMode = classifyDashboardCompatibilityMode(parsedDash.data);
            const isPrimary = resolvedPrimaryDashboardId !== undefined &&
              parsedDash.data.dashboardId.toLowerCase() === resolvedPrimaryDashboardId.toLowerCase();
            dashboardItems.push({
              dashboardId: parsedDash.data.dashboardId,
              name: parsedDash.data.name,
              path: `dashboards/${parsedDash.data.dashboardId}.json`,
              revision: parsedDash.data.revision,
              themeId: parsedDash.data.appearance.themeId,
              compatibilityMode,
              role: isPrimary ? 'primary' : 'panel',
              ...(parsedDash.data.sceneBinding?.sceneId ? { sceneId: parsedDash.data.sceneBinding.sceneId } : {}),
              ...(parsedDash.data.sceneBinding?.groupName ? { groupName: parsedDash.data.sceneBinding.groupName } : {}),
              ...(parsedDash.data.sceneBinding?.displayOrder !== undefined ? { displayOrder: parsedDash.data.sceneBinding.displayOrder } : {})
            });
          }
        }
        const assets = [...publicAssets.values()];
        const fileCount = assets.reduce((sum, asset) => sum + asset.files.length, 0) + scenes.length + exportedDashboards.length;
        if (fileCount > MAX_FILES) throw new ApplicationError('EXPORT_TOO_MANY_FILES', '所选场景或大屏引用的文件过多。');
        await validateAssetDependencies(root, assets, signal, scenes);
        progress('validate', 1, 1, '项目与依赖已验证');
        const layout = packageLayout(assets);
        const viewerManifest: ViewerManifest = {
          format: 'twin-studio/viewer', schemaVersion: 1, projectId: project.projectId, projectName: project.name,
          entrySceneId: options.entrySceneId,
          scenes: summaries.map((summary, index) => ({ sceneId: summary.sceneId, name: summary.name, path: `scenes/${summary.sceneId}.json`, revision: scenes[index].revision })),
          ...(dashboardItems.length > 0 ? { dashboards: dashboardItems, ...(resolvedPrimaryDashboardId ? { primaryDashboardId: resolvedPrimaryDashboardId } : {}) } : {}),
          assets, files: layout.files
        };
        const parsedViewer = ViewerManifestSchema.safeParse(viewerManifest);
        if (!parsedViewer.success) failSchema('viewer-manifest.json', parsedViewer.error.issues);
        await fs.mkdir(path.join(packageRoot, 'scenes'));
        for (const scene of scenes) {
          checkCancelled(signal);
          const scenePath = `scenes/${scene.sceneId}.json`;
          await fs.writeFile(path.join(packageRoot, ...scenePath.split('/')), JSON.stringify(scene));
          expectedFiles.add(scenePath);
        }
        if (exportedDashboards.length > 0) {
          await fs.mkdir(path.join(packageRoot, 'dashboards'));
          for (const dashboard of exportedDashboards) {
            checkCancelled(signal);
            const dashPath = `dashboards/${dashboard.dashboardId}.json`;
            await fs.writeFile(path.join(packageRoot, ...dashPath.split('/')), JSON.stringify(dashboard));
            expectedFiles.add(dashPath);
          }
        }
        await fs.writeFile(path.join(packageRoot, 'viewer-manifest.json'), JSON.stringify(parsedViewer.data, null, 2));
        expectedFiles.add('viewer-manifest.json');
        const written = new Map<string, string>();
        let completed = 0;
        progress('resources', 0, layout.copies.length, '正在复制并校验场景资源快照');
        for (const copy of layout.copies) {
          checkCancelled(signal);
          const identity = `${copy.file.sha256}:${copy.file.size}`;
          const prior = written.get(copy.target);
          if (prior && prior !== identity) throw new ApplicationError('EXPORT_INVALID_PATH', '不同资源内容映射到同一文件。', copy.target);
          await hashAndCopy(root, copy.file.path, copy.file, prior ? null : path.join(packageRoot, ...copy.target.split('/')), signal);
          written.set(copy.target, identity);
          expectedFiles.add(copy.target);
          completed += 1;
          progress('resources', completed, layout.copies.length, `正在处理资源 ${completed}/${layout.copies.length}`);
        }
        // 锁阻止应用内写入，第二次校验同时检测无法由锁约束的外部进程修改。
        progress('verify', 0, snapshots.length + layout.copies.length, '正在确认项目快照未被外部修改');
        let checked = 0;
        for (const snapshot of snapshots) {
          checkCancelled(signal);
          if (digest(await readProjectFile(root, snapshot.path, MAX_JSON)) !== snapshot.digest) {
            throw new ApplicationError('EXPORT_PROJECT_CHANGED', '导出期间项目或场景发生变化，请重新导出。', snapshot.path);
          }
          progress('verify', ++checked, snapshots.length + layout.copies.length, '正在确认项目快照');
        }
        for (const copy of layout.copies) {
          await hashAndCopy(root, copy.file.path, copy.file, null, signal);
          progress('verify', ++checked, snapshots.length + layout.copies.length, '正在确认资源版本');
        }
        const current = await context.requireProject(project.projectId);
        if (context.isDirty() || (requestedDashboardIds.length > 0 && context.isDashboardDirty()) || current.project.revision !== project.revision || await fs.realpath(current.rootPath) !== root) {
          throw new ApplicationError('EXPORT_PROJECT_CHANGED', '快照期间项目或未保存状态发生变化，请保存后重试。');
        }
        checkCancelled(signal);
      });

      // ZIP 只读取已固定的任务暂存区，耗时压缩不再持有项目锁。
      checkCancelled(signal);
      const contents = await stagedDirectory(packageRoot, expectedFiles, signal);
      let output = packageRoot;
      if (options.format === 'zip') {
        output = path.join(stage, 'viewer.zip');
        progress('archive', 0, 0, '正在生成 ZIP');
        await zipDirectory(packageRoot, output, signal, contents, (done, total) => progress('archive', done, total, '正在生成 ZIP'));
        await verifyStagedFiles(packageRoot, contents.files, signal);
      }
      checkCancelled(signal);
      task.phase = 'committing';
      progress('commit', 0, 1, '正在安全提交导出，不能再取消');
      const backup = await commitTarget(output, target, options.format, options.format === 'directory' ? contents : null);
      result = { path: target.path, backupPath: backup, temporaryPath: null };
      progress('complete', 1, 1, backup ? `导出完成；原目标保留于 ${backup}` : '导出完成');
    } catch (error) {
      primaryError = error;
      const cancelled = error instanceof ApplicationError && error.code === 'EXPORT_CANCELLED';
      progress(cancelled ? 'cancelled' : 'error', 0, 0, error instanceof Error ? error.message : '导出失败');
      throw error;
    } finally {
      if (stage) {
        try {
          const actual = await fs.lstat(stage);
          if (!stageIdentity || actual.isSymbolicLink() || !actual.isDirectory() || actual.dev !== stageIdentity.dev || actual.ino !== stageIdentity.ino) {
            throw new Error('临时目录身份已改变');
          }
          await fs.rm(stage, { recursive: true, force: true });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            progress('cleanup-warning', 0, 0, `未自动清理本次导出的临时目录，请检查：${stage}`);
            if (result) result.temporaryPath = stage;
            if (primaryError instanceof ApplicationError && primaryError.code === 'EXPORT_CANCELLED') {
              throw new ApplicationError('EXPORT_CANCEL_CLEANUP_REQUIRED', '导出已取消，但未能安全清理临时目录。', stage);
            }
            if (primaryError) {
              const reason = primaryError instanceof ApplicationError ? [primaryError.message, primaryError.detail].filter(Boolean).join('：') : primaryError instanceof Error ? primaryError.message : String(primaryError);
              throw new ApplicationError('EXPORT_CLEANUP_REQUIRED', '导出未完成，临时目录未能安全清理。', `${reason}；暂存：${stage}`);
            }
          }
        }
      }
    }
    return result;
  }

  context.handle(IPC.exportViewer, async (options: ExportOptions, operationId: string) => {
    if (disposed) throw new ApplicationError('EXPORT_UNAVAILABLE', '导出服务已关闭。');
    if (tasks.has(operationId) || notices.has(operationId)) throw new ApplicationError('EXPORT_OPERATION_EXISTS', '导出任务标识已在使用。');
    if ([...tasks.values()].some((task) => task.projectId === options.projectId)) throw new ApplicationError('EXPORT_IN_PROGRESS', '当前项目已有 Viewer 导出任务，请等待或取消后重试。');
    if (tasks.size + notices.size >= 64) throw new ApplicationError('EXPORT_TASK_LIMIT', '未确认的导出任务过多。');
    const task: Task = { operationId, projectId: options.projectId, phase: 'running', controller: new AbortController(), done: Promise.resolve(null) };
    tasks.set(operationId, task);
    const operation = exportViewer(options, task);
    task.done = operation;
    try {
      const value = await operation;
      notices.set(operationId, { projectId: task.projectId, message: describe(task, { status: 'fulfilled', value }) });
      return value;
    } catch (reason) {
      notices.set(operationId, { projectId: task.projectId, message: describe(task, { status: 'rejected', reason }) });
      throw reason;
    } finally { tasks.delete(operationId); }
  });

  context.handle(IPC.exportCancelViewer, (projectId: string, operationId: string) => {
    const task = tasks.get(operationId);
    if (!task || task.projectId !== projectId) return 'not-found' as const;
    if (task.phase === 'target') return 'target-dialog' as const;
    if (task.phase === 'committing') return 'committing' as const;
    task.controller.abort();
    return 'requested' as const;
  });

  context.handle(IPC.exportAcknowledgeViewer, (projectId: string, operationId: string) => {
    const notice = notices.get(operationId);
    if (notice?.projectId === projectId) notices.delete(operationId);
  });

  async function settleTasks(projectId?: string): Promise<Array<{ task: Task; outcome: PromiseSettledResult<ViewerExportResult | null> }>> {
    const pending = [...tasks.values()].filter((task) => projectId === undefined || task.projectId === projectId);
    pending.forEach((task) => { if (task.phase !== 'committing') task.controller.abort(); });
    const outcomes = await Promise.allSettled(pending.map((task) => task.done));
    return pending.map((task, index) => ({ task, outcome: outcomes[index] }));
  }

  async function cancelTasks(projectId?: string): Promise<void> {
    const outcomes = await settleTasks(projectId);
    const failure = outcomes.find(({ outcome }) => outcome.status === 'rejected' && outcome.reason instanceof ApplicationError &&
      ['EXPORT_RESTORE_REQUIRED', 'EXPORT_PARTIAL_TARGET', 'EXPORT_OUTPUT_UNCERTAIN', 'EXPORT_CANCEL_CLEANUP_REQUIRED', 'EXPORT_CLEANUP_REQUIRED'].includes(outcome.reason.code));
    if (failure?.outcome.status === 'rejected') throw failure.outcome.reason;
  }
  return {
    hasActiveTasks: () => tasks.size > 0,
    hasPendingReports: () => tasks.size > 0 || notices.size > 0,
    settleAfterRendererFailure: async () => {
      const outcomes = await settleTasks();
      const reports = new Map([...notices.entries()].map(([operationId, notice]) => [operationId, notice.message]));
      for (const { task, outcome } of outcomes) reports.set(task.operationId, describe(task, outcome));
      notices.clear();
      return [...reports.values()];
    },
    closeProject: (projectId, _closingSession) => cancelTasks(projectId),
    dispose: async () => { disposed = true; await cancelTasks(); }
  };
}
