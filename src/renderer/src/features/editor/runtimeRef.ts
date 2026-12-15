import type { SceneRuntimeApi } from '@shared/engine';

let activeRuntime: SceneRuntimeApi | null = null;
let activeViewportElement: HTMLElement | null = null;

export function getRuntime(): SceneRuntimeApi | null {
  return activeRuntime;
}

export function setRuntime(runtime: SceneRuntimeApi | null, viewportElement?: HTMLElement | null): void {
  activeRuntime = runtime;
  if (runtime === null) {
    activeViewportElement = null;
  } else if (viewportElement !== undefined) {
    activeViewportElement = viewportElement;
  }
}

export function clearRuntime(runtime: SceneRuntimeApi): void {
  if (activeRuntime === runtime) {
    activeRuntime = null;
    activeViewportElement = null;
  }
}

export function getRuntimeViewportRect(): DOMRect | null {
  if (!activeViewportElement || !activeViewportElement.isConnected) return null;
  const rect = activeViewportElement.getBoundingClientRect();
  if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  return rect;
}
