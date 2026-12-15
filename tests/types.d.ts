// Local JSDoc/TypeScript ambient declarations for E2E tests (avoids importing playwright-core directly).

export interface PwBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PwConsoleMessage {
  type(): string;
  text(): string;
  location(): { url: string; lineNumber: number; columnNumber: number };
}

export interface PwKeyboard {
  press(key: string): Promise<void>;
  type(text: string): Promise<void>;
}

export interface PwMouse {
  move(x: number, y: number, options?: { steps?: number }): Promise<void>;
  down(options?: { button?: 'left' | 'right' | 'middle' }): Promise<void>;
  up(options?: { button?: 'left' | 'right' | 'middle' }): Promise<void>;
  click(x: number, y: number, options?: { button?: 'left' | 'right' | 'middle' }): Promise<void>;
}

export interface PwInputFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

export interface PwLocator {
  first(): PwLocator;
  nth(index: number): PwLocator;
  last(): PwLocator;
  count(): Promise<number>;
  locator(selector: string): PwLocator;
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): PwLocator;
  getByLabel(text: string | RegExp, options?: { exact?: boolean }): PwLocator;
  getByText(text: string | RegExp, options?: { exact?: boolean }): PwLocator;
  click(options?: { force?: boolean; timeout?: number; position?: { x: number; y: number } }): Promise<void>;
  dblclick(options?: { timeout?: number }): Promise<void>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  selectOption(values: string | string[]): Promise<string[]>;
  setInputFiles(files: string | string[] | PwInputFile | PwInputFile[]): Promise<void>;
  check(options?: { timeout?: number }): Promise<void>;
  uncheck(options?: { timeout?: number }): Promise<void>;
  isVisible(): Promise<boolean>;
  isHidden(): Promise<boolean>;
  isEnabled(): Promise<boolean>;
  isDisabled(): Promise<boolean>;
  textContent(): Promise<string | null>;
  innerText(): Promise<string>;
  inputValue(): Promise<string>;
  getAttribute(name: string): Promise<string | null>;
  boundingBox(): Promise<PwBoundingBox | null>;
  screenshot(options?: { type?: 'png' | 'jpeg'; animations?: 'disabled' | 'allow'; timeout?: number }): Promise<Buffer>;
  waitFor(options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<void>;
  evaluate<R, A = unknown>(pageFunction: (el: Element, arg: A) => R, arg?: A): Promise<R>;
}

export interface PwPage {
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle'; timeout?: number }): Promise<unknown>;
  reload(options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle'; timeout?: number }): Promise<unknown>;
  close(): Promise<void>;
  isClosed(): boolean;
  url(): string;
  title(): Promise<string>;
  keyboard: PwKeyboard;
  mouse: PwMouse;
  locator(selector: string): PwLocator;
  getByRole(role: string, options?: { name?: string | RegExp; exact?: boolean }): PwLocator;
  getByLabel(text: string | RegExp, options?: { exact?: boolean }): PwLocator;
  getByText(text: string | RegExp, options?: { exact?: boolean }): PwLocator;
  getByPlaceholder(text: string | RegExp, options?: { exact?: boolean }): PwLocator;
  waitForLoadState(state?: 'load' | 'domcontentloaded' | 'networkidle', options?: { timeout?: number }): Promise<void>;
  waitForFunction<R, A = unknown>(
    fn: (arg: A) => R,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' }
  ): Promise<unknown>;
  waitForTimeout(timeout: number): Promise<void>;
  evaluate<R>(pageFunction: () => R): Promise<R>;
  evaluate<R, A>(pageFunction: (arg: A) => R, arg: A): Promise<R>;
  on(event: 'pageerror', listener: (err: Error) => void): void;
  on(event: 'console', listener: (msg: PwConsoleMessage) => void): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
  setViewportSize(viewportSize: { width: number; height: number }): Promise<void>;
  screenshot(options?: { path?: string; fullPage?: boolean }): Promise<Buffer>;
}

export interface PwBrowserContext {
  newPage(): Promise<PwPage>;
  close(): Promise<void>;
}

export interface PwBrowser {
  newPage(options?: { viewport?: { width: number; height: number } }): Promise<PwPage>;
  newContext(options?: { viewport?: { width: number; height: number } }): Promise<PwBrowserContext>;
  close(): Promise<void>;
}

export interface PwElectronApplication {
  firstWindow(options?: { timeout?: number }): Promise<PwPage>;
  windows(): PwPage[];
  close(): Promise<void>;
  process(): import('node:child_process').ChildProcess | null;
  evaluate<R>(fn: (electron: Record<string, any>) => R | Promise<R>): Promise<R>;
  evaluate<R, A>(fn: (electron: Record<string, any>, arg: A) => R | Promise<R>, arg: A): Promise<R>;
}

export interface PwModule {
  chromium: {
    executablePath(): string;
    launch(options?: {
      executablePath?: string;
      headless?: boolean;
      args?: string[];
      timeout?: number;
    }): Promise<PwBrowser>;
  };
  _electron: {
    launch(options: {
      executablePath?: string;
      args?: string[];
      cwd?: string;
      env?: Record<string, string | undefined>;
      timeout?: number;
    }): Promise<PwElectronApplication>;
  };
}

export interface RuntimeErrorBag {
  pageErrors: string[];
  consoleErrors: string[];
  webglErrors: string[];
  stderrLines: string[];
}

export interface LaunchTwinStudioOptions {
  /** Custom Electron `--user-data-dir` path. When omitted, an isolated temp dir is created and auto-cleaned (even on launch failure). */
  userDataDir?: string;
  /**
   * Reserved no-op hint kept for `sub_orch_e2e/SCOPE.md` signature compatibility.
   * Twin Studio does NOT read any project-dir env var on startup; tests must use
   * `stubOpenDialog([projectDir])` combined with UI actions to create or open projects.
   */
  projectDir?: string;
  /** Launch/window-ready timeout in milliseconds (default: 30000). */
  timeoutMs?: number;
}

export interface TwinStudioHandle {
  app: PwElectronApplication;
  page: PwPage;
  errors: RuntimeErrorBag;
  userDataDir: string;
  stubOpenDialog(paths: string | string[] | null): Promise<void>;
  stubSaveDialog(filePath: string | null): Promise<void>;
  stubMessageBox(responseIndex: number): Promise<void>;
  restoreDialogs(): Promise<void>;
  close(): Promise<void>;
}

export interface ServerHandle {
  url: string;
  port: number;
  close(): Promise<void>;
}

export interface ValidatorResult {
  ok: boolean;
  code?: string;
  document?: Record<string, unknown>;
}
