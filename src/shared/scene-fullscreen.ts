// 切场时新旧控制器可能同时等待同一文档的原生授权，以最近一次原生请求为准。
const nativeOwners = new WeakMap<Document, symbol>();

/** 全屏只改变展示布局，不重新创建画布或相机。 */
export function createSceneFullscreen(onChange: (expanded: boolean) => void) {
  const root = document.documentElement;
  const owner = Symbol();
  let expanded = false;
  let native = false;
  let pending = false;
  let disposed = false;

  function change(next: boolean) {
    if (expanded === next) return;
    expanded = next;
    if (!disposed) onChange(next);
  }
  function exitNative() {
    if (native && document.fullscreenElement === root) void document.exitFullscreen().catch(() => {});
  }
  function exit() {
    change(false);
    exitNative();
  }
  function fullscreenChanged() {
    if (native && document.fullscreenElement !== root) {
      native = false;
      change(false);
    }
  }
  document.addEventListener('fullscreenchange', fullscreenChanged);

  function toggle() {
    if (disposed) return;
    if (expanded) { exit(); return; }
    if (document.fullscreenElement) return;
    change(true);
    // Electron 拒绝后原生请求可能一直挂起，窗口内布局仍应可反复切换。
    if (pending || !document.fullscreenEnabled) return;
    pending = true;
    nativeOwners.set(document, owner);
    // 保留当前用户手势。被宿主拒绝时继续使用已经展开的窗口内布局。
    void root.requestFullscreen().then(() => {
      if (nativeOwners.get(document) !== owner) return;
      native = document.fullscreenElement === root;
      if (!expanded || disposed) exitNative();
    }).catch(() => {}).finally(() => { pending = false; });
  }
  return {
    toggle, exit, get expanded() { return expanded; },
    dispose() {
      disposed = true;
      exit();
      document.removeEventListener('fullscreenchange', fullscreenChanged);
    }
  };
}

export function matchesSceneFullscreenShortcut(event: KeyboardEvent): boolean {
  return !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
    (event.key === 'F11' || event.key === 'Escape');
}

export function isSceneFullscreenKey(event: KeyboardEvent): boolean {
  return !event.defaultPrevented && !event.isComposing && matchesSceneFullscreenShortcut(event);
}
