import { app, dialog } from 'electron';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { freemem, totalmem } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { IPC } from '../../shared/channels';
import { ApplicationError } from '../../shared/errors';
import type { BakeSystemCapacity, BlenderDeviceReport, BlenderInstallation } from '../../shared/types';
import type { MainServicesContext, ManagedMainService } from '../context';
import { atomicWrite, canonicalDirectory, digest, digestFile, isMissing, jsonBytes, parseJson, projectPath, readProjectFile } from '../util/files';

const InstallationSchema = z.object({
  executablePath: z.string().min(1).max(4096),
  version: z.string().min(1).max(128),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive().safe()
}).strict();

const ConfigurationSchema = z.object({
  format: z.literal('twin-studio/blender'),
  schemaVersion: z.literal(1),
  installation: InstallationSchema.nullable()
}).strict();

type Configuration = z.infer<typeof ConfigurationSchema>;

const BackendSchema = z.enum(['CUDA', 'OPTIX', 'HIP', 'ONEAPI', 'METAL']);
const DeviceReportSchema = z.object({
  cyclesAvailable: z.boolean(),
  backends: z.array(z.object({ backend: BackendSchema, queried: z.boolean() }).strict()).max(5),
  devices: z.array(z.object({ backend: BackendSchema, name: z.string().min(1).max(200), type: z.string().min(1).max(80) }).strict()).max(256)
}).strict();

const deviceProbeScript = [
  'import bpy, json',
  "names = ('CUDA', 'OPTIX', 'HIP', 'ONEAPI', 'METAL')",
  "addon = bpy.context.preferences.addons.get('cycles')",
  "prefs = addon.preferences if addon else None",
  "available = prefs is not None and hasattr(prefs, 'refresh_devices')",
  "report = {'cyclesAvailable': available, 'backends': [], 'devices': []}",
  'if available:',
  '    for backend in names:',
  '        try:',
  '            prefs.compute_device_type = backend',
  '            prefs.refresh_devices()',
  '            observed = []',
  '            for device in prefs.devices:',
  "                if device.type == backend and getattr(device, 'meets_driver_requirement', True):",
  "                    observed.append({'backend': backend, 'name': str(device.name)[:200], 'type': str(device.type)[:80]})",
  "            report['devices'].extend(observed)",
  "            report['backends'].append({'backend': backend, 'queried': True})",
  '        except Exception:',
  "            report['backends'].append({'backend': backend, 'queried': False})",
  "print('TWIN_STUDIO_DEVICES_V1=' + json.dumps(report, ensure_ascii=True))"
].join('\n');

function samePath(left: string, right: string): boolean {
  const a = path.normalize(left);
  const b = path.normalize(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function executablePath(selected: string): Promise<string> {
  const expected = process.platform === 'win32' ? 'blender.exe' : 'blender';
  if (!path.isAbsolute(selected) || path.basename(selected).toLowerCase() !== expected) {
    throw new ApplicationError('INVALID_BLENDER_PATH', `请选择可信的 ${expected} 可执行文件。`);
  }
  try {
    const stat = await fs.lstat(selected);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new ApplicationError('INVALID_BLENDER_PATH', 'Blender 程序必须是普通文件，不能是符号链接。');
    const directory = await canonicalDirectory(path.dirname(selected));
    const resolved = await projectPath(directory, path.basename(selected));
    if (!samePath(selected, resolved)) throw new ApplicationError('BLENDER_PATH_CHANGED', 'Blender 所在目录发生变化，请重新选择。');
    return resolved;
  } catch (error) {
    if (isMissing(error)) throw new ApplicationError('BLENDER_NOT_FOUND', '找不到配置的 Blender 程序，请重新选择。');
    throw error;
  }
}

export class LightingService implements ManagedMainService {
  private closed = false;
  private busy = false;
  private running: { terminate(): void } | null = null;
  private probeDone: Promise<void> | null = null;

  constructor(private readonly context: MainServicesContext) {}

  private requireOpen(): void {
    if (this.closed) throw new ApplicationError('APP_SHUTTING_DOWN', '应用正在关闭，不能检测 Blender。');
  }

  private async exclusive<T>(action: () => Promise<T>): Promise<T> {
    this.requireOpen();
    if (this.busy) throw new ApplicationError('BLENDER_BUSY', 'Blender 配置操作正在进行，请稍后重试。');
    this.busy = true;
    try { return await action(); }
    finally { this.busy = false; }
  }

  private async configuration(): Promise<{ root: string; value: Configuration; hash: string | null }> {
    const directory = app.getPath('userData');
    await fs.mkdir(directory, { recursive: true });
    const root = await canonicalDirectory(directory);
    try {
      const bytes = await readProjectFile(root, 'blender.json', 1024 * 1024);
      const parsed = ConfigurationSchema.safeParse(parseJson(bytes, 'Blender 配置'));
      if (!parsed.success || (parsed.data.installation && !path.isAbsolute(parsed.data.installation.executablePath))) {
        throw new ApplicationError('INVALID_BLENDER_CONFIG', 'Blender 配置损坏，未自动覆盖。');
      }
      return { root, value: parsed.data, hash: digest(bytes) };
    } catch (error) {
      if (isMissing(error)) return { root, value: { format: 'twin-studio/blender', schemaVersion: 1, installation: null }, hash: null };
      throw error;
    }
  }

  async get(): Promise<BlenderInstallation | null> {
    this.requireOpen();
    return (await this.configuration()).value.installation;
  }

  async verifiedBakeInstallation(): Promise<BlenderInstallation> {
    this.requireOpen();
    const snapshot = await this.configuration();
    const configured = snapshot.value.installation;
    if (!configured) throw new ApplicationError('BLENDER_NOT_CONFIGURED', '尚未选择 Blender 程序。');
    const executable = await executablePath(configured.executablePath);
    const actual = await digestFile(executable);
    if (!samePath(executable, configured.executablePath) || actual.size !== configured.size || actual.sha256 !== configured.sha256) {
      throw new ApplicationError('BLENDER_CHANGED', 'Blender 程序已变化；请核对来源并重新选择。');
    }
    this.requireOpen();
    if ((await this.configuration()).hash !== snapshot.hash) throw new ApplicationError('BLENDER_CONFIG_CHANGED', 'Blender 配置已变化，请重试。');
    return configured;
  }

  private async execute(executable: string, root: string, args: string[], timeoutMs: number): Promise<string> {
    this.requireOpen();
    let complete!: () => void;
    this.probeDone = new Promise<void>((resolve) => { complete = resolve; });
    let cwd: string | null = null;
    try {
      cwd = await fs.mkdtemp(path.join(root, 'blender-probe-'));
      this.requireOpen();
      return await this.executeChild(executable, cwd, args, timeoutMs);
    } finally {
      try {
        if (cwd) {
          try { await fs.rmdir(cwd); }
          catch (error) {
            if (!isMissing(error)) throw new ApplicationError('BLENDER_TEMP_RETAINED', 'Blender 检测目录未能安全清理，已保留供检查。', cwd);
          }
        }
      } finally {
        complete();
        this.probeDone = null;
      }
    }
  }

  private executeChild(executable: string, cwd: string, args: string[], timeoutMs: number): Promise<string> {
    this.requireOpen();
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^(?:PYTHON|BLENDER_)/i.test(key)) delete env[key];
    }
    env.PYTHONNOUSERSITE = '1';
    const child = spawn(executable, ['--background', '--factory-startup', '--disable-autoexec', ...args], {
      cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    return new Promise<string>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let length = 0;
      let failure: ApplicationError | null = null;
      let escalation: ReturnType<typeof setTimeout> | null = null;
      const terminate = () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.kill();
        if (process.platform !== 'win32' && !escalation) {
          escalation = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          }, 1500);
        }
      };
      this.running = { terminate };
      const stop = (error: ApplicationError) => {
        if (failure) return;
        failure = error;
        terminate();
      };
      const timer = setTimeout(() => stop(new ApplicationError('BLENDER_TIMEOUT', 'Blender 检测超时。')), timeoutMs);
      const collect = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
        if (failure) return;
        length += chunk.length;
        if (length > 64 * 1024) {
          stop(new ApplicationError('BLENDER_OUTPUT_LIMIT', 'Blender 检测输出过多，已停止。'));
          return;
        }
        if (stream === 'stdout') stdout += chunk.toString('utf8'); else stderr += chunk.toString('utf8');
      };
      child.stdout.on('data', (chunk: Buffer) => collect('stdout', chunk));
      child.stderr.on('data', (chunk: Buffer) => collect('stderr', chunk));
      child.once('error', (error) => { failure = new ApplicationError('BLENDER_START_FAILED', '无法启动所选 Blender 程序。', error.message); });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (escalation) clearTimeout(escalation);
        this.running = null;
        if (this.closed) return reject(new ApplicationError('APP_SHUTTING_DOWN', '应用已关闭 Blender 检测。'));
        if (failure) return reject(failure);
        if (code !== 0) return reject(new ApplicationError('BLENDER_CHECK_FAILED', 'Blender 检测失败。', (stderr || stdout).slice(0, 2000)));
        resolve(stdout);
      });
    });
  }

  private async version(executable: string, cwd: string): Promise<string> {
    const output = await this.execute(executable, cwd, ['--version'], 15_000);
    const match = /^Blender[ \t]+(\d+)\.(\d+)(?:\.(\d+))?[^\r\n]*$/m.exec(output);
    if (!match) throw new ApplicationError('INVALID_BLENDER_VERSION', '所选程序没有返回可识别的 Blender 版本。');
    if (Number(match[1]) < 4) throw new ApplicationError('UNSUPPORTED_BLENDER_VERSION', '需要 Blender 4 或更高版本。', match[0]);
    return match[0].trim();
  }

  private async inspect(selected: string, root: string, expected?: BlenderInstallation): Promise<BlenderInstallation> {
    const executable = await executablePath(selected);
    if (expected && !samePath(executable, expected.executablePath)) throw new ApplicationError('BLENDER_PATH_CHANGED', 'Blender 所在目录发生变化，请重新选择。');
    const before = await digestFile(executable);
    if (expected && (before.size !== expected.size || before.sha256 !== expected.sha256)) {
      throw new ApplicationError('BLENDER_CHANGED', 'Blender 程序已变化；请核对来源并重新选择。');
    }
    this.requireOpen();
    const version = await this.version(executable, root);
    const after = await digestFile(await executablePath(executable));
    if (before.size !== after.size || before.sha256 !== after.sha256) {
      throw new ApplicationError('BLENDER_CHANGED', 'Blender 检测期间程序发生变化，请重新选择。');
    }
    this.requireOpen();
    return { executablePath: executable, version, sha256: after.sha256, size: after.size };
  }

  choose(): Promise<BlenderInstallation | null> {
    return this.exclusive(async () => {
      const snapshot = await this.configuration();
      const window = this.context.getWindow();
      if (!window || window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用。');
      const choice = await dialog.showOpenDialog(window, {
        title: '选择可信的 Blender 4 或更高版本',
        properties: ['openFile'],
        ...(process.platform === 'win32' ? { filters: [{ name: 'Blender', extensions: ['exe'] }] } : {})
      });
      if (choice.canceled || !choice.filePaths[0]) return null;
      const selected = await executablePath(choice.filePaths[0]);
      const identity = await digestFile(selected);
      this.requireOpen();
      const approval = await dialog.showMessageBox(window, {
        type: 'warning', title: '确认 Blender 程序来源',
        message: '版本检测会运行所选程序，请确认它来自可信来源。',
        detail: `程序：${selected}\nSHA-256：${identity.sha256}\n程序名和版本输出不能证明其来源。`,
        buttons: ['检测此程序', '取消'], defaultId: 1, cancelId: 1, noLink: true
      });
      if (approval.response !== 0) return null;
      const installation = await this.inspect(selected, snapshot.root, { executablePath: selected, version: '', ...identity });
      this.requireOpen();
      await atomicWrite(snapshot.root, 'blender.json', jsonBytes({ ...snapshot.value, installation }), snapshot.hash);
      return installation;
    });
  }

  check(): Promise<BlenderInstallation> {
    return this.exclusive(async () => {
      const snapshot = await this.configuration();
      if (!snapshot.value.installation) throw new ApplicationError('BLENDER_NOT_CONFIGURED', '尚未选择 Blender 程序。');
      const installation = await this.inspect(snapshot.value.installation.executablePath, snapshot.root, snapshot.value.installation);
      this.requireOpen();
      await atomicWrite(snapshot.root, 'blender.json', jsonBytes({ ...snapshot.value, installation }), snapshot.hash);
      return installation;
    });
  }

  detectDevices(): Promise<BlenderDeviceReport> {
    return this.exclusive(async () => {
      const snapshot = await this.configuration();
      const configured = snapshot.value.installation;
      if (!configured) throw new ApplicationError('BLENDER_NOT_CONFIGURED', '尚未选择 Blender 程序。');
      const executable = await executablePath(configured.executablePath);
      const before = await digestFile(executable);
      if (!samePath(executable, configured.executablePath) || before.size !== configured.size || before.sha256 !== configured.sha256) {
        throw new ApplicationError('BLENDER_CHANGED', 'Blender 程序已变化；请核对来源并重新选择。');
      }
      const output = await this.execute(executable, snapshot.root, ['--python-exit-code', '3', '--python-expr', deviceProbeScript], 30_000);
      const after = await digestFile(await executablePath(executable));
      if (before.size !== after.size || before.sha256 !== after.sha256) throw new ApplicationError('BLENDER_CHANGED', '设备检测期间程序发生变化，请重新选择。');
      this.requireOpen();
      if ((await this.configuration()).hash !== snapshot.hash) throw new ApplicationError('BLENDER_CONFIG_CHANGED', '检测期间 Blender 配置发生变化，请重试。');
      const prefix = 'TWIN_STUDIO_DEVICES_V1=';
      const lines = output.split(/\r?\n/).filter((line) => line.startsWith(prefix));
      if (lines.length !== 1) throw new ApplicationError('INVALID_BLENDER_DEVICES', 'Blender 未返回可识别的设备检测结果。');
      let raw: unknown;
      try { raw = JSON.parse(lines[0].slice(prefix.length)) as unknown; }
      catch { throw new ApplicationError('INVALID_BLENDER_DEVICES', 'Blender 返回的设备检测结果无效。'); }
      const parsed = DeviceReportSchema.safeParse(raw);
      if (!parsed.success) throw new ApplicationError('INVALID_BLENDER_DEVICES', 'Blender 返回的设备检测结果不符合预期。');
      const result = parsed.data;
      const queried = new Set(result.backends.filter((item) => item.queried).map((item) => item.backend));
      if ((!result.cyclesAvailable && (result.backends.length || result.devices.length)) ||
          (result.cyclesAvailable && (result.backends.length !== 5 || new Set(result.backends.map((item) => item.backend)).size !== 5)) ||
          result.devices.some((device) => !queried.has(device.backend) || device.type !== device.backend)) {
        throw new ApplicationError('INVALID_BLENDER_DEVICES', 'Blender 返回的设备信息存在冲突。');
      }
      return result;
    });
  }

  async getBakeCapacity(projectId: string): Promise<BakeSystemCapacity> {
    this.requireOpen();
    const session = await this.context.requireProject(projectId);
    const root = await fs.realpath(session.rootPath);
    let projectAvailableBytes: string | null = null;
    let projectSpaceError: string | null = null;
    try {
      const stats = await fs.statfs(root, { bigint: true });
      if (stats.bsize <= 0n || stats.bavail < 0n) throw new Error('项目卷返回了无效的可用空间。');
      projectAvailableBytes = (stats.bavail * stats.bsize).toString();
    } catch (error) {
      projectSpaceError = error instanceof Error ? error.message : String(error);
    }
    return this.context.withProjectLock(projectId, async () => {
      this.requireOpen();
      const current = await this.context.requireProject(projectId);
      if (current.rootPath !== session.rootPath) throw new ApplicationError('PROJECT_CHANGED', '预检期间项目已改变，请重试。');
      return { totalMemoryBytes: totalmem(), freeMemoryBytes: freemem(), projectAvailableBytes, projectSpaceError };
    });
  }

  clear(): Promise<void> {
    return this.exclusive(async () => {
      const snapshot = await this.configuration();
      if (!snapshot.value.installation) return;
      this.requireOpen();
      await atomicWrite(snapshot.root, 'blender.json', jsonBytes({ ...snapshot.value, installation: null }), snapshot.hash);
    });
  }

  async closeProject(): Promise<void> {}

  async dispose(): Promise<void> {
    this.closed = true;
    const probe = this.probeDone;
    this.running?.terminate();
    if (!probe) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        probe,
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ApplicationError('BLENDER_STOP_FAILED', '无法确认 Blender 检测进程已停止。')), 3000); })
      ]);
    } finally { if (timer) clearTimeout(timer); }
  }
}

export function registerLightingServices(context: MainServicesContext): LightingService {
  const service = new LightingService(context);
  context.handle(IPC.lightingGetBlender, () => service.get());
  context.handle(IPC.lightingChooseBlender, () => service.choose());
  context.handle(IPC.lightingCheckBlender, () => service.check());
  context.handle(IPC.lightingDetectDevices, () => service.detectDevices());
  context.handle(IPC.lightingGetBakeCapacity, (projectId: string) => service.getBakeCapacity(projectId));
  context.handle(IPC.lightingClearBlender, () => service.clear());
  return service;
}
