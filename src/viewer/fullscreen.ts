import { createSceneFullscreen, isSceneFullscreenKey } from '../shared/scene-fullscreen';

const channel = 'zending.digital-twin.fullscreen';

function parentOrigin() {
  // 独立部署和跨域嵌入均只向实际父页面发送全屏意图，不包含场景信息。
  const origin = location.ancestorOrigins?.[0] || document.referrer;
  try {
    const url = new URL(origin || window.parent.location.href);
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : null;
  } catch { return null; }
}

export function bindViewerFullscreen(report: (message: string) => void) {
  const embedded = window.parent !== window;
  const origin = embedded ? parentOrigin() : null;
  const local = embedded ? null : createSceneFullscreen(expanded => {
    document.documentElement.classList.toggle('scene-expanded', expanded);
  });
  let hostExpanded = false;
  function onMessage(event: MessageEvent) {
    const message = event.data;
    if (!origin || event.origin !== origin || event.source !== window.parent || !message ||
      message.channel !== channel || message.version !== 1 || message.type !== 'host.fullscreenChanged' ||
      Object.keys(message).length !== 4 || !message.payload || Object.keys(message.payload).length !== 1 ||
      typeof message.payload.fullscreen !== 'boolean') return;
    hostExpanded = message.payload.fullscreen;
  }
  function onKey(event: KeyboardEvent) {
    if (!isSceneFullscreenKey(event) || document.querySelector('dialog[open]') ||
      (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]'))) return;
    if (event.key === 'Escape' && !(local?.expanded || hostExpanded)) return;
    event.preventDefault();
    if (event.repeat) return;
    if (local) local.toggle();
    else if (origin) window.parent.postMessage({ channel, version: 1, type: 'viewer.toggleHostFullscreen' }, origin);
    else report('请使用大屏宿主的全屏控件。');
  }
  if (embedded) window.addEventListener('message', onMessage);
  window.addEventListener('keydown', onKey);
  return () => {
    window.removeEventListener('message', onMessage);
    window.removeEventListener('keydown', onKey);
    local?.dispose();
    document.documentElement.classList.remove('scene-expanded');
  };
}
