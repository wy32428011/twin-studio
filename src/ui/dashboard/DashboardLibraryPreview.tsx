import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import type { DashboardDocument, DashboardWidget } from '../../shared/dashboard';
import { DashboardSurface, GlassPanel } from './components';
import {
  DASHBOARD_WIDGET_DRAG_MIME,
  DEFAULT_GRID_SIZE,
  type CanvasSize,
} from './dashboardLayout';
import {
  buildCatalogPreviewBundle,
  getCatalogDependency,
  type CatalogPreviewBundle,
} from './dashboard-preview-samples';
import { DashboardWidgetFrame } from './DashboardWidgetFrame';
import type { DashboardDefinition } from './registry';
import { dashboardThemeAttributes, getDashboardTheme } from './themes';
import { DashboardWidgetRenderer } from './widget-renderer';
import './dashboard-library-preview.css';

const THUMB_HEIGHT = 100;
const THUMB_PADDING = 10;
const DEFAULT_THUMB_WIDTH = 216;
const HOVER_OPEN_DELAY_MS = 120;
const HOVER_SWITCH_DELAY_MS = 35;
const VIEWPORT_MARGIN = 12;
const POPOVER_GAP = 12;
const STAGE_PADDING = 20;

export interface DashboardCatalogPanelProps {
  /** 已筛选后的组件定义列表（通常由外部根据 search 与 groupFilter 过滤 DASHBOARD_REGISTRY 得到）。 */
  definitions: readonly DashboardDefinition[];
  /** 分组筛选列表（例如 ['全部', ...groups]）。 */
  catalogGroups: readonly string[];
  /** 当前选中的分组。 */
  groupFilter: string;
  onGroupFilterChange: (group: string) => void;
  /** 搜索关键词。 */
  search: string;
  onSearchChange: (value: string) => void;
  /** 是否允许点击添加与拖拽到画布（例如 !disabled && doc.widgets.length < 1000）。 */
  canAdd: boolean;
  /** 当前大屏外观（9 套主题、动效、玻璃透明度），卡片与悬浮弹层严格继承。 */
  appearance: DashboardDocument['appearance'];
  /** 当前画布逻辑尺寸，用于计算组件默认落点尺寸与网格占格数。 */
  canvasSize: CanvasSize;
  /** 画布网格步长（px，默认 DEFAULT_GRID_SIZE = 10）。 */
  gridSize?: number;
  /** 点击组件卡片添加到画布。 */
  onAddWidget: (definition: DashboardDefinition) => void;
  /** 开始拖拽组件卡片回调。 */
  onDragStartWidget: (definition: DashboardDefinition, event: DragEvent<HTMLElement>) => void;
  /** 结束拖拽组件卡片回调。 */
  onDragEndWidget: () => void;
  /** 可选附加类名。 */
  className?: string;
}

interface HoverTarget {
  definition: DashboardDefinition;
  ordinal: number;
  anchorRect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
}

function captureAnchorRect(element: HTMLElement): HoverTarget['anchorRect'] {
  const rect = element.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

/** 轻量等距 3D 孪生场景示意背景（无 WebGL 上下文，跟随当前主题颜色变量）。 */
const PreviewSceneBackdrop = memo(function PreviewSceneBackdrop() {
  const uid = useId().replace(/:/g, '');
  const bgId = `dw-scene-bg-${uid}`;
  const beamId = `dw-scene-beam-${uid}`;
  return (
    <svg
      className="dw-preview-scene-svg"
      viewBox="0 0 640 360"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--td-solid, #183044)" stopOpacity="0.88" />
          <stop offset="100%" stopColor="var(--td-solid, #0e2030)" stopOpacity="0.98" />
        </linearGradient>
        <linearGradient id={beamId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="var(--td-accent, #76d5f7)" stopOpacity="0.34" />
          <stop offset="100%" stopColor="var(--td-accent, #76d5f7)" stopOpacity="0.04" />
        </linearGradient>
      </defs>
      <rect width="640" height="360" fill={`url(#${bgId})`} />
      {/* 透视地面网格 */}
      <g stroke="var(--td-accent, #76d5f7)" strokeOpacity="0.18" strokeWidth="1" fill="none">
        <path d="M320 120 L580 230 L320 340 L60 230 Z" fill={`url(#${beamId})`} />
        <path d="M125 202 L385 312 M190 175 L450 285 M255 147 L515 257" />
        <path d="M515 202 L255 312 M450 175 L190 285 M385 147 L125 257" />
      </g>
      {/* 主厂房等距体块 */}
      <g stroke="var(--td-accent, #76d5f7)" strokeOpacity="0.65" strokeWidth="1.4">
        <polygon points="220,175 305,138 390,175 305,212" fill="var(--td-accent, #76d5f7)" fillOpacity="0.22" />
        <polygon points="220,175 305,212 305,264 220,227" fill="var(--td-accent, #76d5f7)" fillOpacity="0.14" />
        <polygon points="390,175 305,212 305,264 390,227" fill="var(--td-accent, #76d5f7)" fillOpacity="0.08" />
        {/* 右侧冷机/储罐体块 */}
        <polygon points="410,192 465,168 518,192 465,216" fill="var(--td-chart-3, #199e70)" fillOpacity="0.28" />
        <polygon points="410,192 465,216 465,254 410,230" fill="var(--td-chart-3, #199e70)" fillOpacity="0.16" />
        <polygon points="518,192 465,216 465,254 518,230" fill="var(--td-chart-3, #199e70)" fillOpacity="0.1" />
        {/* 左侧能源站体块 */}
        <polygon points="130,204 176,184 222,204 176,224" fill="var(--td-chart-1, #3987e5)" fillOpacity="0.26" />
        <polygon points="130,204 176,224 176,258 130,238" fill="var(--td-chart-1, #3987e5)" fillOpacity="0.16" />
        <polygon points="222,204 176,224 176,258 222,238" fill="var(--td-chart-1, #3987e5)" fillOpacity="0.1" />
      </g>
      {/* 巡检路径虚线 */}
      <path
        d="M176 248 Q 275 292, 355 258 T 470 236"
        fill="none"
        stroke="var(--td-chart-4, #c98500)"
        strokeWidth="2.2"
        strokeDasharray="6 4"
        strokeOpacity="0.88"
      />
    </svg>
  );
});

/** 卡片列表内使用的无 WebGL 轻量三维地球预览，避免 72 项列表分配 WebGL 上下文。 */
const PreviewGlobeCard = memo(function PreviewGlobeCard({ title }: { title: string }) {
  const sphereId = `dw-globe-sphere-${useId().replace(/:/g, '')}`;
  return (
    <div className="dw-preview-globe-wrap">
      <GlassPanel title={title}>
        <svg className="dw-preview-globe-svg" viewBox="0 0 360 220" aria-hidden="true">
          <defs>
            <radialGradient id={sphereId} cx="38%" cy="32%" r="62%">
              <stop offset="0%" stopColor="var(--td-accent, #76d5f7)" stopOpacity="0.34" />
              <stop offset="68%" stopColor="var(--td-chart-1, #3987e5)" stopOpacity="0.2" />
              <stop offset="100%" stopColor="var(--td-solid, #102636)" stopOpacity="0.92" />
            </radialGradient>
          </defs>
          <circle cx="180" cy="110" r="88" fill={`url(#${sphereId})`} stroke="var(--td-accent, #76d5f7)" strokeOpacity="0.65" strokeWidth="1.5" />
          <g fill="none" stroke="var(--td-accent, #76d5f7)" strokeOpacity="0.28" strokeWidth="1">
            <ellipse cx="180" cy="110" rx="88" ry="30" />
            <ellipse cx="180" cy="110" rx="88" ry="62" />
            <ellipse cx="180" cy="110" rx="34" ry="88" />
            <ellipse cx="180" cy="110" rx="64" ry="88" />
            <line x1="92" y1="110" x2="268" y2="110" />
            <line x1="180" y1="22" x2="180" y2="198" />
          </g>
          <path
            d="M126 98 Q 162 66, 212 88 T 242 126"
            fill="none"
            stroke="var(--td-chart-4, #c98500)"
            strokeWidth="2.2"
            strokeDasharray="5 3"
          />
          <circle cx="126" cy="98" r="4.5" fill="var(--td-chart-2, #d95926)" />
          <circle cx="212" cy="88" r="5" fill="var(--td-accent, #76d5f7)" />
          <circle cx="242" cy="126" r="4" fill="var(--td-chart-3, #199e70)" />
        </svg>
      </GlassPanel>
    </div>
  );
});

/** 弹窗/抽屉组件的框内静态可视化示意（绝不调用 HTMLDialogElement.showModal() 劫持视口）。 */
const PreviewOverlayFrame = memo(function PreviewOverlayFrame({ widget }: { widget: DashboardWidget }) {
  const isDrawer = widget.variant === 'drawer';
  const title = typeof widget.props.title === 'string' && widget.props.title.trim() ? widget.props.title : widget.name;
  const content =
    typeof widget.props.content === 'string' && widget.props.content.trim()
      ? widget.props.content
      : isDrawer
        ? '侧边滑出抽屉，承载深度明细与操作。'
        : '居中模态弹窗，展示设备明细与确认操作。';

  return (
    <div className={`dw-preview-overlay-backdrop${isDrawer ? ' is-drawer' : ''}`}>
      <div className="dw-preview-overlay-card">
        <header>
          <h4>{title}</h4>
          <span className="dw-preview-overlay-close" aria-hidden="true">
            ×
          </span>
        </header>
        <p>{content}</p>
      </div>
    </div>
  );
});

const PreviewWidgetContent = memo(function PreviewWidgetContent({
  bundle,
  mode,
}: {
  bundle: CatalogPreviewBundle;
  mode: 'card' | 'hover';
}) {
  const { widget, data } = bundle;
  if (widget.type === 'dashboard-overlay') {
    return <PreviewOverlayFrame widget={widget} />;
  }
  if (widget.type === 'globe-view' && mode === 'card') {
    const title = typeof widget.props.title === 'string' && widget.props.title.trim() ? widget.props.title : widget.name;
    return <PreviewGlobeCard title={title} />;
  }
  const sceneNode: ReactNode = widget.type === 'scene-viewport' ? <PreviewSceneBackdrop /> : undefined;
  return <DashboardWidgetRenderer widget={widget} data={data} scene={sceneNode} />;
});

/**
 * 单个共享 IntersectionObserver 管理全部 72 个组件库卡片的懒渲染生命周期，
 * 避免创建 72 个独立 Observer 实例并控制 DOM 中常驻渲染数量。
 */
function useSharedVisibilityObserver(rootRef: RefObject<HTMLDivElement | null>) {
  const callbacksRef = useRef(new Map<Element, (visible: boolean) => void>());
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      callbacksRef.current.forEach(cb => cb(true));
      return;
    }
    const observer = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          const cb = callbacksRef.current.get(entry.target);
          if (cb) cb(entry.isIntersecting);
        }
      },
      {
        root: rootRef.current,
        rootMargin: '240px 0px',
        threshold: 0.01,
      },
    );
    observerRef.current = observer;
    callbacksRef.current.forEach((_cb, element) => observer.observe(element));
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [rootRef]);

  return useCallback((element: Element | null, onChange: (visible: boolean) => void) => {
    if (!element) return () => {};
    callbacksRef.current.set(element, onChange);
    if (observerRef.current) {
      observerRef.current.observe(element);
    } else if (typeof IntersectionObserver === 'undefined') {
      onChange(true);
    }
    return () => {
      callbacksRef.current.delete(element);
      observerRef.current?.unobserve(element);
    };
  }, []);
}

interface CatalogPreviewCardProps {
  definition: DashboardDefinition;
  ordinal: number;
  initialVisible: boolean;
  canAdd: boolean;
  isPreviewing: boolean;
  thumbWidth: number;
  canvasSize: CanvasSize;
  gridSize: number;
  thumbAppearance: DashboardDocument['appearance'];
  observeElement: (element: Element | null, onChange: (visible: boolean) => void) => () => void;
  onAddWidget: (definition: DashboardDefinition) => void;
  onDragStartCard: (definition: DashboardDefinition, event: DragEvent<HTMLElement>) => void;
  onDragEndCard: () => void;
  onHoverEnter: (definition: DashboardDefinition, ordinal: number, element: HTMLElement) => void;
  onHoverLeave: (key: string) => void;
  onFocusCard: (definition: DashboardDefinition, ordinal: number, element: HTMLElement) => void;
  onBlurCard: (key: string) => void;
  onPointerDownCard: () => void;
}

const CatalogPreviewCard = memo(function CatalogPreviewCard({
  definition,
  ordinal,
  initialVisible,
  canAdd,
  isPreviewing,
  thumbWidth,
  canvasSize,
  gridSize,
  thumbAppearance,
  observeElement,
  onAddWidget,
  onDragStartCard,
  onDragEndCard,
  onHoverEnter,
  onHoverLeave,
  onFocusCard,
  onBlurCard,
  onPointerDownCard,
}: CatalogPreviewCardProps) {
  const thumbRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(initialVisible);

  useEffect(() => {
    return observeElement(thumbRef.current, setVisible);
  }, [observeElement]);

  const bundle = useMemo(
    () => buildCatalogPreviewBundle(definition, canvasSize, ordinal),
    [definition, canvasSize, ordinal],
  );

  const safeGrid = gridSize > 0 ? gridSize : DEFAULT_GRID_SIZE;
  const gridCols = Math.max(1, Math.round(bundle.size.width / safeGrid));
  const gridRows = Math.max(1, Math.round(bundle.size.height / safeGrid));

  const scale = useMemo(() => {
    const innerW = Math.max(80, thumbWidth - THUMB_PADDING * 2);
    const innerH = Math.max(48, THUMB_HEIGHT - THUMB_PADDING * 2);
    return Math.min(innerW / bundle.size.width, innerH / bundle.size.height, 1);
  }, [thumbWidth, bundle.size.width, bundle.size.height]);

  const surfaceAttrs = useMemo(
    () => dashboardThemeAttributes(thumbAppearance.themeId, false, thumbAppearance.transparency),
    [thumbAppearance.themeId, thumbAppearance.transparency],
  );

  const handleMouseEnter = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      onHoverEnter(definition, ordinal, event.currentTarget);
    },
    [definition, ordinal, onHoverEnter],
  );

  const handleMouseLeave = useCallback(() => {
    onHoverLeave(bundle.key);
  }, [bundle.key, onHoverLeave]);

  const handleFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      onFocusCard(definition, ordinal, event.currentTarget);
    },
    [definition, ordinal, onFocusCard],
  );

  const handleBlur = useCallback(() => {
    onBlurCard(bundle.key);
  }, [bundle.key, onBlurCard]);

  const handleDragStart = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      onDragStartCard(definition, event);
    },
    [definition, onDragStartCard],
  );

  const handleClick = useCallback(() => {
    if (!canAdd) return;
    onAddWidget(definition);
  }, [canAdd, definition, onAddWidget]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!canAdd) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onAddWidget(definition);
      }
    },
    [canAdd, definition, onAddWidget],
  );

  return (
    <div
      role="button"
      tabIndex={canAdd ? 0 : -1}
      aria-disabled={!canAdd || undefined}
      className={`dw-catalog-item dw-catalog-card${isPreviewing ? ' is-previewing' : ''}`}
      draggable={canAdd}
      data-widget-key={bundle.key}
      title={`拖拽到画布落点，或点击添加「${definition.name}」（默认 ${bundle.size.width}×${bundle.size.height}px / ${gridCols}×${gridRows}格）`}
      onPointerDown={onPointerDownCard}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      onDragStart={handleDragStart}
      onDragEnd={onDragEndCard}
      onClick={handleClick}
    >
      <div ref={thumbRef} className="dw-card-thumb" aria-hidden="true" inert={true}>
        <div className="td-surface dw-surface dw-preview-surface" {...surfaceAttrs}>
          <div className="td-atmosphere" aria-hidden="true" />
          <div className="dw-preview-grid-bg" aria-hidden="true" />
          {visible ? (
            <div
              className="dw-preview-scale-box"
              style={{
                width: bundle.size.width,
                height: bundle.size.height,
                transform: `translate(-50%, -50%) scale(${scale})`,
              }}
            >
              <DashboardWidgetFrame widget={bundle.widget} appearance={thumbAppearance}>
                <div className="dw-widget-body">
                  <PreviewWidgetContent bundle={bundle} mode="card" />
                </div>
              </DashboardWidgetFrame>
            </div>
          ) : (
            <div className="dw-card-skeleton">
              <div className="dw-card-skeleton-box">
                <span className="dw-card-skeleton-line" />
                <span className="dw-card-skeleton-line is-short" />
              </div>
            </div>
          )}
        </div>
        <span className="dw-card-size-tag">
          {gridCols}×{gridRows}格
        </span>
      </div>

      <span className="dw-card-footer">
        <span className="dw-drag-grip" aria-hidden="true">
          ⠿
        </span>
        <span className="dw-catalog-meta">
          <span className="dw-card-title-row">
            <span className="dw-card-index">#{String(definition.id).padStart(2, '0')}</span>
            <strong>{definition.name}</strong>
          </span>
          <small>
            {definition.group} · {definition.variant}
          </small>
        </span>
        <span className="dw-catalog-plus dw-card-add-badge" aria-hidden="true">
          ＋
        </span>
      </span>
    </div>
  );
});

function DashboardHoverPreviewPopover({
  target,
  appearance,
  canvasSize,
  gridSize,
}: {
  target: HoverTarget;
  appearance: DashboardDocument['appearance'];
  canvasSize: CanvasSize;
  gridSize: number;
}) {
  const bundle = useMemo(
    () => buildCatalogPreviewBundle(target.definition, canvasSize, target.ordinal),
    [target.definition, canvasSize, target.ordinal],
  );
  const themeDetails = getDashboardTheme(appearance.themeId);
  const dependency = getCatalogDependency(target.definition.id);

  const safeGrid = gridSize > 0 ? gridSize : DEFAULT_GRID_SIZE;
  const gridCols = Math.max(1, Math.round(bundle.size.width / safeGrid));
  const gridRows = Math.max(1, Math.round(bundle.size.height / safeGrid));

  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 900;

  const maxStageW = Math.max(260, Math.min(440, viewportW - 340));
  const maxStageH = Math.max(160, Math.min(290, viewportH - 180));
  const scale = Math.min(
    (maxStageW - STAGE_PADDING * 2) / bundle.size.width,
    (maxStageH - STAGE_PADDING * 2) / bundle.size.height,
    1,
  );
  const visualW = Math.round(bundle.size.width * scale);
  const visualH = Math.round(bundle.size.height * scale);
  const stageW = Math.max(296, visualW + STAGE_PADDING * 2);
  const stageH = Math.max(148, visualH + STAGE_PADDING * 2);
  const popoverW = stageW + 24;
  const estimatedH = stageH + 112;

  const preferRight = target.anchorRect.right + POPOVER_GAP + popoverW <= viewportW - VIEWPORT_MARGIN;
  let left = preferRight
    ? target.anchorRect.right + POPOVER_GAP
    : target.anchorRect.left - popoverW - POPOVER_GAP;
  left = Math.max(VIEWPORT_MARGIN, Math.min(left, Math.max(VIEWPORT_MARGIN, viewportW - popoverW - VIEWPORT_MARGIN)));

  const centeredTop = target.anchorRect.top + target.anchorRect.height / 2 - estimatedH / 2;
  const top = Math.max(
    VIEWPORT_MARGIN,
    Math.min(centeredTop, Math.max(VIEWPORT_MARGIN, viewportH - estimatedH - VIEWPORT_MARGIN)),
  );

  const minorGridPx = Math.max(6, Math.round(safeGrid * scale));
  const majorGridPx = minorGridPx * 5;
  const scaleText = scale >= 0.995 ? '1:1 原尺寸' : `${Math.round(scale * 100)}% 比例`;

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="dw-hover-preview-portal"
      role="tooltip"
      aria-label={`${target.definition.name} 画布落点预览`}
      data-dashboard-theme={appearance.themeId}
      data-color-scheme={themeDetails.colorScheme}
      data-fixed-frame={themeDetails.fixedFrame}
      data-motion={appearance.motion ? 'full' : 'reduced'}
      data-transparency={appearance.transparency ? 'glass' : 'solid'}
      style={{
        left,
        top,
        width: popoverW,
      }}
    >
      <div className="dw-hover-header">
        <div className="dw-hover-title-group">
          <div className="dw-hover-title-line">
            <span className="dw-hover-index">#{String(target.definition.id).padStart(2, '0')}</span>
            <strong>{target.definition.name}</strong>
          </div>
          <span className="dw-hover-subtitle">{target.definition.group}</span>
        </div>
        <div className="dw-hover-metrics">
          <span className="dw-hover-chip is-accent">
            {gridCols}×{gridRows} 格
          </span>
          <span className="dw-hover-chip">
            {bundle.size.width}×{bundle.size.height} px
          </span>
          <span className="dw-hover-chip">{scaleText}</span>
        </div>
      </div>

      <div className="dw-hover-stage-frame" inert={true}>
        <DashboardSurface
          theme={appearance.themeId}
          motion={appearance.motion}
          transparency={appearance.transparency}
          className="dw-surface dw-hover-stage"
          style={{ width: stageW, height: stageH }}
        >
          <div
            className="dw-hover-grid"
            aria-hidden="true"
            style={{
              backgroundSize: `${minorGridPx}px ${minorGridPx}px, ${minorGridPx}px ${minorGridPx}px, ${majorGridPx}px ${majorGridPx}px, ${majorGridPx}px ${majorGridPx}px`,
            }}
          />
          <div
            className="dw-hover-drop-footprint"
            aria-hidden="true"
            style={{ width: visualW, height: visualH }}
          />
          <div
            className="dw-hover-widget-scaler"
            style={{
              width: bundle.size.width,
              height: bundle.size.height,
              transform: `translate(-50%, -50%) scale(${scale})`,
            }}
          >
            <DashboardWidgetFrame widget={bundle.widget} appearance={appearance}>
              <div className="dw-widget-body">
                <PreviewWidgetContent bundle={bundle} mode="hover" />
              </div>
            </DashboardWidgetFrame>
          </div>
        </DashboardSurface>
      </div>

      <div className="dw-hover-footer">
        <div className="dw-hover-footer-left">
          <code className="dw-hover-id-code">
            {target.definition.type}/{target.definition.variant}
          </code>
          <span>{themeDetails.name}</span>
          {dependency ? <span className="dw-hover-dep-tag">需：{dependency}</span> : null}
        </div>
        <span className="dw-hover-footer-hint">拖入落点 · 点击添加 · 示例数据</span>
      </div>
    </div>,
    document.body,
  );
}

/**
 * 大屏编辑器的左侧组件库面板（桌面端、中台 Web、独立预览三端共用）。
 * 结合卡片内置微缩实时预览（IntersectionObserver 懒渲染）与悬停/聚焦画布落点悬浮预览弹层。
 */
export function DashboardCatalogPanel({
  definitions,
  catalogGroups,
  groupFilter,
  onGroupFilterChange,
  search,
  onSearchChange,
  canAdd,
  appearance,
  canvasSize,
  gridSize = DEFAULT_GRID_SIZE,
  onAddWidget,
  onDragStartWidget,
  onDragEndWidget,
  className = '',
}: DashboardCatalogPanelProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [thumbWidth, setThumbWidth] = useState(DEFAULT_THUMB_WIDTH);
  const [hoverTarget, setHoverTarget] = useState<HoverTarget | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const isHoverOpenRef = useRef(false);
  const isDraggingRef = useRef(false);
  const suppressFocusUntilRef = useRef(0);

  isHoverOpenRef.current = hoverTarget !== null;

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const hideHoverNow = useCallback(() => {
    clearHoverTimer();
    setHoverTarget(null);
  }, [clearHoverTimer]);

  const scheduleHover = useCallback(
    (definition: DashboardDefinition, ordinal: number, element: HTMLElement) => {
      if (isDraggingRef.current) return;
      clearHoverTimer();
      const anchorRect = captureAnchorRect(element);
      const delay = isHoverOpenRef.current ? HOVER_SWITCH_DELAY_MS : HOVER_OPEN_DELAY_MS;
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        if (isDraggingRef.current) return;
        setHoverTarget({ definition, ordinal, anchorRect });
      }, delay);
    },
    [clearHoverTimer],
  );

  // 共享 ResizeObserver 监听卡片容器净宽，确保 210px–280px+ 任意侧栏宽度下微缩比例精准适配
  useEffect(() => {
    const listEl = listRef.current;
    if (!listEl) return;
    const measure = () => {
      const containerWidth = listEl.clientWidth;
      if (!containerWidth) return;
      const columns = containerWidth >= 420 ? 2 : 1;
      const gap = columns === 2 ? 8 : 0;
      const cardInnerWidth = Math.max(120, Math.floor((containerWidth - gap) / columns) - 16);
      setThumbWidth(prev => (Math.abs(prev - cardInnerWidth) <= 2 ? prev : cardInnerWidth));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(listEl);
    return () => observer.disconnect();
  }, []);

  // 全局退出键、窗口缩放或拖拽异常终止时确保悬浮预览立即关闭且拖拽锁复位
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hideHoverNow();
    };
    const handleResize = () => hideHoverNow();
    const handleGlobalDragEnd = () => {
      isDraggingRef.current = false;
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    window.addEventListener('dragend', handleGlobalDragEnd);
    return () => {
      clearHoverTimer();
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('dragend', handleGlobalDragEnd);
    };
  }, [clearHoverTimer, hideHoverNow]);

  // 当筛选变化导致当前悬停项不在列表时自动收起弹层
  useEffect(() => {
    if (!hoverTarget) return;
    const key = `${hoverTarget.definition.type}/${hoverTarget.definition.variant}`;
    const stillExists = definitions.some(item => `${item.type}/${item.variant}` === key);
    if (!stillExists) hideHoverNow();
  }, [definitions, hideHoverNow, hoverTarget]);

  const observeElement = useSharedVisibilityObserver(listRef);

  const thumbAppearance = useMemo<DashboardDocument['appearance']>(
    () => ({
      themeId: appearance.themeId,
      motion: false,
      transparency: appearance.transparency,
    }),
    [appearance.themeId, appearance.transparency],
  );

  const activeTheme = getDashboardTheme(appearance.themeId);

  const handlePointerDownCard = useCallback(() => {
    suppressFocusUntilRef.current = Date.now() + 450;
    hideHoverNow();
  }, [hideHoverNow]);

  const handleHoverEnter = useCallback(
    (definition: DashboardDefinition, ordinal: number, element: HTMLElement) => {
      scheduleHover(definition, ordinal, element);
    },
    [scheduleHover],
  );

  const handleHoverLeave = useCallback(
    (key: string) => {
      clearHoverTimer();
      setHoverTarget(current =>
        current && `${current.definition.type}/${current.definition.variant}` === key ? null : current,
      );
    },
    [clearHoverTimer],
  );

  const handleFocusCard = useCallback(
    (definition: DashboardDefinition, ordinal: number, element: HTMLElement) => {
      if (Date.now() < suppressFocusUntilRef.current) return;
      scheduleHover(definition, ordinal, element);
    },
    [scheduleHover],
  );

  const handleBlurCard = useCallback(
    (key: string) => {
      clearHoverTimer();
      setHoverTarget(current =>
        current && `${current.definition.type}/${current.definition.variant}` === key ? null : current,
      );
    },
    [clearHoverTimer],
  );

  const handleDragStartCard = useCallback(
    (definition: DashboardDefinition, event: DragEvent<HTMLElement>) => {
      hideHoverNow();
      if (!canAdd) {
        event.preventDefault();
        return;
      }
      isDraggingRef.current = true;
      event.dataTransfer.setData(
        DASHBOARD_WIDGET_DRAG_MIME,
        JSON.stringify({ type: definition.type, variant: definition.variant }),
      );
      event.dataTransfer.effectAllowed = 'copy';
      onDragStartWidget(definition, event);
    },
    [canAdd, hideHoverNow, onDragStartWidget],
  );

  const handleDragEndCard = useCallback(() => {
    isDraggingRef.current = false;
    onDragEndWidget();
  }, [onDragEndWidget]);

  const handleAddCard = useCallback(
    (definition: DashboardDefinition) => {
      hideHoverNow();
      onAddWidget(definition);
    },
    [hideHoverNow, onAddWidget],
  );

  const hoveredKey = hoverTarget
    ? `${hoverTarget.definition.type}/${hoverTarget.definition.variant}`
    : null;

  return (
    <section className={`dw-catalog-panel${className ? ` ${className}` : ''}`} aria-label="组件库">
      <div className="dw-section-title dw-catalog-panel-header">
        <h2 title="组件库（可拖拽到画布落点或点击添加）">组件库</h2>
        <span className="dw-catalog-panel-badges">
          <span className="dw-catalog-theme-pill" title={`预览已同步主题：${activeTheme.name}`}>
            <span className="dw-catalog-theme-dot" style={{ background: activeTheme.swatch }} aria-hidden="true" />
            <span>{activeTheme.name}</span>
          </span>
          <span className="dw-catalog-count">{definitions.length}</span>
        </span>
      </div>

      <div className="dw-catalog-search-wrap">
        <input
          aria-label="搜索组件"
          placeholder="搜索组件、编号或类型…"
          value={search}
          onChange={event => onSearchChange(event.target.value)}
        />
        {search ? (
          <button
            type="button"
            className="dw-catalog-search-clear"
            aria-label="清空搜索"
            onClick={() => onSearchChange('')}
          >
            ×
          </button>
        ) : null}
      </div>

      <div className="dw-group-chips" role="tablist" aria-label="组件分组筛选">
        {catalogGroups.map(group => (
          <button
            key={group}
            type="button"
            role="tab"
            aria-selected={groupFilter === group}
            className={`dw-group-chip${groupFilter === group ? ' is-active' : ''}`}
            onClick={() => onGroupFilterChange(group)}
          >
            {group}
          </button>
        ))}
      </div>

      <div
        ref={listRef}
        className="dw-catalog"
        onScroll={hideHoverNow}
        onMouseLeave={hideHoverNow}
      >
        {definitions.length === 0 ? (
          <div className="dw-catalog-empty" role="status">
            没有匹配的组件，请调整关键词或切换分组。
          </div>
        ) : (
          definitions.map((definition, index) => {
            const key = `${definition.type}/${definition.variant}`;
            return (
              <CatalogPreviewCard
                key={key}
                definition={definition}
                ordinal={index + 1}
                initialVisible={index < 6}
                canAdd={canAdd}
                isPreviewing={hoveredKey === key}
                thumbWidth={thumbWidth}
                canvasSize={canvasSize}
                gridSize={gridSize}
                thumbAppearance={thumbAppearance}
                observeElement={observeElement}
                onAddWidget={handleAddCard}
                onDragStartCard={handleDragStartCard}
                onDragEndCard={handleDragEndCard}
                onHoverEnter={handleHoverEnter}
                onHoverLeave={handleHoverLeave}
                onFocusCard={handleFocusCard}
                onBlurCard={handleBlurCard}
                onPointerDownCard={handlePointerDownCard}
              />
            );
          })
        )}
      </div>

      {hoverTarget ? (
        <DashboardHoverPreviewPopover
          target={hoverTarget}
          appearance={appearance}
          canvasSize={canvasSize}
          gridSize={gridSize}
        />
      ) : null}
    </section>
  );
}
