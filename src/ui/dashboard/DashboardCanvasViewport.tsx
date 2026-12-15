import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEventHandler,
  type PointerEvent as ReactPointerEvent,
  type PointerEventHandler,
  type ReactNode,
  type RefObject,
} from 'react';
import type { DashboardDocument } from '../../shared/dashboard';

export interface DashboardViewportScaleMetrics {
  effectiveScale: number;
  fitScale: number;
  isFit: boolean;
}

interface Props {
  canvas: DashboardDocument['canvas'];
  mode: 'contain' | 'cover' | 'actual';
  label: string;
  viewportRef?: RefObject<HTMLDivElement | null>;
  canvasRef?: RefObject<HTMLDivElement | null>;
  /** 编辑态手动缩放比例（例如 0.25–2.0）；未传或 null 时按 mode 智能适配视口。 */
  manualScale?: number | null;
  /** 启用编辑态视口交互：Ctrl/Cmd + 滚轮以光标为中心缩放，空格+左键或中键拖拽平移。 */
  interactiveViewport?: boolean;
  /** 滚轮缩放时请求宿主更新手动缩放比例。 */
  onManualScaleChange?: (nextScale: number | null) => void;
  /** 实时回传当前生效缩放与 Fit 测算比例，供工具栏展示百分比与渐进缩放。 */
  onScaleMetricsChange?: (metrics: DashboardViewportScaleMetrics) => void;
  /** 递增时重置平移偏移与滚动居中。 */
  resetViewTick?: number;
  /** 编辑态智能适配四周安全留白（px，避免边缘缩放手柄被裁切）；透明 HUD / cover 模式自动归零。 */
  fitPadding?: number;
  /** 编辑态背景网格开关与步长（px）。 */
  showGrid?: boolean;
  gridSize?: number;
  /** 从组件库拖入画布时的悬停高亮态。 */
  dropActive?: boolean;
  /** 透明画布底色（HUD 叠加或透视模式）。 */
  transparentCanvas?: boolean;
  /** 画布空白区域穿透指针事件（仅非隐藏组件接收交互）。 */
  passthrough?: boolean;
  /** 从组件库拖入画布进行中：在穿透画布上临时恢复指针接收以确保可拖放落点。 */
  catalogDragging?: boolean;
  onCanvasPointerDown?: PointerEventHandler<HTMLDivElement>;
  onCanvasDragOver?: DragEventHandler<HTMLDivElement>;
  onCanvasDragLeave?: DragEventHandler<HTMLDivElement>;
  onCanvasDrop?: DragEventHandler<HTMLDivElement>;
  children: ReactNode;
}

const MIN_VIEWPORT_SCALE = 0.25;
const MAX_VIEWPORT_SCALE = 2.0;

const supportsContainerScale =
  typeof CSS !== 'undefined' &&
  CSS.supports('container-type', 'size') &&
  CSS.supports('transform', 'scale(min(calc(100cqw / 1px), calc(100cqh / 1px)))');

function isTextEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

function clampScale(value: number): number {
  return Math.round(Math.min(MAX_VIEWPORT_SCALE, Math.max(MIN_VIEWPORT_SCALE, value)) * 100) / 100;
}

export function DashboardCanvasViewport({
  canvas,
  mode,
  label,
  viewportRef,
  canvasRef,
  manualScale = null,
  interactiveViewport = false,
  onManualScaleChange,
  onScaleMetricsChange,
  resetViewTick = 0,
  fitPadding = 16,
  showGrid = false,
  gridSize = 10,
  dropActive = false,
  transparentCanvas = false,
  passthrough = false,
  catalogDragging = false,
  onCanvasPointerDown,
  onCanvasDragOver,
  onCanvasDragLeave,
  onCanvasDrop,
  children,
}: Props) {
  const localViewportRef = useRef<HTMLDivElement>(null);
  const localCanvasRef = useRef<HTMLDivElement>(null);
  const host = viewportRef ?? localViewportRef;
  const innerCanvasRef = canvasRef ?? localCanvasRef;
  const { width, height, background } = canvas;

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [panOffset, setPanOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [spacePanReady, setSpacePanReady] = useState(false);
  const [isPanning, setIsPanning] = useState(false);

  const pointerInsideRef = useRef(false);
  const panOffsetRef = useRef(panOffset);
  panOffsetRef.current = panOffset;
  const onManualScaleChangeRef = useRef(onManualScaleChange);
  onManualScaleChangeRef.current = onManualScaleChange;
  const onScaleMetricsChangeRef = useRef(onScaleMetricsChange);
  onScaleMetricsChangeRef.current = onScaleMetricsChange;
  const lastReportedMetricsRef = useRef<DashboardViewportScaleMetrics | null>(null);
  const prevManualScaleRef = useRef<number | null>(manualScale);
  const pendingAnchorRef = useRef<{
    canvasX: number;
    canvasY: number;
    viewX: number;
    viewY: number;
    targetScale: number;
  } | null>(null);

  const hasManualScale = typeof manualScale === 'number' && Number.isFinite(manualScale) && manualScale > 0;
  const actual = mode === 'actual' && !hasManualScale;
  const effectivePad = interactiveViewport && !transparentCanvas && mode === 'contain' ? Math.max(0, fitPadding) : 0;

  // 始终使用 ResizeObserver 精准追踪容器可视区宽高（含侧栏折叠/展开与隐藏 tab 首次展示）
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;

    const updateFromElement = () => {
      const nextW = element.clientWidth;
      const nextH = element.clientHeight;
      if (nextW > 0 && nextH > 0) {
        setViewportSize(prev => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }));
      }
    };

    updateFromElement();
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (!entry) return;
      const nextW = element.clientWidth || Math.floor(entry.contentRect.width);
      const nextH = element.clientHeight || Math.floor(entry.contentRect.height);
      if (nextW > 0 && nextH > 0) {
        setViewportSize(prev => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }));
      }
    });
    observer.observe(element);
    window.addEventListener('resize', updateFromElement);
    document.addEventListener('visibilitychange', updateFromElement);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateFromElement);
      document.removeEventListener('visibilitychange', updateFromElement);
    };
  }, [host]);

  const hasMeasuredViewport = viewportSize.width > 0 && viewportSize.height > 0;
  const availWidth = hasMeasuredViewport ? Math.max(48, viewportSize.width - effectivePad * 2) : 0;
  const availHeight = hasMeasuredViewport ? Math.max(48, viewportSize.height - effectivePad * 2) : 0;
  const fitScale = hasMeasuredViewport
    ? Math.max(
        0.05,
        mode === 'cover' ? Math.max(availWidth / width, availHeight / height) : Math.min(availWidth / width, availHeight / height),
      )
    : 0;
  const effectiveScale = hasManualScale
    ? Math.min(2.5, Math.max(0.15, manualScale))
    : actual
      ? 1
      : fitScale > 0
        ? fitScale
        : 1;

  const effectiveScaleRef = useRef(effectiveScale);
  effectiveScaleRef.current = effectiveScale;

  // 实时回传缩放指标给宿主工具栏
  useEffect(() => {
    const callback = onScaleMetricsChangeRef.current;
    if (!callback || !hasMeasuredViewport) return;
    const next: DashboardViewportScaleMetrics = {
      effectiveScale,
      fitScale: fitScale > 0 ? fitScale : 1,
      isFit: !hasManualScale,
    };
    const prev = lastReportedMetricsRef.current;
    if (
      !prev ||
      prev.isFit !== next.isFit ||
      Math.abs(prev.effectiveScale - next.effectiveScale) > 0.0005 ||
      Math.abs(prev.fitScale - next.fitScale) > 0.0005
    ) {
      lastReportedMetricsRef.current = next;
      callback(next);
    }
  }, [effectiveScale, fitScale, hasManualScale, hasMeasuredViewport]);

  // 计算舞台与画布坐标（交互编辑态统一基于测量结果精确居中 + 滚动/平移，保证任意缩放下 getBoundingClientRect 100% 精准）
  const useMeasuredStage = (interactiveViewport || hasManualScale) && hasMeasuredViewport;
  const scaledWidth = width * effectiveScale;
  const scaledHeight = height * effectiveScale;
  const manualMargin = hasManualScale ? Math.max(effectivePad, 28) : effectivePad;
  const stageWidth = useMeasuredStage
    ? hasManualScale
      ? Math.max(viewportSize.width, Math.ceil(scaledWidth + manualMargin * 2))
      : viewportSize.width
    : 0;
  const stageHeight = useMeasuredStage
    ? hasManualScale
      ? Math.max(viewportSize.height, Math.ceil(scaledHeight + manualMargin * 2))
      : viewportSize.height
    : 0;
  const canScrollX = useMeasuredStage && stageWidth > viewportSize.width + 1;
  const canScrollY = useMeasuredStage && stageHeight > viewportSize.height + 1;
  const activePanX = canScrollX ? 0 : panOffset.x;
  const activePanY = canScrollY ? 0 : panOffset.y;
  const baseLeft = useMeasuredStage ? Math.round((stageWidth - scaledWidth) / 2) : 0;
  const baseTop = useMeasuredStage ? Math.round((stageHeight - scaledHeight) / 2) : 0;

  // 外部重置、切换至 Fit 或 Fit 模式下容器尺寸变化（如侧栏折叠/展开）时归零平移并重新居中
  useLayoutEffect(() => {
    setPanOffset(prev => (prev.x === 0 && prev.y === 0 ? prev : { x: 0, y: 0 }));
    const element = host.current;
    if (element && !hasManualScale) {
      element.scrollLeft = 0;
      element.scrollTop = 0;
    }
  }, [resetViewTick, width, height, host, hasManualScale]);

  useLayoutEffect(() => {
    if (!hasManualScale) {
      setPanOffset(prev => (prev.x === 0 && prev.y === 0 ? prev : { x: 0, y: 0 }));
    }
  }, [hasManualScale, viewportSize.width, viewportSize.height]);

  // 缩放比例变更后：优先以滚轮光标锚点稳定对齐；手动按钮/下拉放大时自动居中画布
  useLayoutEffect(() => {
    const element = host.current;
    if (!element || !useMeasuredStage) {
      prevManualScaleRef.current = manualScale;
      return;
    }

    const anchor = pendingAnchorRef.current;
    if (anchor && Math.abs(effectiveScale - anchor.targetScale) < 0.02) {
      pendingAnchorRef.current = null;
      if (canScrollX) {
        const targetStageX = baseLeft + anchor.canvasX * effectiveScale;
        element.scrollLeft = Math.max(0, Math.round(targetStageX - anchor.viewX));
      } else {
        element.scrollLeft = 0;
      }
      if (canScrollY) {
        const targetStageY = baseTop + anchor.canvasY * effectiveScale;
        element.scrollTop = Math.max(0, Math.round(targetStageY - anchor.viewY));
      } else {
        element.scrollTop = 0;
      }
      if (canScrollX || canScrollY) {
        setPanOffset(prev => ({
          x: canScrollX ? 0 : prev.x,
          y: canScrollY ? 0 : prev.y,
        }));
      }
      prevManualScaleRef.current = manualScale;
      return;
    }

    const manualChanged = prevManualScaleRef.current !== manualScale;
    prevManualScaleRef.current = manualScale;
    if (manualChanged) {
      setPanOffset({ x: 0, y: 0 });
      if (hasManualScale) {
        element.scrollLeft = canScrollX ? Math.max(0, Math.round((stageWidth - viewportSize.width) / 2)) : 0;
        element.scrollTop = canScrollY ? Math.max(0, Math.round((stageHeight - viewportSize.height) / 2)) : 0;
      } else {
        element.scrollLeft = 0;
        element.scrollTop = 0;
      }
    }
  }, [
    baseLeft,
    baseTop,
    canScrollX,
    canScrollY,
    effectiveScale,
    hasManualScale,
    host,
    manualScale,
    stageHeight,
    stageWidth,
    useMeasuredStage,
    viewportSize.height,
    viewportSize.width,
  ]);

  // Ctrl / Cmd + 滚轮缩放（必须使用 passive: false 阻止浏览器整页缩放）
  useEffect(() => {
    const element = host.current;
    if (!element || !interactiveViewport) return;

    const handleWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const onScaleChange = onManualScaleChangeRef.current;
      if (!onScaleChange) return;

      event.preventDefault();
      const canvasEl = innerCanvasRef.current;
      const currentScale = effectiveScaleRef.current;
      const direction = event.deltaY < 0 ? 1 : -1;
      const factor = Math.abs(event.deltaY) >= 80 ? 1.12 : 1.06;
      const rawNext = direction > 0 ? currentScale * factor : currentScale / factor;
      const nextScale = clampScale(rawNext);
      if (Math.abs(nextScale - currentScale) < 0.005) return;

      if (canvasEl) {
        const viewRect = element.getBoundingClientRect();
        const canvasRect = canvasEl.getBoundingClientRect();
        if (canvasRect.width > 0 && canvasRect.height > 0) {
          pendingAnchorRef.current = {
            canvasX: ((event.clientX - canvasRect.left) * width) / canvasRect.width,
            canvasY: ((event.clientY - canvasRect.top) * height) / canvasRect.height,
            viewX: event.clientX - viewRect.left,
            viewY: event.clientY - viewRect.top,
            targetScale: nextScale,
          };
        }
      }
      onScaleChange(nextScale);
    };

    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleWheel);
  }, [height, host, innerCanvasRef, interactiveViewport, width]);

  // 空格键进入拖拽平移准备态（不拦截表单输入，指针离开或窗口失焦时自动复位）
  useEffect(() => {
    if (!interactiveViewport) {
      setSpacePanReady(false);
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTextEditableTarget(event.target)) return;
      const hostEl = host.current;
      const activeInViewport = hostEl ? hostEl.contains(document.activeElement) : false;
      if (!pointerInsideRef.current && !activeInViewport) return;
      event.preventDefault();
      if (!event.repeat) setSpacePanReady(true);
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePanReady(false);
    };

    const handleBlur = () => setSpacePanReady(false);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [host, interactiveViewport]);

  // 空格 + 左键拖拽 或 中键拖拽平移视口
  const handleViewportPointerDownCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!interactiveViewport) return;
      const isMiddle = event.button === 1;
      const isSpaceLeft = event.button === 0 && spacePanReady;
      if (!isMiddle && !isSpaceLeft) return;

      const element = host.current;
      if (!element) return;

      event.preventDefault();
      event.stopPropagation();

      const startX = event.clientX;
      const startY = event.clientY;
      const startScrollLeft = element.scrollLeft;
      const startScrollTop = element.scrollTop;
      const startPan = panOffsetRef.current;
      const scrollableX = element.scrollWidth > element.clientWidth + 1;
      const scrollableY = element.scrollHeight > element.clientHeight + 1;
      const maxPanX = Math.max(120, Math.round(element.clientWidth * 0.45));
      const maxPanY = Math.max(96, Math.round(element.clientHeight * 0.45));

      setIsPanning(true);

      const handleMove = (moveEvent: PointerEvent) => {
        moveEvent.preventDefault();
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;

        if (scrollableX) {
          element.scrollLeft = startScrollLeft - dx;
        }
        if (scrollableY) {
          element.scrollTop = startScrollTop - dy;
        }
        if (!scrollableX || !scrollableY) {
          setPanOffset({
            x: scrollableX ? 0 : Math.round(Math.min(maxPanX, Math.max(-maxPanX, startPan.x + dx))),
            y: scrollableY ? 0 : Math.round(Math.min(maxPanY, Math.max(-maxPanY, startPan.y + dy))),
          });
        }
      };

      const finish = () => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        setIsPanning(false);
      };

      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    },
    [host, interactiveViewport, spacePanReady],
  );

  // 阻止 Windows 浏览器中键点击触发自动滚动图标
  const handleMouseDownCapture = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (interactiveViewport && event.button === 1) {
        event.preventDefault();
      }
    },
    [interactiveViewport],
  );

  const fallbackCssScale = supportsContainerScale
    ? `${mode === 'cover' ? 'max' : 'min'}(calc(100cqw / ${width}px), calc(100cqh / ${height}px))`
    : fitScale;

  const gridStyle = showGrid
    ? {
        backgroundImage: `linear-gradient(to right, rgba(112, 229, 246, 0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(112, 229, 246, 0.08) 1px, transparent 1px), linear-gradient(to right, rgba(112, 229, 246, 0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(112, 229, 246, 0.16) 1px, transparent 1px)`,
        backgroundSize: `${gridSize}px ${gridSize}px, ${gridSize}px ${gridSize}px, ${gridSize * 5}px ${gridSize * 5}px, ${gridSize * 5}px ${gridSize * 5}px`,
      }
    : undefined;

  const invScale = Math.min(2.6, Math.max(0.75, 1 / Math.max(effectiveScale, 0.2)));
  const canvasCssVars = {
    '--dw-canvas-scale': String(effectiveScale),
    '--dw-inv-scale': String(invScale),
  } as CSSProperties;

  const frameStyle: CSSProperties = useMeasuredStage
    ? { width: stageWidth, height: stageHeight }
    : hasManualScale
      ? { width: Math.ceil(width * effectiveScale) + 48, height: Math.ceil(height * effectiveScale) + 48 }
      : actual
        ? { width, height }
        : { containerType: 'size' };

  const canvasTransformStyle: CSSProperties = useMeasuredStage
    ? {
        left: baseLeft + activePanX,
        top: baseTop + activePanY,
        transformOrigin: 'top left',
        transform: `scale(${effectiveScale})`,
      }
    : hasManualScale
      ? {
          left: 24,
          top: 24,
          transformOrigin: 'top left',
          transform: `scale(${effectiveScale})`,
        }
      : !actual
        ? {
            left: '50%',
            top: '50%',
            transformOrigin: 'center',
            transform: `translate(-50%, -50%) scale(${hasMeasuredViewport && !supportsContainerScale ? fitScale : fallbackCssScale})`,
          }
        : {};

  return (
    <div
      ref={host}
      className={`dw-canvas-viewport${dropActive ? ' is-drop-active' : ''}${transparentCanvas ? ' is-transparent' : ''}${passthrough ? ' is-passthrough' : ''}${catalogDragging ? ' is-catalog-dragging' : ''}${interactiveViewport ? ' is-interactive' : ''}${spacePanReady ? ' is-pan-ready' : ''}${isPanning ? ' is-panning' : ''}`}
      role="region"
      aria-label={label}
      tabIndex={actual || interactiveViewport ? 0 : -1}
      data-fit={hasManualScale ? 'manual' : mode}
      data-scale={effectiveScale.toFixed(3)}
      onPointerEnter={() => {
        pointerInsideRef.current = true;
      }}
      onPointerLeave={() => {
        pointerInsideRef.current = false;
      }}
      onMouseDownCapture={handleMouseDownCapture}
      onPointerDownCapture={handleViewportPointerDownCapture}
      onDragOver={onCanvasDragOver}
      onDragLeave={onCanvasDragLeave}
      onDrop={onCanvasDrop}
    >
      <div className="dw-viewport-frame" style={frameStyle}>
        <div
          ref={innerCanvasRef}
          className="dw-canvas"
          onPointerDown={onCanvasPointerDown}
          style={{
            width,
            height,
            backgroundColor: transparentCanvas ? 'transparent' : background,
            ...gridStyle,
            ...canvasCssVars,
            ...canvasTransformStyle,
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
