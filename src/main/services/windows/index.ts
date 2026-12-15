import { app, BrowserWindow, dialog } from 'electron';
import * as fs from 'node:fs/promises';
import { z } from 'zod';
import { IPC } from '../../../shared/channels';
import { ApplicationError } from '../../../shared/errors';
import type { Preferences } from '../../../shared/types';
import type { MainServicesContext } from '../../context';
import { atomicWrite, canonicalDirectory, digest, isMissing, jsonBytes, parseJson, readProjectFile } from '../../util/files';

const PreferencesSchema = z.object({ theme: z.enum(['light', 'dark']) }).strict();

export class WindowManager {
  private dirty = false;
  private dashboardDirty = false;
  private pendingClose = false;
  private closeApproved = false;
  private exportWarningOpen = false;
  private window: BrowserWindow | null = null;

  constructor(private readonly context: MainServicesContext, private readonly isExporting: () => boolean) {}

  attach(window: BrowserWindow): void {
    this.window = window;
    window.on('close', (event) => {
      if (this.isExporting()) {
        event.preventDefault();
        this.closeApproved = false;
        if (!this.exportWarningOpen) {
          this.exportWarningOpen = true;
          void dialog.showMessageBox(window, { type: 'info', title: '任务正在进行', message: '请先等待导出、发布或烘焙完成，并在对应界面确认结果；支持取消的任务可先取消。', buttons: ['知道了'], noLink: true })
            .catch((error: unknown) => console.error('无法显示导出提示：', error))
            .finally(() => { this.exportWarningOpen = false; });
        }
        return;
      }
      if (this.hasUnsavedChanges() && !this.closeApproved) {
        event.preventDefault();
        this.pendingClose = true;
        this.context.emit(IPC.windowCloseRequested, undefined);
      }
    });
    window.on('closed', () => { this.window = null; });
  }

  isDirty(): boolean { return this.dirty; }
  isDashboardDirty(): boolean { return this.dashboardDirty; }
  hasUnsavedChanges(): boolean { return this.dirty || this.dashboardDirty; }
  mayQuit(): boolean { return !this.isExporting() && (!this.hasUnsavedChanges() || this.closeApproved); }
  resetCloseApproval(): void { this.closeApproved = false; this.pendingClose = false; }
  setDirty(dirty: boolean): void {
    this.dirty = dirty;
    if (dirty) this.closeApproved = false;
  }
  setDashboardDirty(dirty: boolean): void {
    this.dashboardDirty = dirty;
    if (dirty) this.closeApproved = false;
  }

  private requireWindow(): BrowserWindow {
    if (!this.window || this.window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用。');
    return this.window;
  }

  requestClose(): void {
    const window = this.requireWindow();
    // 让 invoke 的 Result 先送达，再销毁发起请求的渲染进程。
    setImmediate(() => { if (!window.isDestroyed()) window.close(); });
  }
  confirmClose(): void {
    if (!this.pendingClose) throw new ApplicationError('NO_CLOSE_REQUEST', '当前没有待确认的关闭请求。');
    const window = this.requireWindow();
    this.pendingClose = false;
    this.closeApproved = true;
    setImmediate(() => { if (!window.isDestroyed()) window.close(); });
  }

  confirmCloseAfterCrash(): void {
    const window = this.requireWindow();
    this.pendingClose = false;
    this.closeApproved = true;
    this.dirty = false;
    this.dashboardDirty = false;
    setImmediate(() => { if (!window.isDestroyed()) window.close(); });
  }

  minimize(): void { this.requireWindow().minimize(); }
  toggleMaximize(): void {
    const window = this.requireWindow();
    if (window.isMaximized()) window.unmaximize(); else window.maximize();
  }
}

async function preferencesRoot(): Promise<string> {
  const directory = app.getPath('userData');
  await fs.mkdir(directory, { recursive: true });
  return canonicalDirectory(directory);
}

async function getPreferences(): Promise<Preferences> {
  const root = await preferencesRoot();
  try {
    const bytes = await readProjectFile(root, 'preferences.json', 1024 * 1024);
    const result = PreferencesSchema.safeParse(parseJson(bytes, '应用设置'));
    if (!result.success) throw new ApplicationError('INVALID_PREFERENCES', '应用设置损坏，未自动覆盖。', result.error.message);
    return result.data;
  } catch (error) {
    if (isMissing(error)) return { theme: 'light' };
    throw error;
  }
}

async function setPreferences(preferences: Preferences): Promise<Preferences> {
  const parsed = PreferencesSchema.parse(preferences);
  const root = await preferencesRoot();
  let previous: string | null = null;
  try {
    const bytes = await readProjectFile(root, 'preferences.json', 1024 * 1024);
    const existing = PreferencesSchema.safeParse(parseJson(bytes, '应用设置'));
    if (!existing.success) throw new ApplicationError('INVALID_PREFERENCES', '应用设置损坏，未自动覆盖。', existing.error.message);
    previous = digest(bytes);
  } catch (error) { if (!isMissing(error)) throw error; }
  await atomicWrite(root, 'preferences.json', jsonBytes(parsed), previous);
  return parsed;
}

export function registerWindowServices(context: MainServicesContext, manager: WindowManager): void {
  context.handle(IPC.preferencesGet, getPreferences);
  context.handle(IPC.preferencesSet, setPreferences);
  context.handle(IPC.windowMinimize, () => manager.minimize());
  context.handle(IPC.windowToggleMaximize, () => manager.toggleMaximize());
  context.handle(IPC.windowRequestClose, () => manager.requestClose());
  context.handle(IPC.windowConfirmClose, () => manager.confirmClose());
  context.handle(IPC.windowSetDirty, (dirty: boolean) => manager.setDirty(dirty));
  context.handle(IPC.appSetDashboardDirty, (dirty: boolean) => manager.setDashboardDirty(dirty));
}
