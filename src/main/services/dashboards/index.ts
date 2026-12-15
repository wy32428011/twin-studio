import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DashboardSummary } from '../../../shared/bridge';
import { IPC } from '../../../shared/channels';
import { createEmptyDashboard, DashboardDocumentSchema, type DashboardDocument } from '../../../shared/dashboard';
import { ApplicationError } from '../../../shared/errors';
import type { MainServicesContext } from '../../context';
import { atomicWrite, cleanName, digest, isMissing, jsonBytes, parseJson, readProjectFile } from '../../util/files';
import { ProjectManager, type OpenProject } from '../projects';

const INDEX_PATH = 'dashboards/index.json';
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024;
const IndexSchema = z.object({
  format: z.literal('twin-studio/dashboards'),
  schemaVersion: z.literal(1),
  projectId: z.string().uuid(),
  dashboards: z.array(z.string().uuid()).max(10_000)
}).strict();
type DashboardIndex = z.infer<typeof IndexSchema>;

function sameId(a: string, b: string): boolean { return a.toLowerCase() === b.toLowerCase(); }
function documentPath(id: string): string { return `dashboards/${id}.json`; }

async function readIndex(project: OpenProject): Promise<{ index: DashboardIndex; hash: string | null }> {
  const projectId = project.session.project.projectId;
  let bytes: Buffer;
  try { bytes = await readProjectFile(project.session.rootPath, INDEX_PATH, MAX_INDEX_BYTES); }
  catch (error) {
    if (isMissing(error)) return { index: { format: 'twin-studio/dashboards', schemaVersion: 1, projectId, dashboards: [] }, hash: null };
    throw error;
  }
  const result = IndexSchema.safeParse(parseJson(bytes, '大屏索引'));
  if (!result.success || !sameId(result.data.projectId, projectId) || new Set(result.data.dashboards.map((id) => id.toLowerCase())).size !== result.data.dashboards.length) {
    throw new ApplicationError('INVALID_DASHBOARD_INDEX', '大屏索引损坏、版本不受支持或不属于当前项目，不能覆盖。', result.success ? undefined : result.error.message);
  }
  return { index: result.data, hash: digest(bytes) };
}

async function readDocument(project: OpenProject, id: string): Promise<{ document: DashboardDocument; hash: string }> {
  const bytes = await readProjectFile(project.session.rootPath, documentPath(id), MAX_DOCUMENT_BYTES);
  const result = DashboardDocumentSchema.safeParse(parseJson(bytes, '大屏文档'));
  if (!result.success || !sameId(result.data.projectId, project.session.project.projectId) || !sameId(result.data.dashboardId, id)) {
    throw new ApplicationError('INVALID_DASHBOARD', '大屏文档损坏、版本不受支持或不属于当前项目。', result.success ? undefined : result.error.message);
  }
  return { document: result.data, hash: digest(bytes) };
}

function indexedId(index: DashboardIndex, id: string): string {
  const found = index.dashboards.find((item) => sameId(item, id));
  if (!found) throw new ApplicationError('DASHBOARD_NOT_FOUND', '大屏不属于当前项目。');
  return found;
}

function checkedBytes(value: unknown, limit: number): Buffer {
  const bytes = jsonBytes(value);
  if (bytes.length > limit) throw new ApplicationError('DASHBOARD_TOO_LARGE', '大屏数据超过允许的文件大小。');
  return bytes;
}

export function registerDashboardServices(context: MainServicesContext, manager: ProjectManager): void {
  // 每个已打开项目维护各版本实际读到的摘要；不同窗口加载不能覆盖旧版本基线。
  const snapshots = new WeakMap<OpenProject, Map<string, Map<number, string>>>();
  const versionsFor = (project: OpenProject, id: string): Map<number, string> => {
    let documents = snapshots.get(project);
    if (!documents) { documents = new Map(); snapshots.set(project, documents); }
    const key = id.toLowerCase();
    let versions = documents.get(key);
    if (!versions) { versions = new Map(); documents.set(key, versions); }
    return versions;
  };
  const remember = (project: OpenProject, document: DashboardDocument, hash: string): void => {
    const versions = versionsFor(project, document.dashboardId);
    const previous = versions.get(document.revision);
    if (previous && previous !== hash) throw new ApplicationError('FILE_CONFLICT', '大屏内容已在外部更改，版本号却未变化；请重新打开项目。', undefined, true);
    versions.set(document.revision, hash);
  };

  context.handle(IPC.dashboardsList, (projectId: string) => manager.run(async (): Promise<DashboardSummary[]> => {
    const project = manager.getOpenProject(projectId);
    await manager.readProject(project);
    const { index } = await readIndex(project);
    const summaries: DashboardSummary[] = [];
    for (const id of index.dashboards) {
      const { document } = await readDocument(project, id);
      summaries.push({ dashboardId: document.dashboardId, name: document.name, revision: document.revision });
    }
    return summaries;
  }));

  context.handle(IPC.dashboardsLoad, (projectId: string, dashboardId: string) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    await manager.readProject(project);
    const { index } = await readIndex(project);
    const { document, hash } = await readDocument(project, indexedId(index, dashboardId));
    remember(project, document, hash);
    return document;
  }));

  context.handle(IPC.dashboardsCreate, (projectId: string, rawName: string) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    await manager.readProject(project);
    const name = cleanName(rawName);
    const { index, hash: indexHash } = await readIndex(project);
    if (index.dashboards.length >= 10_000) throw new ApplicationError('DASHBOARD_LIMIT', '项目大屏数量已达到上限。');
    const id = randomUUID();
    const parsed = DashboardDocumentSchema.safeParse(createEmptyDashboard(project.session.project.projectId, id, name));
    if (!parsed.success || !sameId(parsed.data.projectId, project.session.project.projectId) || !sameId(parsed.data.dashboardId, id) || parsed.data.revision !== 0) {
      throw new ApplicationError('INVALID_DASHBOARD', '新大屏未通过校验。', parsed.success ? undefined : parsed.error.message);
    }
    const nextIndex = IndexSchema.parse({ ...index, dashboards: [...index.dashboards, id] });
    const documentBytes = checkedBytes(parsed.data, MAX_DOCUMENT_BYTES);
    const indexBytes = checkedBytes(nextIndex, MAX_INDEX_BYTES);
    const transaction = await manager.beginTransaction(project, 'create-dashboard', { dashboardId: id, dashboardPath: documentPath(id), indexPath: INDEX_PATH, indexHash });
    const hash = await atomicWrite(project.session.rootPath, documentPath(id), documentBytes, null);
    await atomicWrite(project.session.rootPath, INDEX_PATH, indexBytes, indexHash);
    remember(project, parsed.data, hash);
    await manager.finishTransaction(project, transaction);
    return parsed.data;
  }));

  context.handle(IPC.dashboardsSave, (projectId: string, document: DashboardDocument, expectedRevision: number) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    await manager.readProject(project);
    if (!sameId(document.projectId, project.session.project.projectId) || document.revision !== expectedRevision) {
      throw new ApplicationError('REVISION_CONFLICT', '待保存的大屏不属于当前项目或版本不匹配。', undefined, true);
    }
    const { index } = await readIndex(project);
    const id = indexedId(index, document.dashboardId);
    const expectedHash = versionsFor(project, id).get(expectedRevision);
    if (!expectedHash) throw new ApplicationError('FILE_CONFLICT', '保存前必须先加载该版本的大屏。', undefined, true);
    const current = await readDocument(project, id);
    if (current.document.revision !== expectedRevision) throw new ApplicationError('REVISION_CONFLICT', '大屏已被其他操作修改，请重新加载。', undefined, true);
    if (current.hash !== expectedHash) throw new ApplicationError('FILE_CONFLICT', '大屏已在外部更改，请重新加载。', undefined, true);
    const result = DashboardDocumentSchema.safeParse({ ...document, revision: expectedRevision + 1 });
    if (!result.success || !Number.isSafeInteger(result.data.revision)) throw new ApplicationError('INVALID_DASHBOARD', '大屏数据未通过校验或版本已达到上限。', result.success ? undefined : result.error.message);
    const bytes = checkedBytes(result.data, MAX_DOCUMENT_BYTES);
    const nextHash = digest(bytes);
    const knownNext = versionsFor(project, id).get(result.data.revision);
    if (knownNext && knownNext !== nextHash) throw new ApplicationError('FILE_CONFLICT', '大屏版本已被其他内容使用，请重新打开项目。', undefined, true);
    const hash = await atomicWrite(project.session.rootPath, documentPath(id), bytes, expectedHash);
    remember(project, result.data, hash);
    return result.data;
  }));
}
