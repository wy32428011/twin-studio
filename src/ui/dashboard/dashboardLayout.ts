import type { DashboardWidget } from '../../shared/dashboard';

export const DASHBOARD_WIDGET_DRAG_MIME = 'application/x-twin-dashboard-widget';
export const DEFAULT_GRID_SIZE = 10;
export const SNAP_THRESHOLD = 6;
export const MIN_WIDGET_WIDTH = 80;
export const MIN_WIDGET_HEIGHT = 48;

export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const RESIZE_HANDLES: readonly ResizeHandle[] = [
  'nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w',
];

export interface CanvasSize {
  width: number;
  height: number;
}

export interface WidgetRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AlignGuide {
  orientation: 'vertical' | 'horizontal';
  position: number;
  start: number;
  end: number;
}

export interface LayoutSnapOptions {
  gridSize?: number;
  snapToGrid?: boolean;
  snapToGuides?: boolean;
  threshold?: number;
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

export function snapValue(value: number, gridSize: number): number {
  if (!Number.isFinite(value) || gridSize <= 1) return Math.round(value);
  return Math.round(value / gridSize) * gridSize;
}

/**
 * 根据类型与变体给出更贴合大屏设计的初始尺寸。
 */
export function defaultWidgetSize(type: string, variant: string, canvas: CanvasSize): { width: number; height: number } {
  let width = 400;
  let height = 260;

  if (type === 'status-badge' || type === 'dashboard-button') {
    width = 220;
    height = 96;
  } else if (type === 'metric-card' || type === 'flip-number' || type === 'progress-gauge') {
    width = 320;
    height = 180;
  } else if (type === 'meter') {
    width = 280;
    height = 240;
  } else if (type === 'composite-metric') {
    width = 480;
    height = 220;
  } else if (type.includes('map') || type.includes('scene') || variant.includes('map') || variant.includes('3d')) {
    width = 640;
    height = 400;
  } else if (type.includes('chart') || type.includes('line') || type.includes('bar') || type.includes('pie')) {
    width = 480;
    height = 300;
  } else if (type.includes('table') || type.includes('list') || type.includes('alarm')) {
    width = 460;
    height = 300;
  }

  return {
    width: Math.min(width, Math.max(MIN_WIDGET_WIDTH, canvas.width)),
    height: Math.min(height, Math.max(MIN_WIDGET_HEIGHT, canvas.height)),
  };
}

/**
 * 将浏览器客户端坐标转换为大屏画布逻辑坐标（自动适配任意 CSS scale 缩放）。
 */
export function clientToCanvasPoint(
  clientX: number,
  clientY: number,
  canvasRect: Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>,
  canvas: CanvasSize,
): { x: number; y: number } {
  if (canvasRect.width <= 0 || canvasRect.height <= 0) {
    return { x: 0, y: 0 };
  }
  const scaleX = canvas.width / canvasRect.width;
  const scaleY = canvas.height / canvasRect.height;
  return {
    x: (clientX - canvasRect.left) * scaleX,
    y: (clientY - canvasRect.top) * scaleY,
  };
}

/**
 * 计算从左侧组件库拖入画布时的组件落点（以落点为中心并钳制在画布边界内）。
 */
export function computeDropRect(
  dropPoint: { x: number; y: number },
  size: { width: number; height: number },
  canvas: CanvasSize,
  options: LayoutSnapOptions = {},
): WidgetRect {
  const width = Math.round(clampNumber(size.width, MIN_WIDGET_WIDTH, canvas.width));
  const height = Math.round(clampNumber(size.height, MIN_WIDGET_HEIGHT, canvas.height));
  const gridSize = options.gridSize ?? DEFAULT_GRID_SIZE;
  const shouldSnap = options.snapToGrid ?? true;

  let x = dropPoint.x - width / 2;
  let y = dropPoint.y - height / 2;
  if (shouldSnap) {
    x = snapValue(x, gridSize);
    y = snapValue(y, gridSize);
  } else {
    x = Math.round(x);
    y = Math.round(y);
  }

  return {
    x: clampNumber(x, 0, Math.max(0, canvas.width - width)),
    y: clampNumber(y, 0, Math.max(0, canvas.height - height)),
    width,
    height,
  };
}

interface AxisSnapTarget {
  position: number;
  start: number;
  end: number;
}

function collectSnapTargets(
  widgets: readonly DashboardWidget[],
  movingId: string,
  canvas: CanvasSize,
): { vertical: AxisSnapTarget[]; horizontal: AxisSnapTarget[] } {
  const vertical: AxisSnapTarget[] = [
    { position: 0, start: 0, end: canvas.height },
    { position: Math.round(canvas.width / 2), start: 0, end: canvas.height },
    { position: canvas.width, start: 0, end: canvas.height },
  ];
  const horizontal: AxisSnapTarget[] = [
    { position: 0, start: 0, end: canvas.width },
    { position: Math.round(canvas.height / 2), start: 0, end: canvas.width },
    { position: canvas.height, start: 0, end: canvas.width },
  ];

  for (const w of widgets) {
    if (w.id === movingId) continue;
    const { x, y, width, height } = w.layout;
    vertical.push(
      { position: x, start: y, end: y + height },
      { position: x + width / 2, start: y, end: y + height },
      { position: x + width, start: y, end: y + height },
    );
    horizontal.push(
      { position: y, start: x, end: x + width },
      { position: y + height / 2, start: x, end: x + width },
      { position: y + height, start: x, end: x + width },
    );
  }

  return { vertical, horizontal };
}

/**
 * 拖拽移动组件时计算新位置，并输出智能对齐参考线。
 */
export function computeMoveLayout(
  initial: WidgetRect,
  deltaX: number,
  deltaY: number,
  canvas: CanvasSize,
  allWidgets: readonly DashboardWidget[],
  movingId: string,
  options: LayoutSnapOptions = {},
): { rect: WidgetRect; guides: AlignGuide[] } {
  const gridSize = options.gridSize ?? DEFAULT_GRID_SIZE;
  const snapToGrid = options.snapToGrid ?? true;
  const snapToGuides = options.snapToGuides ?? true;
  const threshold = options.threshold ?? SNAP_THRESHOLD;

  const maxX = Math.max(0, canvas.width - initial.width);
  const maxY = Math.max(0, canvas.height - initial.height);

  let nextX = clampNumber(initial.x + deltaX, 0, maxX);
  let nextY = clampNumber(initial.y + deltaY, 0, maxY);
  const guides: AlignGuide[] = [];

  let snappedX = false;
  let snappedY = false;

  if (snapToGuides) {
    const targets = collectSnapTargets(allWidgets, movingId, canvas);
    const xAnchors = [
      { offset: 0, pos: nextX },
      { offset: initial.width / 2, pos: nextX + initial.width / 2 },
      { offset: initial.width, pos: nextX + initial.width },
    ];
    let bestXDist = threshold + 1;
    let bestXDelta = 0;
    let bestXTarget: AxisSnapTarget | null = null;

    for (const anchor of xAnchors) {
      for (const target of targets.vertical) {
        const dist = Math.abs(target.position - anchor.pos);
        if (dist <= threshold && dist < bestXDist) {
          bestXDist = dist;
          bestXDelta = target.position - anchor.pos;
          bestXTarget = target;
        }
      }
    }
    if (bestXTarget !== null) {
      const candidateX = clampNumber(nextX + bestXDelta, 0, maxX);
      nextX = Math.round(candidateX);
      snappedX = true;
      guides.push({
        orientation: 'vertical',
        position: Math.round(bestXTarget.position),
        start: Math.min(bestXTarget.start, nextY),
        end: Math.max(bestXTarget.end, nextY + initial.height),
      });
    }

    const yAnchors = [
      { offset: 0, pos: nextY },
      { offset: initial.height / 2, pos: nextY + initial.height / 2 },
      { offset: initial.height, pos: nextY + initial.height },
    ];
    let bestYDist = threshold + 1;
    let bestYDelta = 0;
    let bestYTarget: AxisSnapTarget | null = null;

    for (const anchor of yAnchors) {
      for (const target of targets.horizontal) {
        const dist = Math.abs(target.position - anchor.pos);
        if (dist <= threshold && dist < bestYDist) {
          bestYDist = dist;
          bestYDelta = target.position - anchor.pos;
          bestYTarget = target;
        }
      }
    }
    if (bestYTarget !== null) {
      const candidateY = clampNumber(nextY + bestYDelta, 0, maxY);
      nextY = Math.round(candidateY);
      snappedY = true;
      guides.push({
        orientation: 'horizontal',
        position: Math.round(bestYTarget.position),
        start: Math.min(bestYTarget.start, nextX),
        end: Math.max(bestYTarget.end, nextX + initial.width),
      });
    }
  }

  if (!snappedX) {
    nextX = snapToGrid ? clampNumber(snapValue(nextX, gridSize), 0, maxX) : Math.round(nextX);
  }
  if (!snappedY) {
    nextY = snapToGrid ? clampNumber(snapValue(nextY, gridSize), 0, maxY) : Math.round(nextY);
  }

  return {
    rect: {
      x: Math.round(clampNumber(nextX, 0, maxX)),
      y: Math.round(clampNumber(nextY, 0, maxY)),
      width: initial.width,
      height: initial.height,
    },
    guides,
  };
}

/**
 * 8 方向拖拽缩放计算，保证最小宽高、不越界且可选网格吸附。
 */
export function computeResizeLayout(
  initial: WidgetRect,
  handle: ResizeHandle,
  deltaX: number,
  deltaY: number,
  canvas: CanvasSize,
  options: LayoutSnapOptions = {},
): WidgetRect {
  const gridSize = options.gridSize ?? DEFAULT_GRID_SIZE;
  const snapToGrid = options.snapToGrid ?? true;
  const minW = Math.min(MIN_WIDGET_WIDTH, canvas.width);
  const minH = Math.min(MIN_WIDGET_HEIGHT, canvas.height);

  let left = initial.x;
  let top = initial.y;
  let right = initial.x + initial.width;
  let bottom = initial.y + initial.height;

  const snapIfNeeded = (val: number) => (snapToGrid ? snapValue(val, gridSize) : Math.round(val));

  if (handle.includes('e')) {
    right = clampNumber(snapIfNeeded(right + deltaX), left + minW, canvas.width);
  }
  if (handle.includes('w')) {
    left = clampNumber(snapIfNeeded(left + deltaX), 0, right - minW);
  }
  if (handle.includes('s')) {
    bottom = clampNumber(snapIfNeeded(bottom + deltaY), top + minH, canvas.height);
  }
  if (handle.includes('n')) {
    top = clampNumber(snapIfNeeded(top + deltaY), 0, bottom - minH);
  }

  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.max(minW, Math.round(right - left)),
    height: Math.max(minH, Math.round(bottom - top)),
  };
}

/**
 * 计算组件图层顺序调整后的 zIndex（约束在 [-10000, 10000] 内）。
 */
export function computeUpdatedZIndex(
  widgets: readonly DashboardWidget[],
  targetId: string,
  action: 'front' | 'back' | 'forward' | 'backward',
): number | null {
  const target = widgets.find(w => w.id === targetId);
  if (!target) return null;
  const others = widgets.filter(w => w.id !== targetId);
  if (!others.length) return target.layout.zIndex;

  if (action === 'front') {
    const maxZ = Math.max(...others.map(w => w.layout.zIndex));
    return clampNumber(Math.max(target.layout.zIndex, maxZ + 1), -10000, 10000);
  }
  if (action === 'back') {
    const minZ = Math.min(...others.map(w => w.layout.zIndex));
    return clampNumber(Math.min(target.layout.zIndex, minZ - 1), -10000, 10000);
  }
  if (action === 'forward') {
    return clampNumber(target.layout.zIndex + 1, -10000, 10000);
  }
  return clampNumber(target.layout.zIndex - 1, -10000, 10000);
}
