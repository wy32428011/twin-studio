import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { DashboardNavItem, DashboardPage, DashboardSwitchTarget } from '../../shared/dashboard';
import './dashboard-navigation-dock.css';

export interface DashboardNavigationDockProps {
  /** 按顺序排列的多页列表（空数组表示单页大屏）。 */
  pages: readonly DashboardPage[];
  /** 当前激活子页 ID。 */
  activePageId: string | null;
  /** 切换当前大屏内的子页。 */
  onSelectPage: (pageId: string) => void;
  /** 同项目/同场景可切换大屏清单。 */
  dashboards?: readonly DashboardNavItem[];
  /** 当前激活大屏 ID。 */
  activeDashboardId: string;
  /** 当前激活大屏名称（用于折叠态胶囊兜底展示）。 */
  activeDashboardName?: string;
  /** 当前宿主 3D 场景 ID（用于优先推荐同场景大屏）。 */
  currentSceneId?: string | null;
  /** 切换到其他大屏回调。 */
  onSwitchDashboard?: (target: DashboardSwitchTarget) => void;
  /** 紧凑模式（例如分屏宽度较窄时优先折叠多屏为下拉菜单）。 */
  compact?: boolean;
  className?: string;
}

interface GroupedDashboards {
  groupLabel: string;
  items: DashboardNavItem[];
}

const SEMANTIC_PAGE_ICONS: Readonly<Record<string, string>> = {
  overview: '◈',
  home: '◈',
  dashboard: '◈',
  energy: '⚡',
  power: '⚡',
  alarm: '▲',
  alert: '▲',
  warning: '▲',
  device: '◎',
  devices: '◎',
  equipment: '◎',
  patrol: '◉',
  tour: '◉',
  monitor: '◉',
  map: '⌖',
  spatial: '⌖',
  location: '⌖',
  chart: '◫',
  trend: '◫',
  analytics: '◫',
  scene: '◇',
  '3d': '◇',
  twin: '◇',
  layers: '▤',
  list: '☰',
  table: '☰',
  log: '☰',
  logs: '☰',
  tasks: '☑',
  history: '↺',
  clock: '◔',
  control: '⊞',
  network: '✦',
  topology: '✦',
  warehouse: '▣',
  settings: '⚙',
  config: '⚙',
};

function resolvePageIconGlyph(rawIcon: string | undefined): string | null {
  const trimmed = rawIcon?.trim();
  if (!trimmed) return null;
  const mapped = SEMANTIC_PAGE_ICONS[trimmed.toLowerCase()];
  if (mapped) return mapped;
  // 未命中映射表的英文/数字标识符回退为默认激活点，避免英文单词裸露在胶囊内
  if (/^[A-Za-z0-9_.-]{2,}$/.test(trimmed)) return null;
  // 直接输入的 1–2 位符号或 emoji 原样保留
  return Array.from(trimmed).length <= 2 ? trimmed : null;
}

function compareDashboards(
  a: DashboardNavItem,
  b: DashboardNavItem,
  currentSceneId: string | null | undefined,
): number {
  const aSceneMatch = Boolean(currentSceneId && a.sceneId === currentSceneId);
  const bSceneMatch = Boolean(currentSceneId && b.sceneId === currentSceneId);
  if (aSceneMatch !== bSceneMatch) return aSceneMatch ? -1 : 1;

  const aOrder = typeof a.displayOrder === 'number' && Number.isFinite(a.displayOrder) ? a.displayOrder : Number.MAX_SAFE_INTEGER;
  const bOrder = typeof b.displayOrder === 'number' && Number.isFinite(b.displayOrder) ? b.displayOrder : Number.MAX_SAFE_INTEGER;
  if (aOrder !== bOrder) return aOrder - bOrder;

  const aPrimary = a.role === 'primary' ? 0 : 1;
  const bPrimary = b.role === 'primary' ? 0 : 1;
  if (aPrimary !== bPrimary) return aPrimary - bPrimary;

  return a.name.localeCompare(b.name, 'zh-CN');
}

function buildGroupedDashboards(
  dashboards: readonly DashboardNavItem[] | undefined,
  currentSceneId: string | null | undefined,
): { sorted: DashboardNavItem[]; groups: GroupedDashboards[] } {
  if (!dashboards || dashboards.length === 0) {
    return { sorted: [], groups: [] };
  }
  const seen = new Set<string>();
  const unique: DashboardNavItem[] = [];
  for (const item of dashboards) {
    if (!item.dashboardId || seen.has(item.dashboardId)) continue;
    seen.add(item.dashboardId);
    unique.push(item);
  }
  const sorted = [...unique].sort((a, b) => compareDashboards(a, b, currentSceneId));

  const hasExplicitGroup = sorted.some(item => Boolean(item.groupName?.trim()));
  const hasSceneMatches = Boolean(currentSceneId && sorted.some(item => item.sceneId === currentSceneId));
  const groupMap = new Map<string, DashboardNavItem[]>();

  for (const item of sorted) {
    const explicit = item.groupName?.trim();
    const label = explicit
      ? explicit
      : hasSceneMatches && currentSceneId && item.sceneId === currentSceneId
        ? '当前场景大屏'
        : hasExplicitGroup || hasSceneMatches
          ? '其他大屏'
          : '全部大屏';
    const list = groupMap.get(label);
    if (list) list.push(item);
    else groupMap.set(label, [item]);
  }

  const groups: GroupedDashboards[] = Array.from(groupMap.entries()).map(([groupLabel, items]) => ({
    groupLabel,
    items,
  }));
  return { sorted, groups };
}

/**
 * 桌面端、中台 Web 与离线 Viewer 三端共用的纯 React + CSS 液态玻璃导航坞（零 antd 依赖）。
 * 挂于 `.td-surface` 内自动继承全部 9 套大屏主题变量，仅自身接收指针事件，不阻塞底层 3D 视口穿透。
 */
export function DashboardNavigationDock({
  pages,
  activePageId,
  onSelectPage,
  dashboards,
  activeDashboardId,
  activeDashboardName,
  currentSceneId,
  onSwitchDashboard,
  compact = false,
  className = '',
}: DashboardNavigationDockProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const dockRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const { sorted: sortedDashboards, groups } = useMemo(
    () => buildGroupedDashboards(dashboards, currentSceneId),
    [dashboards, currentSceneId],
  );

  const hasPages = pages.length > 0;
  const hasMultipleDashboards = sortedDashboards.length > 1 && Boolean(onSwitchDashboard);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (dockRef.current && !dockRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const handlePageTabKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
      if (pages.length <= 1) return;
      let nextIndex: number | null = null;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % pages.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + pages.length) % pages.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = pages.length - 1;
      if (nextIndex === null) return;
      event.preventDefault();
      const target = pages[nextIndex];
      onSelectPage(target.id);
      tabRefs.current.get(target.id)?.focus();
    },
    [onSelectPage, pages],
  );

  if (!hasPages && !hasMultipleDashboards) {
    return null;
  }

  const activePage = pages.find(page => page.id === activePageId) ?? pages[0] ?? null;
  const activeDashboard =
    sortedDashboards.find(item => item.dashboardId === activeDashboardId) ?? null;
  const activeDashboardIndex = activeDashboard
    ? sortedDashboards.findIndex(item => item.dashboardId === activeDashboard.dashboardId)
    : -1;
  const displayDashboardName = activeDashboard?.name ?? activeDashboardName ?? '大屏';
  const useInlineDashboards = !compact && sortedDashboards.length <= 4 && groups.length <= 1;

  if (collapsed) {
    const collapsedText = activePage
      ? `${activePage.name}${hasMultipleDashboards ? ` · ${displayDashboardName}` : ''}`
      : displayDashboardName;
    return (
      <div className={`dw-nav-dock-anchor ${className}`.trim()}>
        <div ref={dockRef} className="dw-nav-dock is-collapsed" role="region" aria-label="大屏导航坞（已收起）">
          <button
            type="button"
            className="dw-nav-collapse-btn"
            aria-expanded="false"
            title="展开大屏导航坞"
            onClick={() => setCollapsed(false)}
          >
            <span className="dw-nav-pill-dot" aria-hidden="true" />
            <span className="dw-nav-collapsed-label">{collapsedText}</span>
            <span className="dw-nav-chevron" aria-hidden="true">
              ▴
            </span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`dw-nav-dock-anchor ${className}`.trim()}>
      <div ref={dockRef} className="dw-nav-dock" role="region" aria-label="大屏多页与多屏导航坞">
        {hasPages && (
          <div className="dw-nav-pages" role="tablist" aria-label="大屏子页切换">
            {pages.map((page, index) => {
              const isActive = page.id === (activePage?.id ?? null);
              const iconGlyph = resolvePageIconGlyph(page.icon);
              return (
                <button
                  key={page.id}
                  ref={node => {
                    if (node) tabRefs.current.set(page.id, node);
                    else tabRefs.current.delete(page.id);
                  }}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  tabIndex={isActive ? 0 : -1}
                  className={`dw-nav-pill${isActive ? ' is-active' : ''}`}
                  title={page.description || page.name}
                  onClick={() => onSelectPage(page.id)}
                  onKeyDown={event => handlePageTabKeyDown(event, index)}
                >
                  {iconGlyph ? (
                    <span className="dw-nav-pill-icon" aria-hidden="true">
                      {iconGlyph}
                    </span>
                  ) : isActive ? (
                    <span className="dw-nav-pill-dot" aria-hidden="true" />
                  ) : null}
                  <span className="dw-nav-pill-label">{page.name}</span>
                </button>
              );
            })}
          </div>
        )}

        {hasPages && hasMultipleDashboards && <span className="dw-nav-divider" aria-hidden="true" />}

        {hasMultipleDashboards && (
          <div className="dw-nav-dashboards">
            {useInlineDashboards ? (
              <div className="dw-nav-inline-dashboards" role="group" aria-label="切换大屏">
                {sortedDashboards.map(item => {
                  const isActive = item.dashboardId === activeDashboardId;
                  return (
                    <button
                      key={item.dashboardId}
                      type="button"
                      aria-pressed={isActive}
                      className={`dw-nav-pill${isActive ? ' is-active' : ''}`}
                      title={`切换到大屏「${item.name}」`}
                      onClick={() => {
                        if (!isActive) onSwitchDashboard?.({ dashboardId: item.dashboardId });
                      }}
                    >
                      <span className="dw-nav-pill-label">{item.name}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <>
                <button
                  type="button"
                  className="dw-nav-trigger"
                  aria-haspopup="listbox"
                  aria-expanded={menuOpen}
                  title="切换关联大屏"
                  onClick={() => setMenuOpen(prev => !prev)}
                >
                  <span className="dw-nav-trigger-name">{displayDashboardName}</span>
                  <span className="dw-nav-count">
                    {activeDashboardIndex >= 0 ? `${activeDashboardIndex + 1}/` : ''}
                    {sortedDashboards.length}
                  </span>
                  <span className="dw-nav-chevron" aria-hidden="true">
                    {menuOpen ? '▾' : '▴'}
                  </span>
                </button>
                {menuOpen && (
                  <div className="dw-nav-menu" role="listbox" aria-label="大屏列表">
                    {groups.map(group => (
                      <div key={group.groupLabel} className="dw-nav-menu-group">
                        <div className="dw-nav-menu-group-label">{group.groupLabel}</div>
                        {group.items.map(item => {
                          const isActive = item.dashboardId === activeDashboardId;
                          const matchesScene = Boolean(currentSceneId && item.sceneId === currentSceneId);
                          return (
                            <button
                              key={item.dashboardId}
                              type="button"
                              role="option"
                              aria-selected={isActive}
                              className={`dw-nav-menu-item${isActive ? ' is-active' : ''}`}
                              onClick={() => {
                                setMenuOpen(false);
                                if (!isActive) onSwitchDashboard?.({ dashboardId: item.dashboardId });
                              }}
                            >
                              <span className="dw-nav-menu-item-name">{item.name}</span>
                              <span className="dw-nav-menu-badges">
                                {item.role === 'primary' && <span className="dw-nav-tag is-accent">主屏</span>}
                                {matchesScene && <span className="dw-nav-tag">当前场景</span>}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        <button
          type="button"
          className="dw-nav-collapse-btn"
          aria-expanded="true"
          title="收起导航坞"
          aria-label="收起导航坞"
          onClick={() => {
            setMenuOpen(false);
            setCollapsed(true);
          }}
        >
          ▾
        </button>
      </div>
    </div>
  );
}
