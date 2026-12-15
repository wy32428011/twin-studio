import { app, BrowserWindow, dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { IPC } from '../../../shared/channels';
import { ApplicationError } from '../../../shared/errors';
import { AssetManifestSchema, ProjectDocumentSchema, SceneDocumentSchema } from '../../../shared/schema';
import type { AssetManifest, ProjectDocument, ProjectOpenResult, ProjectSession, RecentProject } from '../../../shared/types';
import type { MainServicesContext } from '../../context';
import { atomicWrite, canonicalDirectory, cleanName, digest, ensureProjectDirectory, isMissing, jsonBytes, parseJson, projectPath, readProjectFile } from '../../util/files';
import { rejectEmbeddedMqttCredentials, requireExplicitBindingTtl } from '../../util/scene-validation';

interface LockInfo { token: string; }
export interface OpenProject {
  session: ProjectSession;
  projectHash: string;
  manifestHash: string;
  sceneHashes: Map<string, string>;
  sceneMetadata: Map<string, { hash: string; modifiedAt: string }>;
  activeSceneId: string | null;
  lock: LockInfo | null;
  recoveryRequired: boolean;
  transactions: Set<string>;
}

const RecentSchema = z.array(z.object({
  projectId: z.string().uuid(), name: z.string().min(1).max(200),
  rootPath: z.string().min(1), lastOpenedAt: z.string().refine((value) => Number.isFinite(Date.parse(value)))
}).strict()).max(100);

function windowFor(context: MainServicesContext): BrowserWindow {
  const window = context.getWindow();
  if (!window || window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用。');
  return window;
}

function parseProject(bytes: Buffer): ProjectDocument {
  const result = ProjectDocumentSchema.safeParse(parseJson(bytes, '项目清单'));
  if (!result.success) throw new ApplicationError('INVALID_PROJECT', '项目清单不符合当前版本的格式。', result.error.message);
  return result.data;
}

function parseManifest(bytes: Buffer, projectId: string): AssetManifest {
  const result = AssetManifestSchema.safeParse(parseJson(bytes, '资源清单'));
  if (!result.success || result.data.projectId !== projectId) throw new ApplicationError('INVALID_ASSET_MANIFEST', '资源清单无效或不属于当前项目。', result.success ? undefined : result.error.message);
  const assets = result.data.assets;
  if (new Set(assets.map((asset) => asset.assetId.toLowerCase())).size !== assets.length || assets.some((asset) => new Set(asset.files.map((file) => file.path.toLowerCase())).size !== asset.files.length)) {
    throw new ApplicationError('INVALID_ASSET_MANIFEST', '资源清单包含大小写冲突的 ID 或文件路径。');
  }
  return result.data;
}

function errorDetail(error: unknown): string {
  return error instanceof ApplicationError ? [error.code, error.message, error.detail].filter(Boolean).join('：') :
    error instanceof Error ? error.message : String(error);
}

function closeFailure(error: unknown, lockUncertain = false): ApplicationError {
  const reason = error instanceof ApplicationError ? [error.code, error.message, error.detail].filter(Boolean).join('：') : (error as NodeJS.ErrnoException | null)?.code ?? (error instanceof Error ? error.name : 'UNKNOWN');
  const message = lockUncertain ? '项目关闭失败；原项目仍打开，但因锁状态不明已转为只读。' : '项目服务清理失败；原项目仍保持打开。';
  return new ApplicationError('PROJECT_CLOSE_FAILED', message, reason, true);
}

export class ProjectManager {
  private currentProject: OpenProject | null = null;
  private closingProject: OpenProject | null = null;
  private queue: Promise<void> = Promise.resolve();
  private onClosing: (projectId: string, closingSession: ProjectSession) => Promise<void> = async () => {};

  constructor(private readonly context: MainServicesContext, private readonly isDirty: () => boolean, private readonly isExporting: () => boolean) {}

  setClosingHandler(handler: (projectId: string, closingSession: ProjectSession) => Promise<void>): void { this.onClosing = handler; }

  run<T>(operation: () => Promise<T>): Promise<T> {
    const execute = async (): Promise<T> => {
      try { return await operation(); }
      catch (error) {
        const project = this.currentProject;
        if (project?.transactions.size) {
          const changed = !project.session.recoveryRequired;
          project.recoveryRequired = true;
          project.session.recoveryRequired = true;
          project.session.readOnly = true;
          if (changed) {
            this.context.emit(IPC.projectsStateChanged, structuredClone(project.session));
            throw new ApplicationError('RECOVERY_REQUIRED', '操作未完成，项目可能已有部分更改；项目已转为只读，请先备份并检查事务记录。', errorDetail(error));
          }
        }
        throw error;
      }
    };
    const result = this.queue.then(execute, execute);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  getCurrent(): ProjectSession | null {
    return this.currentProject ? structuredClone(this.currentProject.session) : null;
  }

  getOpenProject(projectId: string): OpenProject {
    if (!this.currentProject || this.currentProject.session.project.projectId.toLowerCase() !== projectId.toLowerCase()) {
      throw new ApplicationError('PROJECT_NOT_AUTHORIZED', '项目未打开或不属于当前授权会话。');
    }
    return this.currentProject;
  }

  async requireProject(projectId: string): Promise<ProjectSession> {
    const project = this.getOpenProject(projectId);
    if (this.closingProject === project) throw new ApplicationError('PROJECT_CLOSING', '项目正在关闭或切换，不能开始新操作。', undefined, true);
    return structuredClone(project.session);
  }

  async setActiveScene(projectId: string, sceneId: string | null): Promise<void> {
    const project = this.getOpenProject(projectId);
    const document = await this.readProject(project);
    if (sceneId !== null && !document.scenes.some((scene) => scene.sceneId === sceneId)) {
      throw new ApplicationError('SCENE_NOT_FOUND', '当前场景不属于已授权项目。');
    }
    project.activeSceneId = sceneId;
  }

  requireWritable(project: OpenProject): void {
    if (project.recoveryRequired) throw new ApplicationError('RECOVERY_REQUIRED', '存在未完成的事务，项目已暂停写入。请备份并检查 .twin/transactions。');
    if (project.session.readOnly || !project.lock) throw new ApplicationError('PROJECT_READ_ONLY', '当前项目以只读方式打开，不能修改。');
  }

  assertNotDirty(): void {
    if (this.isDirty()) throw new ApplicationError('UNSAVED_CHANGES', '当前场景存在未保存的修改，请先保存或明确放弃。');
  }

  private assertNotExporting(): void {
    if (this.isExporting()) throw new ApplicationError('EXPORT_IN_PROGRESS', '请先等待导出或烘焙完成，并确认结果后再切换项目。');
  }

  async readProject(project: OpenProject): Promise<ProjectDocument> {
    const bytes = await readProjectFile(project.session.rootPath, 'project.json');
    if (digest(bytes) !== project.projectHash) throw new ApplicationError('FILE_CONFLICT', '项目清单已在外部更改，请重新打开项目。', undefined, true);
    const document = parseProject(bytes);
    if (document.projectId !== project.session.project.projectId) throw new ApplicationError('PROJECT_MISMATCH', '项目 ID 已改变。');
    return document;
  }

  async updateProject(project: OpenProject, next: ProjectDocument, expectedRevision: number): Promise<ProjectDocument> {
    this.requireWritable(project);
    const current = await this.readProject(project);
    if (current.revision !== expectedRevision) throw new ApplicationError('REVISION_CONFLICT', '项目已更改，请刷新后重试。', undefined, true);
    const result = ProjectDocumentSchema.safeParse({ ...next, revision: current.revision + 1 });
    if (!result.success) throw new ApplicationError('INVALID_PROJECT', '项目变更未通过校验。', result.error.message);
    project.projectHash = await atomicWrite(project.session.rootPath, 'project.json', jsonBytes(result.data), project.projectHash);
    project.session.project = result.data;
    return structuredClone(result.data);
  }

  async readManifest(project: OpenProject): Promise<AssetManifest> {
    const bytes = await readProjectFile(project.session.rootPath, 'assets/manifest.json');
    if (digest(bytes) !== project.manifestHash) throw new ApplicationError('FILE_CONFLICT', '资源清单已在外部更改，请重新打开项目。', undefined, true);
    return parseManifest(bytes, project.session.project.projectId);
  }

  async updateManifest(project: OpenProject, next: AssetManifest): Promise<AssetManifest> {
    this.requireWritable(project);
    const current = await this.readManifest(project);
    const result = AssetManifestSchema.safeParse({ ...next, revision: current.revision + 1 });
    if (!result.success || result.data.projectId !== project.session.project.projectId) throw new ApplicationError('INVALID_ASSET_MANIFEST', '资源清单变更未通过校验。', result.success ? undefined : result.error.message);
    project.manifestHash = await atomicWrite(project.session.rootPath, 'assets/manifest.json', jsonBytes(result.data), project.manifestHash);
    return result.data;
  }

  async beginTransaction(project: OpenProject, operation: string, details: Record<string, unknown>): Promise<string> {
    this.requireWritable(project);
    const relative = `.twin/transactions/${randomUUID()}.json`;
    project.transactions.add(relative);
    try {
      await atomicWrite(project.session.rootPath, relative, jsonBytes({ format: 'twin-studio/transaction', version: 1, projectId: project.session.project.projectId, operation, createdAt: new Date().toISOString(), details }), null);
      return relative;
    } catch (error) {
      project.recoveryRequired = true;
      throw error;
    }
  }

  async finishTransaction(project: OpenProject, relative: string): Promise<void> {
    await fs.unlink(await projectPath(project.session.rootPath, relative));
    project.transactions.delete(relative);
  }

  private async userDataRoot(): Promise<string> {
    const dir = app.getPath('userData');
    await fs.mkdir(dir, { recursive: true });
    return canonicalDirectory(dir);
  }

  private async recentSnapshot(): Promise<{ items: RecentProject[]; hash: string | null }> {
    const root = await this.userDataRoot();
    try {
      const bytes = await readProjectFile(root, 'recent-projects.json', 1024 * 1024);
      const result = RecentSchema.safeParse(parseJson(bytes, '最近项目列表'));
      if (!result.success || result.data.some((entry) => !path.isAbsolute(entry.rootPath))) throw new ApplicationError('INVALID_RECENTS', '最近项目列表损坏，不能自动覆盖。');
      return { items: result.data, hash: digest(bytes) };
    } catch (error) {
      if (isMissing(error)) return { items: [], hash: null };
      throw error;
    }
  }

  async listRecent(): Promise<RecentProject[]> {
    return (await this.recentSnapshot()).items;
  }

  private async writeRecent(recent: RecentProject[], expectedHash: string | null): Promise<void> {
    const root = await this.userDataRoot();
    await atomicWrite(root, 'recent-projects.json', jsonBytes(RecentSchema.parse(recent)), expectedHash);
  }

  private async remember(session: ProjectSession): Promise<void> {
    const snapshot = await this.recentSnapshot();
    const entry: RecentProject = { projectId: session.project.projectId, name: session.project.name, rootPath: session.rootPath, lastOpenedAt: new Date().toISOString() };
    await this.writeRecent([entry, ...snapshot.items.filter((item) => item.projectId !== entry.projectId && item.rootPath !== entry.rootPath)].slice(0, 100), snapshot.hash);
  }

  private async rememberOpened(session: ProjectSession): Promise<ProjectOpenResult> {
    try {
      await this.remember(session);
      return { session, recentWarning: null };
    } catch (error) {
      return { session, recentWarning: `项目已打开，但最近项目列表未更新：${errorDetail(error)}` };
    }
  }

  async removeRecent(projectId: string): Promise<void> {
    const snapshot = await this.recentSnapshot();
    if (!snapshot.items.some((item) => item.projectId === projectId)) throw new ApplicationError('PROJECT_NOT_FOUND', '最近项目列表中没有此项目。');
    await this.writeRecent(snapshot.items.filter((item) => item.projectId !== projectId), snapshot.hash);
  }

  private async askReadOnly(message: string): Promise<boolean> {
    const answer = await dialog.showMessageBox(windowFor(this.context), {
      type: 'warning', title: '项目只能只读打开', message,
      detail: '只读模式不会修改项目文件。若有未完成的事务，请先备份并人工检查 .twin/transactions。',
      buttons: ['只读打开', '取消'], defaultId: 1, cancelId: 1, noLink: true
    });
    return answer.response === 0;
  }

  private async acquireLock(root: string): Promise<LockInfo | null> {
    try {
      await ensureProjectDirectory(root, '.twin');
      const file = await projectPath(root, '.twin/project.lock', true);
      const token = randomUUID();
      const handle = await fs.open(file, 'wx', 0o600);
      try {
        await handle.writeFile(jsonBytes({ format: 'twin-studio/lock', token, pid: process.pid, startedAt: new Date().toISOString() }));
        await handle.sync();
      } finally { await handle.close(); }
      return { token };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST' && code !== 'EACCES' && code !== 'EPERM' && code !== 'EROFS') throw error;
      if (await this.askReadOnly(code === 'EEXIST' ? '项目已被锁定，无法确认其他进程是否正在使用。' : '项目目录不可写，无法取得项目锁。')) return null;
      throw new ApplicationError('CANCELLED', '已取消打开项目。');
    }
  }

  private async releaseLock(project: OpenProject): Promise<void> {
    if (!project.lock) return;
    const file = await projectPath(project.session.rootPath, '.twin/project.lock');
    const content = parseJson(await readProjectFile(project.session.rootPath, '.twin/project.lock', 16 * 1024), '项目锁');
    if (!content || typeof content !== 'object' || !('token' in content) || content.token !== project.lock.token) {
      throw new ApplicationError('LOCK_CHANGED', '项目锁已发生变化，未移除其他进程的锁。');
    }
    await fs.unlink(file);
    project.lock = null;
  }

  private async pendingTransactions(root: string): Promise<boolean> {
    try { return (await fs.readdir(await projectPath(root, '.twin/transactions'))).length > 0; }
    catch (error) { if (isMissing(error)) return false; throw error; }
  }

  private async preflight(root: string, expectedId?: string): Promise<OpenProject> {
    let projectBytes: Buffer;
    try { projectBytes = await readProjectFile(root, 'project.json'); }
    catch (error) { if (isMissing(error)) throw new ApplicationError('PROJECT_NOT_FOUND', '所选目录中没有 Twin Studio 项目清单。'); throw error; }
    const document = parseProject(projectBytes);
    if (new Set(document.scenes.map((scene) => scene.order)).size !== document.scenes.length || new Set(document.scenes.map((scene) => scene.sceneId.toLowerCase())).size !== document.scenes.length) throw new ApplicationError('INVALID_PROJECT', '项目清单包含重复的场景排序或冲突的场景 ID。');
    if (expectedId && expectedId !== document.projectId) throw new ApplicationError('PROJECT_MISMATCH', '最近项目位置中的项目 ID 已改变。');
    let manifestBytes: Buffer;
    try { manifestBytes = await readProjectFile(root, document.assetManifest); }
    catch (error) { if (isMissing(error)) throw new ApplicationError('MISSING_ASSET_MANIFEST', '项目资源清单不存在。'); throw error; }
    parseManifest(manifestBytes, document.projectId);
    const sceneHashes = new Map<string, string>();
    const sceneMetadata = new Map<string, { hash: string; modifiedAt: string }>();
    for (const scene of document.scenes) {
      let bytes: Buffer;
      try { bytes = await readProjectFile(root, scene.path); }
      catch (error) { if (isMissing(error)) throw new ApplicationError('SCENE_FILE_MISSING', `项目场景文件不存在：${scene.name}。`, scene.path); throw error; }
      const raw = parseJson(bytes, `场景 ${scene.name}`);
      rejectEmbeddedMqttCredentials(raw);
      requireExplicitBindingTtl(raw);
      const parsed = SceneDocumentSchema.safeParse(raw);
      if (!parsed.success || parsed.data.projectId !== document.projectId || parsed.data.sceneId !== scene.sceneId) {
        throw new ApplicationError('INVALID_SCENE', `场景 ${scene.name} 损坏或不属于当前项目。`, parsed.success ? undefined : parsed.error.message);
      }
      const hash = digest(bytes);
      sceneHashes.set(scene.sceneId, hash);
      sceneMetadata.set(scene.sceneId, { hash, modifiedAt: parsed.data.modifiedAt });
    }
    const pending = await this.pendingTransactions(root);
    let lock: LockInfo | null = null;
    if (pending) {
      if (!await this.askReadOnly('发现未完成的项目事务，为保护原始数据不能写入。')) throw new ApplicationError('CANCELLED', '已取消打开项目。');
    } else {
      lock = await this.acquireLock(root);
    }
    const opened: OpenProject = { session: { project: document, rootPath: root, readOnly: !lock, recoveryRequired: pending }, projectHash: digest(projectBytes), manifestHash: digest(manifestBytes), sceneHashes, sceneMetadata, activeSceneId: null, lock, recoveryRequired: pending, transactions: new Set() };
    try {
      if (!pending && await this.pendingTransactions(root)) {
        if (opened.lock) await this.releaseLock(opened);
        opened.session.readOnly = true;
        opened.session.recoveryRequired = true;
        opened.recoveryRequired = true;
        if (!await this.askReadOnly('预检期间出现未完成的项目事务，为保护原始数据不能写入。')) throw new ApplicationError('CANCELLED', '已取消打开项目。');
      }
      // 预检与锁之间可能发生外部写入；确认快照仍一致后才能替换旧会话。
      if (digest(await readProjectFile(root, 'project.json')) !== opened.projectHash || digest(await readProjectFile(root, document.assetManifest)) !== opened.manifestHash) {
        throw new ApplicationError('FILE_CONFLICT', '预检期间项目发生变化，请重试。', undefined, true);
      }
      for (const summary of document.scenes) {
        if (digest(await readProjectFile(root, summary.path)) !== sceneHashes.get(summary.sceneId)) throw new ApplicationError('FILE_CONFLICT', '预检期间场景发生变化，请重试。', summary.name, true);
      }
      return opened;
    } catch (error) {
      if (opened.lock) await this.releaseLock(opened);
      throw error;
    }
  }

  private async switchProject(next: OpenProject): Promise<ProjectSession> {
    const previous = this.currentProject;
    if (previous && previous.session.project.projectId.toLowerCase() === next.session.project.projectId.toLowerCase() && previous.session.rootPath !== next.session.rootPath) {
      throw new ApplicationError('DUPLICATE_PROJECT_ID', '两个目录包含相同的项目 ID；请先关闭当前项目。');
    }
    const result = structuredClone(next.session);
    try {
      if (previous) {
        this.assertNotDirty();
        this.assertNotExporting();
        // 在同一项目队列中取得最新授权快照并拒绝新会话，再等待服务收尾和锁释放。
        const closingSession = structuredClone(previous.session);
        this.closingProject = previous;
        try {
          await this.onClosing(previous.session.project.projectId, closingSession);
        } catch (error) { throw closeFailure(error); }
        try {
          await this.releaseLock(previous);
        } catch (error) {
          // 锁状态不明时不能允许旧会话继续写入。
          previous.session.readOnly = true;
          this.context.emit(IPC.projectsStateChanged, structuredClone(previous.session));
          throw closeFailure(error, true);
        }
        previous.activeSceneId = null;
      }
      this.currentProject = next;
      this.closingProject = null;
      return result;
    } catch (error) {
      if (this.closingProject === previous) this.closingProject = null;
      throw error;
    }
  }

  async openDirectory(directory: string, expectedId?: string): Promise<ProjectOpenResult> {
    let root: string;
    try { root = await canonicalDirectory(directory); }
    catch (error) { if (isMissing(error)) throw new ApplicationError('PROJECT_NOT_FOUND', '项目目录不存在或已被移动。'); throw error; }
    const current = this.currentProject;
    if (current?.session.rootPath === root) {
      if (expectedId && expectedId !== current.session.project.projectId) throw new ApplicationError('PROJECT_MISMATCH', '最近项目 ID 与当前项目不一致。');
      return { session: structuredClone(current.session), recentWarning: null };
    }
    if (current) this.assertNotDirty();
    const next = await this.preflight(root, expectedId);
    let session: ProjectSession;
    try {
      session = await this.switchProject(next);
    } catch (error) {
      if (next.lock) {
        try { await this.releaseLock(next); }
        catch (cleanup) {
          throw new ApplicationError('PROJECT_OPEN_CLEANUP_FAILED', '项目未打开，目标项目锁未能释放，请检查后再操作。', `项目目录：${root}；原错误：${errorDetail(error)}；锁错误：${errorDetail(cleanup)}`);
        }
      }
      throw error;
    }
    return this.rememberOpened(session);
  }

  async open(): Promise<ProjectOpenResult | null> {
    if (this.currentProject) this.assertNotDirty();
    const choice = await dialog.showOpenDialog(windowFor(this.context), { title: '选择项目目录', properties: ['openDirectory'] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    try { return await this.openDirectory(choice.filePaths[0]); }
    catch (error) { if (error instanceof ApplicationError && error.code === 'CANCELLED') return null; throw error; }
  }

  async openRecent(projectId: string): Promise<ProjectOpenResult> {
    const item = (await this.listRecent()).find((entry) => entry.projectId === projectId);
    if (!item) throw new ApplicationError('PROJECT_NOT_FOUND', '最近项目列表中没有此项目。');
    return this.openDirectory(item.rootPath, projectId);
  }

  async create(rawName: string): Promise<ProjectOpenResult | null> {
    if (this.currentProject) this.assertNotDirty();
    const name = cleanName(rawName);
    const choice = await dialog.showOpenDialog(windowFor(this.context), { title: '选择用于新项目的空目录', buttonLabel: '使用此目录', properties: ['openDirectory', 'createDirectory'] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    const root = await canonicalDirectory(choice.filePaths[0]);
    if ((await fs.readdir(root)).length !== 0) throw new ApplicationError('DIRECTORY_NOT_EMPTY', '请选择空目录，以免覆盖已有文件。');
    const lock = await this.acquireLock(root);
    if (!lock) throw new ApplicationError('PROJECT_READ_ONLY', '新项目目录不可写。');
    const projectId = randomUUID();
    const document: ProjectDocument = { format: 'twin-studio/project', schemaVersion: 1, projectId, name, revision: 0, defaultSceneId: null, assetManifest: 'assets/manifest.json', scenes: [] };
    const manifest: AssetManifest = { format: 'twin-studio/assets', schemaVersion: 1, projectId, revision: 0, assets: [] };
    const project: OpenProject = { session: { project: ProjectDocumentSchema.parse(document), rootPath: root, readOnly: false, recoveryRequired: false }, projectHash: '', manifestHash: '', sceneHashes: new Map(), sceneMetadata: new Map(), activeSceneId: null, lock, recoveryRequired: false, transactions: new Set() };
    let filesReady = false;
    let session: ProjectSession;
    try {
      const transaction = await this.beginTransaction(project, 'create-project', { projectId });
      project.manifestHash = await atomicWrite(root, 'assets/manifest.json', jsonBytes(AssetManifestSchema.parse(manifest)), null);
      project.projectHash = await atomicWrite(root, 'project.json', jsonBytes(project.session.project), null);
      await this.finishTransaction(project, transaction);
      filesReady = true;
      session = await this.switchProject(project);
    } catch (error) {
      let cleanupError: unknown;
      if (project.lock) {
        try { await this.releaseLock(project); }
        catch (failure) { cleanupError = failure; }
      }
      const message = filesReady ? '项目文件已创建，但未能打开项目。' : '项目创建未完成，目录可能保留部分文件和事务记录，请先备份检查。';
      const cleanup = cleanupError ? `；项目锁未能释放：${errorDetail(cleanupError)}` : '';
      throw new ApplicationError('PROJECT_CREATE_INCOMPLETE', message, `项目目录：${root}；原因：${errorDetail(error)}${cleanup}`);
    }
    return this.rememberOpened(session);
  }

  async close(projectId: string, ignoreDirty = false): Promise<void> {
    const current = this.getOpenProject(projectId);
    this.assertNotExporting();
    if (!ignoreDirty) this.assertNotDirty();
    const closingSession = structuredClone(current.session);
    this.closingProject = current;
    try {
      await this.onClosing(current.session.project.projectId, closingSession);
      try { await this.releaseLock(current); }
      catch (error) {
        // 锁状态不明时保留会话，但拒绝后续写入。
        current.session.readOnly = true;
        this.context.emit(IPC.projectsStateChanged, structuredClone(current.session));
        throw closeFailure(error, true);
      }
      current.activeSceneId = null;
      this.currentProject = null;
    } catch (error) {
      if (error instanceof ApplicationError && error.code === 'PROJECT_CLOSE_FAILED') throw error;
      throw closeFailure(error);
    } finally {
      if (this.closingProject === current) this.closingProject = null;
    }
  }

  async closeForExit(): Promise<void> {
    if (this.currentProject) await this.close(this.currentProject.session.project.projectId, true);
  }
}

export function registerProjectServices(context: MainServicesContext, manager: ProjectManager): void {
  context.handle(IPC.windowSetActiveScene, (projectId: string, sceneId: string | null) => manager.run(() => manager.setActiveScene(projectId, sceneId)));
  context.handle(IPC.projectsListRecent, () => manager.run(() => manager.listRecent()));
  context.handle(IPC.projectsCreate, (name: string) => manager.run(() => manager.create(name)));
  context.handle(IPC.projectsOpen, () => manager.run(() => manager.open()));
  context.handle(IPC.projectsOpenRecent, (projectId: string) => manager.run(() => manager.openRecent(projectId)));
  context.handle(IPC.projectsCurrent, () => manager.run(async () => manager.getCurrent()));
  context.handle(IPC.projectsClose, (projectId: string) => manager.run(() => manager.close(projectId)));
  context.handle(IPC.projectsRemoveRecent, (projectId: string) => manager.run(() => manager.removeRecent(projectId)));
  context.handle(IPC.projectsSetDefaultScene, (projectId: string, sceneId: string | null, expectedRevision: number) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    const current = await manager.readProject(project);
    if (sceneId && !current.scenes.some((scene) => scene.sceneId === sceneId)) throw new ApplicationError('SCENE_NOT_FOUND', '启动场景不属于当前项目。');
    return manager.updateProject(project, { ...current, defaultSceneId: sceneId }, expectedRevision);
  }));
}
