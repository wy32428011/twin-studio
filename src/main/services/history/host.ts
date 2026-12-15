import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { ApplicationError } from '../../../shared/errors';
import type { ProjectSession } from '../../../shared/types';
import { ensureProjectDirectory, isMissing, projectPath } from '../../util/files';
import type { HistoryWorkerCommand, HistoryWorkerResponse } from './protocol';

const runFile = promisify(execFile);
const workers = new Map<string, Promise<HistoryWorkerHost>>();

// WAL 依赖同一主机上的共享内存；无法确认物理本地磁盘时宁可拒绝，也不猜测网络盘安全。
const VERIFIED_LOCATION_TTL_MS = 60_000;
const VERIFIED_LOCATION_LIMIT = 64;
const verifiedLocations = new Map<string, number>();
const pendingLocationChecks = new Map<string, Promise<void>>();

export async function assertLocalDatabaseLocation(rootPath: string): Promise<void> {
  const root = await fs.realpath(rootPath);
  if (process.platform !== 'win32' || root.startsWith('\\\\')) {
    throw new ApplicationError('HISTORY_LOCATION_UNVERIFIED', '无法确认该项目位于支持 SQLite WAL 的本机磁盘，请选择可确认的本地项目位置。');
  }
  const match = /^([a-z]):\\/i.exec(root);
  if (!match) throw new ApplicationError('HISTORY_LOCATION_UNVERIFIED', '无法确认历史数据库位置的本机磁盘。');
  const verifiedUntil = verifiedLocations.get(root);
  if (verifiedUntil !== undefined) {
    if (Date.now() < verifiedUntil) return;
    verifiedLocations.delete(root);
  }
  const inflight = pendingLocationChecks.get(root);
  if (inflight) {
    await inflight;
    return;
  }
  const check = (async () => {
  // Get-Partition/Get-Disk 不覆盖动态卷，直接核对实际卷的每个物理区段及总线类型。
  const script = String.raw`$ErrorActionPreference='Stop'; Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
public static class TwinHistoryVolume {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool GetVolumePathName(string path, StringBuilder volumePath, uint length);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool GetVolumeNameForVolumeMountPoint(string path, StringBuilder volumeName, uint length);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
  static extern uint GetDriveType(string root);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool GetVolumeInformation(string root, StringBuilder name, uint nameLength, out uint serial, out uint maxNameLength, out uint flags, StringBuilder format, uint formatLength);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool DeviceIoControl(SafeFileHandle handle, uint code, byte[] input, uint inputLength, byte[] output, uint outputLength, out uint returned, IntPtr overlapped);
  [StructLayout(LayoutKind.Sequential)]
  struct DiskExtent { public uint DiskNumber; public long StartingOffset; public long ExtentLength; }
  [StructLayout(LayoutKind.Sequential)]
  struct VolumeExtents { public uint Count; public DiskExtent First; }
  [StructLayout(LayoutKind.Sequential)]
  struct DeviceDescriptor {
    public uint Version, Size;
    public byte DeviceType, DeviceTypeModifier, RemovableMedia, CommandQueueing;
    public uint VendorIdOffset, ProductIdOffset, ProductRevisionOffset, SerialNumberOffset, BusType, RawPropertiesLength;
  }
  static byte[] Query(SafeFileHandle handle, uint code, byte[] input) {
    if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
    byte[] output = new byte[65536]; uint returned;
    if (!DeviceIoControl(handle, code, input, input == null ? 0u : (uint)input.Length, output, (uint)output.Length, out returned, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
    if (returned > output.Length) throw new InvalidOperationException("Invalid storage response");
    Array.Resize(ref output, (int)returned);
    return output;
  }
  public static bool Supported(string path) {
    var root = new StringBuilder(32768);
    if (!GetVolumePathName(path, root, (uint)root.Capacity) || GetDriveType(root.ToString()) != 3) return false;
    var format = new StringBuilder(32); uint serial, maximum, flags;
    if (!GetVolumeInformation(root.ToString(), null, 0, out serial, out maximum, out flags, format, (uint)format.Capacity) ||
        (format.ToString() != "NTFS" && format.ToString() != "ReFS")) return false;
    var name = new StringBuilder(1024);
    if (!GetVolumeNameForVolumeMountPoint(root.ToString(), name, (uint)name.Capacity)) return false;
    byte[] extents;
    using (var volume = CreateFile(name.ToString().TrimEnd('\\'), 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) extents = Query(volume, 0x00560000, null);
    int first = Marshal.OffsetOf(typeof(VolumeExtents), "First").ToInt32();
    int stride = Marshal.SizeOf(typeof(DiskExtent));
    if (extents.Length < first) return false;
    uint count = BitConverter.ToUInt32(extents, 0);
    if (count == 0 || count > (extents.Length - first) / stride) return false;
    var disks = new HashSet<uint>();
    for (uint i = 0; i < count; i++) {
      int offset = first + (int)i * stride;
      if (BitConverter.ToInt64(extents, offset + Marshal.OffsetOf(typeof(DiskExtent), "StartingOffset").ToInt32()) < 0 ||
          BitConverter.ToInt64(extents, offset + Marshal.OffsetOf(typeof(DiskExtent), "ExtentLength").ToInt32()) <= 0) return false;
      disks.Add(BitConverter.ToUInt32(extents, offset));
    }
    foreach (uint disk in disks) {
      byte[] descriptor;
      using (var drive = CreateFile(@"\\.\PhysicalDrive" + disk.ToString(CultureInfo.InvariantCulture), 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) descriptor = Query(drive, 0x002d1400, new byte[12]);
      int minimum = Marshal.SizeOf(typeof(DeviceDescriptor));
      if (descriptor.Length < minimum || BitConverter.ToUInt32(descriptor, 0) < minimum ||
          BitConverter.ToUInt32(descriptor, 4) < minimum || BitConverter.ToUInt32(descriptor, 4) > descriptor.Length ||
          descriptor[Marshal.OffsetOf(typeof(DeviceDescriptor), "RemovableMedia").ToInt32()] != 0) return false;
      uint bus = BitConverter.ToUInt32(descriptor, Marshal.OffsetOf(typeof(DeviceDescriptor), "BusType").ToInt32());
      if (bus != 3 && bus != 11 && bus != 17) return false;
    }
    return true;
  }
}
'@; if ([TwinHistoryVolume]::Supported($env:TWIN_HISTORY_ROOT)) { [Console]::Out.Write('LOCAL') } else { [Console]::Out.Write('UNKNOWN') }`;
    try {
      const { stdout } = await runFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true, timeout: 10000, maxBuffer: 64 * 1024, env: { ...process.env, TWIN_HISTORY_ROOT: root }
      });
      if (stdout.trim() === 'LOCAL' && await fs.realpath(rootPath) === root) {
        if (verifiedLocations.size >= VERIFIED_LOCATION_LIMIT) {
          const oldest = verifiedLocations.keys().next().value;
          if (oldest !== undefined) verifiedLocations.delete(oldest);
        }
        verifiedLocations.set(root, Date.now() + VERIFIED_LOCATION_TTL_MS);
        return;
      }
    } catch {
      // 缺少系统工具、权限或设备信息都无法证明路径安全。
    }
    throw new ApplicationError('HISTORY_LOCATION_UNVERIFIED', '无法确认历史数据库位置为支持 WAL 的本机磁盘，请将项目放到可确认的本地磁盘。');
  })();
  pendingLocationChecks.set(root, check);
  try {
    await check;
  } finally {
    if (pendingLocationChecks.get(root) === check) pendingLocationChecks.delete(root);
  }
}

async function databasePath(session: ProjectSession, writable: boolean): Promise<string | null> {
  if (writable) {
    await assertLocalDatabaseLocation(session.rootPath);
    await ensureProjectDirectory(session.rootPath, 'history');
  }
  const file = await projectPath(session.rootPath, 'history/history.sqlite3', true);
  let databaseMissing = false;
  for (const suffix of ['', '-wal', '-shm']) {
    const relative = `history/history.sqlite3${suffix}`;
    try {
      const checked = await projectPath(session.rootPath, relative);
      const stat = await fs.lstat(checked);
      if (!stat.isFile()) throw new ApplicationError('HISTORY_UNSAFE_PATH', '历史数据库或 WAL 路径不是普通文件。', relative);
      if (suffix && databaseMissing) throw new ApplicationError('HISTORY_DATABASE_INCOMPLETE', '历史数据库缺失但 WAL 文件仍然存在，不能判断历史数据或资源引用。');
    } catch (error) {
      if (!isMissing(error)) throw error;
      if (!suffix) databaseMissing = true;
    }
  }
  if (databaseMissing) {
    try {
      const objects = await projectPath(session.rootPath, 'history/objects');
      if (!(await fs.lstat(objects)).isDirectory()) throw new ApplicationError('HISTORY_DATABASE_INCOMPLETE', '历史资源对象位置不是目录。');
      const directory = await fs.opendir(objects);
      let first: import('node:fs').Dirent | null;
      try { first = await directory.read(); } finally { await directory.close(); }
      if (first) throw new ApplicationError('HISTORY_DATABASE_INCOMPLETE', '历史数据库缺失，但历史资源对象仍存在；不能判断引用或创建新库。');
    } catch (error) { if (!isMissing(error)) throw error; }
    if (!writable) return null;
  }
  if (!writable) await assertLocalDatabaseLocation(session.rootPath);
  return file;
}

export class HistoryWorkerHost {
  private readonly worker: Worker;
  private readonly pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly ready: Promise<void>;
  private readyResolve!: () => void;
  private readyReject!: (error: Error) => void;
  private ended = false;
  private failure: Error | null = null;

  constructor(databaseFile: string, projectId: string, writable: boolean) {
    this.ready = new Promise<void>((resolve, reject) => { this.readyResolve = resolve; this.readyReject = reject; });
    this.worker = new Worker(path.join(__dirname, 'history-worker.js'), {
      workerData: { databasePath: databaseFile, projectId, writable }
    });
    this.worker.on('message', (message: HistoryWorkerResponse) => this.receive(message));
    this.worker.on('error', (error) => this.fail(new ApplicationError('HISTORY_WORKER_ERROR', '历史数据库 worker 不可用。', error.message)));
    this.worker.on('exit', (code) => {
      this.ended = true;
      if (code !== 0 || this.pending.size) this.fail(new ApplicationError('HISTORY_WORKER_EXITED', '历史数据库 worker 意外退出。', `退出码：${code}`));
    });
  }

  private fail(error: Error): void {
    if (!this.failure) this.failure = error;
    this.readyReject(error);
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }

  private receive(message: HistoryWorkerResponse): void {
    if (message.kind === 'ready') { this.readyResolve(); return; }
    if (message.kind === 'fatal') {
      this.fail(new ApplicationError(message.error.code, message.error.message, message.error.detail));
      return;
    }
    if (message.kind !== 'response') return;
    const request = this.pending.get(message.id);
    if (!request) return;
    this.pending.delete(message.id);
    if (message.ok) request.resolve(message.value);
    else request.reject(new ApplicationError(message.error.code, message.error.message, message.error.detail));
  }

  async request<T>(command: HistoryWorkerCommand): Promise<T> {
    await this.ready;
    if (this.failure) throw this.failure;
    if (this.ended) throw new ApplicationError('HISTORY_WORKER_CLOSED', '历史数据库 worker 已关闭。');
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject });
      try { this.worker.postMessage({ id, command }); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }

  async close(): Promise<void> {
    if (this.ended) return;
    try {
      if (!this.failure) await this.request({ kind: 'dispose' });
    } finally {
      this.ended = true;
      await this.worker.terminate();
    }
  }
}

export async function getHistoryWorker(session: ProjectSession, writable: boolean): Promise<HistoryWorkerHost | null> {
  if (writable && session.readOnly) throw new ApplicationError('PROJECT_READ_ONLY', '只读项目不能修改历史记录。');
  const key = `${session.project.projectId}:${writable ? 'write' : 'read'}`;
  let existing = workers.get(key);
  if (!existing) {
    const file = await databasePath(session, writable);
    if (!file) return null;
    // 两个并发入口必须复用同一个写 worker，不能分别触发恢复事务。
    existing = workers.get(key);
    if (!existing) {
      existing = Promise.resolve(new HistoryWorkerHost(file, session.project.projectId, writable));
      workers.set(key, existing);
    }
  }
  return existing;
}

export async function closeHistoryWorkers(projectId: string): Promise<void> {
  const selected = [...workers.entries()].filter(([key]) => key.startsWith(`${projectId}:`));
  for (const [key] of selected) workers.delete(key);
  const results = await Promise.allSettled(selected.map(async ([, worker]) => (await worker).close()));
  const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failed) throw failed.reason;
}
