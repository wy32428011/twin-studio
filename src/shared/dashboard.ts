import { z } from 'zod';
import { DASHBOARD_THEME_IDS, DEFAULT_DASHBOARD_THEME, type DashboardThemeId } from './dashboard-themes';
import { JsonValueSchema } from './schema';
import { getDashboardDefinitionByType, validateProps } from '../ui/dashboard/registry';

export const MAX_DASHBOARD_PAGES = 24;
export const MAX_PAGE_LAYER_OVERRIDES = 256;

const Id = z.string().uuid();
const Label = z.string().trim().min(1).max(200);
const ShortId = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/).refine(value => !['constructor', 'prototype', '__proto__'].includes(value.toLowerCase()), '不能使用保留字段名');
const finite = z.number().finite();
const JsonObject = z.record(ShortId, JsonValueSchema);
const safePath = z.string().min(1).max(300).refine(value => {
  const input = value.startsWith('$.') ? value.slice(2) : value;
  if (input.startsWith('/') && /~(?:[^01]|$)/.test(input)) return false;
  const parts = input.startsWith('/') ? input.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~')) : input.replace(/\[(\d+)\]/g, '.$1').split('.');
  return parts.length <= 32 && parts.every(part => !!part && !/[\u0000-\u001f]/.test(part) && !['constructor', 'prototype', '__proto__'].includes(part.toLowerCase()));
}, '字段路径无效或不安全');

export const DashboardValueSourceSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('literal'), value: JsonValueSchema }).strict(),
  z.object({ source: z.literal('event'), path: safePath }).strict(),
  z.object({ source: z.literal('variable'), path: safePath }).strict(),
]);
export type DashboardValueSource = z.infer<typeof DashboardValueSourceSchema>;

export type DashboardCondition =
  | { type: 'and'; conditions: DashboardCondition[] }
  | { type: 'or'; conditions: DashboardCondition[] }
  | { type: 'not'; condition: DashboardCondition }
  | { type: 'compare'; operator: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'exists' | 'in'; left: DashboardValueSource; right?: DashboardValueSource };
export const DashboardConditionSchema: z.ZodType<DashboardCondition> = z.lazy(() => z.union([
  z.object({ type: z.literal('and'), conditions: z.array(DashboardConditionSchema).min(1).max(20) }).strict(),
  z.object({ type: z.literal('or'), conditions: z.array(DashboardConditionSchema).min(1).max(20) }).strict(),
  z.object({ type: z.literal('not'), condition: DashboardConditionSchema }).strict(),
  z.object({ type: z.literal('compare'), operator: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'exists', 'in']), left: DashboardValueSourceSchema, right: DashboardValueSourceSchema.optional() }).strict().refine(value => value.operator === 'exists' || value.right !== undefined, '比较条件缺少右值'),
]));

const TargetRef = z.union([z.string().min(1).max(300), DashboardValueSourceSchema]);
const BoolOrSource = z.union([z.boolean(), DashboardValueSourceSchema]);
const TimestampOrSource = z.union([z.number().int().safe(), DashboardValueSourceSchema]);

export const DashboardActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('show'), widgetId: Id }).strict(),
  z.object({ type: z.literal('hide'), widgetId: Id }).strict(),
  z.object({ type: z.literal('toggle'), widgetId: Id }).strict(),
  z.object({ type: z.literal('activatePanel'), widgetId: Id }).strict(),
  z.object({ type: z.literal('openOverlay'), widgetId: Id }).strict(),
  z.object({ type: z.literal('closeOverlay'), widgetId: Id }).strict(),
  z.object({ type: z.literal('showGroup'), groupId: Id }).strict(),
  z.object({ type: z.literal('hideGroup'), groupId: Id }).strict(),
  z.object({ type: z.literal('resetVisibility') }).strict(),
  z.object({ type: z.literal('setVariable'), name: ShortId, value: DashboardValueSourceSchema }).strict(),
  z.object({ type: z.literal('focusEntity'), entityId: TargetRef, durationMs: finite.min(0).max(10_000).optional() }).strict(),
  z.object({ type: z.literal('switchRegionView'), regionId: TargetRef }).strict(),
  z.object({ type: z.literal('setLayerVisibility'), folderId: TargetRef, visible: BoolOrSource }).strict(),
  z.object({ type: z.literal('controlPatrol'), command: z.enum(['start', 'pause', 'stop', 'toggle', 'seek']), routeId: z.string().min(1).max(300).optional(), progress: finite.min(0).max(1).optional() }).strict(),
  z.object({ type: z.literal('highlightEntity'), entityId: TargetRef.nullable(), level: z.enum(['none', 'selected', 'info', 'warning', 'alarm']).optional() }).strict(),
  z.object({ type: z.literal('seekTime'), timeUtcMs: TimestampOrSource, play: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('controlSimulation'), command: z.enum(['start', 'pause', 'resume', 'step', 'reset', 'setSpeed', 'triggerFault']), speed: finite.min(0.1).max(100).optional(), faultId: z.string().min(1).max(200).optional() }).strict(),
  z.object({ type: z.literal('switchPage'), pageId: TargetRef, applyScenePreset: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('switchDashboard'), dashboardId: TargetRef, pageId: TargetRef.optional(), regionId: TargetRef.optional() }).strict(),
]);
export type DashboardAction = z.infer<typeof DashboardActionSchema>;

export const DashboardRuleSchema = z.object({
  id: Id, sourceWidgetId: Id, enabled: z.boolean(), event: z.enum(['click', 'select', 'change', 'close', 'retry', 'selectDevice', 'layerChange', 'selectFeature', 'selectPoint', 'selectCluster', 'playingChange', 'queryChange', 'filterChange']),
  when: DashboardConditionSchema.optional(), actions: z.array(DashboardActionSchema).min(1).max(32),
}).strict();
export const DashboardGroupSchema = z.object({
  id: Id, name: Label, parentId: Id.optional(), initialVisible: z.boolean(),
  mode: z.enum(['normal', 'exclusive']).optional(), defaultActiveWidgetId: Id.optional(),
}).strict();
export const DashboardLayoutSchema = z.object({
  x: finite.min(0).max(100_000), y: finite.min(0).max(100_000),
  width: finite.min(1).max(100_000), height: finite.min(1).max(100_000),
  zIndex: z.number().int().min(-10000).max(10000), locked: z.boolean(),
}).strict();
export const DashboardStyleSchema = z.object({
  opacity: finite.min(0).max(1).optional(), blur: finite.min(0).max(40).optional(),
  radius: finite.min(0).max(128).optional(), border: z.boolean().optional(),
  themeId: z.enum(DASHBOARD_THEME_IDS).optional(),
}).strict();
export const DashboardSourceSchema = z.object({
  id: Id, name: Label, kind: z.enum(['static', 'desktop-mqtt', 'desktop-history', 'platform-query']),
  referenceId: z.string().min(1).max(300).optional(),
}).strict();
export const DashboardQuerySchema = z.object({
  id: Id, name: Label, sourceId: Id, shape: z.enum(['scalar', 'rows', 'series', 'graph', 'tree', 'geo', 'sceneRef', 'mediaRef']),
  mode: z.enum(['static', 'live', 'history']),
  staticValue: JsonValueSchema.optional(),
  fieldPath: safePath.optional(),
  params: z.object({
    sceneId: Id.optional(), bindingId: Id.optional(), deviceId: z.string().min(1).max(300).optional(),
    fieldPath: safePath.optional(), startUtcMs: z.number().int().safe().optional(), endUtcMsExclusive: z.number().int().safe().optional(),
  }).strict().optional(),
  refreshMs: z.number().int().min(250).max(86_400_000).optional(),
  ttlMs: z.number().int().min(1000).max(86_400_000).nullable().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.mode === 'static' && value.staticValue === undefined) ctx.addIssue({ code: 'custom', path: ['staticValue'], message: '静态查询必须提供数据' });
  if (value.mode !== 'static' && value.staticValue !== undefined) ctx.addIssue({ code: 'custom', path: ['staticValue'], message: '非静态查询不能保存静态回退数据' });
});
export const DashboardBindingSchema = z.object({ queryId: Id, fieldPath: safePath.optional() }).strict();
export const DashboardLayerVisibilitySchema = z.record(Id, z.boolean()).refine(
  value => Object.keys(value).length <= MAX_PAGE_LAYER_OVERRIDES,
  '图层显隐预设数量超出上限',
);
export const DashboardPageSchema = z.object({
  id: Id,
  name: Label,
  order: z.number().int().min(0).max(10_000),
  icon: z.string().trim().min(1).max(64).optional(),
  description: z.string().trim().max(300).optional(),
  entryRegionViewId: Id.optional(),
  layerVisibility: DashboardLayerVisibilitySchema.optional(),
}).strict();
export const DashboardSceneBindingSchema = z.object({
  sceneId: Id.optional(),
  entryRegionViewId: Id.optional(),
  layerVisibility: DashboardLayerVisibilitySchema.optional(),
  groupName: z.string().trim().min(1).max(80).optional(),
  displayOrder: z.number().int().min(0).max(10_000).optional(),
}).strict();
export const DashboardWidgetSchema = z.object({
  id: Id, type: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/), variant: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/), componentVersion: z.number().int().min(1).max(1000),
  name: Label, groupId: Id.optional(), pageId: Id.nullable().optional(), layout: DashboardLayoutSchema,
  visibility: z.object({ initialVisible: z.boolean(), visibleWhen: DashboardConditionSchema.optional(), hiddenLayout: z.enum(['remove', 'placeholder']) }).strict(),
  props: JsonObject, styleOverrides: DashboardStyleSchema, bindings: z.record(ShortId, DashboardBindingSchema),
}).strict();
export const DashboardVariableSchema = z.object({ name: ShortId, label: Label, valueType: z.enum(['string', 'number', 'boolean']), defaultValue: z.union([z.string().max(1000), finite, z.boolean(), z.null()]) }).strict().superRefine((value, ctx) => {
  if (value.defaultValue !== null && typeof value.defaultValue !== value.valueType) ctx.addIssue({ code: 'custom', path: ['defaultValue'], message: '变量默认值与类型不一致' });
});

export const DashboardDocumentSchema = z.object({
  format: z.literal('twin-studio/dashboard'), schemaVersion: z.literal(1), dashboardId: Id, projectId: Id,
  revision: z.number().int().nonnegative().safe(), name: Label,
  canvas: z.object({ width: z.number().int().min(320).max(16384), height: z.number().int().min(180).max(16384), fit: z.enum(['contain', 'cover']), background: z.string().regex(/^#[0-9a-f]{6}$/i) }).strict(),
  appearance: z.object({ themeId: z.enum(DASHBOARD_THEME_IDS), motion: z.boolean(), transparency: z.boolean() }).strict(),
  pages: z.array(DashboardPageSchema).max(MAX_DASHBOARD_PAGES).optional(),
  defaultPageId: Id.optional(),
  sceneBinding: DashboardSceneBindingSchema.optional(),
  variables: z.array(DashboardVariableSchema).max(100), groups: z.array(DashboardGroupSchema).max(200), sources: z.array(DashboardSourceSchema).max(100), queries: z.array(DashboardQuerySchema).max(500), widgets: z.array(DashboardWidgetSchema).max(1000), rules: z.array(DashboardRuleSchema).max(2000),
}).strict().superRefine((doc, ctx) => {
  const unique = (items: readonly string[], label: string) => { if (new Set(items).size !== items.length) ctx.addIssue({ code: 'custom', message: `${label} ID 重复` }); };
  const pageList = doc.pages ?? [];
  unique(doc.widgets.map(item => item.id), '组件'); unique(doc.groups.map(item => item.id), '组件组'); unique(doc.sources.map(item => item.id), '数据源'); unique(doc.queries.map(item => item.id), '查询'); unique(doc.rules.map(item => item.id), '联动规则'); unique(doc.variables.map(item => item.name), '变量');
  if (new Set(pageList.map(item => item.id.toLowerCase())).size !== pageList.length) {
    ctx.addIssue({ code: 'custom', path: ['pages'], message: '页面 ID 重复' });
  }
  const pages = new Map(pageList.map(item => [item.id, item]));
  if (doc.defaultPageId !== undefined && !pages.has(doc.defaultPageId)) {
    ctx.addIssue({ code: 'custom', path: ['defaultPageId'], message: '默认页面不存在于当前大屏页面列表中' });
  }
  const widgets = new Map(doc.widgets.map(item => [item.id, item]));
  const groups = new Map(doc.groups.map(item => [item.id, item]));
  const sources = new Map(doc.sources.map(item => [item.id, item]));
  const queries = new Set(doc.queries.map(item => item.id));
  const variables = new Set(doc.variables.map(item => item.name));
  for (const query of doc.queries) {
    const source = sources.get(query.sourceId);
    if (!source) ctx.addIssue({ code: 'custom', message: `查询 ${query.name} 的数据源不存在` });
    else if ((query.mode === 'static') !== (source.kind === 'static')) ctx.addIssue({ code: 'custom', message: `查询 ${query.name} 的模式与数据源不匹配` });
  }
  for (const widget of doc.widgets) {
    if (widget.groupId && !groups.has(widget.groupId)) ctx.addIssue({ code: 'custom', message: `组件 ${widget.name} 的分组不存在` });
    if (widget.pageId !== undefined && widget.pageId !== null && !pages.has(widget.pageId)) {
      ctx.addIssue({ code: 'custom', message: `组件 ${widget.name} 所属页面不存在` });
    }
    const definition = getDashboardDefinitionByType(widget.type, widget.variant);
    if (!definition || widget.componentVersion !== 1) {
      ctx.addIssue({ code: 'custom', message: `组件 ${widget.name} 的类型或版本不受支持，不能覆盖保存` });
    } else {
      for (const issue of validateProps(widget.type, widget.variant, widget.props)) ctx.addIssue({ code: 'custom', message: `组件 ${widget.name}：${issue.message}` });
      for (const slot of Object.keys(widget.bindings)) if (!definition.dataSlots.some(item => item.id === slot)) ctx.addIssue({ code: 'custom', message: `组件 ${widget.name} 的数据槽 ${slot} 不存在` });
    }
    for (const binding of Object.values(widget.bindings)) if (!queries.has(binding.queryId)) ctx.addIssue({ code: 'custom', message: `组件 ${widget.name} 的查询不存在` });
  }
  for (const group of doc.groups) {
    const visited = new Set([group.id]); let parent = group.parentId;
    while (parent) { if (visited.has(parent) || !groups.has(parent)) { ctx.addIssue({ code: 'custom', message: `组件组 ${group.name} 的父组不存在或形成循环` }); break; } visited.add(parent); parent = groups.get(parent)?.parentId; }
    if (group.defaultActiveWidgetId && (group.mode !== 'exclusive' || widgets.get(group.defaultActiveWidgetId)?.groupId !== group.id)) ctx.addIssue({ code: 'custom', message: `组件组 ${group.name} 的默认面板无效` });
  }
  for (const rule of doc.rules) {
    if (!widgets.has(rule.sourceWidgetId)) ctx.addIssue({ code: 'custom', message: '联动规则来源组件不存在' });
    for (const action of rule.actions) {
      if ('widgetId' in action && !widgets.has(action.widgetId)) ctx.addIssue({ code: 'custom', message: '联动目标组件不存在' });
      if ('groupId' in action && !groups.has(action.groupId)) ctx.addIssue({ code: 'custom', message: '联动目标组件组不存在' });
      if (action.type === 'activatePanel') { const target = widgets.get(action.widgetId); if (!target?.groupId || groups.get(target.groupId)?.mode !== 'exclusive') ctx.addIssue({ code: 'custom', message: '互斥面板必须属于互斥组' }); }
      if (action.type === 'setVariable' && !variables.has(action.name)) ctx.addIssue({ code: 'custom', message: `联动变量 ${action.name} 不存在` });
      if (action.type === 'switchPage' && typeof action.pageId === 'string' && !pages.has(action.pageId)) {
        ctx.addIssue({ code: 'custom', message: '联动切换目标页面不存在' });
      }
    }
  }
});

export type DashboardDocument = z.infer<typeof DashboardDocumentSchema>;
export type DashboardWidget = z.infer<typeof DashboardWidgetSchema>;
export type DashboardGroup = z.infer<typeof DashboardGroupSchema>;
export type DashboardPage = z.infer<typeof DashboardPageSchema>;
export type DashboardSceneBinding = z.infer<typeof DashboardSceneBindingSchema>;
export type DashboardLayerVisibility = z.infer<typeof DashboardLayerVisibilitySchema>;
export type DashboardRule = z.infer<typeof DashboardRuleSchema>;
export type DashboardQuery = z.infer<typeof DashboardQuerySchema>;
export type DashboardSource = z.infer<typeof DashboardSourceSchema>;
export interface DashboardSummary { dashboardId: string; name: string; revision: number }

export interface DashboardNavItem {
  dashboardId: string;
  name: string;
  revision?: number;
  themeId?: DashboardThemeId;
  compatibilityMode?: 'strict-static' | 'scene-linked';
  role?: 'primary' | 'panel';
  sceneId?: string;
  groupName?: string;
  displayOrder?: number;
}

export interface DashboardSwitchTarget {
  dashboardId: string;
  pageId?: string;
  regionId?: string;
}

export interface DashboardOverlayNavigationProps {
  dashboards?: readonly DashboardNavItem[];
  initialPageId?: string | null;
  onActivePageChange?: (pageId: string | null) => void;
  onSwitchDashboard?: (target: DashboardSwitchTarget) => void;
  showNavigationDock?: boolean;
}

export interface ResolvedDashboardScenePreset {
  sceneId: string | null;
  entryRegionViewId: string | null;
  layerVisibility: Record<string, boolean>;
}

export function getOrderedDashboardPages(doc: Pick<DashboardDocument, 'pages'>): DashboardPage[] {
  const list = doc.pages;
  if (!list || list.length === 0) return [];
  return [...list].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export function resolveInitialDashboardPageId(
  doc: Pick<DashboardDocument, 'pages' | 'defaultPageId'>,
  requestedPageId?: string | null,
): string | null {
  const ordered = getOrderedDashboardPages(doc);
  if (ordered.length === 0) return null;
  if (requestedPageId) {
    const requested = requestedPageId.trim().toLowerCase();
    const matched = ordered.find(page => page.id.toLowerCase() === requested);
    if (matched) return matched.id;
  }
  if (doc.defaultPageId) {
    const fallback = ordered.find(page => page.id === doc.defaultPageId);
    if (fallback) return fallback.id;
  }
  return ordered[0].id;
}

export function isMasterWidget(widget: Pick<DashboardWidget, 'pageId'>): boolean {
  return widget.pageId === undefined || widget.pageId === null;
}

export function isWidgetOnPage(
  widget: Pick<DashboardWidget, 'pageId'>,
  activePageId: string | null | undefined,
): boolean {
  if (!activePageId) return true;
  if (widget.pageId === undefined || widget.pageId === null) return true;
  return widget.pageId === activePageId;
}

export function resolveDashboardPageScenePreset(
  doc: Pick<DashboardDocument, 'pages' | 'sceneBinding'>,
  pageId?: string | null,
  explicitRegionId?: string | null,
): ResolvedDashboardScenePreset {
  const page = pageId ? doc.pages?.find(item => item.id === pageId) ?? null : null;
  const trimmedExplicit = typeof explicitRegionId === 'string' && explicitRegionId.trim() ? explicitRegionId.trim() : null;
  return {
    sceneId: doc.sceneBinding?.sceneId ?? null,
    entryRegionViewId: trimmedExplicit ?? page?.entryRegionViewId ?? doc.sceneBinding?.entryRegionViewId ?? null,
    layerVisibility: {
      ...(doc.sceneBinding?.layerVisibility ?? {}),
      ...(page?.layerVisibility ?? {}),
    },
  };
}

export function createEmptyDashboard(projectId: string, dashboardId: string, name: string): DashboardDocument {
  return DashboardDocumentSchema.parse({ format: 'twin-studio/dashboard', schemaVersion: 1, dashboardId, projectId, revision: 0, name, canvas: { width: 1920, height: 1080, fit: 'contain', background: '#20384e' }, appearance: { themeId: DEFAULT_DASHBOARD_THEME, motion: true, transparency: true }, variables: [], groups: [], sources: [], queries: [], widgets: [], rules: [] });
}
