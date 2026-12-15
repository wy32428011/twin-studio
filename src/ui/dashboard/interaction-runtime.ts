/** 不依赖 UI 或外部执行器的可序列化联动配置和状态。 */
export type InteractionValue = null | boolean | number | string | InteractionValue[] | { [key: string]: InteractionValue };
export type ValueSource =
  | { source: 'event' | 'variable'; path: string }
  | { source: 'literal'; value: InteractionValue };
export type Condition =
  | { type: 'and' | 'or'; conditions: Condition[] }
  | { type: 'not'; condition: Condition }
  | { type: 'compare'; operator: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'exists' | 'in'; left: ValueSource; right?: ValueSource };
export type Action =
  | { type: 'show' | 'hide' | 'toggle' | 'activatePanel' | 'openOverlay' | 'closeOverlay'; widgetId: string }
  | { type: 'showGroup' | 'hideGroup'; groupId: string }
  | { type: 'resetVisibility' }
  | { type: 'setVariable'; name: string; value: ValueSource }
  | { type: 'focusEntity'; entityId: string | ValueSource; durationMs?: number }
  | { type: 'switchRegionView'; regionId: string | ValueSource }
  | { type: 'setLayerVisibility'; folderId: string | ValueSource; visible: boolean | ValueSource }
  | { type: 'controlPatrol'; command: 'start' | 'pause' | 'stop' | 'toggle' | 'seek'; routeId?: string; progress?: number }
  | { type: 'highlightEntity'; entityId: string | ValueSource | null; level?: 'none' | 'selected' | 'info' | 'warning' | 'alarm' }
  | { type: 'seekTime'; timeUtcMs: number | ValueSource; play?: boolean }
  | { type: 'controlSimulation'; command: 'start' | 'pause' | 'resume' | 'step' | 'reset' | 'setSpeed' | 'triggerFault'; speed?: number; faultId?: string }
  | { type: 'switchPage'; pageId: string | ValueSource; applyScenePreset?: boolean }
  | { type: 'switchDashboard'; dashboardId: string | ValueSource; pageId?: string | ValueSource; regionId?: string | ValueSource };
export interface InteractionPage {
  id: string;
  order: number;
  entryRegionViewId?: string;
  layerVisibility?: Record<string, boolean>;
}
export interface InteractionWidget { id: string; initialVisible: boolean; groupId?: string; pageId?: string | null; visibleWhen?: Condition }
export interface InteractionGroup { id: string; parentId?: string; initialVisible: boolean; mode?: 'normal' | 'exclusive'; defaultActiveWidgetId?: string }
export interface InteractionRule { id: string; sourceWidgetId: string; enabled: boolean; event: string; when?: Condition; actions: Action[] }
export interface InteractionDefinition {
  widgets: InteractionWidget[];
  groups: InteractionGroup[];
  rules: InteractionRule[];
  pages?: InteractionPage[];
  defaultPageId?: string | null;
  initialPageId?: string | null;
  initialVariables?: Record<string, InteractionValue>;
  /** 未配置的组件默认允许；false 始终阻止其显示。 */
  widgetPermissions?: Record<string, boolean>;
}
export interface InteractionSnapshot {
  widgetVisibility: Record<string, boolean>;
  groupVisibility: Record<string, boolean>;
  activeWidgets: Record<string, string | null>;
  activePageId: string | null;
  variables: Record<string, InteractionValue>;
}
export interface WidgetControlValues { query?: string; filter?: string; value?: string }
export interface InteractionState extends InteractionSnapshot {
  controlValues: Record<string, WidgetControlValues>;
  definition: InteractionDefinition;
  initial: InteractionSnapshot;
}
export interface InteractionDiagnostic { code: string; message: string; ruleId?: string; actionIndex?: number }
export interface InteractionTransaction { id: string; remaining: number; visitedRuleIds: string[] }
export interface InteractionEvent {
  sourceWidgetId: string;
  event: string;
  fields?: Record<string, InteractionValue>;
  /** 连续自动事件必须传回上一结果的 transaction；独立点击使用新事务。 */
  transaction: InteractionTransaction;
}
export interface CreateInteractionResult { state: InteractionState | null; diagnostics: InteractionDiagnostic[] }
export interface DispatchInteractionResult { state: InteractionState; transaction: InteractionTransaction; committed: boolean; diagnostics: InteractionDiagnostic[]; hostEffects?: Action[] }

export const MAX_INTERACTION_BUDGET = 64;
const MAX_DEPTH = 32;
const MAX_NODES = 10000;
const MAX_BUDGET = MAX_INTERACTION_BUDGET;
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const own = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);
const validKey = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256 && !forbidden.has(value);
const dictionary = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
const diagnostic = (code: string, message: string): InteractionDiagnostic => ({ code, message });

/** 限制输入为有限、无环的 JSON 值，拒绝危险键和访问器。 */
function cloneValue(value: unknown, depth = 0, seen = new Set<object>(), count = { value: 0 }): InteractionValue {
  if (++count.value > MAX_NODES || depth > MAX_DEPTH) throw new Error('值超出深度或节点限制');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'object' || seen.has(value)) throw new Error('值不是无环 JSON 数据');
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new Error('只允许普通对象');
  seen.add(value);
  let copy: InteractionValue;
  if (Array.isArray(value)) {
    copy = value.map(item => cloneValue(item, depth + 1, seen, count));
  } else {
    const result = dictionary<InteractionValue>();
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!validKey(key) || !descriptor || !('value' in descriptor)) throw new Error('对象包含不允许的键或访问器');
      result[key] = cloneValue(descriptor.value, depth + 1, seen, count);
    }
    copy = result;
  }
  seen.delete(value);
  return copy;
}
function cloneSnapshot(snapshot: InteractionSnapshot): InteractionSnapshot {
  return {
    widgetVisibility: { ...snapshot.widgetVisibility }, groupVisibility: { ...snapshot.groupVisibility },
    activeWidgets: { ...snapshot.activeWidgets }, activePageId: snapshot.activePageId,
    variables: cloneValue(snapshot.variables) as Record<string, InteractionValue>,
  };
}
function getPath(root: InteractionValue | Record<string, InteractionValue>, path: unknown): { found: boolean; value?: InteractionValue } {
  if (typeof path !== 'string' || path.length > 1024) throw new Error('路径无效');
  const normalized = path.startsWith('$.') ? path.slice(2) : path;
  if (normalized.startsWith('/') && /~(?:[^01]|$)/.test(normalized)) throw new Error('路径无效');
  const parts = normalized.startsWith('/') ? normalized.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~')) : normalized.replace(/\[(\d+)\]/g, '.$1').split('.');
  if (parts.length > MAX_DEPTH || parts.some(part => !validKey(part))) throw new Error('路径无效');
  let value: InteractionValue = root;
  for (const part of parts) {
    if (value === null || typeof value !== 'object' || !own(value, part)) return { found: false };
    value = (value as Record<string, InteractionValue>)[part];
  }
  return { found: true, value };
}
interface EvaluationContext { event: Record<string, InteractionValue>; variables: Record<string, InteractionValue> }
function readSource(source: ValueSource, context: EvaluationContext): { found: boolean; value?: InteractionValue } {
  if (!source || typeof source !== 'object') throw new Error('取值来源无效');
  if (source.source === 'literal') return { found: true, value: cloneValue(source.value) };
  if (source.source === 'event') return getPath(context.event, source.path);
  if (source.source === 'variable') {
    const path = typeof source.path === 'string' ? source.path : '';
    const first = path.startsWith('/') ? path.slice(1).split('/')[0].replace(/~1/g, '/').replace(/~0/g, '~') : (path.startsWith('$.') ? path.slice(2) : path).split(/[.[]/)[0];
    if (!validKey(first) || !own(context.variables, first)) throw new Error('变量不属于当前实例');
    return getPath(context.variables, source.path);
  }
  throw new Error('取值来源不在白名单中');
}
function evaluate(condition: Condition, context: EvaluationContext, budget = { count: 0 }, depth = 0): boolean {
  if (!condition || typeof condition !== 'object' || ++budget.count > MAX_NODES || depth > MAX_DEPTH) throw new Error('条件无效或超出限制');
  if (condition.type === 'and' || condition.type === 'or') {
    if (!Array.isArray(condition.conditions) || condition.conditions.length === 0) throw new Error('条件列表不能为空');
    // 不短路，确保非法分支不能被掩盖。
    const results = condition.conditions.map(item => evaluate(item, context, budget, depth + 1));
    return condition.type === 'and' ? results.every(Boolean) : results.some(Boolean);
  }
  if (condition.type === 'not') return !evaluate(condition.condition, context, budget, depth + 1);
  if (condition.type !== 'compare') throw new Error('条件类型不在白名单中');
  if (!['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'exists', 'in'].includes(condition.operator)) throw new Error('比较操作不在白名单中');
  const left = readSource(condition.left, context);
  if (condition.operator === 'exists') return left.found && left.value !== null;
  if (!condition.right) throw new Error('比较缺少右值');
  const right = readSource(condition.right, context);
  if (!left.found || !right.found) return false;
  const a = left.value;
  const b = right.value;
  switch (condition.operator) {
    case 'eq': return a === b;
    case 'ne': return a !== b;
    case 'in':
      if (!Array.isArray(b)) throw new Error('in 的右值必须为数组');
      return b.some(item => item === a);
    case 'gt': case 'gte': case 'lt': case 'lte':
      if (!((typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string'))) throw new Error('比较值类型无效');
      // 已在上面限定为同类型的数字或字符串。
      if (typeof a === 'number' && typeof b === 'number') {
        if (condition.operator === 'gt') return a > b;
        if (condition.operator === 'gte') return a >= b;
        if (condition.operator === 'lt') return a < b;
        return a <= b;
      }
      if (typeof a !== 'string' || typeof b !== 'string') throw new Error('比较值类型无效');
      if (condition.operator === 'gt') return a > b;
      if (condition.operator === 'gte') return a >= b;
      if (condition.operator === 'lt') return a < b;
      return a <= b;
    default: throw new Error('比较操作不在白名单中');
  }
}
function widgetById(state: InteractionState, id: string): InteractionWidget | undefined { return state.definition.widgets.find(widget => widget.id === id); }
function groupById(state: InteractionState, id: string): InteractionGroup | undefined { return state.definition.groups.find(group => group.id === id); }
function pageById(state: InteractionState, id: string): InteractionPage | undefined { return state.definition.pages?.find(page => page.id === id); }
function permitted(state: InteractionState, id: string): boolean { return state.definition.widgetPermissions?.[id] !== false; }

function buildPageSceneHostEffects(page: InteractionPage): Action[] {
  const effects: Action[] = [];
  if (page.entryRegionViewId) {
    effects.push({ type: 'switchRegionView', regionId: page.entryRegionViewId });
  }
  if (page.layerVisibility) {
    for (const [folderId, visible] of Object.entries(page.layerVisibility)) {
      if (typeof visible === 'boolean') {
        effects.push({ type: 'setLayerVisibility', folderId, visible });
      }
    }
  }
  return effects;
}

function stripOptionalPageUndefined(definition: InteractionDefinition): InteractionDefinition {
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) return definition;
  const copy = { ...definition } as Record<string, unknown>;
  if ('pages' in copy && copy.pages === undefined) delete copy.pages;
  if ('defaultPageId' in copy && copy.defaultPageId === undefined) delete copy.defaultPageId;
  if ('initialPageId' in copy && copy.initialPageId === undefined) delete copy.initialPageId;
  if (Array.isArray(copy.pages)) {
    copy.pages = copy.pages.map(page => {
      if (!page || typeof page !== 'object' || Array.isArray(page)) return page;
      const p = { ...(page as Record<string, unknown>) };
      if ('entryRegionViewId' in p && p.entryRegionViewId === undefined) delete p.entryRegionViewId;
      if ('layerVisibility' in p && p.layerVisibility === undefined) delete p.layerVisibility;
      return p;
    });
  }
  if (Array.isArray(copy.widgets)) {
    copy.widgets = copy.widgets.map(widget => {
      if (!widget || typeof widget !== 'object' || Array.isArray(widget)) return widget;
      const w = widget as Record<string, unknown>;
      if (!('pageId' in w) || w.pageId !== undefined) return widget;
      const nextWidget = { ...w };
      delete nextWidget.pageId;
      return nextWidget;
    });
  }
  return copy as unknown as InteractionDefinition;
}

/** 创建独立实例；配置无效时不产生部分状态。 */
export function createInteractionState(definition: InteractionDefinition): CreateInteractionResult {
  try {
    // 复制配置，避免调用者后续修改输入改变已创建的实例。
    const copy = cloneValue(stripOptionalPageUndefined(definition)) as unknown as InteractionDefinition;
    if (!Array.isArray(copy.widgets) || !Array.isArray(copy.groups) || !Array.isArray(copy.rules)) throw new Error('组件、分组和规则必须为数组');
    const widgets = new Map<string, InteractionWidget>();
    const groups = new Map<string, InteractionGroup>();
    const pages = new Map<string, InteractionPage>();
    const rules = new Set<string>();
    const sortedPages: InteractionPage[] = [];
    if (copy.pages !== undefined) {
      if (!Array.isArray(copy.pages)) throw new Error('页面列表必须为数组');
      for (const page of copy.pages) {
        if (!page || typeof page !== 'object' || Array.isArray(page) || !validKey(page.id) || pages.has(page.id) || typeof page.order !== 'number' || !Number.isInteger(page.order) || page.order < 0) {
          throw new Error('页面 ID 或排序无效');
        }
        if (page.entryRegionViewId !== undefined && (typeof page.entryRegionViewId !== 'string' || !page.entryRegionViewId || page.entryRegionViewId.length > 300)) {
          throw new Error('页面入场区域视角无效');
        }
        if (page.layerVisibility !== undefined && (!page.layerVisibility || typeof page.layerVisibility !== 'object' || Array.isArray(page.layerVisibility) || !Object.values(page.layerVisibility).every(value => typeof value === 'boolean'))) {
          throw new Error('页面图层显隐预设无效');
        }
        pages.set(page.id, page);
        sortedPages.push(page);
      }
      sortedPages.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    }
    if (copy.defaultPageId !== undefined && copy.defaultPageId !== null && (!validKey(copy.defaultPageId) || !pages.has(copy.defaultPageId))) {
      throw new Error('默认页面不存在');
    }
    for (const widget of copy.widgets) {
      if (!widget || !validKey(widget.id) || widgets.has(widget.id) || typeof widget.initialVisible !== 'boolean') throw new Error('组件 ID 或初始显隐无效');
      if (widget.pageId !== undefined && widget.pageId !== null && (!validKey(widget.pageId) || !pages.has(widget.pageId))) {
        throw new Error('组件所属页面不存在');
      }
      widgets.set(widget.id, widget);
    }
    for (const group of copy.groups) {
      if (!group || !validKey(group.id) || groups.has(group.id) || typeof group.initialVisible !== 'boolean' || (group.mode !== undefined && group.mode !== 'normal' && group.mode !== 'exclusive')) throw new Error('分组 ID、模式或初始显隐无效');
      groups.set(group.id, group);
    }
    for (const group of copy.groups) {
      const visited = new Set<string>([group.id]);
      let parent = group.parentId;
      while (parent !== undefined) {
        if (!groups.has(parent) || visited.has(parent)) throw new Error('分组父级不存在或存在环');
        visited.add(parent);
        parent = groups.get(parent)?.parentId;
      }
      if (group.defaultActiveWidgetId !== undefined && (group.mode !== 'exclusive' || widgets.get(group.defaultActiveWidgetId)?.groupId !== group.id)) throw new Error('默认活动组件不属于互斥分组');
    }
    for (const widget of copy.widgets) if (widget.groupId !== undefined && !groups.has(widget.groupId)) throw new Error('组件分组不存在');
    for (const rule of copy.rules) {
      if (!rule || !validKey(rule.id) || rules.has(rule.id) || !widgets.has(rule.sourceWidgetId) || typeof rule.enabled !== 'boolean' || !validKey(rule.event) || !Array.isArray(rule.actions)) throw new Error('规则无效或来源不存在');
      rules.add(rule.id);
    }
    for (const [id, permission] of Object.entries(copy.widgetPermissions ?? {})) if (!widgets.has(id) || typeof permission !== 'boolean') throw new Error('组件权限无效');
    const widgetVisibility = dictionary<boolean>();
    const groupVisibility = dictionary<boolean>();
    const activeWidgets = dictionary<string | null>();
    for (const widget of copy.widgets) widgetVisibility[widget.id] = widget.initialVisible;
    for (const group of copy.groups) {
      groupVisibility[group.id] = group.initialVisible;
      if (group.mode === 'exclusive') {
        const active = group.defaultActiveWidgetId ?? copy.widgets.find(widget => widget.groupId === group.id && widget.initialVisible)?.id ?? null;
        activeWidgets[group.id] = active;
        if (active) widgetVisibility[active] = true;
      }
    }
    let activePageId: string | null = null;
    if (sortedPages.length > 0) {
      const requested = typeof copy.initialPageId === 'string' && copy.initialPageId.trim() ? copy.initialPageId.trim().toLowerCase() : null;
      const matchedRequested = requested ? sortedPages.find(page => page.id.toLowerCase() === requested) : undefined;
      activePageId = matchedRequested?.id ?? (copy.defaultPageId && pages.has(copy.defaultPageId) ? copy.defaultPageId : sortedPages[0].id);
    }
    const initial: InteractionSnapshot = { widgetVisibility, groupVisibility, activeWidgets, activePageId, variables: copy.initialVariables ?? dictionary<InteractionValue>() };
    if (!initial.variables || typeof initial.variables !== 'object' || Array.isArray(initial.variables)) throw new Error('初始变量必须为对象');
    const state: InteractionState = { definition: copy, initial: cloneSnapshot(initial), ...cloneSnapshot(initial), controlValues: dictionary<WidgetControlValues>() };
    // 使用空事件检查条件结构；事件字段缺失本身不是配置错误。
    const context: EvaluationContext = { event: dictionary<InteractionValue>(), variables: state.variables };
    for (const widget of copy.widgets) if (widget.visibleWhen) evaluate(widget.visibleWhen, context);
    for (const rule of copy.rules) if (rule.when) evaluate(rule.when, context);
    return { state, diagnostics: [] };
  } catch (error) {
    return { state: null, diagnostics: [diagnostic('invalid_definition', error instanceof Error ? error.message : '配置无效')] };
  }
}

/** 页面归属、运行态、权限、条件、各级父组和互斥选择共同决定最终可见性。 */
export function isWidgetVisible(state: InteractionState, widgetId: string, fields: Record<string, InteractionValue> = {}): boolean {
  try {
    const widget = widgetById(state, widgetId);
    if (!widget || !permitted(state, widgetId) || state.widgetVisibility[widgetId] !== true) return false;
    // 多页模式下：公共母版层（pageId == null）永远通过页面过滤；子页组件仅在激活页匹配时可见。
    if (state.activePageId !== null && widget.pageId !== undefined && widget.pageId !== null && widget.pageId !== state.activePageId) {
      return false;
    }
    const event = cloneValue(fields) as Record<string, InteractionValue>;
    if (widget.visibleWhen && !evaluate(widget.visibleWhen, { event, variables: state.variables })) return false;
    let groupId = widget.groupId;
    const seen = new Set<string>();
    while (groupId !== undefined) {
      if (seen.has(groupId)) return false;
      seen.add(groupId);
      const group = groupById(state, groupId);
      if (!group || state.groupVisibility[groupId] !== true) return false;
      if (groupId === widget.groupId && group.mode === 'exclusive' && state.activeWidgets[groupId] !== widgetId) return false;
      groupId = group.parentId;
    }
    return true;
  } catch { return false; }
}

/** 按事件前快照筛选规则、验证全部动作，再一次性提交新状态。 */
export function dispatchInteraction(state: InteractionState, input: InteractionEvent): DispatchInteractionResult {
  const tx = input?.transaction;
  const transaction: InteractionTransaction = { id: tx?.id ?? '', remaining: tx?.remaining ?? 0, visitedRuleIds: Array.isArray(tx?.visitedRuleIds) ? [...tx.visitedRuleIds] : [] };
  const fail = (code: string, message: string, ruleId?: string, actionIndex?: number): DispatchInteractionResult => ({ state, transaction, committed: false, diagnostics: [{ code, message, ruleId, actionIndex }] });
  if (!tx || !validKey(tx.id) || !Number.isInteger(tx.remaining) || tx.remaining < 0 || tx.remaining > MAX_BUDGET || !Array.isArray(tx.visitedRuleIds) || tx.visitedRuleIds.some(id => !validKey(id) || !state.definition.rules.some(rule => rule.id === id))) return fail('invalid_transaction', '事务 ID、预算或已执行规则无效');
  if (!widgetById(state, input.sourceWidgetId)) return fail('missing_target', '事件来源组件不存在');
  if (!validKey(input.event)) return fail('invalid_event', '事件名称无效');
  let fields: Record<string, InteractionValue>;
  try {
    fields = cloneValue(input.fields ?? {}) as Record<string, InteractionValue>;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('事件字段必须为对象');
  } catch (error) { return fail('invalid_value', error instanceof Error ? error.message : '事件字段无效'); }
  if (!isWidgetVisible(state, input.sourceWidgetId, fields)) return fail('source_hidden', '不可见或无权限的组件不能触发事件');
  const context: EvaluationContext = { event: fields, variables: state.variables };
  const selected: InteractionRule[] = [];
  try {
    for (const rule of state.definition.rules) {
      if (rule.enabled && rule.sourceWidgetId === input.sourceWidgetId && rule.event === input.event && !transaction.visitedRuleIds.includes(rule.id) && (!rule.when || evaluate(rule.when, context))) selected.push(rule);
    }
  } catch (error) { return fail('invalid_condition', error instanceof Error ? error.message : '条件无效'); }
  if (selected.length > transaction.remaining) return fail('budget_exceeded', '事务规则预算不足');
  const prepared: { action: Action; value?: InteractionValue; pageId?: string; hostEffect?: Action; hostEffects?: Action[]; ruleId: string; actionIndex: number }[] = [];
  const resolveRef = (inputRef: string | ValueSource): InteractionValue => {
    if (typeof inputRef === 'string') return inputRef;
    const resolved = readSource(inputRef, context);
    if (!resolved.found) throw new Error('动作目标来源不存在');
    return cloneValue(resolved.value);
  };
  for (const rule of selected) {
    for (let index = 0; index < rule.actions.length; index++) {
      if (prepared.length >= MAX_NODES) return fail('budget_exceeded', '事务动作数量超出限制', rule.id, index);
      const action = rule.actions[index];
      if (!action || typeof action !== 'object') return fail('invalid_action', '动作无效', rule.id, index);
      switch (action.type) {
        case 'show': case 'hide': case 'toggle': case 'activatePanel': case 'openOverlay': case 'closeOverlay': {
          const widget = widgetById(state, action.widgetId);
          if (!widget) return fail('missing_target', '目标组件不存在', rule.id, index);
          // toggle 在暂存时还需再次检查，因为前面的动作可能改变其方向。
          if ((action.type === 'show' || action.type === 'activatePanel' || action.type === 'openOverlay') && !permitted(state, widget.id)) return fail('permission_denied', '无权显示目标组件', rule.id, index);
          if (action.type === 'activatePanel' && (!widget.groupId || groupById(state, widget.groupId)?.mode !== 'exclusive')) return fail('invalid_action', '目标面板不属于互斥分组', rule.id, index);
          prepared.push({ action, ruleId: rule.id, actionIndex: index });
          break;
        }
        case 'showGroup': case 'hideGroup':
          if (!groupById(state, action.groupId)) return fail('missing_target', '目标分组不存在', rule.id, index);
          prepared.push({ action, ruleId: rule.id, actionIndex: index });
          break;
        case 'resetVisibility': prepared.push({ action, ruleId: rule.id, actionIndex: index }); break;
        case 'setVariable':
          if (!validKey(action.name) || !own(state.variables, action.name)) return fail('missing_target', '目标变量不属于当前实例', rule.id, index);
          try {
            const resolved = readSource(action.value, context);
            if (!resolved.found) return fail('invalid_value', '变量值来源不存在', rule.id, index);
            prepared.push({ action, value: cloneValue(resolved.value), ruleId: rule.id, actionIndex: index });
          } catch (error) { return fail('invalid_value', error instanceof Error ? error.message : '变量值无效', rule.id, index); }
          break;
        case 'focusEntity': {
          try {
            const entityId = resolveRef(action.entityId);
            if (typeof entityId !== 'string' || !entityId || entityId.length > 300) return fail('invalid_value', '聚焦对象 ID 无效', rule.id, index);
            if (action.durationMs !== undefined && (typeof action.durationMs !== 'number' || !Number.isFinite(action.durationMs) || action.durationMs < 0 || action.durationMs > 10_000)) {
              return fail('invalid_value', '聚焦动画时长无效', rule.id, index);
            }
            prepared.push({ action, hostEffect: { type: 'focusEntity', entityId, ...(action.durationMs !== undefined ? { durationMs: action.durationMs } : {}) }, ruleId: rule.id, actionIndex: index });
          } catch (error) { return fail('invalid_value', error instanceof Error ? error.message : '聚焦参数无效', rule.id, index); }
          break;
        }
        case 'switchRegionView': {
          try {
            const regionId = resolveRef(action.regionId);
            if (typeof regionId !== 'string' || !regionId || regionId.length > 300) return fail('invalid_value', '区域视角 ID 无效', rule.id, index);
            prepared.push({ action, hostEffect: { type: 'switchRegionView', regionId }, ruleId: rule.id, actionIndex: index });
          } catch (error) { return fail('invalid_value', error instanceof Error ? error.message : '区域视角参数无效', rule.id, index); }
          break;
        }
        case 'setLayerVisibility': {
          try {
            const folderId = resolveRef(action.folderId);
            const visible = typeof action.visible === 'boolean' ? action.visible : (() => {
              const resolved = readSource(action.visible, context);
              if (!resolved.found) throw new Error('图层显隐来源不存在');
              return resolved.value;
            })();
            if (typeof folderId !== 'string' || !folderId || folderId.length > 300 || typeof visible !== 'boolean') {
              return fail('invalid_value', '图层显隐参数无效', rule.id, index);
            }
            prepared.push({ action, hostEffect: { type: 'setLayerVisibility', folderId, visible }, ruleId: rule.id, actionIndex: index });
          } catch (error) { return fail('invalid_value', error instanceof Error ? error.message : '图层显隐参数无效', rule.id, index); }
          break;
        }
        case 'controlPatrol': {
          if (!['start', 'pause', 'stop', 'toggle', 'seek'].includes(action.command)) return fail('invalid_value', '巡检控制指令无效', rule.id, index);
          if (action.routeId !== undefined && (typeof action.routeId !== 'string' || !action.routeId || action.routeId.length > 300)) {
            return fail('invalid_value', '巡检路线 ID 无效', rule.id, index);
          }
          if (action.progress !== undefined && (typeof action.progress !== 'number' || !Number.isFinite(action.progress) || action.progress < 0 || action.progress > 1)) {
            return fail('invalid_value', '巡检进度参数无效', rule.id, index);
          }
          prepared.push({ action, hostEffect: cloneValue(action) as Action, ruleId: rule.id, actionIndex: index });
          break;
        }
        case 'highlightEntity': {
          try {
            const entityId = action.entityId === null ? null : resolveRef(action.entityId);
            if (entityId !== null && (typeof entityId !== 'string' || !entityId || entityId.length > 300)) {
              return fail('invalid_value', '高亮对象 ID 无效', rule.id, index);
            }
            if (action.level !== undefined && !['none', 'selected', 'info', 'warning', 'alarm'].includes(action.level)) {
              return fail('invalid_value', '高亮级别无效', rule.id, index);
            }
            prepared.push({ action, hostEffect: { type: 'highlightEntity', entityId, ...(action.level !== undefined ? { level: action.level } : {}) }, ruleId: rule.id, actionIndex: index });
          } catch (error) { return fail('invalid_value', error instanceof Error ? error.message : '高亮参数无效', rule.id, index); }
          break;
        }
        case 'seekTime': {
          try {
            const timeUtcMs = typeof action.timeUtcMs === 'number' ? action.timeUtcMs : (() => {
              const resolved = readSource(action.timeUtcMs, context);
              if (!resolved.found) throw new Error('时间点来源不存在');
              return resolved.value;
            })();
            if (typeof timeUtcMs !== 'number' || !Number.isSafeInteger(timeUtcMs)) {
              return fail('invalid_value', '目标时间戳必须是安全整数', rule.id, index);
            }
            if (action.play !== undefined && typeof action.play !== 'boolean') {
              return fail('invalid_value', '播放状态参数必须为布尔值', rule.id, index);
            }
            prepared.push({ action, hostEffect: { type: 'seekTime', timeUtcMs, ...(action.play !== undefined ? { play: action.play } : {}) }, ruleId: rule.id, actionIndex: index });
          } catch (error) { return fail('invalid_value', error instanceof Error ? error.message : '时间定位参数无效', rule.id, index); }
          break;
        }
        case 'controlSimulation': {
          if (!['start', 'pause', 'resume', 'step', 'reset', 'setSpeed', 'triggerFault'].includes(action.command)) {
            return fail('invalid_value', '仿真控制指令无效', rule.id, index);
          }
          if (action.speed !== undefined && (typeof action.speed !== 'number' || !Number.isFinite(action.speed) || action.speed < 0.1 || action.speed > 100)) {
            return fail('invalid_value', '仿真倍速无效', rule.id, index);
          }
          if (action.faultId !== undefined && (typeof action.faultId !== 'string' || !action.faultId || action.faultId.length > 200)) {
            return fail('invalid_value', '故障触发器 ID 无效', rule.id, index);
          }
          prepared.push({ action, hostEffect: cloneValue(action) as Action, ruleId: rule.id, actionIndex: index });
          break;
        }
        case 'switchPage': {
          try {
            const pageId = resolveRef(action.pageId);
            if (typeof pageId !== 'string' || !pageId || pageId.length > 300) {
              return fail('invalid_value', '目标页面 ID 无效', rule.id, index);
            }
            if (action.applyScenePreset !== undefined && typeof action.applyScenePreset !== 'boolean') {
              return fail('invalid_value', '应用页面场景预设参数必须为布尔值', rule.id, index);
            }
            const targetPage = pageById(state, pageId);
            if (!targetPage) return fail('missing_target', '目标页面不存在', rule.id, index);
            const pageEffects = action.applyScenePreset === false ? [] : buildPageSceneHostEffects(targetPage);
            prepared.push({
              action,
              pageId: targetPage.id,
              ...(pageEffects.length > 0 ? { hostEffects: pageEffects } : {}),
              ruleId: rule.id,
              actionIndex: index,
            });
          } catch (error) { return fail('invalid_value', error instanceof Error ? error.message : '页面切换参数无效', rule.id, index); }
          break;
        }
        case 'switchDashboard': {
          try {
            const dashboardId = resolveRef(action.dashboardId);
            if (typeof dashboardId !== 'string' || !dashboardId.trim() || dashboardId.length > 300) {
              return fail('invalid_value', '目标大屏 ID 无效', rule.id, index);
            }
            let pageId: string | undefined;
            if (action.pageId !== undefined) {
              const resolvedPage = resolveRef(action.pageId);
              if (typeof resolvedPage !== 'string' || !resolvedPage.trim() || resolvedPage.length > 300) {
                return fail('invalid_value', '目标大屏子页 ID 无效', rule.id, index);
              }
              pageId = resolvedPage.trim();
            }
            let regionId: string | undefined;
            if (action.regionId !== undefined) {
              const resolvedRegion = resolveRef(action.regionId);
              if (typeof resolvedRegion !== 'string' || !resolvedRegion.trim() || resolvedRegion.length > 300) {
                return fail('invalid_value', '目标区域视角 ID 无效', rule.id, index);
              }
              regionId = resolvedRegion.trim();
            }
            prepared.push({
              action,
              hostEffect: {
                type: 'switchDashboard',
                dashboardId: dashboardId.trim(),
                ...(pageId !== undefined ? { pageId } : {}),
                ...(regionId !== undefined ? { regionId } : {}),
              },
              ruleId: rule.id,
              actionIndex: index,
            });
          } catch (error) { return fail('invalid_value', error instanceof Error ? error.message : '切换大屏参数无效', rule.id, index); }
          break;
        }
        default: return fail('invalid_action', '动作类型不在白名单中', rule.id, index);
      }
    }
  }
  const next = cloneSnapshot(state);
  const hostEffects: Action[] = [];
  for (const item of prepared) {
    if (item.action.type === 'switchPage' && item.pageId) {
      next.activePageId = item.pageId;
      if (item.hostEffects?.length) hostEffects.push(...item.hostEffects);
      continue;
    }
    if (item.hostEffect) {
      hostEffects.push(item.hostEffect);
      continue;
    }
    const action = item.action;
    if (action.type === 'resetVisibility') {
      next.widgetVisibility = { ...state.initial.widgetVisibility };
      next.groupVisibility = { ...state.initial.groupVisibility };
      next.activeWidgets = { ...state.initial.activeWidgets };
    } else if (action.type === 'setVariable') next.variables[action.name] = item.value as InteractionValue;
    else if (action.type === 'showGroup' || action.type === 'hideGroup') next.groupVisibility[action.groupId] = action.type === 'showGroup';
    else if ('widgetId' in action) {
      const widget = widgetById(state, action.widgetId)!;
      const visible = action.type === 'toggle' ? !next.widgetVisibility[widget.id] : action.type === 'show' || action.type === 'activatePanel' || action.type === 'openOverlay';
      if (visible && !permitted(state, widget.id)) return fail('permission_denied', '无权显示目标组件', item.ruleId, item.actionIndex);
      next.widgetVisibility[widget.id] = visible;
      if (widget.groupId && groupById(state, widget.groupId)?.mode === 'exclusive') {
        if (visible) next.activeWidgets[widget.groupId] = widget.id;
        else if (next.activeWidgets[widget.groupId] === widget.id) next.activeWidgets[widget.groupId] = null;
      }
    }
  }
  transaction.remaining -= selected.length;
  transaction.visitedRuleIds.push(...selected.map(rule => rule.id));
  let controlValues = state.controlValues;
  const field = input.event === 'queryChange' ? 'query' : input.event === 'filterChange' ? 'filter' : input.event === 'change' ? 'value' : undefined;
  if (field && typeof fields.value === 'string') {
    const previous = controlValues[input.sourceWidgetId];
    if (previous?.[field] !== fields.value) {
      controlValues = { ...controlValues, [input.sourceWidgetId]: { ...previous, [field]: fields.value } };
    }
  }
  return { state: { ...state, ...next, controlValues }, transaction, committed: true, diagnostics: [], ...(hostEffects.length > 0 ? { hostEffects } : {}) };
}

export interface SwitchInteractionPageResult {
  state: InteractionState;
  changed: boolean;
  hostEffects: Action[];
  diagnostics: InteractionDiagnostic[];
}

/**
 * 供宿主/导航坞直接切页的便捷纯函数：
 * 保留所有跨页共享变量与组件显隐态，更新 `activePageId`，并按需产出目标页的 3D 视角/图层预设 `hostEffects`。
 */
export function switchInteractionPage(
  state: InteractionState,
  pageId: string,
  applyScenePreset = true,
): SwitchInteractionPageResult {
  const targetPage = pageById(state, pageId);
  if (!targetPage) {
    return {
      state,
      changed: false,
      hostEffects: [],
      diagnostics: [diagnostic('missing_target', '目标页面不存在')],
    };
  }
  const hostEffects = applyScenePreset ? buildPageSceneHostEffects(targetPage) : [];
  if (state.activePageId === targetPage.id) {
    return { state, changed: false, hostEffects, diagnostics: [] };
  }
  return {
    state: { ...state, activePageId: targetPage.id },
    changed: true,
    hostEffects,
    diagnostics: [],
  };
}
