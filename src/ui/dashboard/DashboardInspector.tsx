import { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  DashboardActionSchema,
  DashboardBindingSchema,
  DashboardLayoutSchema,
  DashboardPageSchema,
  DashboardRuleSchema,
  DashboardSceneBindingSchema,
  DashboardStyleSchema,
  DashboardValueSourceSchema,
  getOrderedDashboardPages,
  isMasterWidget,
  type DashboardAction,
  type DashboardCondition,
  type DashboardDocument,
  type DashboardLayerVisibility,
  type DashboardPage,
  type DashboardRule,
  type DashboardSceneBinding,
  type DashboardSummary,
  type DashboardValueSource,
  type DashboardWidget,
} from '../../shared/dashboard';
import type { SceneDocument, TwinHighlightLevel, TwinPatrolCommand, TwinSimulationControlCommand } from '../../shared/types';
import { getDashboardDefinitionByType, validateProps, type DataSlot, type JsonValue, type PropertyField } from './registry';
import { DASHBOARD_THEMES, isDashboardTheme } from './themes';
import { isSelectedDeviceQuery } from './twinSceneBridge';
import './dashboard-inspector.css';

export interface DashboardInspectorProps {
  document: DashboardDocument;
  widgetId: string | null;
  onChange: (next: DashboardDocument) => void;
  sceneDocument?: SceneDocument | null;
  /** 多页模式下当前编辑视图：'master' 为公共母版层，UUID 为具体子页，单页模式为 null。 */
  activePageId?: 'master' | string | null;
  /** 同项目可用大屏列表（供 switchDashboard 动作选择）。 */
  availableDashboards?: readonly DashboardSummary[];
  /** 切换编辑页/母版层回调（可选）。 */
  onActivePageChange?: (pageId: 'master' | string) => void;
  disabled?: boolean;
  /** 草稿无效或切换组件后尚未确认丢弃时通知宿主阻止保存。 */
  onInvalidChange?: (invalid: boolean) => void;
}

const DraftContext = createContext<{ widgetId: string; report: (key: string, invalid: boolean) => void }>({ widgetId: '', report: () => {} });

type RuleDraft = DashboardRule;
const eventLabels: Record<string, string> = { click: '点击', select: '选择', change: '变化', close: '关闭', retry: '重试', selectDevice: '选择设备', layerChange: '图层变化', selectFeature: '选择区域', selectPoint: '选择点位', selectCluster: '选择聚合', playingChange: '播放状态变化', queryChange: '搜索变化', filterChange: '筛选变化' };
const actionLabels: Record<string, string> = {
  show: '显示组件',
  hide: '隐藏组件',
  toggle: '切换组件显隐',
  showGroup: '显示组',
  hideGroup: '隐藏组',
  activatePanel: '互斥激活组件',
  setVariable: '设置变量',
  openOverlay: '打开浮层',
  closeOverlay: '关闭浮层',
  resetVisibility: '重置显隐',
  focusEntity: '聚焦三维对象',
  switchRegionView: '切换区域视角',
  setLayerVisibility: '设置图层显隐',
  controlPatrol: '控制巡检漫游',
  highlightEntity: '高亮三维对象',
  seekTime: '定位回溯时间',
  controlSimulation: '控制仿真运行',
  switchPage: '切换子页',
  switchDashboard: '切换大屏',
};
const highlightLevelLabels: Record<TwinHighlightLevel, string> = { none: '无高亮', selected: '选中', info: '提示', warning: '预警', alarm: '告警' };
const patrolCommandLabels: Record<TwinPatrolCommand, string> = { start: '开始巡检', pause: '暂停巡检', stop: '停止巡检', toggle: '切换巡检', seek: '定位进度' };
const simulationCommandLabels: Record<TwinSimulationControlCommand, string> = { start: '启动仿真', pause: '暂停仿真', resume: '继续仿真', step: '单步步进', reset: '重置仿真', setSpeed: '设置倍速', triggerFault: '触发/切换故障' };
const optionLabels: Record<string, string> = { ready: '就绪', loading: '加载中', empty: '空数据', error: '错误', success: '成功', warning: '警告', info: '提示', offline: '离线' };
const sourceLabels: Record<string, string> = { static: '静态数据', 'desktop-mqtt': '桌面端 MQTT', 'desktop-history': '桌面端历史数据', 'platform-query': '平台查询' };
const shapeLabels: Record<string, string> = { scalar: '标量', rows: '行数据', series: '序列', graph: '图', tree: '树', geo: '地理数据', sceneRef: '场景引用', mediaRef: '媒体引用' };

// 槽的声明是类型说明而非完整模式；只排除明显不兼容的查询，不假装验证数据结构。
function compatible(slot: DataSlot, shape: string): boolean {
  const s = slot.shape;
  if (/GeoFeatureCollection/.test(s)) return shape === 'geo';
  if (/宿主场景资源/.test(s)) return shape === 'sceneRef';
  if (/Array</.test(s)) return ['rows', 'series', 'graph', 'tree'].includes(shape);
  if (/^(number|boolean|string|DashboardStatus)(\s*\||$)/.test(s)) return shape === 'scalar';
  return ['scalar', 'rows', 'series', 'graph', 'tree', 'geo', 'sceneRef', 'mediaRef'].includes(shape);
}
function newId(): string { return crypto.randomUUID(); }
function sourceValid(value: DashboardValueSource, doc: DashboardDocument): boolean {
  if (!DashboardValueSourceSchema.safeParse(value).success) return false;
  if (value.source === 'literal') return true;
  // 联动执行器使用点分路径；变量路径首段必须指向当前文档中的变量。
  if (!/^[^.\[\]/]+(?:\.[^.\[\]/]+)*$/.test(value.path)) return false;
  return value.source !== 'variable' || doc.variables.some(item => item.name === value.path.split('.')[0]);
}
function conditionValid(condition: DashboardCondition | undefined, doc: DashboardDocument): boolean {
  if (!condition) return true;
  if (condition.type === 'and' || condition.type === 'or') return condition.conditions.every(item => conditionValid(item, doc));
  if (condition.type === 'not') return conditionValid(condition.condition, doc);
  if (!sourceValid(condition.left, doc) || (condition.operator !== 'exists' && (!condition.right || !sourceValid(condition.right, doc)))) return false;
  if (condition.operator === 'in' && condition.right?.source === 'literal' && !Array.isArray(condition.right.value)) return false;
  return true;
}
function ruleValid(rule: DashboardRule, doc: DashboardDocument): boolean {
  return DashboardRuleSchema.safeParse(rule).success && doc.widgets.some(item => item.id === rule.sourceWidgetId) && conditionValid(rule.when, doc) && rule.actions.every(action => actionValid(action, doc));
}
function targetRefValid(value: string | DashboardValueSource, doc: DashboardDocument): boolean {
  if (typeof value === 'string') return value.trim().length > 0 && value.length <= 300;
  return sourceValid(value, doc);
}
function actionValid(action: DashboardAction, doc: DashboardDocument): boolean {
  if (!DashboardActionSchema.safeParse(action).success) return false;
  if ('widgetId' in action) {
    const widget = doc.widgets.find(item => item.id === action.widgetId);
    return !!widget && (action.type !== 'activatePanel' || !!doc.groups.find(group => group.id === widget.groupId && group.mode === 'exclusive'));
  }
  if ('groupId' in action) return doc.groups.some(group => group.id === action.groupId);
  if (action.type === 'setVariable') {
    const variable = doc.variables.find(item => item.name === action.name);
    return !!variable && sourceValid(action.value, doc) && (action.value.source !== 'literal' || action.value.value === null || typeof action.value.value === variable.valueType);
  }
  if (action.type === 'focusEntity') return targetRefValid(action.entityId, doc);
  if (action.type === 'switchRegionView') return targetRefValid(action.regionId, doc);
  if (action.type === 'setLayerVisibility') return targetRefValid(action.folderId, doc) && (typeof action.visible === 'boolean' || sourceValid(action.visible, doc));
  if (action.type === 'highlightEntity') return action.entityId === null || targetRefValid(action.entityId, doc);
  if (action.type === 'seekTime') return typeof action.timeUtcMs === 'number' || sourceValid(action.timeUtcMs, doc);
  if (action.type === 'switchPage') {
    const pages = doc.pages ?? [];
    if (typeof action.pageId === 'string') return pages.some(page => page.id === action.pageId);
    return sourceValid(action.pageId, doc);
  }
  if (action.type === 'switchDashboard') {
    if (!targetRefValid(action.dashboardId, doc)) return false;
    if (action.pageId !== undefined && !targetRefValid(action.pageId, doc)) return false;
    if (action.regionId !== undefined && !targetRefValid(action.regionId, doc)) return false;
    return true;
  }
  return true;
}
function defaultAction(doc: DashboardDocument): DashboardAction | null {
  const target = doc.widgets[0];
  return target ? { type: 'show', widgetId: target.id } : null;
}
function createAction(
  type: string,
  doc: DashboardDocument,
  sceneDocument?: SceneDocument | null,
  availableDashboards?: readonly DashboardSummary[],
): DashboardAction | null {
  if (type === 'showGroup' || type === 'hideGroup') return doc.groups[0] ? { type, groupId: doc.groups[0].id } : null;
  if (type === 'setVariable') {
    const variable = doc.variables[0];
    return variable ? { type, name: variable.name, value: { source: 'literal', value: variable.defaultValue } } : null;
  }
  if (type === 'resetVisibility') return { type };
  if (type === 'show' || type === 'hide' || type === 'toggle' || type === 'activatePanel' || type === 'openOverlay' || type === 'closeOverlay') {
    const widget = doc.widgets.find(item => type !== 'activatePanel' || doc.groups.some(group => group.id === item.groupId && group.mode === 'exclusive'));
    return widget ? { type, widgetId: widget.id } : null;
  }
  const firstEntityId = sceneDocument?.entities.find(entity => entity.kind !== 'patrol-route')?.entityId;
  const firstRegionId = sceneDocument?.regionViews[0]?.id;
  const firstFolderId = sceneDocument?.folders[0]?.folderId;
  const firstPatrolId = sceneDocument?.entities.find(entity => entity.kind === 'patrol-route')?.entityId;
  if (type === 'focusEntity') return { type, entityId: firstEntityId ?? { source: 'event', path: 'value.id' } };
  if (type === 'switchRegionView') return { type, regionId: firstRegionId ?? { source: 'event', path: 'value' } };
  if (type === 'setLayerVisibility') return { type, folderId: firstFolderId ?? { source: 'event', path: 'value.id' }, visible: true };
  if (type === 'controlPatrol') return { type, command: 'toggle', ...(firstPatrolId ? { routeId: firstPatrolId } : {}) };
  if (type === 'highlightEntity') return { type, entityId: firstEntityId ?? { source: 'event', path: 'value.id' }, level: 'selected' };
  if (type === 'seekTime') return { type, timeUtcMs: { source: 'event', path: 'value' } };
  if (type === 'controlSimulation') return { type, command: 'start' };
  if (type === 'switchPage') {
    const orderedPages = getOrderedDashboardPages(doc);
    return orderedPages[0] ? { type, pageId: orderedPages[0].id } : null;
  }
  if (type === 'switchDashboard') {
    const other = availableDashboards?.find(item => item.dashboardId !== doc.dashboardId) ?? availableDashboards?.[0];
    return { type, dashboardId: other?.dashboardId ?? { source: 'event', path: 'value.dashboardId' } };
  }
  return null;
}

function sanitizeLayerVisibility(map: DashboardLayerVisibility | undefined): DashboardLayerVisibility | undefined {
  if (!map) return undefined;
  const entries = Object.entries(map).filter(([, value]) => typeof value === 'boolean');
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function sanitizeDashboardPage(page: DashboardPage): DashboardPage {
  const next: DashboardPage = {
    id: page.id,
    name: page.name.trim(),
    order: page.order,
  };
  const icon = page.icon?.trim();
  if (icon) next.icon = icon;
  const description = page.description?.trim();
  if (description) next.description = description;
  const entryRegionViewId = page.entryRegionViewId?.trim();
  if (entryRegionViewId) next.entryRegionViewId = entryRegionViewId;
  const layerVisibility = sanitizeLayerVisibility(page.layerVisibility);
  if (layerVisibility) next.layerVisibility = layerVisibility;
  return next;
}

function sanitizeSceneBinding(binding: DashboardSceneBinding | undefined): DashboardSceneBinding | undefined {
  if (!binding) return undefined;
  const next: DashboardSceneBinding = {};
  const sceneId = binding.sceneId?.trim();
  if (sceneId) next.sceneId = sceneId;
  const entryRegionViewId = binding.entryRegionViewId?.trim();
  if (entryRegionViewId) next.entryRegionViewId = entryRegionViewId;
  const layerVisibility = sanitizeLayerVisibility(binding.layerVisibility);
  if (layerVisibility) next.layerVisibility = layerVisibility;
  const groupName = binding.groupName?.trim();
  if (groupName) next.groupName = groupName;
  if (
    typeof binding.displayOrder === 'number' &&
    Number.isInteger(binding.displayOrder) &&
    binding.displayOrder >= 0 &&
    binding.displayOrder <= 10_000
  ) {
    next.displayOrder = binding.displayOrder;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

function DraftInput({ value, onCommit, validate, type = 'text', min, max, step, label }: { value: string; onCommit: (value: string) => void; validate: (value: string) => string | undefined; type?: string; min?: number; max?: number; step?: number | string; label: string }) {
  const [draft, setDraft] = useState(value);
  const lastCommitted = useRef(value);
  const context = useContext(DraftContext);
  const key = `${context.widgetId}:input:${label}`;
  useEffect(() => { setDraft(value); lastCommitted.current = value; }, [value]);
  const error = validate(draft);
  const commit = () => { const problem = validate(draft); context.report(key, !!problem); if (!problem && draft !== lastCommitted.current) { lastCommitted.current = draft; onCommit(draft); } };
  return <label className="td-inspector-field"><span>{label}</span><input type={type} value={draft} min={min} max={max} step={step} aria-invalid={!!error} onChange={event => { const next = event.target.value; setDraft(next); context.report(key, !!validate(next)); }} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }} />{error && <small className="td-inspector-error" role="alert">{error}</small>}</label>;
}

function PropertyEditor({ field, widget, onChange }: { field: PropertyField; widget: DashboardWidget; onChange: (props: DashboardWidget['props']) => void }) {
  const value = widget.props[field.name] ?? field.defaultValue;
  const initial = field.kind === 'json' ? JSON.stringify(value, null, 2) : value === null ? '' : String(value);
  const [draft, setDraft] = useState(initial);
  const lastCommitted = useRef(initial);
  const context = useContext(DraftContext);
  const key = `${widget.id}:prop:${field.name}`;
  useEffect(() => { setDraft(initial); lastCommitted.current = initial; }, [initial, widget.id]);
  const parse = (input: string): { value?: JsonValue; error?: string } => {
    let next: JsonValue;
    if (field.kind === 'number') {
      if (!input.trim()) { if (field.defaultValue === null) next = null; else return { error: '请输入数字' }; }
      else { next = Number(input); if (!Number.isFinite(next)) return { error: '请输入有限数字' }; }
    } else if (field.kind === 'boolean') next = input === 'true';
    else if (field.kind === 'json') { try { next = JSON.parse(input) as JsonValue; } catch { return { error: '请输入有效的 JSON' }; } }
    else next = input;
    const errors = validateProps(widget.type, widget.variant, { ...widget.props, [field.name]: next });
    return errors.length ? { error: errors.map(error => error.message).join('；') } : { value: next };
  };
  const error = parse(draft).error;
  const update = (next: string, immediate = false) => { setDraft(next); const result = parse(next); context.report(key, !!result.error); if (immediate && !result.error && result.value !== undefined) { lastCommitted.current = next; onChange({ ...widget.props, [field.name]: result.value }); } };
  const commit = () => { const result = parse(draft); context.report(key, !!result.error); if (!result.error && result.value !== undefined && draft !== lastCommitted.current) { lastCommitted.current = draft; onChange({ ...widget.props, [field.name]: result.value }); } };
  return <label className="td-inspector-field"><span>{field.label}</span>{field.kind === 'boolean' ? <select value={draft} onChange={event => update(event.target.value, true)}><option value="true">是</option><option value="false">否</option></select> : field.kind === 'select' ? <select value={draft} onChange={event => update(event.target.value, true)}>{field.options?.map(option => <option value={option} key={option}>{optionLabels[option] ?? option}</option>)}</select> : field.kind === 'json' ? <textarea value={draft} onChange={event => update(event.target.value)} onBlur={commit} aria-invalid={!!error} rows={4} /> : <input type={field.kind === 'number' ? 'number' : 'text'} value={draft} min={field.min} max={field.max} step={field.integer ? 1 : 'any'} onChange={event => update(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }} aria-invalid={!!error} />}{error && <small className="td-inspector-error" role="alert">{error}</small>}</label>;
}

function BindingEditor({ slot, widget, doc, onChange }: { slot: DataSlot; widget: DashboardWidget; doc: DashboardDocument; onChange: (bindings: DashboardWidget['bindings']) => void }) {
  const binding = widget.bindings[slot.id];
  const query = doc.queries.find(item => item.id === binding?.queryId);
  const available = doc.queries.filter(item => compatible(slot, item.shape));
  const setBinding = (id: string) => {
    const bindings = { ...widget.bindings };
    if (!id) delete bindings[slot.id];
    else if (available.some(item => item.id === id)) bindings[slot.id] = { queryId: id };
    else return;
    onChange(bindings);
  };
  return <div className="td-inspector-card"><div className="td-inspector-card-heading"><strong>{slot.label}</strong><small>{slot.required ? '必填槽' : '可选槽'}</small></div><p className="td-inspector-note">期望：{slot.shape}</p><label className="td-inspector-field"><span>绑定查询</span><select value={binding?.queryId ?? ''} onChange={event => setBinding(event.target.value)}><option value="">未绑定</option>{binding && !available.some(item => item.id === binding.queryId) && <option value={binding.queryId} disabled>引用失效或类型不兼容</option>}{available.map(item => <option key={item.id} value={item.id}>{item.name}（{shapeLabels[item.shape]}{isSelectedDeviceQuery(item) ? ' · 跟随选中 3D 设备' : ''}）</option>)}</select></label>{binding && <DraftInput key={`${widget.id}-${slot.id}-${binding.queryId}`} label="字段路径（可选）" value={binding.fieldPath ?? ''} validate={input => !input || DashboardBindingSchema.safeParse({ queryId: binding.queryId, fieldPath: input }).success ? undefined : '字段路径无效或不安全'} onCommit={input => onChange({ ...widget.bindings, [slot.id]: input ? { queryId: binding.queryId, fieldPath: input } : { queryId: binding.queryId } })} />}{query && <p className="td-inspector-note">数据形状：{shapeLabels[query.shape]}；{isSelectedDeviceQuery(query) ? '已启用动态联动：将随当前选中的 3D 实体自动解析遥测或历史查询，未绑定设备时诚实展示空状态。' : '字段路径只提取数据，不执行表达式。'}</p>}</div>;
}

type LiteralType = 'string' | 'number' | 'boolean' | 'json';
function ValueEditor({ label, value, doc, onChange, literalType = 'json', raw, setRaw }: { label: string; value: DashboardValueSource; doc: DashboardDocument; onChange: (value: DashboardValueSource) => void; literalType?: LiteralType; raw: string | undefined; setRaw: (value: string | undefined) => void }) {
  const defaultLiteral = literalType === 'string' ? '' : literalType === 'number' ? 0 : literalType === 'boolean' ? false : null;
  const text = raw ?? (value.source === 'literal' ? JSON.stringify(value.value) : '');
  return <div className="td-inspector-action"><label className="td-inspector-field"><span>{label}来源</span><select value={value.source} onChange={event => { setRaw(undefined); const source = event.target.value; onChange(source === 'literal' ? { source: 'literal', value: defaultLiteral } : source === 'variable' ? { source: 'variable', path: doc.variables[0]?.name ?? '' } : { source: 'event', path: '' }); }}><option value="literal">静态常量</option><option value="event">事件路径</option><option value="variable">变量路径</option></select></label>{value.source === 'literal' ? <label className="td-inspector-field"><span>常量（JSON{literalType !== 'json' ? `，${{ string: '文本', number: '数字', boolean: '布尔值' }[literalType]}或空值` : ''}）</span><input value={text} onChange={event => { const input = event.target.value; setRaw(input); try { const parsed: unknown = JSON.parse(input); if ((literalType === 'json' || parsed === null || typeof parsed === literalType) && DashboardValueSourceSchema.safeParse({ source: 'literal', value: parsed }).success) onChange({ source: 'literal', value: parsed as JsonValue }); } catch { /* 输入中的草稿保持可见。 */ } }} /><small className="td-inspector-note">文本请用双引号，空值填写 null；仅解析数据，不执行代码。</small></label> : <label className="td-inspector-field"><span>{value.source === 'event' ? '事件字段路径' : '变量路径'}</span><input value={value.path} aria-invalid={!sourceValid(value, doc)} onChange={event => onChange({ ...value, path: event.target.value })} /><small className="td-inspector-note">使用点号分隔；变量路径首段必须是已有变量名。</small></label>}</div>;
}
function literalDraftValid(raw: string, type: LiteralType): boolean {
  try { const value: unknown = JSON.parse(raw); return (type === 'json' || value === null || typeof value === type) && DashboardValueSourceSchema.safeParse({ source: 'literal', value }).success; } catch { return false; }
}

function TargetRefEditor({
  label,
  value,
  doc,
  options,
  optionLabel,
  onChange,
}: {
  label: string;
  value: string | DashboardValueSource;
  doc: DashboardDocument;
  options: ReadonlyArray<{ id: string; label: string }>;
  optionLabel?: string;
  onChange: (next: string | DashboardValueSource) => void;
}) {
  const mode = typeof value === 'string' ? 'literal' : value.source;
  return (
    <div className="td-inspector-action">
      <label className="td-inspector-field">
        <span>{label}来源</span>
        <select
          value={mode}
          onChange={event => {
            const nextMode = event.target.value;
            if (nextMode === 'literal') onChange(options[0]?.id ?? '');
            else if (nextMode === 'variable') onChange({ source: 'variable', path: doc.variables[0]?.name ?? '' });
            else onChange({ source: 'event', path: 'value.id' });
          }}
        >
          <option value="literal">指定目标 ID</option>
          <option value="event">事件路径</option>
          <option value="variable">变量路径</option>
        </select>
      </label>
      {typeof value === 'string' ? (
        <>
          {options.length > 0 && (
            <label className="td-inspector-field">
              <span>{optionLabel ?? `从当前场景选择${label}`}</span>
              <select
                value={options.some(opt => opt.id === value) ? value : ''}
                onChange={event => {
                  if (event.target.value) onChange(event.target.value);
                }}
              >
                <option value="">手动输入或选择…</option>
                {options.map(opt => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}（{opt.id}）
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="td-inspector-field">
            <span>{label}（文本）</span>
            <input
              value={value}
              aria-invalid={!value.trim() || value.length > 300}
              onChange={event => onChange(event.target.value)}
              onBlur={event => {
                const trimmed = event.target.value.trim();
                if (trimmed !== value) onChange(trimmed);
              }}
            />
          </label>
        </>
      ) : value.source === 'literal' ? (
        <label className="td-inspector-field">
          <span>{label}（常量值）</span>
          <input
            value={typeof value.value === 'string' ? value.value : JSON.stringify(value.value)}
            onChange={event => onChange({ source: 'literal', value: event.target.value })}
            onBlur={event => {
              const trimmed = event.target.value.trim();
              if (trimmed !== value.value) onChange({ source: 'literal', value: trimmed });
            }}
          />
        </label>
      ) : (
        <label className="td-inspector-field">
          <span>{value.source === 'event' ? '事件字段路径' : '变量路径'}</span>
          <input
            value={value.path}
            aria-invalid={!sourceValid(value, doc)}
            onChange={event => onChange({ source: value.source, path: event.target.value })}
            onBlur={event => {
              const trimmed = event.target.value.trim();
              if (trimmed !== value.path) onChange({ source: value.source, path: trimmed });
            }}
          />
          <small className="td-inspector-note">使用点号分隔；变量路径首段必须是已有变量名。</small>
        </label>
      )}
    </div>
  );
}

function RuleEditor({
  initial,
  doc,
  sceneDocument,
  availableDashboards,
  onSave,
  onCancel,
  events,
}: {
  initial: RuleDraft;
  doc: DashboardDocument;
  sceneDocument?: SceneDocument | null;
  availableDashboards?: readonly DashboardSummary[];
  onSave: (rule: DashboardRule) => void;
  onCancel: () => void;
  events: { id: DashboardRule['event']; label: string }[];
}) {
  const [rule, setRule] = useState(initial);
  const draftContext = useContext(DraftContext);
  const ruleDraftKey = `${initial.sourceWidgetId}:rule:${initial.id}`;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const setRaw = (key: string, value: string | undefined) => setDrafts(current => { const next = { ...current }; if (value === undefined) delete next[key]; else next[key] = value; return next; });
  const invalid = !ruleValid(rule, doc) || !events.some(event => event.id === rule.event) || Object.entries(drafts).some(([key, raw]) => { const index = Number(key.slice(7)); const action = key.startsWith('action-') ? rule.actions[index] : undefined; const variable = action?.type === 'setVariable' ? doc.variables.find(item => item.name === action.name) : undefined; return !literalDraftValid(raw, variable?.valueType ?? 'json'); });
  useEffect(() => { draftContext.report(ruleDraftKey, invalid); }, [invalid, ruleDraftKey]);
  const clearActionDrafts = () => setDrafts(current => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith('action-'))));
  const clearConditionDrafts = () => setDrafts(current => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith('condition-'))));
  const updateAction = (index: number, action: DashboardAction) => setRule(current => ({ ...current, actions: current.actions.map((item, i) => i === index ? action : item) }));
  const move = (index: number, delta: number) => { setRule(current => { const actions = [...current.actions]; const target = index + delta; if (target < 0 || target >= actions.length) return current; [actions[index], actions[target]] = [actions[target], actions[index]]; return { ...current, actions }; }); clearActionDrafts(); };
  const entityOptions = (sceneDocument?.entities ?? [])
    .filter(item => item.kind !== 'patrol-route')
    .map(item => ({ id: item.entityId, label: item.name }));
  const regionOptions = (sceneDocument?.regionViews ?? []).map(item => ({ id: item.id, label: item.name }));
  const folderOptions = (sceneDocument?.folders ?? []).map(item => ({ id: item.folderId, label: item.name }));
  const patrolOptions = (sceneDocument?.entities ?? [])
    .filter(item => item.kind === 'patrol-route')
    .map(item => ({ id: item.entityId, label: item.name }));
  const faultOptions = (sceneDocument?.simulation?.faults ?? []).map(item => ({
    id: item.faultId,
    label: `${item.name}（${item.code}）`,
  }));
  const pageOptions = getOrderedDashboardPages(doc).map(page => ({
    id: page.id,
    label: `${page.name}${doc.defaultPageId === page.id ? ' · 默认页' : ''}`,
  }));
  const dashboardOptions = (availableDashboards ?? []).map(item => ({
    id: item.dashboardId,
    label: item.dashboardId === doc.dashboardId ? `${item.name}（当前）` : item.name,
  }));

  return <div className="td-inspector-card td-inspector-rule"><label className="td-inspector-field"><span>触发事件</span><select value={rule.event} onChange={event => setRule({ ...rule, event: event.target.value as DashboardRule['event'] })}>{!events.some(event => event.id === rule.event) && <option value={rule.event} disabled>当前事件未声明</option>}{events.map(event => <option key={event.id} value={event.id}>{event.label}</option>)}</select></label><label className="td-inspector-check"><input type="checkbox" checked={rule.enabled} onChange={event => setRule({ ...rule, enabled: event.target.checked })} />启用规则</label><label className="td-inspector-field"><span>触发条件</span><select value={!rule.when ? 'none' : rule.when.type === 'compare' ? 'compare' : 'complex'} onChange={event => { const kind = event.target.value; clearConditionDrafts(); if (kind === 'none') { const { when: _when, ...rest } = rule; setRule(rest); } else if (kind === 'compare') setRule({ ...rule, when: { type: 'compare', operator: 'eq', left: { source: 'event', path: '' }, right: { source: 'literal', value: null } } }); }}><option value="none">无条件</option><option value="compare">单个比较条件</option>{rule.when && rule.when.type !== 'compare' && <option value="complex">复合条件（保留）</option>}</select></label>{rule.when && rule.when.type !== 'compare' && <p className="td-inspector-note">已有与、或、非复合条件将原样保留，不能在此编辑；切换条件类型会替换它。</p>}{rule.when?.type === 'compare' && <div className="td-inspector-card"><label className="td-inspector-field"><span>比较方式</span><select value={rule.when.operator} onChange={event => { if (rule.when?.type !== 'compare') return; const operator = event.target.value as Extract<DashboardCondition, { type: 'compare' }>['operator']; const condition = rule.when; if (operator === 'exists') { const { right: _right, ...rest } = condition; setRule({ ...rule, when: { ...rest, operator } }); } else setRule({ ...rule, when: { ...condition, operator, right: condition.right ?? { source: 'literal', value: operator === 'in' ? [] : null } } }); setRaw('condition-right', undefined); }}><option value="eq">等于</option><option value="ne">不等于</option><option value="gt">大于</option><option value="gte">大于或等于</option><option value="lt">小于</option><option value="lte">小于或等于</option><option value="exists">存在且非空</option><option value="in">属于数组</option></select></label><ValueEditor label="左值" value={rule.when.left} doc={doc} raw={drafts['condition-left']} setRaw={value => setRaw('condition-left', value)} onChange={value => { if (rule.when?.type === 'compare') setRule({ ...rule, when: { ...rule.when, left: value } }); }} />{rule.when.operator !== 'exists' && rule.when.right && <ValueEditor label="右值" value={rule.when.right} doc={doc} raw={drafts['condition-right']} setRaw={value => setRaw('condition-right', value)} onChange={value => { if (rule.when?.type === 'compare') setRule({ ...rule, when: { ...rule.when, right: value } }); }} />}</div>}{rule.actions.map((action, index) => {
    const variable = action.type === 'setVariable' ? doc.variables.find(item => item.name === action.name) : undefined;
    return <div className="td-inspector-action" key={index}><div className="td-inspector-card-heading"><strong>动作 {index + 1}</strong><div className="td-inspector-buttons"><button type="button" onClick={() => move(index, -1)} disabled={index === 0}>上移</button><button type="button" onClick={() => move(index, 1)} disabled={index === rule.actions.length - 1}>下移</button><button type="button" onClick={() => { setRule({ ...rule, actions: rule.actions.filter((_, i) => i !== index) }); clearActionDrafts(); }}>删除</button></div></div><label className="td-inspector-field"><span>动作类型</span><select value={action.type} onChange={event => { const next = createAction(event.target.value, doc, sceneDocument, availableDashboards); if (next) { updateAction(index, next); clearActionDrafts(); } }} >{Object.entries(actionLabels).map(([type, label]) => <option key={type} value={type} disabled={!createAction(type, doc, sceneDocument, availableDashboards) && type !== action.type}>{label}</option>)}</select></label>
      {'widgetId' in action && <label className="td-inspector-field"><span>目标组件</span><select value={action.widgetId} onChange={event => updateAction(index, { ...action, widgetId: event.target.value })}>{!doc.widgets.some(item => item.id === action.widgetId) && <option value={action.widgetId} disabled>目标已失效</option>}{doc.widgets.filter(item => action.type !== 'activatePanel' || doc.groups.some(group => group.id === item.groupId && group.mode === 'exclusive') || item.id === action.widgetId).map(item => <option key={item.id} value={item.id}>{item.name}（{item.id}）</option>)}</select></label>}
      {'groupId' in action && <label className="td-inspector-field"><span>目标组</span><select value={action.groupId} onChange={event => updateAction(index, { ...action, groupId: event.target.value })}>{!doc.groups.some(item => item.id === action.groupId) && <option value={action.groupId} disabled>目标已失效</option>}{doc.groups.map(item => <option key={item.id} value={item.id}>{item.name}（{item.id}）</option>)}</select></label>}
      {action.type === 'setVariable' && <><label className="td-inspector-field"><span>目标变量</span><select value={action.name} onChange={event => { const target = doc.variables.find(item => item.name === event.target.value); if (target) { updateAction(index, { type: 'setVariable', name: target.name, value: { source: 'literal', value: target.defaultValue } }); setRaw(`action-${index}`, undefined); } }}>{!variable && <option value={action.name} disabled>变量已失效</option>}{doc.variables.map(item => <option key={item.name} value={item.name}>{item.label}（{item.name}）</option>)}</select></label>{variable && <ValueEditor label="变量值" value={action.value} doc={doc} literalType={variable.valueType} raw={drafts[`action-${index}`]} setRaw={value => setRaw(`action-${index}`, value)} onChange={value => updateAction(index, { ...action, value })} />}</>}
      {action.type === 'focusEntity' && <>
        <TargetRefEditor label="目标对象" value={action.entityId} doc={doc} options={entityOptions} onChange={entityId => updateAction(index, { ...action, entityId })} />
        <label className="td-inspector-field"><span>聚焦时长（毫秒，0–10000，留空为默认）</span><input type="number" min={0} max={10000} value={action.durationMs ?? ''} onChange={event => {
          const raw = event.target.value.trim();
          const { durationMs: _prev, ...rest } = action;
          if (!raw) updateAction(index, rest);
          else {
            const num = Number(raw);
            if (Number.isFinite(num)) updateAction(index, { ...rest, durationMs: num });
          }
        }} /></label>
      </>}
      {action.type === 'switchRegionView' && <TargetRefEditor label="目标区域视角" value={action.regionId} doc={doc} options={regionOptions} onChange={regionId => updateAction(index, { ...action, regionId })} />}
      {action.type === 'setLayerVisibility' && <>
        <TargetRefEditor label="目标图层" value={action.folderId} doc={doc} options={folderOptions} onChange={folderId => updateAction(index, { ...action, folderId })} />
        <label className="td-inspector-field"><span>显隐值来源</span><select value={typeof action.visible === 'boolean' ? 'boolean' : action.visible.source} onChange={event => {
          const nextSource = event.target.value;
          if (nextSource === 'boolean') updateAction(index, { ...action, visible: true });
          else if (nextSource === 'variable') updateAction(index, { ...action, visible: { source: 'variable', path: doc.variables[0]?.name ?? '' } });
          else updateAction(index, { ...action, visible: { source: 'event', path: 'value.visible' } });
        }}><option value="boolean">布尔常量</option><option value="event">事件路径</option><option value="variable">变量路径</option></select></label>
        {typeof action.visible === 'boolean' ? (
          <label className="td-inspector-field"><span>图层可见</span><select value={String(action.visible)} onChange={event => updateAction(index, { ...action, visible: event.target.value === 'true' })}><option value="true">显示</option><option value="false">隐藏</option></select></label>
        ) : action.visible.source === 'literal' ? (
          <label className="td-inspector-field"><span>图层可见（常量）</span><select value={String(Boolean(action.visible.value))} onChange={event => updateAction(index, { ...action, visible: event.target.value === 'true' })}><option value="true">显示</option><option value="false">隐藏</option></select></label>
        ) : (
          <label className="td-inspector-field"><span>{action.visible.source === 'event' ? '事件字段路径' : '变量路径'}</span><input
            value={action.visible.path}
            onChange={event => updateAction(index, { ...action, visible: { source: (action.visible as { source: 'event' | 'variable'; path: string }).source, path: event.target.value } })}
            onBlur={event => {
              if (typeof action.visible === 'boolean' || action.visible.source === 'literal') return;
              const trimmed = event.target.value.trim();
              if (trimmed !== action.visible.path) {
                updateAction(index, { ...action, visible: { source: action.visible.source, path: trimmed } });
              }
            }}
          /></label>
        )}
      </>}
      {action.type === 'controlPatrol' && <>
        <label className="td-inspector-field"><span>巡检指令</span><select value={action.command} onChange={event => updateAction(index, { ...action, command: event.target.value as TwinPatrolCommand })} >{Object.entries(patrolCommandLabels).map(([cmd, lbl]) => <option key={cmd} value={cmd}>{lbl}</option>)}</select></label>
        {patrolOptions.length > 0 && <label className="td-inspector-field"><span>巡检路线（可选）</span><select value={action.routeId ?? ''} onChange={event => {
          const { routeId: _prev, ...rest } = action;
          updateAction(index, event.target.value ? { ...rest, routeId: event.target.value } : rest);
        }}><option value="">默认路线</option>{patrolOptions.map(opt => <option key={opt.id} value={opt.id}>{opt.label}（{opt.id}）</option>)}</select></label>}
        <label className="td-inspector-field"><span>路线 ID（可选）</span><input
          value={action.routeId ?? ''}
          onChange={event => {
            const val = event.target.value;
            const { routeId: _prev, ...rest } = action;
            updateAction(index, val ? { ...rest, routeId: val } : rest);
          }}
          onBlur={event => {
            const trimmed = event.target.value.trim();
            if (trimmed !== (action.routeId ?? '')) {
              const { routeId: _prev, ...rest } = action;
              updateAction(index, trimmed ? { ...rest, routeId: trimmed } : rest);
            }
          }}
        /></label>
        {action.command === 'seek' && <label className="td-inspector-field"><span>巡检进度（0–1）</span><input type="number" min={0} max={1} step={0.05} value={action.progress ?? 0} onChange={event => {
          const num = Number(event.target.value);
          if (Number.isFinite(num)) updateAction(index, { ...action, progress: num });
        }} /></label>}
      </>}
      {action.type === 'highlightEntity' && <>
        <label className="td-inspector-check"><input type="checkbox" checked={action.entityId === null} onChange={event => {
          if (event.target.checked) updateAction(index, { ...action, entityId: null });
          else updateAction(index, { ...action, entityId: entityOptions[0]?.id ?? { source: 'event', path: 'value.id' } });
        }} />清除高亮（entityId = null）</label>
        {action.entityId !== null && <TargetRefEditor label="高亮对象" value={action.entityId} doc={doc} options={entityOptions} onChange={entityId => updateAction(index, { ...action, entityId })} />}
        <label className="td-inspector-field"><span>高亮级别</span><select value={action.level ?? 'selected'} onChange={event => updateAction(index, { ...action, level: event.target.value as TwinHighlightLevel })}>{Object.entries(highlightLevelLabels).map(([lvl, lbl]) => <option key={lvl} value={lvl}>{lbl}</option>)}</select></label>
      </>}
      {action.type === 'seekTime' && <>
        <label className="td-inspector-field"><span>时间来源</span><select value={typeof action.timeUtcMs === 'number' ? 'number' : action.timeUtcMs.source} onChange={event => {
          const nextMode = event.target.value;
          if (nextMode === 'number') updateAction(index, { ...action, timeUtcMs: Date.now() });
          else if (nextMode === 'variable') updateAction(index, { ...action, timeUtcMs: { source: 'variable', path: doc.variables[0]?.name ?? '' } });
          else updateAction(index, { ...action, timeUtcMs: { source: 'event', path: 'value' } });
        }}><option value="number">指定 UTC 毫秒</option><option value="event">事件路径</option><option value="variable">变量路径</option></select></label>
        {typeof action.timeUtcMs === 'number' ? (
          <label className="td-inspector-field"><span>UTC 毫秒时间戳</span><input type="number" step={1} value={action.timeUtcMs} onChange={event => {
            const num = Number(event.target.value);
            if (Number.isSafeInteger(num)) updateAction(index, { ...action, timeUtcMs: num });
          }} /></label>
        ) : action.timeUtcMs.source === 'literal' ? (
          <label className="td-inspector-field"><span>UTC 毫秒时间戳（常量）</span><input type="number" step={1} value={typeof action.timeUtcMs.value === 'number' ? action.timeUtcMs.value : 0} onChange={event => {
            const num = Number(event.target.value);
            if (Number.isSafeInteger(num)) updateAction(index, { ...action, timeUtcMs: num });
          }} /></label>
        ) : (
          <label className="td-inspector-field"><span>{action.timeUtcMs.source === 'event' ? '事件字段路径' : '变量路径'}</span><input
            value={action.timeUtcMs.path}
            onChange={event => updateAction(index, { ...action, timeUtcMs: { source: (action.timeUtcMs as { source: 'event' | 'variable'; path: string }).source, path: event.target.value } })}
            onBlur={event => {
              if (typeof action.timeUtcMs === 'number' || action.timeUtcMs.source === 'literal') return;
              const trimmed = event.target.value.trim();
              if (trimmed !== action.timeUtcMs.path) {
                updateAction(index, { ...action, timeUtcMs: { source: action.timeUtcMs.source, path: trimmed } });
              }
            }}
          /></label>
        )}
        <label className="td-inspector-field"><span>定位后播放状态</span><select value={action.play === undefined ? '' : String(action.play)} onChange={event => {
          const { play: _prev, ...rest } = action;
          if (!event.target.value) updateAction(index, rest);
          else updateAction(index, { ...rest, play: event.target.value === 'true' });
        }}><option value="">保持不变</option><option value="true">立即播放</option><option value="false">定位后暂停</option></select></label>
      </>}
      {action.type === 'controlSimulation' && <>
        <label className="td-inspector-field"><span>仿真指令</span><select value={action.command} onChange={event => updateAction(index, { ...action, command: event.target.value as TwinSimulationControlCommand })}>{Object.entries(simulationCommandLabels).map(([cmd, lbl]) => <option key={cmd} value={cmd}>{lbl}</option>)}</select></label>
        {action.command === 'setSpeed' && <label className="td-inspector-field"><span>仿真倍速（0.1–100）</span><input type="number" min={0.1} max={100} step={0.5} value={action.speed ?? 1} onChange={event => {
          const num = Number(event.target.value);
          if (Number.isFinite(num)) updateAction(index, { ...action, speed: num });
        }} /></label>}
        {action.command === 'triggerFault' && <>
          {faultOptions.length > 0 && <label className="td-inspector-field"><span>选择仿真故障触发器</span><select value={action.faultId ?? ''} onChange={event => {
            const { faultId: _prev, ...rest } = action;
            updateAction(index, event.target.value ? { ...rest, faultId: event.target.value } : rest);
          }}><option value="">默认 / 未指定</option>{faultOptions.map(opt => <option key={opt.id} value={opt.id}>{opt.label}</option>)}</select></label>}
          <label className="td-inspector-field"><span>故障触发器 ID（可选）</span><input
            value={action.faultId ?? ''}
            onChange={event => {
              const val = event.target.value;
              const { faultId: _prev, ...rest } = action;
              updateAction(index, val ? { ...rest, faultId: val } : rest);
            }}
            onBlur={event => {
              const trimmed = event.target.value.trim();
              if (trimmed !== (action.faultId ?? '')) {
                const { faultId: _prev, ...rest } = action;
                updateAction(index, trimmed ? { ...rest, faultId: trimmed } : rest);
              }
            }}
          /></label>
          <small className="td-inspector-note">说明：triggerFault 仅携带可选 faultId，用于触发或切换场景中已配置的故障触发器。</small>
        </>}
      </>}
      {action.type === 'switchPage' && <>
        <TargetRefEditor
          label="目标页面"
          optionLabel="选择当前大屏子页"
          value={action.pageId}
          doc={doc}
          options={pageOptions}
          onChange={pageId => updateAction(index, { ...action, pageId })}
        />
        <label className="td-inspector-check">
          <input
            type="checkbox"
            checked={action.applyScenePreset !== false}
            onChange={event => {
              const { applyScenePreset: _prev, ...rest } = action;
              updateAction(index, event.target.checked ? rest : { ...rest, applyScenePreset: false });
            }}
          />
          切页时自动应用该页入场 3D 视角与图层预设
        </label>
      </>}
      {action.type === 'switchDashboard' && <>
        <TargetRefEditor
          label="目标大屏"
          optionLabel="选择同项目大屏"
          value={action.dashboardId}
          doc={doc}
          options={dashboardOptions}
          onChange={dashboardId => updateAction(index, { ...action, dashboardId })}
        />
        <label className="td-inspector-check">
          <input
            type="checkbox"
            checked={action.pageId !== undefined}
            onChange={event => {
              const { pageId: _prev, ...rest } = action;
              updateAction(index, event.target.checked ? { ...rest, pageId: '' } : rest);
            }}
          />
          指定目标大屏子页 ID（可选）
        </label>
        {action.pageId !== undefined && (
          <TargetRefEditor
            label="目标子页 ID"
            optionLabel="选择子页 ID"
            value={action.pageId}
            doc={doc}
            options={[]}
            onChange={pageId => updateAction(index, { ...action, pageId })}
          />
        )}
        <label className="td-inspector-check">
          <input
            type="checkbox"
            checked={action.regionId !== undefined}
            onChange={event => {
              const { regionId: _prev, ...rest } = action;
              updateAction(
                index,
                event.target.checked ? { ...rest, regionId: regionOptions[0]?.id ?? '' } : rest,
              );
            }}
          />
          切屏后同步切换区域视角（可选）
        </label>
        {action.regionId !== undefined && (
          <TargetRefEditor
            label="目标区域视角"
            value={action.regionId}
            doc={doc}
            options={regionOptions}
            onChange={regionId => updateAction(index, { ...action, regionId })}
          />
        )}
      </>}
      {!actionValid(action, doc) && <p className="td-inspector-error" role="alert">目标或参数无效，请检查引用或删除动作。</p>}</div>;
  })}<div className="td-inspector-buttons"><button type="button" disabled={rule.actions.length >= 32 || !defaultAction(doc)} onClick={() => { const action = defaultAction(doc); if (action) setRule({ ...rule, actions: [...rule.actions, action] }); }}>添加动作</button><button type="button" className="td-inspector-primary" disabled={invalid} onClick={() => onSave(rule)}>应用规则</button><button type="button" onClick={() => { draftContext.report(ruleDraftKey, false); onCancel(); }}>取消</button></div>{invalid && <p className="td-inspector-error">请检查事件、条件、值来源、常量类型及动作目标后应用。</p>}</div>;
}

export function DashboardInspector(props: DashboardInspectorProps) {
  const [invalidDrafts, setInvalidDrafts] = useState<Record<string, boolean>>({});
  const invalid = Object.keys(invalidDrafts).length > 0;
  useEffect(() => { props.onInvalidChange?.(invalid); }, [invalid, props.onInvalidChange]);
  const report = (key: string, isInvalid: boolean) => setInvalidDrafts(current => {
    if (!!current[key] === isInvalid) return current;
    const next = { ...current };
    if (isInvalid) next[key] = true; else delete next[key];
    return next;
  });
  const abandoned = Object.keys(invalidDrafts).some(key => !key.startsWith(`${props.widgetId}:`));
  return <DraftContext.Provider value={{ widgetId: props.widgetId ?? '', report }}>{abandoned && <div className="td-inspector td-inspector-draft-warning" role="alert">切换组件时有无效草稿未保存，无法恢复。请返回原组件检查，或确认丢弃后再保存。<button type="button" onClick={() => setInvalidDrafts(current => Object.fromEntries(Object.entries(current).filter(([key]) => key.startsWith(`${props.widgetId}:`))))}>确认丢弃其他组件的无效草稿</button></div>}<DashboardInspectorContent {...props} /></DraftContext.Provider>;
}

function LayerVisibilityEditor({
  value,
  sceneDocument,
  inheritLabel,
  onChange,
}: {
  value: DashboardLayerVisibility | undefined;
  sceneDocument?: SceneDocument | null;
  inheritLabel: string;
  onChange: (next: DashboardLayerVisibility | undefined) => void;
}) {
  const folders = sceneDocument?.folders ?? [];
  const current = value ?? {};
  const knownIds = new Set(folders.map(folder => folder.folderId));
  const orphanEntries = Object.entries(current).filter(([folderId]) => !knownIds.has(folderId));

  const setFolderState = (folderId: string, mode: 'inherit' | 'show' | 'hide') => {
    const next: DashboardLayerVisibility = { ...current };
    if (mode === 'inherit') delete next[folderId];
    else next[folderId] = mode === 'show';
    onChange(sanitizeLayerVisibility(next));
  };

  if (folders.length === 0 && orphanEntries.length === 0) {
    return <p className="td-inspector-note">当前未关联含图层的 3D 场景；打开或关联场景后可在此预设各图层显隐。</p>;
  }

  return (
    <div className="td-inspector-layer-list">
      {folders.map(folder => {
        const entry = current[folder.folderId];
        const selectValue = entry === undefined ? 'inherit' : entry ? 'show' : 'hide';
        return (
          <label className="td-inspector-layer-row" key={folder.folderId}>
            <span title={folder.folderId}>{folder.name}</span>
            <select
              value={selectValue}
              onChange={event => setFolderState(folder.folderId, event.target.value as 'inherit' | 'show' | 'hide')}
            >
              <option value="inherit">{inheritLabel}</option>
              <option value="show">显示</option>
              <option value="hide">隐藏</option>
            </select>
          </label>
        );
      })}
      {orphanEntries.map(([folderId, visible]) => (
        <div className="td-inspector-layer-row is-orphan" key={folderId}>
          <span title={folderId}>历史图层（{folderId.slice(0, 8)}… · {visible ? '显示' : '隐藏'}）</span>
          <button type="button" onClick={() => setFolderState(folderId, 'inherit')}>
            移除
          </button>
        </div>
      ))}
    </div>
  );
}

function DocumentAndPageInspector({
  doc,
  widgetId,
  activePageId,
  sceneDocument,
  disabled,
  onChange,
  onActivePageChange,
}: {
  doc: DashboardDocument;
  widgetId: string | null;
  activePageId?: 'master' | string | null;
  sceneDocument?: SceneDocument | null;
  disabled: boolean;
  onChange: (next: DashboardDocument) => void;
  onActivePageChange?: (pageId: 'master' | string) => void;
}) {
  const orderedPages = getOrderedDashboardPages(doc);
  const isMultiPage = orderedPages.length > 0;
  const currentPage =
    isMultiPage && activePageId && activePageId !== 'master'
      ? orderedPages.find(page => page.id === activePageId) ?? null
      : null;
  const isMasterView = isMultiPage && activePageId === 'master';
  const masterCount = doc.widgets.filter(widget => isMasterWidget(widget)).length;
  const regionViews = sceneDocument?.regionViews ?? [];

  const updateCurrentPage = (patch: Partial<DashboardPage>) => {
    if (!currentPage || !doc.pages) return;
    const nextPage = sanitizeDashboardPage({ ...currentPage, ...patch });
    if (!DashboardPageSchema.safeParse(nextPage).success) return;
    onChange({
      ...doc,
      pages: doc.pages.map(item => (item.id === currentPage.id ? nextPage : item)),
    });
  };

  const updateSceneBinding = (patch: Partial<DashboardSceneBinding>) => {
    const merged: DashboardSceneBinding = { ...(doc.sceneBinding ?? {}), ...patch };
    const cleaned = sanitizeSceneBinding(merged);
    if (cleaned && !DashboardSceneBindingSchema.safeParse(cleaned).success) return;
    const { sceneBinding: _prev, ...rest } = doc;
    onChange(cleaned ? { ...rest, sceneBinding: cleaned } : rest);
  };

  const binding = doc.sceneBinding;
  const headingTitle = currentPage
    ? `页面设置 · ${currentPage.name}`
    : isMasterView
      ? '公共母版层'
      : '画布与场景设置';

  return (
    <aside className="td-inspector" aria-label="画布与页面属性检查器">
      <header>
        <span className="td-inspector-eyebrow">大屏编辑器</span>
        <h2>{headingTitle}</h2>
        <p>
          {widgetId
            ? '所选组件不存在，已切换至画布与页面设置。'
            : currentPage
              ? '配置当前子页的名称、说明与入场 3D 视角/图层预设。'
              : isMasterView
                ? `公共母版常驻于全部 ${orderedPages.length} 个子页，当前含 ${masterCount} 个母版组件。`
                : '选择画布中的组件编辑属性，或在此配置文档级 3D 场景与编排绑定。'}
        </p>
      </header>
      <fieldset disabled={disabled}>
        {isMasterView && (
          <details open>
            <summary>公共母版说明</summary>
            <div className="td-inspector-section">
              <p className="td-inspector-note">
                在公共母版层添加的组件会在全部子页保持常驻、切页零卸载，适合放置顶栏标题、时间状态与切页导航按钮。
              </p>
              <div className="td-inspector-buttons">
                {orderedPages.map(page => (
                  <button
                    key={page.id}
                    type="button"
                    onClick={() => onActivePageChange?.(page.id)}
                  >
                    转到「{page.name}」
                  </button>
                ))}
              </div>
            </div>
          </details>
        )}

        {currentPage && (
          <details open>
            <summary>当前子页设置</summary>
            <div className="td-inspector-section">
              <DraftInput
                key={`page-${currentPage.id}-name`}
                label="页面名称"
                value={currentPage.name}
                validate={value =>
                  value.trim().length > 0 && value.trim().length <= 200 ? undefined : '名称须为 1 至 200 个字符'
                }
                onCommit={name => updateCurrentPage({ name: name.trim() })}
              />
              <DraftInput
                key={`page-${currentPage.id}-desc`}
                label="页面说明（可选）"
                value={currentPage.description ?? ''}
                validate={value => (value.trim().length <= 300 ? undefined : '说明不超过 300 个字符')}
                onCommit={description => updateCurrentPage({ description: description.trim() || undefined })}
              />
              <DraftInput
                key={`page-${currentPage.id}-icon`}
                label="图标标识（可选，如 overview / alarm）"
                value={currentPage.icon ?? ''}
                validate={value => (value.trim().length <= 64 ? undefined : '图标标识不超过 64 个字符')}
                onCommit={icon => updateCurrentPage({ icon: icon.trim() || undefined })}
              />
              <label className="td-inspector-field">
                <span>入场区域视角（切页自动飞镜）</span>
                <select
                  value={currentPage.entryRegionViewId ?? ''}
                  onChange={event =>
                    updateCurrentPage({ entryRegionViewId: event.target.value || undefined })
                  }
                >
                  <option value="">继承文档默认 / 不切换</option>
                  {currentPage.entryRegionViewId &&
                    !regionViews.some(item => item.id === currentPage.entryRegionViewId) && (
                      <option value={currentPage.entryRegionViewId}>
                        已配置视角（{currentPage.entryRegionViewId.slice(0, 8)}…）
                      </option>
                    )}
                  {regionViews.map(region => (
                    <option key={region.id} value={region.id}>
                      {region.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="td-inspector-field">
                <span>页级图层显隐覆盖（叠加于文档默认之上）</span>
                <LayerVisibilityEditor
                  value={currentPage.layerVisibility}
                  sceneDocument={sceneDocument}
                  inheritLabel="继承默认"
                  onChange={layerVisibility => updateCurrentPage({ layerVisibility })}
                />
              </div>
            </div>
          </details>
        )}

        <details open={!currentPage}>
          <summary>文档级 3D 场景与编排绑定</summary>
          <div className="td-inspector-section">
            <div className="td-inspector-card">
              <div className="td-inspector-card-heading">
                <strong>归属三维场景</strong>
                <small>{binding?.sceneId ? '已绑定' : '未绑定'}</small>
              </div>
              <p className="td-inspector-note">
                {binding?.sceneId
                  ? sceneDocument?.sceneId === binding.sceneId
                    ? `已绑定当前打开的 3D 场景（${binding.sceneId.slice(0, 8)}…）`
                    : `场景 ID：${binding.sceneId}`
                  : '未显式绑定时，多屏预览按项目默认顺序匹配。'}
              </p>
              <div className="td-inspector-buttons">
                {sceneDocument && binding?.sceneId !== sceneDocument.sceneId && (
                  <button
                    type="button"
                    className="td-inspector-primary"
                    onClick={() => updateSceneBinding({ sceneId: sceneDocument.sceneId })}
                  >
                    绑定当前场景（{sceneDocument.sceneId.slice(0, 8)}…）
                  </button>
                )}
                {binding?.sceneId && (
                  <button type="button" onClick={() => updateSceneBinding({ sceneId: undefined })}>
                    清除场景绑定
                  </button>
                )}
              </div>
            </div>

            <DraftInput
              key={`doc-${doc.dashboardId}-groupName`}
              label="大屏专题分组名（可选，如 总控 / 能耗）"
              value={binding?.groupName ?? ''}
              validate={value => (value.trim().length <= 80 ? undefined : '分组名不超过 80 个字符')}
              onCommit={groupName => updateSceneBinding({ groupName: groupName.trim() || undefined })}
            />
            <DraftInput
              key={`doc-${doc.dashboardId}-displayOrder`}
              label="多屏导航排序（0–10000，留空自动）"
              type="number"
              min={0}
              max={10000}
              step={1}
              value={binding?.displayOrder === undefined ? '' : String(binding.displayOrder)}
              validate={value => {
                const raw = value.trim();
                if (!raw) return undefined;
                const num = Number(raw);
                return Number.isInteger(num) && num >= 0 && num <= 10_000 ? undefined : '请输入 0 至 10000 的整数';
              }}
              onCommit={value => {
                const raw = value.trim();
                updateSceneBinding({ displayOrder: raw ? Number(raw) : undefined });
              }}
            />

            <label className="td-inspector-field">
              <span>文档默认入场区域视角</span>
              <select
                value={binding?.entryRegionViewId ?? ''}
                onChange={event =>
                  updateSceneBinding({ entryRegionViewId: event.target.value || undefined })
                }
              >
                <option value="">不自动切换</option>
                {binding?.entryRegionViewId &&
                  !regionViews.some(item => item.id === binding.entryRegionViewId) && (
                    <option value={binding.entryRegionViewId}>
                      已配置视角（{binding.entryRegionViewId.slice(0, 8)}…）
                    </option>
                  )}
                {regionViews.map(region => (
                  <option key={region.id} value={region.id}>
                    {region.name}
                  </option>
                ))}
              </select>
            </label>

            <div className="td-inspector-field">
              <span>文档默认图层显隐</span>
              <LayerVisibilityEditor
                value={binding?.layerVisibility}
                sceneDocument={sceneDocument}
                inheritLabel="不控制"
                onChange={layerVisibility => updateSceneBinding({ layerVisibility })}
              />
            </div>
          </div>
        </details>
      </fieldset>
    </aside>
  );
}

function DashboardInspectorContent({
  document: doc,
  widgetId,
  onChange,
  sceneDocument,
  activePageId,
  availableDashboards,
  onActivePageChange,
  disabled = false,
}: DashboardInspectorProps) {
  const widget = doc.widgets.find(item => item.id === widgetId);
  const definition = widget && getDashboardDefinitionByType(widget.type, widget.variant);
  const [editingRule, setEditingRule] = useState<DashboardRule | null>(null);
  useEffect(() => { setEditingRule(null); }, [widgetId]);
  const replaceWidget = (next: DashboardWidget) => onChange({ ...doc, widgets: doc.widgets.map(item => item.id === next.id ? next : item) });
  if (!widget) {
    return (
      <DocumentAndPageInspector
        doc={doc}
        widgetId={widgetId}
        activePageId={activePageId}
        sceneDocument={sceneDocument}
        disabled={disabled}
        onChange={onChange}
        onActivePageChange={onActivePageChange}
      />
    );
  }
  const orderedPages = getOrderedDashboardPages(doc);
  const isMultiPage = orderedPages.length > 0;
  const update = (patch: Partial<DashboardWidget>) => replaceWidget({ ...widget, ...patch });
  const fields = (category: PropertyField['category']) => definition?.fields.filter(field => field.category === category && (widget.type === 'widget-state' || (field.name !== 'state' && field.name !== 'error'))).map(field => <PropertyEditor key={`${widget.id}-${field.name}`} field={field} widget={widget} onChange={props => update({ props })} />);
  const rules = doc.rules.filter(rule => rule.sourceWidgetId === widget.id);
  const eventOptions = [{ id: 'click' as const, label: '点击' }, ...(definition?.events ?? []).flatMap(event => { const parsed = DashboardRuleSchema.shape.event.safeParse(event.id); return parsed.success && event.id !== 'click' ? [{ id: parsed.data, label: event.label }] : []; })];
  const saveRule = (rule: DashboardRule) => { if (!ruleValid(rule, doc) || !eventOptions.some(event => event.id === rule.event)) return; onChange({ ...doc, rules: doc.rules.some(item => item.id === rule.id) ? doc.rules.map(item => item.id === rule.id ? rule : item) : [...doc.rules, rule] }); setEditingRule(null); };
  return <aside className="td-inspector" aria-label="组件属性检查器"><header><span className="td-inspector-eyebrow">大屏编辑器</span><h2>属性检查器</h2><p>{widget.name} · {definition?.name ?? '未知组件'}</p></header><fieldset disabled={disabled}><details open><summary>基础</summary><div className="td-inspector-section">{isMultiPage && <label className="td-inspector-field"><span>归属层级</span><select aria-label="组件归属层级" value={widget.pageId ?? '__master__'} onChange={event => { const val = event.target.value; if (val === '__master__') { update({ pageId: null }); } else if (orderedPages.some(page => page.id === val)) { update({ pageId: val }); onActivePageChange?.(val); } }}><option value="__master__">公共母版（全页常驻）</option>{orderedPages.map(page => <option key={page.id} value={page.id}>子页：{page.name}{doc.defaultPageId === page.id ? '（默认）' : ''}</option>)}</select><small className="td-inspector-note">{isMasterWidget(widget) ? '当前位于公共母版层，所有子页均可见且切页不卸载。' : '当前仅在所属子页显示；可随时迁入公共母版层。'}</small></label>}<DraftInput key={`${widget.id}-name`} label="组件名称" value={widget.name} validate={value => value.trim().length > 0 && value.trim().length <= 200 ? undefined : '名称须为 1 至 200 个字符'} onCommit={name => update({ name: name.trim() })} /><div className="td-inspector-grid">{(['x', 'y', 'width', 'height', 'zIndex'] as const).map(key => <DraftInput key={`${widget.id}-${key}`} label={{ x: '横坐标', y: '纵坐标', width: '宽度', height: '高度', zIndex: '层级' }[key]} type="number" step={key === 'zIndex' ? 1 : 'any'} value={String(widget.layout[key])} validate={value => value.trim() && DashboardLayoutSchema.safeParse({ ...widget.layout, [key]: Number(value) }).success ? undefined : '数值超出允许范围'} onCommit={value => update({ layout: { ...widget.layout, [key]: Number(value) } })} />)}</div><label className="td-inspector-check"><input type="checkbox" checked={widget.layout.locked} onChange={event => update({ layout: { ...widget.layout, locked: event.target.checked } })} />锁定布局</label><label className="td-inspector-check"><input type="checkbox" checked={widget.visibility.initialVisible} onChange={event => update({ visibility: { ...widget.visibility, initialVisible: event.target.checked } })} />初始显示</label><label className="td-inspector-field"><span>隐藏时布局</span><select value={widget.visibility.hiddenLayout} onChange={event => update({ visibility: { ...widget.visibility, hiddenLayout: event.target.value as 'remove' | 'placeholder' } })}><option value="remove">移除占位</option><option value="placeholder">保留占位</option></select></label><label className="td-inspector-field"><span>所属分组{doc.groups.some(group => group.defaultActiveWidgetId === widget.id) ? '（默认激活组件不能更换分组）' : ''}</span><select disabled={doc.groups.some(group => group.defaultActiveWidgetId === widget.id)} value={widget.groupId ?? ''} onChange={event => { const id = event.target.value; if (id && !doc.groups.some(group => group.id === id)) return; if (doc.groups.some(group => group.defaultActiveWidgetId === widget.id && group.id !== id)) return; const { groupId: _groupId, ...rest } = widget; replaceWidget(id ? { ...rest, groupId: id } : rest); }}><option value="">未分组</option>{widget.groupId && !doc.groups.some(group => group.id === widget.groupId) && <option value={widget.groupId} disabled>分组已失效</option>}{doc.groups.map(group => <option key={group.id} value={group.id}>{group.name}（{group.id}）</option>)}</select></label>{widget.visibility.visibleWhen && <p className="td-inspector-note">已有条件显隐配置会原样保留。</p>}{fields('基础')}</div></details>
  <details open><summary>外观</summary><div className="td-inspector-section"><label className="td-inspector-field"><span>组件主题</span><select aria-label="组件主题" value={widget.styleOverrides.themeId ?? ''} onChange={event => {
    const { themeId: previous, ...style } = widget.styleOverrides;
    const themeId = event.target.value;
    if (!themeId) update({ styleOverrides: style });
    else if (isDashboardTheme(themeId) && previous !== themeId) update({ styleOverrides: { ...style, themeId } });
  }}><option value="">跟随大屏</option>{DASHBOARD_THEMES.map(theme => <option key={theme.id} value={theme.id}>{theme.name}</option>)}</select></label><p className="td-inspector-note">清空材质数值可恢复主题默认值。</p>{(['opacity', 'blur', 'radius'] as const).map(key => <DraftInput key={`${widget.id}-${key}`} label={{ opacity: '不透明度（0–1）', blur: '模糊（0–40）', radius: '圆角（0–128）' }[key]} type="number" step="any" value={widget.styleOverrides[key] === undefined ? '' : String(widget.styleOverrides[key])} validate={value => !value || (value.trim() && DashboardStyleSchema.safeParse({ [key]: Number(value) }).success) ? undefined : '数值超出允许范围'} onCommit={value => { const styleOverrides = { ...widget.styleOverrides }; if (!value) delete styleOverrides[key]; else styleOverrides[key] = Number(value); update({ styleOverrides }); }} />)}<label className="td-inspector-field"><span>边框</span><select value={widget.styleOverrides.border === undefined ? 'inherit' : String(widget.styleOverrides.border)} onChange={event => { const styleOverrides = { ...widget.styleOverrides }; if (event.target.value === 'inherit') delete styleOverrides.border; else styleOverrides.border = event.target.value === 'true'; update({ styleOverrides }); }}><option value="inherit">继承主题</option><option value="true">显示</option><option value="false">隐藏</option></select></label><button type="button" onClick={() => update({ styleOverrides: {} })}>重置为主题</button>{fields('外观')}</div></details>
  <details open><summary>数据</summary><div className="td-inspector-section">{fields('数据')}{definition?.dataSlots.length ? definition.dataSlots.map(slot => <BindingEditor key={`${widget.id}-${slot.id}`} slot={slot} widget={widget} doc={doc} onChange={bindings => update({ bindings })} />) : <p className="td-inspector-note">此组件没有声明数据槽。</p>}<p className="td-inspector-note">查询仅按声明的形状粗略匹配，具体字段和数据内容需由宿主验证。</p></div></details>
  <details open><summary>交互</summary><div className="td-inspector-section">{fields('交互')}<p className="td-inspector-note">事件和动作仅保存配置，实际触发及执行由宿主负责。</p>{rules.map((rule, index) => <div className="td-inspector-card" key={rule.id}><div className="td-inspector-card-heading"><strong>规则 {index + 1} · {eventLabels[rule.event]}</strong><span>{rule.enabled ? '已启用' : '已停用'}</span></div><p className="td-inspector-note">{rule.actions.length} 个动作{rule.actions.some(action => !actionValid(action, doc)) ? ' · 存在失效引用' : ''}</p><div className="td-inspector-buttons"><button type="button" onClick={() => setEditingRule(rule)}>编辑</button><button type="button" disabled={!rule.enabled && (!ruleValid(rule, doc) || !eventOptions.some(event => event.id === rule.event))} onClick={() => onChange({ ...doc, rules: doc.rules.map(item => item.id === rule.id ? { ...item, enabled: !item.enabled } : item) })}>{rule.enabled ? '停用' : '启用'}</button><button type="button" onClick={() => onChange({ ...doc, rules: doc.rules.filter(item => item.id !== rule.id) })}>删除</button><button type="button" disabled={index === 0} onClick={() => { const other = rules[index - 1]; const next = [...doc.rules]; const a = next.findIndex(item => item.id === rule.id); const b = next.findIndex(item => item.id === other.id); [next[a], next[b]] = [next[b], next[a]]; onChange({ ...doc, rules: next }); }}>上移</button><button type="button" disabled={index === rules.length - 1} onClick={() => { const other = rules[index + 1]; const next = [...doc.rules]; const a = next.findIndex(item => item.id === rule.id); const b = next.findIndex(item => item.id === other.id); [next[a], next[b]] = [next[b], next[a]]; onChange({ ...doc, rules: next }); }}>下移</button></div></div>)}{editingRule ? <RuleEditor key={editingRule.id} initial={editingRule} doc={doc} sceneDocument={sceneDocument} availableDashboards={availableDashboards} events={eventOptions} onSave={saveRule} onCancel={() => setEditingRule(null)} /> : <button type="button" disabled={doc.rules.length >= 2000 || !defaultAction(doc)} onClick={() => { const action = defaultAction(doc); if (action) setEditingRule({ id: newId(), sourceWidgetId: widget.id, enabled: true, event: 'click', actions: [action] }); }}>新建规则</button>}</div></details>
  <details open><summary>状态与权限</summary><div className="td-inspector-section">{fields('状态')}<p className="td-inspector-note">组件事件：{definition?.events.length ? definition.events.map(event => event.label).join('、') : '未声明'}。组件能力：{definition?.capabilities.actions.length ? definition.capabilities.actions.join('、') : '未声明'}。</p><p className="td-inspector-note">数据源能力边界：{doc.sources.length ? doc.sources.map(source => `${source.name}（${sourceLabels[source.kind]}）`).join('、') : '尚无数据源'}。连接、实时性、授权与命令执行均由宿主实现；此处不提供模拟实时数据或权限控制。</p>{!definition && <p className="td-inspector-error">组件类型或变体未注册，无法编辑其专属属性与数据槽。</p>}</div></details></fieldset></aside>;
}
