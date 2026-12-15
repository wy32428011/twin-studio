import { shell } from 'electron';
import { IPC } from '../../../shared/channels';
import { ApplicationError } from '../../../shared/errors';
import {
  PUBLISH_ERROR_CODES,
  isSafePreviewPath,
  normalizePlatformBaseUrl,
  type DesktopConnectionProfile,
  type DesktopConnectionSaveInput,
  type DesktopConnectionTestResult,
  type DesktopProjectBinding,
  type PlatformAssetSyncPreview,
  type PlatformAssetSyncRequest,
  type PlatformAssetSyncResult,
  type PublishCancelResult,
  type PublishPreflightReport,
  type PublishPreflightRequest,
  type PublishProgress,
  type PublishReceipt,
  type PublishStartRequest,
  type RemoteProjectCreateInput,
  type RemoteProjectSummary
} from '../../../shared/publish';
import type { MainServicesContext, PublishMainService } from '../../context';
import { AssetStreamRegistry } from '../../util/asset-stream';
import { ProjectManager } from '../projects';
import { executePlatformAssetSync, previewPlatformAssetSync } from './asset-sync';
import { PlatformDesktopClient } from './client';
import { ConnectionStore } from './connections';
import { preparePublishSnapshot } from './preflight';
import { ResumeStore, toResumableSummary } from './resume-store';
import { executePublishUpload } from './uploader';

interface PublishTask {
  operationId: string;
  projectId: string;
  phase: 'running' | 'committing';
  controller: AbortController;
  done: Promise<PublishReceipt>;
}

function describeOutcome(task: PublishTask, outcome: PromiseSettledResult<PublishReceipt>): string {
  if (outcome.status === 'fulfilled') {
    const r = outcome.value;
    return `发布任务已完成：版本 v${r.release.version}（${r.webPreviewPath}）。`;
  }
  const reason = outcome.reason;
  if (reason instanceof ApplicationError && reason.code === PUBLISH_ERROR_CODES.PUBLISH_CANCELLED) {
    return '发布任务已取消，本地项目未修改。';
  }
  const msg = reason instanceof ApplicationError
    ? [reason.message, reason.detail].filter(Boolean).join('：')
    : reason instanceof Error
      ? reason.message
      : String(reason);
  return task.phase === 'committing'
    ? `发布提交阶段发生异常（请到中台发布中心核对版本是否已生成）：${msg}`
    : `发布任务未完成：${msg}`;
}

export class PublishService implements PublishMainService {
  private readonly connections = new ConnectionStore();
  private readonly resumeStore = new ResumeStore();
  private readonly client = new PlatformDesktopClient();
  private readonly tasks = new Map<string, PublishTask>();
  private readonly activeAssetSyncProjects = new Set<string>();
  private readonly notices = new Map<string, { projectId: string; message: string }>();
  private disposed = false;

  constructor(
    private readonly context: MainServicesContext,
    private readonly manager: ProjectManager,
    private readonly streams: AssetStreamRegistry,
    private readonly hasActiveBake: () => boolean,
    private readonly hasHistoricalAssetReferences?: (projectId: string, assetId: string) => Promise<boolean>
  ) {}

  hasActiveTasks(): boolean {
    return this.tasks.size > 0 || this.activeAssetSyncProjects.size > 0;
  }

  hasActiveTasksForProject(projectId: string): boolean {
    const key = projectId.toLowerCase();
    return (
      this.activeAssetSyncProjects.has(key) ||
      [...this.tasks.values()].some((task) => task.projectId.toLowerCase() === key)
    );
  }

  hasPendingReports(): boolean {
    return this.tasks.size > 0 || this.notices.size > 0;
  }

  async listConnections(): Promise<DesktopConnectionProfile[]> {
    return this.connections.listConnections();
  }

  async saveConnection(input: DesktopConnectionSaveInput): Promise<DesktopConnectionProfile> {
    return this.connections.saveConnection(input);
  }

  async removeConnection(profileId: string): Promise<void> {
    await this.connections.removeConnection(profileId);
  }

  async testConnection(target: { profileId: string } | { baseUrl: string }): Promise<DesktopConnectionTestResult> {
    let baseUrl: string;
    let profileId: string | null = null;
    if ('profileId' in target) {
      const profile = await this.connections.getConnection(target.profileId);
      baseUrl = profile.baseUrl;
      profileId = profile.profileId;
    } else {
      baseUrl = normalizePlatformBaseUrl(target.baseUrl);
    }

    const parsedUrl = new URL(baseUrl);
    const isPlainHttp = parsedUrl.protocol === 'http:';
    const started = Date.now();
    try {
      const { response, latencyMs } = await this.client.getCapabilities(baseUrl);
      if (profileId && response.ready) {
        await this.connections.markVerified(profileId, new Date().toISOString()).catch(() => undefined);
      }
      return {
        ok: response.ready,
        baseUrl,
        isPlainHttp,
        ready: response.ready,
        serviceVersion: response.serviceVersion,
        capabilities: response.capabilities,
        latencyMs,
        message: response.ready
          ? isPlainHttp
            ? '中台直连成功（当前使用 HTTP 明文直连，免鉴权一体化通道已就绪）。'
            : '中台 HTTPS 直连成功（免鉴权一体化通道已就绪）。'
          : '中台已响应，但服务尚未就绪（数据库或校验器未就绪）。'
      };
    } catch (error) {
      const message = error instanceof ApplicationError
        ? [error.message, error.detail].filter(Boolean).join('：')
        : error instanceof Error
          ? error.message
          : String(error);
      return {
        ok: false,
        baseUrl,
        isPlainHttp,
        ready: false,
        serviceVersion: '',
        capabilities: null,
        latencyMs: Math.max(0, Date.now() - started),
        message: message.slice(0, 500)
      };
    }
  }

  async listRemoteProjects(profileId: string, query?: string): Promise<RemoteProjectSummary[]> {
    const profile = await this.connections.getConnection(profileId);
    return this.client.listProjects(profile.baseUrl, query);
  }

  async createRemoteProject(profileId: string, input: RemoteProjectCreateInput): Promise<RemoteProjectSummary> {
    const profile = await this.connections.getConnection(profileId);
    return this.client.createProject(profile.baseUrl, input);
  }

  async getProjectBinding(projectId: string, profileId: string): Promise<DesktopProjectBinding | null> {
    await this.context.requireProject(projectId);
    const stored = await this.connections.getBinding(projectId, profileId);
    const checkpoint = await this.resumeStore.load(projectId, profileId);
    if (!stored) {
      if (!checkpoint) return null;
      return {
        localProjectId: projectId,
        profileId,
        remoteProjectId: checkpoint.remoteProjectId,
        remoteProjectName: '上次未完成发布项目',
        remoteProjectCode: checkpoint.remoteProjectId.slice(0, 8),
        lastReleaseVersion: null,
        lastPublishedAt: null,
        lastContentDigest: null,
        sceneIdMap: {},
        dashboardIdMap: {},
        resumableSession: toResumableSummary(checkpoint)
      };
    }
    return {
      ...stored,
      resumableSession: toResumableSummary(checkpoint)
    };
  }

  async preflight(request: PublishPreflightRequest): Promise<PublishPreflightReport> {
    const profile = await this.connections.getConnection(request.profileId);
    const [{ response: caps }, remoteProjects, binding] = await Promise.all([
      this.client.getCapabilities(profile.baseUrl),
      this.client.listProjects(profile.baseUrl),
      this.connections.getBinding(request.projectId, request.profileId)
    ]);
    const remoteProject = remoteProjects.find((item) => item.id.toLowerCase() === request.remoteProjectId.toLowerCase());
    if (!remoteProject) {
      throw new ApplicationError('REMOTE_PROJECT_NOT_FOUND', '所选目标中台项目不存在或已不可访问，请刷新项目列表。');
    }
    const remoteLink = await this.client.getPublishLinks(profile.baseUrl, remoteProject.id, request.projectId).catch(() => null);
    const controller = new AbortController();
    const snapshot = await preparePublishSnapshot({
      context: this.context,
      projectId: request.projectId,
      remoteProject,
      remoteCapabilities: caps,
      binding,
      remoteLinkSceneMap: remoteLink?.sceneIdMap,
      remoteLinkDashboardMap: remoteLink?.dashboardIdMap,
      remoteLastContentDigest: remoteLink?.lastContentDigest ?? null,
      sceneIds: request.sceneIds,
      entrySceneId: request.entrySceneId,
      dashboardIds: request.dashboardIds,
      versionName: request.versionName,
      remark: request.remark,
      options: request.options,
      hasActiveBake: this.hasActiveBake(),
      signal: controller.signal
    });
    return snapshot.report;
  }

  async start(request: PublishStartRequest): Promise<PublishReceipt> {
    if (this.disposed) {
      throw new ApplicationError('PUBLISH_UNAVAILABLE', '发布服务已关闭。');
    }
    if (this.tasks.has(request.operationId) || this.notices.has(request.operationId)) {
      throw new ApplicationError('PUBLISH_OPERATION_EXISTS', '发布任务标识已在使用。');
    }
    if (this.hasActiveTasksForProject(request.projectId)) {
      throw new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_IN_PROGRESS, '当前项目已有发布任务正在进行，请等待或取消后再试。');
    }
    if (this.hasActiveBake()) {
      throw new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_IN_PROGRESS, '当前存在进行中的光照烘焙任务，请等待烘焙完成后再发布。');
    }
    if (this.tasks.size + this.notices.size >= 64) {
      throw new ApplicationError('PUBLISH_TASK_LIMIT', '未确认的发布任务过多，请稍后重试。');
    }

    const controller = new AbortController();
    const task: PublishTask = {
      operationId: request.operationId,
      projectId: request.projectId,
      phase: 'running',
      controller,
      done: Promise.resolve(null as unknown as PublishReceipt)
    };
    this.tasks.set(request.operationId, task);

    const emitProgress = (progress: PublishProgress) => {
      this.context.emit(IPC.publishProgress, progress);
    };

    const runOperation = async (): Promise<PublishReceipt> => {
      emitProgress({
        operationId: request.operationId,
        projectId: request.projectId,
        phase: 'preflighting',
        completedBytes: 0,
        totalBytes: 0,
        skippedBytes: 0,
        completedChunks: 0,
        totalChunks: 0,
        cancellable: true,
        message: '正在冻结本地项目快照并校验资产指纹…'
      });

      const profile = await this.connections.getConnection(request.profileId);
      const [{ response: caps }, remoteProjects, binding] = await Promise.all([
        this.client.getCapabilities(profile.baseUrl, controller.signal),
        this.client.listProjects(profile.baseUrl, undefined, controller.signal),
        this.connections.getBinding(request.projectId, request.profileId)
      ]);
      const remoteProject = remoteProjects.find((item) => item.id.toLowerCase() === request.remoteProjectId.toLowerCase());
      if (!remoteProject) {
        throw new ApplicationError('REMOTE_PROJECT_NOT_FOUND', '目标中台项目不存在，请刷新项目列表后重试。');
      }
      const remoteLink = await this.client
        .getPublishLinks(profile.baseUrl, remoteProject.id, request.projectId, controller.signal)
        .catch(() => null);

      const snapshot = await preparePublishSnapshot({
        context: this.context,
        projectId: request.projectId,
        remoteProject,
        remoteCapabilities: caps,
        binding,
        remoteLinkSceneMap: remoteLink?.sceneIdMap,
        remoteLinkDashboardMap: remoteLink?.dashboardIdMap,
        remoteLastContentDigest: remoteLink?.lastContentDigest ?? null,
        sceneIds: request.sceneIds,
        entrySceneId: request.entrySceneId,
        dashboardIds: request.dashboardIds,
        versionName: request.versionName,
        remark: request.remark,
        options: request.options,
        hasActiveBake: this.hasActiveBake(),
        signal: controller.signal
      });

      return executePublishUpload({
        operationId: request.operationId,
        projectId: request.projectId,
        profileId: request.profileId,
        baseUrl: profile.baseUrl,
        expectedProjectRevision: request.expectedProjectRevision,
        versionName: request.versionName,
        remark: request.remark,
        options: request.options,
        resumeSessionId: request.resumeSessionId,
        snapshot,
        client: this.client,
        connections: this.connections,
        resumeStore: this.resumeStore,
        signal: controller.signal,
        onPhaseChange: (phase) => { task.phase = phase; },
        onProgress: emitProgress
      });
    };

    const operation = runOperation();
    task.done = operation;
    try {
      const receipt = await operation;
      this.notices.set(request.operationId, {
        projectId: request.projectId,
        message: describeOutcome(task, { status: 'fulfilled', value: receipt })
      });
      return receipt;
    } catch (reason) {
      this.notices.set(request.operationId, {
        projectId: request.projectId,
        message: describeOutcome(task, { status: 'rejected', reason })
      });
      throw reason;
    } finally {
      this.tasks.delete(request.operationId);
    }
  }

  cancel(projectId: string, operationId: string): PublishCancelResult {
    const task = this.tasks.get(operationId);
    if (!task || task.projectId.toLowerCase() !== projectId.toLowerCase()) {
      return 'not-found';
    }
    if (task.phase === 'committing') {
      return 'committing';
    }
    task.controller.abort();
    return 'requested';
  }

  acknowledge(projectId: string, operationId: string): void {
    const notice = this.notices.get(operationId);
    if (notice && notice.projectId.toLowerCase() === projectId.toLowerCase()) {
      this.notices.delete(operationId);
    }
  }

  async discardResume(projectId: string, profileId: string): Promise<void> {
    const checkpoint = await this.resumeStore.load(projectId, profileId);
    if (checkpoint) {
      try {
        const profile = await this.connections.getConnection(profileId);
        await this.client.cancelSession(profile.baseUrl, checkpoint.remoteProjectId, checkpoint.sessionId);
      } catch {
        // 中台离线或会话已过期时依然允许清理本地断点
      }
    }
    await this.resumeStore.clear(projectId, profileId);
  }

  async openReleaseUrl(profileId: string, webPreviewPath: string): Promise<void> {
    if (!isSafePreviewPath(webPreviewPath)) {
      throw new ApplicationError('INVALID_PREVIEW_PATH', '中台预览路径无效或不安全。');
    }
    const profile = await this.connections.getConnection(profileId);
    const normalizedBase = normalizePlatformBaseUrl(profile.baseUrl);
    const baseOrigin = new URL(normalizedBase).origin;
    const basePath = new URL(normalizedBase).pathname.replace(/\/+$/, '');
    const resolved = new URL(`${basePath}${webPreviewPath}`, `${baseOrigin}/`);
    if (resolved.origin !== baseOrigin || !['http:', 'https:'].includes(resolved.protocol)) {
      throw new ApplicationError('INVALID_PREVIEW_PATH', '目标预览链接超出已核验的中台域边界。');
    }
    await shell.openExternal(resolved.toString());
  }

  async previewAssetSync(projectId: string, profileId: string, remoteProjectId: string): Promise<PlatformAssetSyncPreview> {
    if (this.disposed) {
      throw new ApplicationError('PUBLISH_UNAVAILABLE', '中台同步服务已关闭。');
    }
    const profile = await this.connections.getConnection(profileId);
    return previewPlatformAssetSync({
      manager: this.manager,
      client: this.client,
      projectId,
      profileId,
      baseUrl: profile.baseUrl,
      remoteProjectId
    });
  }

  async syncAssets(request: PlatformAssetSyncRequest): Promise<PlatformAssetSyncResult> {
    if (this.disposed) {
      throw new ApplicationError('PUBLISH_UNAVAILABLE', '中台同步服务已关闭。');
    }
    const projectKey = request.projectId.toLowerCase();
    if (this.hasActiveTasksForProject(request.projectId)) {
      throw new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_IN_PROGRESS, '当前项目已有发布或资源同步任务正在进行，请稍候再试。');
    }
    if (this.hasActiveBake()) {
      throw new ApplicationError(PUBLISH_ERROR_CODES.PUBLISH_IN_PROGRESS, '当前存在进行中的光照烘焙任务，请等待烘焙完成后再同步资源。');
    }
    const profile = await this.connections.getConnection(request.profileId);
    this.activeAssetSyncProjects.add(projectKey);
    try {
      const result = await executePlatformAssetSync({
        manager: this.manager,
        streams: this.streams,
        hasHistoricalAssetReferences: this.hasHistoricalAssetReferences,
        client: this.client,
        baseUrl: profile.baseUrl,
        request
      });
      // 若当前项目尚未绑定中台项目，同步成功后顺便记住绑定关系，方便下次一键同步/发布
      const existingBinding = await this.connections.getBinding(request.projectId, request.profileId);
      if (!existingBinding) {
        const remoteProjects = await this.client.listProjects(profile.baseUrl).catch(() => []);
        const matchedProject = remoteProjects.find((p) => p.id.toLowerCase() === request.remoteProjectId.toLowerCase());
        if (matchedProject) {
          await this.connections.saveBinding({
            localProjectId: request.projectId,
            profileId: request.profileId,
            remoteProjectId: matchedProject.id,
            remoteProjectName: matchedProject.name,
            remoteProjectCode: matchedProject.code,
            lastReleaseVersion: null,
            lastPublishedAt: null,
            lastContentDigest: null,
            sceneIdMap: {},
            dashboardIdMap: {}
          }).catch(() => undefined);
        }
      }
      return result;
    } finally {
      this.activeAssetSyncProjects.delete(projectKey);
    }
  }

  private async settleTasks(projectId?: string): Promise<Array<{ task: PublishTask; outcome: PromiseSettledResult<PublishReceipt> }>> {
    const pending = [...this.tasks.values()].filter(
      (task) => projectId === undefined || task.projectId.toLowerCase() === projectId.toLowerCase()
    );
    for (const task of pending) {
      if (task.phase !== 'committing') {
        task.controller.abort();
      }
    }
    const outcomes = await Promise.allSettled(pending.map((task) => task.done));
    return pending.map((task, index) => ({ task, outcome: outcomes[index] }));
  }

  async settleAfterRendererFailure(): Promise<string[]> {
    const outcomes = await this.settleTasks();
    const reports = new Map([...this.notices.entries()].map(([id, item]) => [id, item.message]));
    for (const { task, outcome } of outcomes) {
      reports.set(task.operationId, describeOutcome(task, outcome));
    }
    this.notices.clear();
    return [...reports.values()];
  }

  async closeProject(projectId: string): Promise<void> {
    await this.settleTasks(projectId);
    for (const [id, notice] of this.notices) {
      if (notice.projectId.toLowerCase() === projectId.toLowerCase()) {
        this.notices.delete(id);
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.settleTasks();
  }
}

export function registerPublishServices(
  context: MainServicesContext,
  manager: ProjectManager,
  streams: AssetStreamRegistry,
  hasActiveBake: () => boolean,
  hasHistoricalAssetReferences?: (projectId: string, assetId: string) => Promise<boolean>
): PublishService {
  const service = new PublishService(context, manager, streams, hasActiveBake, hasHistoricalAssetReferences);
  context.handle(IPC.publishListConnections, () => service.listConnections());
  context.handle(IPC.publishSaveConnection, (input: DesktopConnectionSaveInput) => service.saveConnection(input));
  context.handle(IPC.publishRemoveConnection, (profileId: string) => service.removeConnection(profileId));
  context.handle(IPC.publishTestConnection, (target: { profileId: string } | { baseUrl: string }) => service.testConnection(target));
  context.handle(IPC.publishListRemoteProjects, (profileId: string, query?: string) => service.listRemoteProjects(profileId, query));
  context.handle(IPC.publishCreateRemoteProject, (profileId: string, input: RemoteProjectCreateInput) => service.createRemoteProject(profileId, input));
  context.handle(IPC.publishGetProjectBinding, (projectId: string, profileId: string) => service.getProjectBinding(projectId, profileId));
  context.handle(IPC.publishPreflight, (request: PublishPreflightRequest) => service.preflight(request));
  context.handle(IPC.publishStart, (request: PublishStartRequest) => service.start(request));
  context.handle(IPC.publishCancel, (projectId: string, operationId: string) => service.cancel(projectId, operationId));
  context.handle(IPC.publishAcknowledge, (projectId: string, operationId: string) => service.acknowledge(projectId, operationId));
  context.handle(IPC.publishDiscardResume, (projectId: string, profileId: string) => service.discardResume(projectId, profileId));
  context.handle(IPC.publishOpenReleaseUrl, (profileId: string, webPreviewPath: string) => service.openReleaseUrl(profileId, webPreviewPath));
  context.handle(IPC.publishPreviewAssetSync, (projectId: string, profileId: string, remoteProjectId: string) =>
    service.previewAssetSync(projectId, profileId, remoteProjectId)
  );
  context.handle(IPC.publishSyncAssets, (request: PlatformAssetSyncRequest) => service.syncAssets(request));
  return service;
}
