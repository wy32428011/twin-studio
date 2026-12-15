import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { BAKE_CHUNK_LIMIT, BAKE_INPUT_LIMIT, BAKE_MANIFEST_LIMIT, BAKE_OUTPUT_LIMIT, BakeInputManifestSchema, BakeResultSchema, bakeSourceFingerprint, type BakeInputManifest, type BakeRequest, type BakeUpload } from '../../../shared/bake';
import { IPC } from '../../../shared/channels';
import { ApplicationError } from '../../../shared/errors';
import { ProjectAssetSchema, SceneDocumentSchema } from '../../../shared/schema';
import type { BakeCandidateResult, BakeCancelResult, BakeProgress, JsonValue, ProjectAsset, SceneDocument } from '../../../shared/types';
import type { MainServicesContext, ManagedMainService } from '../../context';
import { atomicWrite, digest, digestFile, ensureProjectDirectory, isMissing, jsonBytes, projectPath, readProjectFile } from '../../util/files';
import type { LightingService } from '../lighting';
import { ProjectManager, type OpenProject } from '../projects';
import { readScene, validateAssets } from '../scenes';
import { BLENDER_BAKE_SCRIPT } from './blender-script';
import { validateBakeInputGlb } from './input';
import { runBlenderBake } from './runner';
import { validateBakeOutput } from './validate';

type Phase = 'preparing' | 'uploading' | 'running' | 'validating' | 'committing';
type VerifiedFile = { name: string; size: number; sha256: string };
type Identity = { dev: bigint; ino: bigint };
interface Job {
  request: BakeRequest;
  controller: AbortController;
  phase: Phase;
  busy: boolean;
  root: string | null;
  stage: string | null;
  stageRelative: string | null;
  stageIdentity: Identity | null;
  upload: FileHandle | null;
  manifest: BakeInputManifest | null;
  expectedBytes: number;
  receivedBytes: number;
  knownFiles: Map<string, { size: number; sha256: string }>;
  outputFiles: VerifiedFile[] | null;
  preserveStage: boolean;
  failure: string | null;
  settled: Promise<string | null> | null;
  done: Promise<void>;
  finish(): void;
}

function cancelled(job: Job): void {
  if (job.controller.signal.aborted) throw new ApplicationError('BAKE_CANCELLED', '烘焙已取消。');
}

function identity(stat: { dev: bigint; ino: bigint }): Identity { return { dev: stat.dev, ino: stat.ino }; }
function sameIdentity(a: Identity, b: Identity): boolean { return a.dev === b.dev && a.ino === b.ino && a.ino !== 0n; }
function detail(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function retainedError(error: unknown, stage: string): ApplicationError {
  if (error instanceof ApplicationError) return new ApplicationError(error.code, error.message, [error.detail, `暂存目录：${stage}`].filter(Boolean).join('\n'), error.retryable);
  return new ApplicationError('BAKE_STAGE_RETAINED', '烘焙未完成，暂存目录已保留。', `${detail(error)}\n${stage}`);
}

async function writeExclusive(file: string, bytes: Buffer): Promise<void> {
  const handle = await fs.open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); }
  finally { await handle.close(); }
}

export class BakeService implements ManagedMainService {
  private active: Job | null = null;
  private closed = false;
  private readonly reports = new Map<string, { projectId: string; message: string }>();

  constructor(private readonly context: MainServicesContext, private readonly manager: ProjectManager, private readonly lighting: LightingService) {}

  hasActiveTasks(): boolean { return this.active !== null || this.reports.size > 0; }
  hasPendingReports(): boolean { return this.active !== null || this.reports.size > 0; }

  private requireJob(projectId: string, jobId: string): Job {
    const job = this.active;
    if (!job || job.request.projectId !== projectId || job.request.jobId !== jobId) {
      throw new ApplicationError('BAKE_JOB_NOT_FOUND', '烘焙任务不存在或已结束。');
    }
    return job;
  }

  private progress(job: Job, phase: BakeProgress['phase'], completed: number, total: number): void {
    this.context.emit(IPC.lightingBakeProgress, { projectId: job.request.projectId, sceneId: job.request.sceneId,
      jobId: job.request.jobId, phase, completed, total } satisfies BakeProgress);
  }

  private async snapshot(job: Job): Promise<{ project: OpenProject; scene: SceneDocument; assets: ProjectAsset[] }> {
    const project = this.manager.getOpenProject(job.request.projectId);
    this.manager.requireWritable(project);
    this.manager.assertNotDirty();
    if (project.activeSceneId !== job.request.sceneId) throw new ApplicationError('BAKE_SCENE_CHANGED', '烘焙场景已切换，请重试。');
    await this.manager.readProject(project);
    const scene = await readScene(project, job.request.sceneId, true);
    const manifest = await this.manager.readManifest(project);
    if (scene.revision !== job.request.sceneRevision || bakeSourceFingerprint(scene, manifest.assets) !== job.request.sourceHash) {
      throw new ApplicationError('BAKE_SCENE_CHANGED', '场景或烘焙资源已改变，请重新保存后重试。', undefined, true);
    }
    await validateAssets(project, manifest, scene);
    cancelled(job);
    return { project, scene, assets: manifest.assets };
  }

  async begin(request: BakeRequest): Promise<void> {
    if (this.closed) throw new ApplicationError('APP_SHUTTING_DOWN', '应用正在关闭。');
    if (this.hasActiveTasks()) throw new ApplicationError('BAKE_BUSY', '已有烘焙任务或待确认结果。');
    if (this.reports.has(request.jobId)) throw new ApplicationError('BAKE_JOB_EXISTS', '烘焙任务 ID 已使用。');
    let finish!: () => void;
    const done = new Promise<void>((resolve) => { finish = resolve; });
    const job: Job = { request, controller: new AbortController(), phase: 'preparing', busy: true, root: null,
      stage: null, stageRelative: null, stageIdentity: null, upload: null, manifest: null,
      expectedBytes: 0, receivedBytes: 0, knownFiles: new Map(), outputFiles: null, preserveStage: false, failure: null, settled: null, done, finish };
    this.active = job;
    this.progress(job, 'preparing', 0, 1);
    try {
      const [{ project }, installation] = await Promise.all([
        this.manager.run(() => this.snapshot(job)), this.lighting.verifiedBakeInstallation()
      ]);
      const version = /^Blender\s+(\d+)\./.exec(installation.version);
      if (!version || Number(version[1]) < 4) throw new ApplicationError('INVALID_BLENDER_VERSION', '需要 Blender 4 或更高版本，请重新检测。');
      cancelled(job);
      const root = project.session.rootPath;
      await ensureProjectDirectory(root, '.twin/bake-staging');
      const relative = `.twin/bake-staging/${request.jobId}`;
      const stage = await projectPath(root, relative, true);
      await fs.mkdir(stage, { mode: 0o700 });
      job.root = root;
      job.stage = stage;
      job.stageRelative = relative;
      const stat = await fs.lstat(stage, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino === 0n) throw new ApplicationError('BAKE_STAGE_UNSAFE', '无法确认烘焙暂存目录的身份。');
      job.stageIdentity = identity(stat);
      await fs.mkdir(path.join(stage, 'output'), { mode: 0o700 });
      await fs.mkdir(path.join(stage, 'runner'), { mode: 0o700 });
      cancelled(job);
      this.progress(job, 'preparing', 1, 1);
    } catch (error) {
      job.failure = detail(error);
      const retained = await this.settle(job);
      if (retained) throw retainedError(error, retained);
      throw error;
    } finally { job.busy = false; }
  }

  async prepareUpload(projectId: string, jobId: string, upload: BakeUpload): Promise<void> {
    const job = this.requireJob(projectId, jobId);
    if (job.busy || job.phase !== 'preparing' || !job.stage || !job.root) throw new ApplicationError('BAKE_BUSY', '烘焙任务尚不能接收输入。');
    job.busy = true;
    try {
      cancelled(job);
      if (upload.size > BAKE_INPUT_LIMIT) throw new ApplicationError('BAKE_INPUT_TOO_LARGE', '烘焙输入超过 512 MiB 限制。');
      const manifest = BakeInputManifestSchema.parse({ ...job.request, format: 'twin-studio/bake-input', schemaVersion: 1,
        worldColor: upload.worldColor, targets: upload.targets });
      const imageBytes = BigInt(manifest.resolution) * BigInt(manifest.resolution) * 16n;
      const required = manifest.targets.reduce((sum, target) => sum + imageBytes + BigInt(target.geometry.cornerCount) * 8n, 0n);
      const expectedOutput = { format: 'twin-studio/bake-output', schemaVersion: 1, jobId: manifest.jobId,
        targets: manifest.targets.map((target) => ({ targetId: target.targetId, cornerCount: target.geometry.cornerCount,
          uvFile: `${target.targetId}.uv`, lightMapFile: `${target.targetId}.rgba32f`, width: manifest.resolution, height: manifest.resolution })) };
      const manifestBytes = Buffer.byteLength(JSON.stringify(expectedOutput));
      if (manifestBytes > BAKE_MANIFEST_LIMIT) throw new ApplicationError('BAKE_OUTPUT_TOO_LARGE', '烘焙目标过多，输出清单超过限制。');
      if (manifest.resolution > upload.maxTextureSize) throw new ApplicationError('BAKE_TEXTURE_TOO_LARGE', '所选分辨率超出当前显卡的最大纹理尺寸。');
      if (required + BigInt(upload.geometryBytes) + BigInt(manifestBytes) > BigInt(BAKE_OUTPUT_LIMIT)) {
        throw new ApplicationError('BAKE_OUTPUT_TOO_LARGE', '预计烘焙贴图和几何数据超过运行时 1 GiB 限制，请降低分辨率或静态网格数量。');
      }
      let available: bigint;
      try {
        const stats = await fs.statfs(job.root, { bigint: true });
        if (stats.bsize <= 0n || stats.bavail < 0n) throw new Error('项目卷返回了无效的可用空间');
        available = stats.bsize * stats.bavail;
      } catch (error) { throw new ApplicationError('BAKE_DISK_CHECK_FAILED', '无法确认项目卷的可用空间。', detail(error)); }
      if (available < required + BigInt(upload.size)) throw new ApplicationError('BAKE_DISK_FULL', '项目卷可用空间不足以保存烘焙输入和产物。');
      cancelled(job);
      const json = jsonBytes(manifest);
      const script = Buffer.from(BLENDER_BAKE_SCRIPT, 'utf8');
      await writeExclusive(path.join(job.stage, 'input.json'), json);
      job.knownFiles.set('input.json', { size: json.length, sha256: digest(json) });
      await writeExclusive(path.join(job.stage, 'runner', 'bake.py'), script);
      job.knownFiles.set('runner/bake.py', { size: script.length, sha256: digest(script) });
      job.upload = await fs.open(path.join(job.stage, 'input.glb'), 'wx+', 0o600);
      job.expectedBytes = upload.size;
      job.manifest = manifest;
      job.phase = 'uploading';
      cancelled(job);
      this.progress(job, 'uploading', 0, upload.size);
    } catch (error) {
      job.failure = detail(error);
      const retained = await this.settle(job);
      if (retained) throw retainedError(error, retained);
      throw error;
    } finally { job.busy = false; }
  }

  async append(projectId: string, jobId: string, offset: number, bytes: Uint8Array): Promise<void> {
    const job = this.requireJob(projectId, jobId);
    if (job.busy || job.phase !== 'uploading' || !job.upload) throw new ApplicationError('BAKE_BUSY', '烘焙任务尚不能接收数据。');
    job.busy = true;
    try {
      cancelled(job);
      if (offset !== job.receivedBytes || bytes.byteLength === 0 || bytes.byteLength > BAKE_CHUNK_LIMIT || bytes.byteLength > job.expectedBytes - offset) {
        throw new ApplicationError('BAKE_INPUT_ORDER', '烘焙输入分块大小或顺序无效。');
      }
      const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let written = 0;
      while (written < buffer.length) {
        cancelled(job);
        const part = await job.upload.write(buffer, written, buffer.length - written, offset + written);
        if (!part.bytesWritten) throw new ApplicationError('BAKE_INPUT_WRITE_FAILED', '无法写入烘焙输入。');
        written += part.bytesWritten;
      }
      job.receivedBytes += written;
      cancelled(job);
      this.progress(job, 'uploading', job.receivedBytes, job.expectedBytes);
    } catch (error) {
      job.failure = detail(error);
      const retained = await this.settle(job);
      if (retained) throw retainedError(error, retained);
      throw error;
    } finally { job.busy = false; }
  }

  async finishBake(projectId: string, jobId: string): Promise<BakeCandidateResult> {
    const job = this.requireJob(projectId, jobId);
    if (job.busy || job.phase !== 'uploading' || !job.upload || !job.stage || !job.manifest || job.receivedBytes !== job.expectedBytes) {
      throw new ApplicationError('BAKE_INPUT_INCOMPLETE', '烘焙输入尚未完整上传。');
    }
    job.busy = true;
    let result: Omit<BakeCandidateResult, 'retainedStage'> | null = null;
    try {
      cancelled(job);
      await job.upload.sync();
      await validateBakeInputGlb(job.upload, job.manifest, BAKE_INPUT_LIMIT, job.controller.signal);
      await job.upload.close();
      job.upload = null;
      const glb = await digestFile(path.join(job.stage, 'input.glb'));
      if (glb.size !== job.expectedBytes) throw new ApplicationError('BAKE_INPUT_CHANGED', '烘焙输入在上传后发生变化。');
      job.knownFiles.set('input.glb', glb);
      const installation = await this.lighting.verifiedBakeInstallation();
      cancelled(job);
      job.phase = 'running';
      await runBlenderBake(installation, job.stage, path.join(job.stage, 'runner', 'bake.py'), path.join(job.stage, 'runner'),
        job.manifest.targets.length, job.controller.signal, (phase, completed, total) => {
          if (phase !== 'complete') this.progress(job, phase, completed, total);
        });
      cancelled(job);
      for (const [relative, expected] of job.knownFiles) {
        const actual = await digestFile(path.join(job.stage, ...relative.split('/')));
        if (actual.size !== expected.size || actual.sha256 !== expected.sha256) throw new ApplicationError('BAKE_INPUT_CHANGED', '烘焙期间输入或执行脚本发生变化。', relative);
      }
      const after = await this.lighting.verifiedBakeInstallation();
      if (after.sha256 !== installation.sha256 || after.executablePath !== installation.executablePath) {
        throw new ApplicationError('BLENDER_CHANGED', '烘焙期间 Blender 配置或程序发生变化。');
      }
      job.phase = 'validating';
      this.progress(job, 'validating', 0, 1);
      const validated = await validateBakeOutput(job.stage, job.manifest, job.controller.signal, BAKE_OUTPUT_LIMIT);
      job.outputFiles = validated.files;
      cancelled(job);
      this.progress(job, 'validating', 1, 1);
      job.phase = 'committing';
      this.progress(job, 'committing', 0, 1);
      result = await this.manager.run(() => this.commit(job, validated.files));
      this.progress(job, 'committing', 1, 1);
      this.reports.set(job.request.jobId, { projectId, message: `烘焙候选资源已保存，是否应用到场景需要检查场景文件；资源 ID：${result.asset.assetId}。` });
    } catch (error) {
      job.failure = detail(error);
      if (error instanceof ApplicationError && error.code === 'BAKE_RECOVERY_REQUIRED') job.preserveStage = true;
      const retained = await this.settle(job);
      if (retained) throw retainedError(error, retained);
      throw error;
    } finally { job.busy = false; }
    const retainedStage = await this.settle(job);
    return { ...result, retainedStage };
  }

  private async commit(job: Job, files: VerifiedFile[]): Promise<Omit<BakeCandidateResult, 'retainedStage'>> {
    if (!job.stage || !job.stageRelative || !job.manifest) throw new ApplicationError('BAKE_INPUT_INCOMPLETE', '烘焙暂存数据不存在。');
    const { project, scene } = await this.snapshot(job);
    const root = project.session.rootPath;
    const manifest = await this.manager.readManifest(project);
    const assetId = randomUUID();
    const prefix = `assets/packages/${assetId}`;
    const targets = job.manifest.targets.map((target) => ({ ...target, uvFile: `${prefix}/${target.targetId}.uv`, lightMapFile: `${prefix}/${target.targetId}.rgba32f` }));
    // Cycles 无颜色漫反射通道输出辐亮度，而 Three.lightMap 接收辐照度。
    const bake = BakeResultSchema.parse({ format: 'twin-studio/bake', schemaVersion: 1, assetId, sourceHash: job.request.sourceHash,
      resolution: job.request.resolution, samples: job.request.samples, lightMapIntensity: Math.PI, targets });
    const asset = ProjectAssetSchema.parse({ assetId, name: `光照烘焙 ${job.request.sceneId.slice(0, 8)} ${assetId.slice(0, 8)}`, kind: 'bake',
      entry: `${prefix}/output.json`, files: files.map((file) => ({ path: `${prefix}/${file.name}`, size: file.size, sha256: file.sha256 })),
      createdAt: new Date().toISOString(), sourceUnit: 'm', metadata: { bakeJobId: job.request.jobId, sourceHash: job.request.sourceHash } });
    const next = SceneDocumentSchema.parse({ ...scene,
      lighting: { ...scene.lighting, bake: JSON.parse(JSON.stringify(bake)) as Record<string, JsonValue> } });
    const oldManifest = await readProjectFile(root, 'assets/manifest.json');
    if (digest(oldManifest) !== project.manifestHash) throw new ApplicationError('FILE_CONFLICT', '资源清单已改变，请重试。');
    await writeExclusive(path.join(job.stage, 'manifest-before.json'), oldManifest);
    job.knownFiles.set('manifest-before.json', { size: oldManifest.length, sha256: digest(oldManifest) });
    await ensureProjectDirectory(root, 'assets/packages');
    const transaction = await this.manager.beginTransaction(project, 'bake-asset', { sceneId: scene.sceneId, assetId,
      stage: job.stageRelative, sceneRevision: scene.revision, manifestHash: digest(oldManifest) });
    let manifestCommitted = false;
    const created: Array<{ path: string; identity: Identity }> = [];
    let directory: string | null = null;
    try {
      directory = await projectPath(root, prefix, true);
      await fs.mkdir(directory);
      for (const file of files) {
        const source = path.join(job.stage, 'output', file.name);
        const sourceInfo = await digestFile(source);
        if (sourceInfo.size !== file.size || sourceInfo.sha256 !== file.sha256) throw new ApplicationError('BAKE_OUTPUT_CHANGED', '提交前烘焙产物发生变化。', file.name);
        const destination = await projectPath(root, `${prefix}/${file.name}`, true);
        try { await fs.link(source, destination); }
        catch (error) { throw new ApplicationError('BAKE_ASSET_COMMIT_FAILED', '无法以不覆盖现有文件的方式保存候选资源。', detail(error), true); }
        const stat = await fs.lstat(destination, { bigint: true });
        if (!stat.isFile() || stat.isSymbolicLink() || stat.ino === 0n) throw new ApplicationError('BAKE_OUTPUT_CHANGED', '烘焙产物链接不安全。', file.name);
        created.push({ path: destination, identity: identity(stat) });
        const copied = await digestFile(destination);
        if (copied.size !== file.size || copied.sha256 !== file.sha256) throw new ApplicationError('BAKE_OUTPUT_CHANGED', '提交期间烘焙产物发生变化。', file.name);
      }
      const updated = await this.manager.updateManifest(project, { ...manifest, assets: [...manifest.assets, asset] });
      manifestCommitted = true;
      await validateAssets(project, updated, next);
      this.manager.assertNotDirty();
      if (project.activeSceneId !== scene.sceneId) throw new ApplicationError('BAKE_SCENE_CHANGED', '保存候选资源前场景已切换。');
      await this.manager.finishTransaction(project, transaction);
      return { scene: next, asset };
    } catch (error) {
      try {
        if (manifestCommitted) project.manifestHash = await atomicWrite(root, 'assets/manifest.json', oldManifest, project.manifestHash);
        for (const file of created.reverse()) {
          const stat = await fs.lstat(file.path, { bigint: true });
          if (!stat.isFile() || stat.isSymbolicLink() || !sameIdentity(file.identity, identity(stat))) throw new Error(`资源文件已变化：${file.path}`);
          await fs.unlink(file.path);
        }
        if (directory) await fs.rmdir(directory);
        await this.manager.finishTransaction(project, transaction);
      } catch (rollback) {
        throw new ApplicationError('BAKE_RECOVERY_REQUIRED', '烘焙提交失败且无法自动回滚；原场景未替换，请保留事务和暂存目录。', `${detail(error)}\n${detail(rollback)}\n${job.stage}`);
      }
      throw error;
    }
  }

  async cancel(projectId: string, jobId: string): Promise<BakeCancelResult> {
    const job = this.active;
    if (!job || job.request.projectId !== projectId || job.request.jobId !== jobId) return { status: 'not-found', retainedStage: null };
    if (job.phase === 'committing') return { status: 'committing', retainedStage: null };
    job.controller.abort();
    const retainedStage = job.busy ? null : await this.settle(job);
    return { status: 'requested', retainedStage };
  }

  acknowledge(projectId: string, jobId: string): void {
    const report = this.reports.get(jobId);
    if (report?.projectId === projectId) this.reports.delete(jobId);
  }

  private settle(job: Job): Promise<string | null> {
    if (job.settled) return job.settled;
    job.settled = (async () => {
      let retained: string | null = null;
      try {
        if (job.upload) {
          const upload = job.upload;
          job.upload = null;
          try { await upload.sync(); } finally { await upload.close(); }
          if (job.stage) job.knownFiles.set('input.glb', await digestFile(path.join(job.stage, 'input.glb')));
        }
        if (job.preserveStage && job.stage) return job.stage;
        if (job.stage && !job.stageIdentity) return job.stage;
        if (job.stage && job.stageIdentity) {
          const stat = await fs.lstat(job.stage, { bigint: true });
          if (!stat.isDirectory() || stat.isSymbolicLink() || !sameIdentity(job.stageIdentity, identity(stat))) throw new Error('暂存目录身份已变化');
          const rootEntries = await fs.readdir(job.stage);
          const allowed = new Set(['output', 'runner', ...[...job.knownFiles.keys()].filter((name) => !name.includes('/'))]);
          if (rootEntries.some((name) => !allowed.has(name))) throw new Error('暂存目录包含未知文件');
          const output = path.join(job.stage, 'output');
          const runner = path.join(job.stage, 'runner');
          const outputExists = rootEntries.includes('output');
          const runnerExists = rootEntries.includes('runner');
          for (const directory of [outputExists ? output : null, runnerExists ? runner : null]) {
            if (!directory) continue;
            const info = await fs.lstat(directory);
            if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('暂存子目录不安全');
          }
          const outputNames = outputExists ? await fs.readdir(output) : [];
          const expectedOutputs = new Map((job.outputFiles ?? []).map((file) => [file.name, file]));
          if (job.outputFiles && outputNames.some((name) => !expectedOutputs.has(name))) throw new Error('存在未确认的烘焙输出');
          const runnerNames = runnerExists ? await fs.readdir(runner) : [];
          if (runnerNames.some((name) => name !== 'bake.py' || !job.knownFiles.has('runner/bake.py'))) throw new Error('执行目录包含未知文件');
          const relatives = [...job.knownFiles.keys(), ...outputNames.map((name) => `output/${name}`)];
          for (const relative of relatives) {
            const full = path.join(job.stage, ...relative.split('/'));
            const info = await fs.lstat(full);
            if (!info.isFile() || info.isSymbolicLink()) throw new Error(`暂存文件不安全：${relative}`);
          }
          for (const relative of relatives) await fs.unlink(path.join(job.stage, ...relative.split('/')));
          if (outputExists) await fs.rmdir(output);
          if (runnerExists) await fs.rmdir(runner);
          await fs.rmdir(job.stage);
        }
      } catch (error) {
        if (job.stage) {
          try { await fs.lstat(job.stage); retained = job.stage; }
          catch (checkError) { if (!isMissing(checkError) || !isMissing(error)) retained = job.stage; }
        }
      } finally {
        if (this.active === job) this.active = null;
        job.finish();
      }
      return retained;
    })();
    return job.settled;
  }

  async settleAfterRendererFailure(): Promise<string[]> {
    const job = this.active;
    if (job && job.phase !== 'committing') {
      job.controller.abort();
      if (!job.busy) await this.settle(job);
    }
    if (job) await job.done;
    const retained = job?.settled ? await job.settled : null;
    const reports = [...this.reports.values()].map((report) => report.message);
    if (job?.failure) reports.push(`烘焙任务未完成：${job.failure}`);
    if (retained) reports.push(`烘焙暂存目录已保留：${retained}`);
    this.reports.clear();
    return reports;
  }

  async closeProject(projectId: string): Promise<void> {
    const job = this.active;
    if (job?.request.projectId === projectId) throw new ApplicationError('BAKE_BUSY', '请等待烘焙完成或取消后再关闭项目。');
    for (const [id, report] of this.reports) if (report.projectId === projectId) this.reports.delete(id);
  }

  async dispose(): Promise<void> {
    this.closed = true;
    const job = this.active;
    if (!job) return;
    if (job.phase !== 'committing') job.controller.abort();
    if (!job.busy) await this.settle(job);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([job.done, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ApplicationError('BAKE_STOP_FAILED', '无法确认烘焙任务已停止。')), 5000);
      })]);
    } finally { if (timer) clearTimeout(timer); }
  }
}

export function registerBakeServices(context: MainServicesContext, manager: ProjectManager, lighting: LightingService): BakeService {
  const service = new BakeService(context, manager, lighting);
  context.handle(IPC.lightingBeginBake, (request: BakeRequest) => service.begin(request));
  context.handle(IPC.lightingPrepareBakeUpload, (projectId: string, jobId: string, upload: BakeUpload) => service.prepareUpload(projectId, jobId, upload));
  context.handle(IPC.lightingAppendBakeChunk, (projectId: string, jobId: string, offset: number, bytes: Uint8Array) => service.append(projectId, jobId, offset, bytes));
  context.handle(IPC.lightingFinishBake, (projectId: string, jobId: string) => service.finishBake(projectId, jobId));
  context.handle(IPC.lightingCancelBake, (projectId: string, jobId: string) => service.cancel(projectId, jobId));
  context.handle(IPC.lightingAcknowledgeBake, (projectId: string, jobId: string) => service.acknowledge(projectId, jobId));
  return service;
}
