import type { DashboardDocument } from './dashboard';

export type DashboardCompatibilityMode = 'strict-static' | 'scene-linked';

/**
 * 已核实不发起资源加载、三维宿主依赖或设备控制写入的 48 项纯静态大屏组件白名单。
 * 供桌面发布预检、离线 Viewer 导出与中台校验器三处单源复用。
 */
export const SAFE_STATIC_DASHBOARD_TYPES: ReadonlySet<string> = new Set([
  'metric-card/default', 'composite-metric/default', 'status-badge/default',
  'meter/gauge', 'meter/bar', 'meter/liquid', 'meter/temperature', 'meter/battery', 'meter/signal',
  'progress-gauge/default', 'flip-number/default', 'trend-chart/single',
  'multi-series-chart/line', 'multi-series-chart/stacked-area', 'multi-series-chart/area',
  'grouped-bar-chart/grouped', 'grouped-bar-chart/bar', 'ranking-list/default',
  'pie-chart/donut', 'pie-chart/pie', 'scatter-chart/bubble', 'scatter-chart/scatter',
  'heatmap/default', 'radar-chart/default', 'funnel-chart/default', 'sankey-chart/default',
  'topology-chart/default', 'tree-chart/tree', 'tree-chart/treemap', 'status-timeline/chart',
  'distribution-chart/histogram', 'distribution-chart/boxplot', 'key-value-table/default',
  'data-table/default', 'data-table/carousel', 'alarm-counts/default', 'alarm-list/default',
  'activity-list/alarm-history', 'activity-list/operation-log', 'activity-list/tasks',
  'alarm-detail/default', 'glass-panel/default', 'dashboard-text/default', 'icon-divider/default',
  'widget-container/default', 'dashboard-overlay/dialog', 'dashboard-overlay/drawer', 'widget-state/default',
]);

/**
 * `scene-linked`（`allowSceneLink === true`）模式下在 48 项基础上额外放行的 12 项安全只读三维联动与交互筛选组件。
 */
export const SCENE_LINKED_EXTRA_DASHBOARD_TYPES: ReadonlySet<string> = new Set([
  // 3D / 空间联动（8 项）
  'scene-viewport/default',
  'spatial-layer-control/default',
  'scene-markers/device',
  'scene-markers/data-label',
  'scene-markers/alarm',
  'device-property-card/default',
  'patrol-timeline/patrol',
  'scene-chart-link/default',
  // 交互筛选 / 按钮 / 实时时钟（4 项）
  'segmented-control/default',
  'search-filter/default',
  'dashboard-button/default',
  'dashboard-clock/live',
]);

/**
 * 设备回控组件在任何只读发布/离线导出模式下均永久阻断。
 */
export const FORBIDDEN_CONTROL_DASHBOARD_TYPES: ReadonlySet<string> = new Set([
  'device-switch/default',
  'parameter-stepper/default',
]);

/**
 * 依赖三维宿主或项目多屏宿主的联动规则动作集合（纯 2D 切页 `switchPage` 不在此列）。
 */
export const SCENE_LINKED_RULE_ACTIONS: ReadonlySet<string> = new Set([
  'focusEntity',
  'switchRegionView',
  'setLayerVisibility',
  'controlPatrol',
  'highlightEntity',
  'seekTime',
  'controlSimulation',
  'switchDashboard',
]);

export function dashboardWidgetKey(type: string, variant: string): string {
  return `${type}/${variant}`;
}

export function isForbiddenControlDashboardWidget(type: string, variant: string): boolean {
  return FORBIDDEN_CONTROL_DASHBOARD_TYPES.has(dashboardWidgetKey(type, variant));
}

export function isSafeStaticDashboardWidget(type: string, variant: string): boolean {
  return SAFE_STATIC_DASHBOARD_TYPES.has(dashboardWidgetKey(type, variant));
}

export function isSceneLinkedExtraDashboardWidget(type: string, variant: string): boolean {
  return SCENE_LINKED_EXTRA_DASHBOARD_TYPES.has(dashboardWidgetKey(type, variant));
}

export function isAllowedDashboardWidget(type: string, variant: string, allowSceneLink: boolean): boolean {
  const key = dashboardWidgetKey(type, variant);
  if (FORBIDDEN_CONTROL_DASHBOARD_TYPES.has(key)) return false;
  if (SAFE_STATIC_DASHBOARD_TYPES.has(key)) return true;
  return allowSceneLink && SCENE_LINKED_EXTRA_DASHBOARD_TYPES.has(key);
}

/**
 * 判断大屏是否在文档级 `sceneBinding` 或任意子页 `pages[]` 上声明了三维场景/视角/图层绑定。
 * 纯组织元数据（`groupName` / `displayOrder`）及纯 2D 多页信息不算三维绑定。
 */
export function hasDashboardPageOrDocSceneBinding(
  doc: Pick<DashboardDocument, 'pages' | 'sceneBinding'>,
): boolean {
  const binding = doc.sceneBinding;
  if (binding) {
    if (binding.sceneId !== undefined || binding.entryRegionViewId !== undefined) return true;
    if (binding.layerVisibility && Object.keys(binding.layerVisibility).length > 0) return true;
  }
  for (const page of doc.pages ?? []) {
    if (page.entryRegionViewId !== undefined) return true;
    if (page.layerVisibility && Object.keys(page.layerVisibility).length > 0) return true;
  }
  return false;
}

export function hasSwitchDashboardAction(doc: Pick<DashboardDocument, 'rules'>): boolean {
  for (const rule of doc.rules) {
    for (const action of rule.actions) {
      if (action.type === 'switchDashboard') return true;
    }
  }
  return false;
}

export function collectDashboardReferencedSceneIds(
  doc: Pick<DashboardDocument, 'queries' | 'sceneBinding'>,
): Array<{ path: string; sceneId: string }> {
  const refs: Array<{ path: string; sceneId: string }> = [];
  if (doc.sceneBinding?.sceneId) {
    refs.push({ path: 'sceneBinding.sceneId', sceneId: doc.sceneBinding.sceneId });
  }
  for (const query of doc.queries) {
    if (query.params?.sceneId !== undefined) {
      refs.push({ path: `queries.${query.id}.params.sceneId`, sceneId: query.params.sceneId });
    }
    if (query.shape === 'sceneRef' && query.staticValue !== undefined && query.staticValue !== null) {
      if (typeof query.staticValue === 'string' && query.staticValue.trim() !== '') {
        refs.push({ path: `queries.${query.id}.staticValue`, sceneId: query.staticValue.trim() });
      } else if (typeof query.staticValue === 'object' && !Array.isArray(query.staticValue)) {
        const rawSceneId = (query.staticValue as Record<string, unknown>).sceneId;
        if (typeof rawSceneId === 'string' && rawSceneId.trim() !== '') {
          refs.push({ path: `queries.${query.id}.staticValue.sceneId`, sceneId: rawSceneId.trim() });
        }
      }
    }
  }
  return refs;
}

/**
 * 根据组件、查询、联动动作与文档/页面级 3D 绑定判定大屏兼容模式：
 * 仅含 48 项纯静态组件、静态非 `sceneRef` 查询且无 3D/跨屏联动绑定时返回 `'strict-static'`（纯 2D 多页亦归类为 `'strict-static'`）；
 * 否则返回 `'scene-linked'`。
 */
export function classifyDashboardCompatibilityMode(
  doc: Pick<DashboardDocument, 'queries' | 'widgets' | 'rules' | 'pages' | 'sceneBinding'>,
): DashboardCompatibilityMode {
  if (hasDashboardPageOrDocSceneBinding(doc)) return 'scene-linked';
  for (const query of doc.queries) {
    if (query.shape === 'sceneRef' || query.params?.sceneId !== undefined) {
      return 'scene-linked';
    }
  }
  for (const widget of doc.widgets) {
    if (SCENE_LINKED_EXTRA_DASHBOARD_TYPES.has(dashboardWidgetKey(widget.type, widget.variant))) {
      return 'scene-linked';
    }
  }
  for (const rule of doc.rules) {
    for (const action of rule.actions) {
      if (SCENE_LINKED_RULE_ACTIONS.has(action.type)) {
        return 'scene-linked';
      }
    }
  }
  return 'strict-static';
}
