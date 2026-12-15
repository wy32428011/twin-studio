import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { ApplicationError } from '../../../shared/errors';
import type { BlenderInstallation } from '../../../shared/types';

const PREFIX = 'TWIN_BAKE_PROGRESS_V1=';
type Stage = 'import' | 'unwrap' | 'bake' | 'complete';

export async function runBlenderBake(
  installation: BlenderInstallation,
  stage: string,
  script: string,
  cwd: string,
  targetCount: number,
  signal: AbortSignal,
  onProgress: (phase: Stage, completed: number, total: number) => void
): Promise<void> {
  if (signal.aborted) throw new ApplicationError('BAKE_CANCELLED', '烘焙已取消。');
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) if (/^(?:PYTHON|BLENDER_)/i.test(key)) delete env[key];
  env.PYTHONNOUSERSITE = '1';
  const child = spawn(installation.executablePath, [
    '--background', '--factory-startup', '--disable-autoexec', '--python-exit-code', '3', '--python', script, '--', stage
  ], { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise<void>((resolve, reject) => {
    let failure: ApplicationError | null = null;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    let completedProtocol = false;
    let phaseIndex = -1;
    let previousCompleted = 0;
    let lastOutput = '';
    const phases: Stage[] = ['import', 'unwrap', 'bake', 'complete'];
    const terminate = (): void => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill();
      if (process.platform !== 'win32' && !escalation) {
        escalation = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }, 1500);
      }
    };
    const fail = (error: ApplicationError): void => {
      if (failure) return;
      failure = error;
      terminate();
    };
    const abort = (): void => fail(new ApplicationError('BAKE_CANCELLED', '烘焙已取消。'));
    const processLine = (line: string): void => {
      if (!line) return;
      lastOutput = `${lastOutput}\n${line}`.slice(-8000);
      if (/^\s*Error\s*:/i.test(line) || /\b(?:CUDA|OPTIX|HIP|ONEAPI|METAL)\s+error\b/i.test(line) ||
          /\b(?:Cycles|device|kernel).{0,80}\b(?:error|failed)\b/i.test(line)) {
        fail(new ApplicationError('BLENDER_BAKE_FAILED', 'Blender 报告烘焙或设备错误。', line.slice(0, 2000)));
        return;
      }
      if (!line.startsWith(PREFIX)) return;
      let value: unknown;
      try { value = JSON.parse(line.slice(PREFIX.length)) as unknown; }
      catch { fail(new ApplicationError('BLENDER_BAKE_PROTOCOL', 'Blender 返回的烘焙进度格式无效。')); return; }
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        fail(new ApplicationError('BLENDER_BAKE_PROTOCOL', 'Blender 返回的烘焙进度无效。')); return;
      }
      const progress = value as Record<string, unknown>;
      const index = phases.indexOf(progress.phase as Stage);
      const expectedTotal = index === 1 || index === 2 ? targetCount : 1;
      if (Object.keys(progress).sort().join(',') !== 'completed,phase,total' || index < 0 || index < phaseIndex ||
          index > phaseIndex + 1 || !Number.isSafeInteger(progress.completed) || !Number.isSafeInteger(progress.total) ||
          progress.total !== expectedTotal || (progress.completed as number) < 0 ||
          (progress.completed as number) > expectedTotal || (index === phaseIndex && (progress.completed as number) < previousCompleted) ||
          (index > phaseIndex && phaseIndex >= 0 && previousCompleted !== (phaseIndex === 1 || phaseIndex === 2 ? targetCount : 1))) {
        fail(new ApplicationError('BLENDER_BAKE_PROTOCOL', 'Blender 返回的烘焙进度不连续。')); return;
      }
      phaseIndex = index;
      previousCompleted = progress.completed as number;
      if (progress.phase === 'complete' && progress.completed === 1) completedProtocol = true;
      onProgress(progress.phase as Stage, progress.completed as number, expectedTotal);
    };
    const collect = (stream: NodeJS.ReadableStream): (() => void) => {
      const decoder = new StringDecoder('utf8');
      let pending = '';
      const accept = (text: string): void => {
        pending += text;
        const lines = pending.split(/[\r\n]/);
        pending = lines.pop() ?? '';
        for (const line of lines) processLine(line.slice(0, 16384));
        if (pending.length > 16384) pending = pending.slice(-16384);
      };
      stream.on('data', (chunk: Buffer) => accept(decoder.write(chunk)));
      return () => { accept(decoder.end()); if (pending) processLine(pending); };
    };
    const finishStdout = collect(child.stdout);
    const finishStderr = collect(child.stderr);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    child.once('error', (error) => { failure = new ApplicationError('BLENDER_START_FAILED', '无法启动所选 Blender 程序。', error.message); });
    child.once('close', (code) => {
      signal.removeEventListener('abort', abort);
      if (escalation) clearTimeout(escalation);
      finishStdout();
      finishStderr();
      if (signal.aborted) return reject(new ApplicationError('BAKE_CANCELLED', '烘焙已取消。'));
      if (failure) return reject(failure);
      if (code !== 0) return reject(new ApplicationError('BLENDER_BAKE_FAILED', 'Blender 烘焙进程异常退出。', lastOutput.slice(-2000)));
      if (!completedProtocol) return reject(new ApplicationError('BLENDER_BAKE_PROTOCOL', 'Blender 未确认烘焙脚本完成。', lastOutput.slice(-2000)));
      resolve();
    });
  });
}
