import { useEffect, useRef, useState } from 'react';
import { createSceneFullscreen, matchesSceneFullscreenShortcut } from '@shared/scene-fullscreen';
import { hasEditorOverlay, isEditorTypingTarget } from './editorCommands';

export function useSceneFullscreen(sceneKey: string | null, blocked: boolean) {
  const [expanded, setExpanded] = useState(false);
  const controller = useRef<ReturnType<typeof createSceneFullscreen> | null>(null);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  useEffect(() => {
    setExpanded(false);
    if (!sceneKey) return;
    const fullscreen = createSceneFullscreen(setExpanded);
    controller.current = fullscreen;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !matchesSceneFullscreenShortcut(event)) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (event.isComposing || blockedRef.current || (target && isEditorTypingTarget(target)) || hasEditorOverlay()) {
        // Windows 上 Electron 默认菜单也绑定 F11。保留事件传播，但避免它单独切换窗口全屏。
        if (event.key === 'F11') event.preventDefault();
        return;
      }
      if (event.key === 'Escape' && !fullscreen.expanded) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) fullscreen.toggle();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      controller.current = null;
      fullscreen.dispose();
    };
  }, [sceneKey]);
  return { expanded, toggle: () => controller.current?.toggle(), exit: () => controller.current?.exit() };
}
