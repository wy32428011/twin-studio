import { DashboardDocumentSchema, createEmptyDashboard, type DashboardDocument } from '../../shared/dashboard';
import type { DashboardStorage } from './DashboardWorkspace';

const KEY = 'twin-studio.dashboard-workspace-preview.v1';
export const PREVIEW_PROJECT = 'b01ed4f0-118d-4f00-b5f0-bac99385a07d';

// 预览存储与项目数据隔离；遇到损坏数据只报错，不覆盖。
function read(projectId: string): DashboardDocument[] {
  if (projectId !== PREVIEW_PROJECT) throw new Error('预览项目不匹配。');
  const text = window.localStorage.getItem(KEY);
  if (text === null) return [];
  const value: unknown = JSON.parse(text);
  if (!Array.isArray(value) || value.length > 1000) throw new Error('预览数据格式无效，不能覆盖。');
  const docs = value.map(item => DashboardDocumentSchema.parse(item));
  if (docs.some(doc => doc.projectId !== projectId) || new Set(docs.map(doc => doc.dashboardId)).size !== docs.length) throw new Error('预览数据项目或标识无效，不能覆盖。');
  return docs;
}
function write(docs: DashboardDocument[]) { window.localStorage.setItem(KEY, JSON.stringify(docs)); }

export const previewDashboardStorage: DashboardStorage = {
  async list(projectId) { return read(projectId).map(doc => ({ dashboardId: doc.dashboardId, name: doc.name, revision: doc.revision })); },
  async load(projectId, id) { const doc = read(projectId).find(item => item.dashboardId === id); if (!doc) throw new Error('大屏不存在。'); return doc; },
  async create(projectId, name) { const docs = read(projectId); const doc = createEmptyDashboard(projectId, crypto.randomUUID(), name); write([...docs, doc]); return doc; },
  async save(projectId, document, expectedRevision) {
    const docs = read(projectId); const index = docs.findIndex(item => item.dashboardId === document.dashboardId);
    if (index < 0 || document.projectId !== projectId) throw new Error('大屏不存在或不属于当前项目。');
    if (docs[index].revision !== expectedRevision || document.revision !== expectedRevision) throw new Error('大屏版本冲突，请重新读取。');
    const next = DashboardDocumentSchema.parse({ ...document, revision: expectedRevision + 1 });
    docs[index] = next; write(docs); return next;
  },
};
