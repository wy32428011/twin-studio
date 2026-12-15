import { app, BrowserWindow, dialog, ipcMain, protocol, session } from 'electron';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { IPC } from '../shared/channels';
import { ApplicationError, failure, success } from '../shared/errors';
import type { ExportMainService, MainServicesContext, ManagedMainService, PublishMainService, TelemetryMainService } from './context';
import { allowedEventChannels, validateArguments } from './ipc/validation';
import { registerAssetProtocol, registerAssetServices, registerHistoricalProtocol } from './services/assets';
import { registerBakeServices, type BakeService } from './services/bake';
import { registerExportServices } from './services/export';
import { registerDashboardServices } from './services/dashboards';
import { registerLightingServices } from './services/lighting';
import { ProjectManager, registerProjectServices } from './services/projects';
import { registerPublishServices } from './services/publish';
import { registerSceneServices } from './services/scenes';
import { registerTelemetryServices } from './services/telemetry';
import { AssetStreamRegistry } from './util/asset-stream';
import { WindowManager, registerWindowServices } from './services/windows';

// 标准 scheme 保留 glTF 包内相对依赖解析，但不绕过 CSP 或启用 Service Worker。
protocol.registerSchemesAsPrivileged([
  { scheme: 'twin-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'twin-history', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
]);

const rendererFile = path.resolve(__dirname, '../renderer/index.html');
const preloadFile = path.resolve(__dirname, '../preload/index.js');
let mainWindow: BrowserWindow | null = null;
let windowManager: WindowManager;
let projectManager: ProjectManager;
let exportService: ExportMainService | null = null;
let publishService: PublishMainService | null = null;
let bakeService: BakeService | null = null;
let telemetryService: TelemetryMainService | null = null;
let managedServices: ManagedMainService[] = [];
let editorSession: Electron.Session;
let devEntry: URL | null = null;
let shutdownInProgress = false;
let shutdownComplete = false;
const projectTransitionChannels = new Set<string>([IPC.projectsCreate, IPC.projectsOpen, IPC.projectsOpenRecent, IPC.projectsClose]);
const hasActiveTasks = (): boolean => Boolean(exportService?.hasActiveTasks() || publishService?.hasActiveTasks() || bakeService?.hasActiveTasks() || telemetryService?.hasActiveHistoryExports());

function developmentEntry(): URL | null {
  if (app.isPackaged || !process.env.ELECTRON_RENDERER_URL) return null;
  let url: URL;
  try { url = new URL(process.env.ELECTRON_RENDERER_URL); }
  catch { throw new ApplicationError('UNTRUSTED_DEV_URL', '开发入口 URL 无效。'); }
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash || !['/', '/index.html'].includes(url.pathname)) {
    throw new ApplicationError('UNTRUSTED_DEV_URL', '开发入口必须是本机回环地址上的应用首页。');
  }
  return url;
}

function trustedDocument(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (devEntry) return url.origin === devEntry.origin && (url.pathname === devEntry.pathname || url.pathname === '/index.html') && !url.username && !url.password;
    if (url.protocol !== 'file:' || url.host || url.search) return false;
    const actual = path.resolve(fileURLToPath(url));
    return process.platform === 'win32' ? actual.toLowerCase() === rendererFile.toLowerCase() : actual === rendererFile;
  } catch { return false; }
}

function csp(): string {
  const scripts = devEntry ? "'self' 'wasm-unsafe-eval' 'unsafe-inline'" : "'self' 'wasm-unsafe-eval'";
  const devSockets = devEntry ? ` ws://${devEntry.host}` : '';
  return [
    "default-src 'self'",
    `script-src ${scripts}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: twin-asset: twin-history:",
    "media-src 'self' blob: twin-asset: twin-history:",
    `connect-src 'self' blob: data: twin-asset: twin-history:${devSockets}`,
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'"
  ].join('; ');
}

const context: MainServicesContext = {
  getWindow: () => mainWindow && !mainWindow.isDestroyed() ? mainWindow : null,
  requireProject: (projectId) => projectManager.requireProject(projectId),
  isDirty: () => windowManager.isDirty(),
  isDashboardDirty: () => windowManager.isDashboardDirty(),
  withProjectLock: (projectId, action) => projectManager.run(async () => {
    projectManager.getOpenProject(projectId);
    return action();
  }),
  handle: (channel, handler) => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      try {
        if (shutdownInProgress) throw new ApplicationError('APP_SHUTTING_DOWN', '应用正在关闭，不能开始新的操作。');
        const window = mainWindow;
        const frame = event.senderFrame;
        if (!window || window.isDestroyed() || !frame || event.sender !== window.webContents || frame !== window.webContents.mainFrame || !trustedDocument(frame.url)) {
          throw new ApplicationError('IPC_SENDER_DENIED', '不允许此页面调用桌面接口。');
        }
        const validated = validateArguments(channel, args);
        if (projectTransitionChannels.has(channel) && hasActiveTasks()) {
          throw new ApplicationError('TASK_IN_PROGRESS', '请先等待导出、发布或烘焙完成，并确认结果后再切换项目。');
        }
        return success(await handler(...validated as Parameters<typeof handler>));
      } catch (error) { return failure(error); }
    });
  },
  emit: (channel, payload) => {
    const window = mainWindow;
    if (!allowedEventChannels.has(channel) || !window || window.isDestroyed() || !trustedDocument(window.webContents.mainFrame.url)) return;
    if (channel === IPC.windowCloseRequested) window.webContents.send(channel);
    else window.webContents.send(channel, payload);
  }
};

function configureSession(): void {
  editorSession = session.fromPartition('twin-studio-editor');
  // 只允许当前受信任的主窗口文档在用户手势下进入 HTML 全屏。
  const allowFullscreen = (contents: Electron.WebContents | null, permission: string, details: { isMainFrame: boolean; requestingUrl?: string }) =>
    permission === 'fullscreen' && details.isMainFrame && !!mainWindow && !mainWindow.isDestroyed() &&
    contents === mainWindow.webContents && trustedDocument(contents.mainFrame.url) && trustedDocument(details.requestingUrl ?? '');
  editorSession.setPermissionCheckHandler((contents, permission, _origin, details) => allowFullscreen(contents, permission, details));
  editorSession.setPermissionRequestHandler((contents, permission, callback, details) => callback(allowFullscreen(contents, permission, details)));
  editorSession.on('will-download', (event) => event.preventDefault());
  editorSession.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType !== 'mainFrame' || !trustedDocument(details.url)) return callback({ responseHeaders: details.responseHeaders });
    callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp()] } });
  });
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1000, minHeight: 650,
    show: false, frame: false, backgroundColor: '#f4f7f9',
    webPreferences: {
      session: editorSession,
      preload: preloadFile,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false
    }
  });
  mainWindow = window;
  const loadWindow = () => window.loadURL(devEntry ? devEntry.toString() : pathToFileURL(rendererFile).toString());
  let rendererFailure: { reason: string } | null = null;
  let crashDialogOpen = false;
  let crashReports: string[] = [];
  async function recoverRenderer(): Promise<void> {
    if (!rendererFailure || crashDialogOpen || shutdownInProgress || window.isDestroyed()) return;
    crashDialogOpen = true;
    try {
      const dirty = windowManager.hasUnsavedChanges();
      const reports = await Promise.all([
        exportService?.hasPendingReports() ? exportService.settleAfterRendererFailure() : Promise.resolve([]),
        publishService?.hasPendingReports() ? publishService.settleAfterRendererFailure() : Promise.resolve([]),
        bakeService?.hasPendingReports() ? bakeService.settleAfterRendererFailure() : Promise.resolve([]),
        telemetryService?.hasPendingHistoryExportReports() ? telemetryService.settleHistoryExportsAfterRendererFailure() : Promise.resolve([])
      ]);
      crashReports.push(...reports.flat());
      if (window.isDestroyed()) return;
      const answer = await dialog.showMessageBox(window, {
        type: 'error', title: '渲染进程异常',
        message: dirty ? '渲染进程已停止，未保存的修改可能已经丢失。' : '渲染进程已停止，界面无法继续操作。',
        detail: [`原因：${rendererFailure?.reason}。`, '重新打开会关闭当前项目并返回工作台，不会保存或恢复内存草稿。', ...crashReports].join('\n'),
        buttons: ['重新打开界面', '保留窗口', '退出'], defaultId: 1, cancelId: 1, noLink: true
      });
      if (window.isDestroyed()) return;
      if (answer.response === 0) {
        await projectManager.run(() => projectManager.closeForExit());
        windowManager.setDirty(false);
        windowManager.setDashboardDirty(false);
        windowManager.resetCloseApproval();
        rendererFailure = null;
        crashReports = [];
        await loadWindow();
      } else if (answer.response === 2) {
        rendererFailure = null;
        windowManager.confirmCloseAfterCrash();
      }
    } catch (error) {
      dialog.showErrorBox('无法恢复界面', error instanceof Error ? error.message : String(error));
    } finally { crashDialogOpen = false; }
  }
  windowManager.attach(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || !trustedDocument(event.url) || windowManager.hasUnsavedChanges() || hasActiveTasks()) event.preventDefault();
  });
  window.webContents.on('before-input-event', (event, input) => {
    if ((rendererFailure || windowManager.hasUnsavedChanges() || hasActiveTasks()) && input.type === 'keyDown' && (input.key === 'F5' || ((input.control || input.meta) && input.key.toLowerCase() === 'r'))) event.preventDefault();
  });
  window.webContents.on('will-redirect', (event) => {
    if (!event.isMainFrame || !trustedDocument(event.url)) event.preventDefault();
  });
  window.once('ready-to-show', () => window.show());
  window.on('close', (event) => {
    if (rendererFailure && !windowManager.mayQuit()) {
      event.preventDefault();
      void recoverRenderer();
      return;
    }
    if (shutdownComplete || !windowManager.mayQuit()) return;
    // 项目和服务清理成功后再销毁窗口，失败时保留可见状态。
    event.preventDefault();
    setImmediate(() => { if (!shutdownComplete && !window.isDestroyed()) app.quit(); });
  });
  window.on('closed', () => { if (mainWindow === window) mainWindow = null; });
  window.webContents.on('render-process-gone', (_event, details) => {
    if (shutdownInProgress || shutdownComplete || window.isDestroyed()) return;
    rendererFailure = details;
    void recoverRenderer();
  });
  void loadWindow().catch((error: unknown) => {
    dialog.showErrorBox('无法加载界面', error instanceof Error ? error.message : String(error));
    if (!window.isDestroyed()) window.close();
  });
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', (event) => {
  if (shutdownComplete) return;
  event.preventDefault();
  if (windowManager && !windowManager.mayQuit()) {
    try { windowManager.requestClose(); }
    catch { dialog.showErrorBox('无法关闭', '当前存在未保存的修改，主窗口不可用。'); }
    return;
  }
  if (shutdownInProgress) return;
  shutdownInProgress = true;
  const closingWindow = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  void (async () => {
    try {
      closingWindow?.setEnabled(false);
      if (projectManager) await projectManager.run(() => projectManager.closeForExit());
      const settled = await Promise.allSettled(managedServices.map((service) => service.dispose()));
      const failed = settled.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
      if (failed) throw failed.reason;
      shutdownComplete = true;
      app.quit();
    } catch (error) {
      shutdownInProgress = false;
      windowManager?.resetCloseApproval();
      let enableFailure = '';
      try { if (closingWindow && !closingWindow.isDestroyed()) closingWindow.setEnabled(true); }
      catch (failure) { enableFailure = `无法恢复窗口操作：${failure instanceof Error ? failure.message : String(failure)}`; }
      const reason = error instanceof ApplicationError ? [error.message, error.detail].filter(Boolean).join('\n') : error instanceof Error ? error.message : String(error);
      const state = projectManager?.getCurrent() ? '项目仍处于打开状态，部分服务可能已停止。' : '项目可能已关闭，窗口内容可能不再反映当前项目状态。';
      const recovery = closingWindow && !closingWindow.isDestroyed() ? '窗口已保留，请检查后重试退出。' : '主窗口不可用，请检查项目状态。';
      dialog.showErrorBox('关闭服务失败', [reason, state, recovery, enableFailure].filter(Boolean).join('\n'));
    }
  })();
});

void app.whenReady().then(() => {
  devEntry = developmentEntry();
  configureSession();
  windowManager = new WindowManager(context, hasActiveTasks);
  projectManager = new ProjectManager(context, () => windowManager.hasUnsavedChanges(), hasActiveTasks);
  registerWindowServices(context, windowManager);
  registerProjectServices(context, projectManager);
  registerSceneServices(context, projectManager);
  registerDashboardServices(context, projectManager);
  const telemetry = registerTelemetryServices(context);
  telemetryService = telemetry;
  exportService = registerExportServices(context);
  const exports = exportService;
  const lighting = registerLightingServices(context);
  bakeService = registerBakeServices(context, projectManager, lighting);
  const bake = bakeService;
  const streams = new AssetStreamRegistry();
  publishService = registerPublishServices(
    context,
    projectManager,
    streams,
    () => Boolean(bake.hasActiveTasks()),
    (projectId, assetId) => telemetry.hasHistoricalAssetReferences(projectId, assetId)
  );
  const publish = publishService;
  managedServices = [telemetry, exports, publish, bake, lighting, streams];
  projectManager.setClosingHandler(async (projectId, closingSession) => {
    const settled = await Promise.allSettled([
      telemetry.closeProject(projectId, structuredClone(closingSession)),
      exports.closeProject(projectId, structuredClone(closingSession)),
      publish.closeProject(projectId, structuredClone(closingSession)),
      bake.closeProject(projectId),
      streams.closeProject(projectId, structuredClone(closingSession))
    ]);
    const failed = settled.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
    if (failed) throw failed.reason;
  });
  registerAssetServices(context, projectManager, streams, (projectId, assetId) => telemetry.hasHistoricalAssetReferences(projectId, assetId));
  registerAssetProtocol(projectManager, streams, editorSession.protocol);
  registerHistoricalProtocol(context, telemetry, streams, editorSession.protocol);
  createWindow();
}).catch((error: unknown) => {
  dialog.showErrorBox('无法启动 Twin Studio', error instanceof Error ? error.message : String(error));
  app.quit();
});
