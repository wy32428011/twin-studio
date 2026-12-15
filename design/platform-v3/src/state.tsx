import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { createSeed, makeId, nowISO } from './seed';
import type { Dataset, Flow, FlowNode, Focus, PageId, Project, PrototypeState, Publication, Role, Scene, Tone } from './types';

const STORAGE_KEY = 'twin-studio-platform-ui-v3';
const pages: PageId[] = ['login', 'overview', 'projects', 'assets', 'scripts', 'devices', 'sources', 'flows', 'datasets', 'editor', 'screens', 'publish', 'live', 'history', 'alerts', 'logs', 'cleanup', 'storage', 'access', 'settings'];
const roleNames: Record<Role, string> = { admin: '平台管理员', editor: '场景设计师', viewer: '运行观察员' };

function loadState(): PrototypeState {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (parsed?.version === 2 && ['projects', 'devices', 'sources', 'flows', 'datasets', 'assets', 'scenes', 'publications', 'history', 'alerts', 'logs', 'members', 'audit'].every(key => Array.isArray(parsed[key])) && parsed.settings && ['admin', 'editor', 'viewer'].includes(parsed.role)) return parsed;
  } catch {}
  return createSeed();
}
function currentPage(): PageId {
  const value = location.hash.slice(1).split('?')[0] as PageId;
  return pages.includes(value) ? value : 'overview';
}
function currentFocus(): Focus {
  const query = new URLSearchParams(location.hash.split('?')[1] || '');
  const focus: Focus = {};
  for (const key of ['projectId', 'sceneId', 'deviceId', 'sourceId', 'flowId', 'datasetId', 'publicationId', 'alertId'] as const) {
    const value = query.get(key);
    if (value && value.length <= 128) focus[key] = value;
  }
  return focus;
}
export function formatTime(value: string | number, date = false): string {
  return new Date(value).toLocaleString('zh-CN', { ...(date ? { month: '2-digit', day: '2-digit' } : {}), hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}
export function validateFlow(flow: Flow): string[] {
  const errors: string[] = [];
  const ids = new Set(flow.nodes.map(node => node.id));
  const sources = flow.nodes.filter(node => node.type === 'source');
  if (!sources.length) errors.push('请添加一个数据源节点');
  if (!flow.nodes.some(node => node.type === 'dataset')) errors.push('请添加一个结果集节点');
  if (ids.size !== flow.nodes.length) errors.push('节点标识重复');
  if (flow.edges.some(edge => !ids.has(edge.source) || !ids.has(edge.target))) errors.push('连线引用了不存在的节点');
  const indegree = new Map(flow.nodes.map(node => [node.id, 0]));
  for (const edge of flow.edges) indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
  const queue = [...indegree].filter(([, n]) => n === 0).map(([id]) => id);
  let count = 0;
  while (queue.length) {
    const id = queue.shift()!;
    count++;
    for (const edge of flow.edges.filter(edge => edge.source === id)) {
      const n = (indegree.get(edge.target) ?? 0) - 1;
      indegree.set(edge.target, n);
      if (n === 0) queue.push(edge.target);
    }
  }
  if (count !== flow.nodes.length) errors.push('流程不能包含环形依赖');
  const reachable = new Set<string>();
  const pending = sources.map(node => node.id);
  while (pending.length) {
    const id = pending.shift()!;
    if (reachable.has(id)) continue;
    reachable.add(id);
    pending.push(...flow.edges.filter(edge => edge.source === id).map(edge => edge.target));
  }
  if (flow.nodes.some(node => !reachable.has(node.id))) errors.push('存在未接入数据源的节点，请补齐连线');
  return [...new Set(errors)];
}
function orderedNodes(flow: Flow): FlowNode[] {
  const done = new Set<string>();
  const result: FlowNode[] = [];
  while (result.length < flow.nodes.length) {
    const next = flow.nodes.find(node => !done.has(node.id) && flow.edges.filter(edge => edge.target === node.id).every(edge => done.has(edge.source)));
    if (!next) break;
    done.add(next.id);
    result.push(next);
  }
  return result;
}
function readField(row: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, row);
}

interface PrototypeContextValue {
  state: PrototypeState;
  page: PageId;
  focus: Focus;
  project: Project | undefined;
  scene: Scene | undefined;
  readonly: boolean;
  notice: { text: string; tone: Tone; id: number } | null;
  dismissNotice(): void;
  notify(text: string, tone?: Tone): void;
  navigate(page: PageId, focus?: Focus): void;
  selectProject(id: string): void;
  selectScene(id: string): void;
  setRole(role: Role): void;
  setTheme(theme: 'light' | 'dark'): void;
  resetDemo(): void;
  mutate(action: string, edit: (draft: PrototypeState) => void, target?: string): boolean;
  createProject(input: { name: string; code: string; description?: string; category?: Project['category'] }): string | null;
  createFlow(name: string): string | null;
  runFlow(id: string): string | null;
  publishFlow(id: string, note?: string): boolean;
  publishScene(id: string, options?: { name?: string; description?: string; access?: Publication['access'] }): string | null;
}
const PrototypeContext = createContext<PrototypeContextValue | null>(null);

export function PrototypeProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<PrototypeState>(loadState);
  const [page, setPage] = useState<PageId>(currentPage);
  const [focus, setFocus] = useState<Focus>(currentFocus);
  const [notice, setNotice] = useState<PrototypeContextValue['notice']>(null);
  const notify = useCallback((text: string, tone: Tone = 'success') => setNotice({ text, tone, id: Date.now() }), []);
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
    catch { notify('浏览器未能保存原型状态，刷新后可能恢复为初始演示。', 'warning'); }
  }, [state, notify]);
  useEffect(() => {
    const listener = () => {
      const nextFocus = currentFocus();
      setPage(currentPage());
      setFocus(nextFocus);
      setState(previous => {
        const publication = previous.publications.find(item => item.id === nextFocus.publicationId);
        const selectedScene = previous.scenes.find(item => item.id === (nextFocus.sceneId || publication?.sceneId));
        const projectId = selectedScene?.projectId || nextFocus.projectId;
        if (!projectId || !previous.projects.some(item => item.id === projectId)) return previous;
        const sceneId = selectedScene?.id || previous.scenes.find(item => item.projectId === projectId)?.id || '';
        return previous.selectedProjectId === projectId && previous.selectedSceneId === sceneId ? previous : { ...previous, selectedProjectId: projectId, selectedSceneId: sceneId };
      });
    };
    listener();
    window.addEventListener('hashchange', listener);
    return () => window.removeEventListener('hashchange', listener);
  }, []);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(null), 4800); return () => clearTimeout(timer); }, [notice]);
  const selectProject = useCallback((id: string) => setState(previous => ({ ...previous, selectedProjectId: id, selectedSceneId: previous.scenes.find(scene => scene.projectId === id)?.id ?? '' })), []);
  const selectScene = useCallback((id: string) => setState(previous => {
    const selected = previous.scenes.find(scene => scene.id === id);
    return selected ? { ...previous, selectedSceneId: id, selectedProjectId: selected.projectId } : previous;
  }), []);
  const navigate = useCallback((next: PageId, nextFocus: Focus = {}) => {
    setFocus(nextFocus);
    if (nextFocus.sceneId) selectScene(nextFocus.sceneId);
    else if (nextFocus.projectId) selectProject(nextFocus.projectId);
    setPage(next);
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(nextFocus)) if (value) query.set(key, value);
    location.hash = next + (query.size ? `?${query.toString()}` : '');
  }, [selectProject, selectScene]);
  const mutate = useCallback((action: string, edit: (draft: PrototypeState) => void, target = '') => {
    if (state.role === 'viewer') { notify('当前为观察员预览，请切换编辑者或管理员体验此操作。', 'warning'); return false; }
    setState(previous => {
      const draft = structuredClone(previous);
      edit(draft);
      const auditTarget = target.startsWith('[platform]') || target.startsWith('[project:') ? target : `[project:${draft.selectedProjectId}] ${target}`;
      draft.audit.unshift({ id: makeId('audit'), time: nowISO(), actor: roleNames[previous.role], action: `${action}（原型）`, target: auditTarget });
      draft.audit = draft.audit.slice(0, 160);
      return draft;
    });
    return true;
  }, [state.role, notify]);
  const createProject = useCallback((input: { name: string; code: string; description?: string; category?: Project['category'] }) => {
    if (!input.name.trim() || !input.code.trim()) { notify('请填写项目名称和项目编码。', 'warning'); return null; }
    if (state.projects.some(project => project.code.toLowerCase() === input.code.trim().toLowerCase())) { notify('项目编码已存在，请使用不同编码。', 'warning'); return null; }
    const id = makeId('project');
    const sceneId = makeId('scene');
    if (!mutate('创建项目', draft => {
      draft.projects.unshift({ id, name: input.name.trim(), code: input.code.trim(), description: input.description?.trim() || '新建的数字孪生项目', owner: roleNames[state.role], status: 'draft', category: input.category || 'factory', updatedAt: nowISO(), tags: ['待接入'] });
      draft.scenes.push({ id: sceneId, projectId: id, name: '主场景', revision: 1, entities: [], bindings: [], updatedAt: nowISO() });
      draft.selectedProjectId = id;
      draft.selectedSceneId = sceneId;
    }, input.name)) return null;
    notify('项目与主场景已创建，当前修改仅保存在 UI 原型中。');
    return id;
  }, [state.projects, state.role, mutate, notify]);
  const createFlow = useCallback((name: string) => {
    const id = makeId('flow');
    const sourceId = state.sources.find(source => source.projectId === state.selectedProjectId)?.id;
    const nodes: FlowNode[] = [
      { id: makeId('node'), type: 'source', label: '选择数据源', x: 35, y: 125, config: { sourceId: sourceId ?? '' } },
      { id: makeId('node'), type: 'map', label: '字段映射', x: 260, y: 125, config: { mappings: [] } },
      { id: makeId('node'), type: 'dataset', label: '结果集', x: 485, y: 125, config: { name: `${name}结果集` } },
    ];
    if (!mutate('创建流程', draft => draft.flows.unshift({ id, name: name.trim() || '未命名流程', description: '配置数据源、处理节点和结果输出。', projectId: state.selectedProjectId, status: 'draft', version: 0, nodes, edges: nodes.slice(1).map((node, i) => ({ id: makeId('edge'), source: nodes[i].id, target: node.id })), versions: [], lastRunAt: null, schedule: { enabled: false, intervalSeconds: 60 } }), name)) return null;
    return id;
  }, [state.sources, state.selectedProjectId, mutate]);
  const runFlow = useCallback((id: string) => {
    const flow = state.flows.find(item => item.id === id);
    if (!flow) return null;
    const errors = validateFlow(flow);
    const sourceNode = flow.nodes.find(node => node.type === 'source');
    const source = state.sources.find(item => item.id === sourceNode?.config.sourceId && item.projectId === flow.projectId);
    if (!source) errors.push('请在数据源节点中选择当前项目的数据源');
    if (source?.status === 'disabled') errors.push('数据源已停用，请先启用');
    if (errors.length) { notify(errors.join('；'), 'warning'); return null; }
    const started = performance.now();
    const devices = state.devices.filter(device => device.projectId === flow.projectId);
    let rows: Record<string, unknown>[] = devices.length ? devices.map(device => ({ deviceId: device.code, name: device.name, ...device.values, values: { ...device.values }, status: device.status, time: nowISO() })) : [{ ...source!.sample }];
    const inputCount = rows.length;
    try {
      for (const node of orderedNodes(flow)) {
        if (node.type === 'map' && Array.isArray(node.config.mappings)) {
          rows = rows.map(row => {
            const next = { ...row };
            for (const mapping of node.config.mappings as Array<{ from: string; to: string; type: string }>) {
              if (!mapping.from || !mapping.to) continue;
              if ([...mapping.from.split('.'), mapping.to].some(key => ['__proto__', 'prototype', 'constructor'].includes(key))) throw new Error('字段映射不能使用保留属性名');
              const value = readField(row, mapping.from);
              if (value === undefined) continue;
              const transformed = mapping.type === 'number' ? Number(value) : mapping.type === 'boolean' ? value === true || value === 'true' || value === 1 : String(value);
              if (typeof transformed === 'number' && !Number.isFinite(transformed)) throw new Error(`字段 ${mapping.from} 无法转换为数字`);
              next[mapping.to] = transformed;
            }
            return next;
          });
        }
        if (node.type === 'filter' && node.config.field) {
          const expected = Number(node.config.value ?? 0);
          rows = rows.filter(row => {
            const value = Number(readField(row, String(node.config.field)));
            return node.config.operator === 'gt' ? value > expected : node.config.operator === 'lt' ? value < expected : node.config.operator === 'lte' ? value <= expected : node.config.operator === 'eq' ? value === expected : value >= expected;
          });
        }
      }
    } catch (error) { notify(error instanceof Error ? error.message : '演示字段处理失败。', 'danger'); return null; }
    rows = rows.map(({ values: _, ...row }) => row);
    const existing = state.datasets.find(dataset => dataset.sourceFlowId === id);
    const datasetId = existing?.id || makeId('dataset');
    const dataset: Dataset = { id: datasetId, projectId: flow.projectId, name: String(flow.nodes.find(node => node.type === 'dataset')?.config.name || `${flow.name}结果集`), sourceFlowId: id, columns: [...new Set(rows.flatMap(Object.keys))], rows, status: rows.length ? 'ready' : 'empty', version: (existing?.version ?? 0) + 1, updatedAt: nowISO() };
    const durationMs = Math.max(1, Math.round(performance.now() - started));
    if (!mutate('运行流程', draft => {
      draft.datasets = [dataset, ...draft.datasets.filter(item => item.id !== datasetId)];
      const target = draft.flows.find(item => item.id === id)!;
      target.lastRunAt = nowISO();
      draft.logs.unshift({ id: makeId('run'), projectId: flow.projectId, flowId: id, flowName: flow.name, status: 'success', time: nowISO(), durationMs, inputCount, outputCount: rows.length, message: '在原型中对示例数据执行字段处理；耗时仅为浏览器内计算，不代表后端性能。', steps: orderedNodes(flow).map(node => ({ nodeId: node.id, name: node.label, status: 'success', rows: node.type === 'source' ? inputCount : rows.length, durationMs: 1 })) });
      draft.logs = draft.logs.slice(0, 100);
    }, flow.name)) return null;
    notify(`演示运行完成，生成 ${rows.length} 条结果；未连接后端。`);
    return datasetId;
  }, [state.flows, state.sources, state.devices, state.datasets, mutate, notify]);
  const publishFlow = useCallback((id: string, note = '发布演示流程版本') => {
    const flow = state.flows.find(item => item.id === id);
    if (!flow) return false;
    const errors = validateFlow(flow);
    if (errors.length) { notify(errors.join('；'), 'warning'); return false; }
    const success = mutate('发布流程', draft => {
      const target = draft.flows.find(item => item.id === id)!;
      target.version += 1;
      target.status = 'published';
      target.versions.unshift({ version: target.version, at: nowISO(), note, nodes: structuredClone(target.nodes), edges: structuredClone(target.edges) });
    }, flow.name);
    if (success) notify('已保存演示发布快照，草稿后续修改不会改变该快照。');
    return success;
  }, [state.flows, mutate, notify]);
  const publishScene = useCallback((id: string, options: { name?: string; description?: string; access?: Publication['access'] } = {}) => {
    const scene = state.scenes.find(item => item.id === id);
    if (!scene) return null;
    if (!scene.entities.length) { notify('请先向场景中拖入模型，再发布运行视图。', 'warning'); return null; }
    if (scene.bindings.some(binding => !scene.entities.some(entity => entity.id === binding.entityId) || !state.devices.some(device => device.id === binding.deviceId && device.projectId === scene.projectId))) { notify('存在失效设备或模型绑定，请先修复。', 'warning'); return null; }
    const publicationId = makeId('publication');
    const version = Math.max(0, ...state.publications.filter(item => item.sceneId === id).map(item => item.version)) + 1;
    if (!mutate('发布场景', draft => draft.publications.unshift({ id: publicationId, projectId: scene.projectId, sceneId: id, name: options.name || `${scene.name}运行视图`, version, revision: scene.revision, access: options.access || 'project', status: 'published', createdAt: nowISO(), description: options.description || 'UI 原型中的场景发布快照。', sceneSnapshot: structuredClone(scene) }), scene.name)) return null;
    notify('演示发布成功，可进入运行视图检查固定版本与设备绑定。');
    return publicationId;
  }, [state.scenes, state.devices, state.publications, mutate, notify]);
  const value = useMemo<PrototypeContextValue>(() => ({
    state, page, focus, notice, project: state.projects.find(project => project.id === state.selectedProjectId), scene: state.scenes.find(scene => scene.id === state.selectedSceneId), readonly: state.role === 'viewer',
    notify, navigate, selectProject, selectScene, mutate, createProject, createFlow, runFlow, publishFlow, publishScene,
    dismissNotice: () => setNotice(null),
    setRole: role => setState(previous => ({ ...previous, role })),
    setTheme: theme => setState(previous => ({ ...previous, settings: { ...previous.settings, theme } })),
    resetDemo: () => { setState(createSeed()); setFocus({}); navigate('overview'); notify('演示数据已重置，没有修改真实项目。'); },
  }), [state, page, focus, notice, notify, navigate, selectProject, selectScene, mutate, createProject, createFlow, runFlow, publishFlow, publishScene]);
  return <PrototypeContext.Provider value={value}>{children}</PrototypeContext.Provider>;
}
export function usePrototype(): PrototypeContextValue {
  const value = useContext(PrototypeContext);
  if (!value) throw new Error('PrototypeProvider is missing');
  return value;
}
