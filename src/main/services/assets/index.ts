import { app, dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { gltfModelParameterPack } from '../../../engine/capabilities';
import { IPC } from '../../../shared/channels';
import { BUILTIN_MODEL_LICENSE_URL, builtinPackagePath, findBuiltinModel, matchesBuiltinModel } from '../../../shared/builtin-models';
import { ApplicationError } from '../../../shared/errors';
import { normalizeName, ProjectAssetSchema } from '../../../shared/schema';
import type { AssetFileStatus, AssetReferenceReport, ImportableAssetKind, ProjectAsset } from '../../../shared/types';
import type { BatchImportOptions } from '../../../shared/simulation';
import type { MainServicesContext, TelemetryMainService } from '../../context';
import { cleanName, copyFileExclusive, digestFile, ensureProjectDirectory, isMissing, projectPath, selectedFile, validateRelativePath } from '../../util/files';
import { imageDimensions } from '../../util/images';
import { containsAssetId } from '../../util/asset-references';
import { AssetStreamRegistry, fileResponse, openVerifiedFile } from '../../util/asset-stream';
import { ProjectManager, type OpenProject } from '../projects';
import { readScene } from '../scenes';

interface SourceFile { source: string; sourceRoot: string; sourceRelative: string; relative: string; expected?: { sha256: string; size: number }; }
interface ImportSpec {
  assetId: string;
  name: string;
  kind: ImportableAssetKind;
  entry: string;
  files: SourceFile[];
  metadata: ProjectAsset['metadata'];
  sourceUnit?: ProjectAsset['sourceUnit'];
}

const MAX_DESCRIPTOR = 32 * 1024 * 1024;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function currentWindow(context: MainServicesContext): Electron.BrowserWindow {
  const window = context.getWindow();
  if (!window || window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用。');
  return window;
}

const UNIT_BUTTONS: readonly ProjectAsset['sourceUnit'][] = ['m', 'cm', 'mm'];

async function confirmModelUnit(
  context: MainServicesContext,
  file: string,
  defaultUnit: ProjectAsset['sourceUnit'] = 'm',
  allowApplyAll = false
): Promise<{ unit: ProjectAsset['sourceUnit']; applyToAll: boolean } | null> {
  const defaultId = Math.max(0, UNIT_BUTTONS.indexOf(defaultUnit));
  const answer = await dialog.showMessageBox(currentWindow(context), {
    type: 'question',
    title: '确认模型单位',
    message: `“${path.basename(file)}”中的坐标数值使用什么单位？`,
    detail: 'glTF / GLB 的标准单位是米。如模型数据实际按其他单位导出，请选择对应单位；场景将按此换算为米。',
    buttons: ['米', '厘米', '毫米', '取消'],
    defaultId,
    cancelId: 3,
    noLink: true,
    ...(allowApplyAll ? { checkboxLabel: '将此单位应用于本次全部模型', checkboxChecked: false } : {})
  });
  if (answer.response < 0 || answer.response > 2) return null;
  return { unit: UNIT_BUTTONS[answer.response], applyToAll: Boolean(answer.checkboxChecked) };
}

function extractUris(value: unknown, found: Set<string>): void {
  if (Array.isArray(value)) { value.forEach((item) => extractUris(item, found)); return; }
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (key === 'uri') {
      if (typeof item !== 'string') throw new ApplicationError('INVALID_GLTF_URI', 'glTF 依赖 URI 必须是字符串。');
      if (!/^data:/i.test(item)) found.add(item);
    } else extractUris(item, found);
  }
}

function decodeDependency(uri: string): string {
  if (!uri || /[?#\\]/.test(uri) || /%2f|%5c/i.test(uri)) throw new ApplicationError('UNSAFE_GLTF_URI', 'glTF 依赖路径无效或包含查询、片段和转义分隔符。', uri);
  let decoded: string;
  try { decoded = uri.split('/').map((part) => decodeURIComponent(part)).join('/'); }
  catch { throw new ApplicationError('UNSAFE_GLTF_URI', 'glTF 依赖路径的编码无效。', uri); }
  validateRelativePath(decoded);
  return decoded;
}

async function gltfDocument(file: string): Promise<unknown> {
  const stat = await fs.stat(file);
  if (path.extname(file).toLowerCase() === '.gltf') {
    if (stat.size > MAX_DESCRIPTOR) throw new ApplicationError('FILE_TOO_LARGE', 'glTF 描述文件过大。');
    try { return JSON.parse((await fs.readFile(file)).toString('utf8')) as unknown; }
    catch (error) { throw new ApplicationError('INVALID_GLTF', 'glTF 不是有效 JSON。', error instanceof Error ? error.message : undefined); }
  }
  const handle = await fs.open(file, 'r');
  try {
    const header = Buffer.alloc(20);
    if ((await handle.read(header, 0, header.length, 0)).bytesRead !== header.length || header.readUInt32LE(0) !== 0x46546c67 || header.readUInt32LE(4) !== 2 || header.readUInt32LE(8) !== stat.size) {
      throw new ApplicationError('INVALID_GLB', 'GLB 文件头或长度无效。');
    }
    const length = header.readUInt32LE(12);
    if (header.readUInt32LE(16) !== 0x4e4f534a || length > MAX_DESCRIPTOR || length + 20 > stat.size) throw new ApplicationError('INVALID_GLB', 'GLB 的 JSON 数据块无效或过大。');
    const bytes = Buffer.alloc(length);
    if ((await handle.read(bytes, 0, length, 20)).bytesRead !== length) throw new ApplicationError('INVALID_GLB', 'GLB 文件不完整。');
    try { return JSON.parse(bytes.toString('utf8').replace(/[\u0000\s]+$/, '')) as unknown; }
    catch (error) { throw new ApplicationError('INVALID_GLB', 'GLB 的 JSON 数据块无效。', error instanceof Error ? error.message : undefined); }
  } finally { await handle.close(); }
}

async function modelSpec(file: string, kind: ImportableAssetKind): Promise<ImportSpec> {
  const selected = await selectedFile(file);
  const before = await digestFile(selected.fullPath);
  const document = await gltfDocument(selected.fullPath);
  const after = await digestFile(selected.fullPath);
  if (before.sha256 !== after.sha256 || before.size !== after.size) throw new ApplicationError('SOURCE_CHANGED', '模型预检期间源文件发生变化。');
  const version = (document as { asset?: { version?: unknown } } | null)?.asset?.version;
  if (typeof version !== 'string' || !/^2(?:\.|$)/.test(version)) throw new ApplicationError('UNSUPPORTED_GLTF', '仅支持 glTF 2.0 / GLB 2.0 资源。');
  const uris = new Set<string>();
  extractUris(document, uris);
  const files: SourceFile[] = [{ source: selected.fullPath, sourceRoot: selected.base, sourceRelative: selected.filename, relative: selected.filename, expected: after }];
  const paths = new Map([[selected.filename.toLocaleLowerCase('en-US'), selected.filename]]);
  for (const uri of uris) {
    const relative = decodeDependency(uri);
    const key = relative.toLocaleLowerCase('en-US');
    const existing = paths.get(key);
    if (existing !== undefined) {
      if (relative !== existing) throw new ApplicationError('ASSET_PATH_CONFLICT', 'glTF 的依赖文件名称发生大小写冲突。', relative);
      continue;
    }
    let dependency: string;
    try { dependency = await projectPath(selected.base, relative); }
    catch (error) { if (isMissing(error)) throw new ApplicationError('MISSING_GLTF_DEPENDENCY', '找不到 glTF 的相对依赖文件。', relative); throw error; }
    const stat = await fs.lstat(dependency);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new ApplicationError('MISSING_GLTF_DEPENDENCY', 'glTF 依赖不是普通文件。', relative);
    paths.set(key, relative);
    files.push({ source: dependency, sourceRoot: selected.base, sourceRelative: relative, relative });
  }
  let parameterPack: ReturnType<typeof gltfModelParameterPack> = null;
  if (kind === 'model') {
    try { parameterPack = gltfModelParameterPack(document); }
    catch (error) { throw new ApplicationError('INVALID_MODEL_PARAMETERS', '模型参数声明无效。', error instanceof Error ? error.message : undefined); }
  }
  return { assetId: randomUUID(), name: cleanName(path.basename(selected.filename, path.extname(selected.filename))), kind, entry: selected.filename, files,
    metadata: { sourceName: selected.filename, ...(parameterPack ? { modelParameterPack: parameterPack } : {}) } };
}

async function dxfUnit(
  file: string,
  context: MainServicesContext,
  batchUnit?: ProjectAsset['sourceUnit'] | null,
  defaultUnit?: ProjectAsset['sourceUnit'],
  allowApplyAll = false
): Promise<{ unit: ProjectAsset['sourceUnit']; code: number | null; chosen: boolean; applyToAll?: boolean } | null> {
  const handle = await fs.open(file, 'r');
  let data: Buffer;
  let fileSize: number;
  try {
    const stat = await handle.stat();
    fileSize = stat.size;
    data = Buffer.alloc(Math.min(stat.size, 4 * 1024 * 1024));
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    data = data.subarray(0, bytesRead);
  } finally { await handle.close(); }
  if (data.subarray(0, 22).toString('ascii').startsWith('AutoCAD Binary DXF')) throw new ApplicationError('UNSUPPORTED_DXF', '暂不支持二进制 DXF，请转换为文本 DXF 后导入。');
  const lines = data.toString('utf8').split(/\r\n|\r|\n/);
  let section = false;
  let inHeader = false;
  let sawHeader = false;
  let finishedHeader = false;
  let unitCode: number | null = null;
  for (let index = 0; index + 1 < lines.length; index += 2) {
    const code = Number.parseInt(lines[index].trim(), 10);
    const value = lines[index + 1].trim();
    if (code === 0 && value === 'SECTION') { section = true; continue; }
    if (section && code === 2) { inHeader = value === 'HEADER'; sawHeader ||= inHeader; section = false; continue; }
    if (inHeader && code === 0 && value === 'ENDSEC') { finishedHeader = true; break; }
    if (inHeader && code === 9 && value === '$INSUNITS') {
      if (index + 3 >= lines.length || Number.parseInt(lines[index + 2].trim(), 10) !== 70 || !/^\d+$/.test(lines[index + 3].trim())) throw new ApplicationError('INVALID_DXF', 'DXF 单位声明无效。');
      unitCode = Number(lines[index + 3].trim());
      break;
    }
  }
  if (!sawHeader) throw new ApplicationError('INVALID_DXF', '未找到有效的文本 DXF 文件头。');
  if (unitCode === null && !finishedHeader) throw new ApplicationError('INVALID_DXF', fileSize > data.length ? 'DXF 文件头过大，无法安全确认单位。' : 'DXF 文件头不完整。');
  if (unitCode === 4 || unitCode === 5 || unitCode === 6) return { unit: unitCode === 4 ? 'mm' : unitCode === 5 ? 'cm' : 'm', code: unitCode, chosen: false };
  if (unitCode !== null && unitCode !== 0) throw new ApplicationError('UNSUPPORTED_DXF_UNIT', 'DXF 使用当前场景契约不支持的单位，请先转换为毫米、厘米或米。', `INSUNITS=${unitCode}`);
  if (batchUnit) return { unit: batchUnit, code: unitCode, chosen: true, applyToAll: true };
  const dxfButtons = ['mm', 'cm', 'm'] as const;
  const defaultId = defaultUnit ? dxfButtons.indexOf(defaultUnit) : 3;
  const answer = await dialog.showMessageBox(currentWindow(context), {
    type: 'question',
    title: '选择 DXF 单位',
    message: `“${path.basename(file)}”未声明可用单位，请选择原始图纸单位。`,
    buttons: ['毫米', '厘米', '米', '取消'],
    defaultId: defaultId >= 0 ? defaultId : 3,
    cancelId: 3,
    noLink: true,
    ...(allowApplyAll ? { checkboxLabel: '将此单位应用于本次全部模型', checkboxChecked: false } : {})
  });
  if (answer.response < 0 || answer.response > 2) return null;
  return { unit: dxfButtons[answer.response], code: unitCode, chosen: true, applyToAll: Boolean(answer.checkboxChecked) };
}

async function singleSpec(
  file: string,
  kind: ImportableAssetKind,
  context: MainServicesContext,
  dxfUnitContext?: {
    batchUnit: ProjectAsset['sourceUnit'] | null;
    defaultUnit?: ProjectAsset['sourceUnit'];
    allowApplyAll: boolean;
    onUnitChosen?: (unit: ProjectAsset['sourceUnit'], applyToAll: boolean) => void;
  }
): Promise<ImportSpec | null> {
  const selected = await selectedFile(file);
  const extension = path.extname(selected.filename).toLowerCase();
  const allowed: Record<ImportableAssetKind, string[]> = {
    model: ['.gltf', '.glb'], environment: ['.gltf', '.glb'],
    skybox: ['.hdr', '.exr', '.png', '.jpg', '.jpeg', '.webp'],
    image: ['.png', '.jpg', '.jpeg', '.webp'], dxf: ['.dxf'], script: ['.js', '.mjs']
  };
  if (!allowed[kind].includes(extension)) throw new ApplicationError('UNSUPPORTED_ASSET', '所选文件的类型与资源类别不匹配。', selected.filename);
  if (kind === 'model' || kind === 'environment') return modelSpec(file, kind);
  const before = await digestFile(selected.fullPath);
  const metadata: ProjectAsset['metadata'] = { sourceName: selected.filename };
  if (kind === 'skybox' || kind === 'image') {
    const dimensions = await imageDimensions(selected.fullPath);
    metadata.width = dimensions.width;
    metadata.height = dimensions.height;
    if (kind === 'skybox') metadata.projection = 'equirectangular';
  }
  let sourceUnit: ProjectAsset['sourceUnit'] = 'm';
  if (kind === 'dxf') {
    const info = await dxfUnit(selected.fullPath, context, dxfUnitContext?.batchUnit, dxfUnitContext?.defaultUnit, dxfUnitContext?.allowApplyAll);
    if (!info) return null;
    sourceUnit = info.unit;
    metadata.dxfInsUnits = info.code;
    metadata.unitSpecifiedByUser = info.chosen;
    if (info.chosen) dxfUnitContext?.onUnitChosen?.(info.unit, Boolean(info.applyToAll));
  }
  const after = await digestFile(selected.fullPath);
  if (before.sha256 !== after.sha256 || before.size !== after.size) throw new ApplicationError('SOURCE_CHANGED', '资源预检期间源文件发生变化。');
  return { assetId: randomUUID(), name: cleanName(path.basename(selected.filename, extension)), kind, entry: selected.filename, files: [{ source: selected.fullPath, sourceRoot: selected.base, sourceRelative: selected.filename, relative: selected.filename, expected: after }], metadata, sourceUnit };
}

async function commitImport(manager: ProjectManager, project: OpenProject, specs: ImportSpec[]): Promise<ProjectAsset[]> {
  manager.requireWritable(project);
  await manager.readProject(project);
  const manifest = await manager.readManifest(project);
  const names = new Set(manifest.assets.map((asset) => `${asset.kind}:${normalizeName(asset.name)}`));
  for (const spec of specs) {
    const key = `${spec.kind}:${normalizeName(spec.name)}`;
    if (names.has(key)) throw new ApplicationError('DUPLICATE_ASSET_NAME', `已存在同类型同名资源：${spec.name}。`);
    names.add(key);
  }
  for (const spec of specs) for (const source of spec.files) {
    if (await projectPath(source.sourceRoot, source.sourceRelative) !== source.source) throw new ApplicationError('UNSAFE_SOURCE', '导入源路径发生变化。');
    if (source.expected) {
      const actual = await digestFile(source.source);
      if (actual.sha256 !== source.expected.sha256 || actual.size !== source.expected.size) throw new ApplicationError('SOURCE_CHANGED', '导入前源文件已发生变化。', source.relative);
    }
  }
  const transaction = await manager.beginTransaction(project, 'import-assets', {
    assets: specs.map((spec) => ({ assetId: spec.assetId, name: spec.name, kind: spec.kind, entry: spec.entry, files: spec.files.map((file) => file.relative), metadata: spec.metadata, sourceUnit: spec.sourceUnit ?? 'm' })),
    baseRevision: manifest.revision
  });
  await ensureProjectDirectory(project.session.rootPath, 'assets/packages');
  const imported: ProjectAsset[] = [];
  for (const spec of specs) {
    const prefix = `assets/packages/${spec.assetId}`;
    const directory = await projectPath(project.session.rootPath, prefix, true);
    await fs.mkdir(directory);
    const files: ProjectAsset['files'] = [];
    for (const source of spec.files) {
      const segments = validateRelativePath(source.relative);
      if (segments.length > 1) await ensureProjectDirectory(project.session.rootPath, `${prefix}/${segments.slice(0, -1).join('/')}`);
      const destinationRelative = `${prefix}/${source.relative}`;
      const destination = await projectPath(project.session.rootPath, destinationRelative, true);
      if (await projectPath(source.sourceRoot, source.sourceRelative) !== source.source) throw new ApplicationError('UNSAFE_SOURCE', '导入源路径发生变化。');
      const sourceInfo = await digestFile(source.source);
      if (source.expected && (sourceInfo.sha256 !== source.expected.sha256 || sourceInfo.size !== source.expected.size)) throw new ApplicationError('SOURCE_CHANGED', '导入前源文件已发生变化。', source.relative);
      await copyFileExclusive(source.source, destination);
      if (await projectPath(source.sourceRoot, source.sourceRelative) !== source.source) throw new ApplicationError('UNSAFE_SOURCE', '导入期间源路径发生变化。');
      const copiedInfo = await digestFile(destination);
      if (sourceInfo.size !== copiedInfo.size || sourceInfo.sha256 !== copiedInfo.sha256) throw new ApplicationError('SOURCE_CHANGED', '导入期间源文件发生变化，资源清单未提交。', source.relative);
      files.push({ path: destinationRelative, ...copiedInfo });
    }
    const metadata = { ...spec.metadata };
    if (spec.kind === 'skybox' && metadata.projection === 'cubemap') {
      metadata.faces = Object.fromEntries(spec.files.map((file) => [path.basename(file.relative, path.extname(file.relative)), `${prefix}/${file.relative}`]));
    }
    const result = ProjectAssetSchema.safeParse({ assetId: spec.assetId, name: spec.name, kind: spec.kind, entry: `${prefix}/${spec.entry}`, files, createdAt: new Date().toISOString(), sourceUnit: spec.sourceUnit ?? 'm', metadata });
    if (!result.success) throw new ApplicationError('INVALID_ASSET', '资源数据未通过校验。', result.error.message);
    imported.push(result.data);
  }
  await manager.updateManifest(project, { ...manifest, assets: [...manifest.assets, ...imported] });
  await manager.finishTransaction(project, transaction);
  return imported;
}

function dependentAssetIds(assets: ProjectAsset[], assetId: string): Set<string> {
  const related = new Set([assetId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const asset of assets) {
      if (related.has(asset.assetId)) continue;
      if ([...related].some((id) => containsAssetId(asset.metadata, id))) {
        related.add(asset.assetId);
        changed = true;
      }
    }
  }
  return related;
}

async function inspectAssetFile(root: string, file: ProjectAsset['files'][number]): Promise<AssetFileStatus> {
  try {
    const target = await projectPath(root, file.path);
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink()) return { path: file.path, state: 'unavailable', detail: '目标不是可安全读取的普通文件。' };
    const actual = await digestFile(target);
    return { path: file.path, state: actual.size === file.size && actual.sha256 === file.sha256 ? 'ok' : 'changed' };
  } catch (error) {
    if (isMissing(error)) return { path: file.path, state: 'missing' };
    return { path: file.path, state: 'unavailable', detail: error instanceof Error ? error.message : '无法检查文件。' };
  }
}

async function references(manager: ProjectManager, project: OpenProject, assetId: string): Promise<AssetReferenceReport> {
  const current = await manager.readProject(project);
  const manifest = await manager.readManifest(project);
  if (!manifest.assets.some((asset) => asset.assetId === assetId)) throw new ApplicationError('ASSET_NOT_FOUND', '资源不属于当前项目。');
  const related = dependentAssetIds(manifest.assets, assetId);
  const ids = [...related];
  const matches = (value: unknown) => ids.some((id) => containsAssetId(value, id));
  const scenes: AssetReferenceReport['scenes'] = [];
  for (const summary of current.scenes) {
    const document = await readScene(project, summary.sceneId, true);
    const { entities, ...sceneFields } = document;
    const matchedEntities = entities.filter(matches).map(({ entityId, name }) => ({ entityId, name }));
    const hasOtherMatches = matches(sceneFields);
    if (matchedEntities.length || hasOtherMatches) scenes.push({ ...summary, entities: matchedEntities, hasOtherMatches });
  }
  const dependentAssets = manifest.assets.filter((asset) => asset.assetId !== assetId && related.has(asset.assetId))
    .map(({ assetId: id, name, kind }) => ({ assetId: id, name, kind }));
  return { scenes, dependentAssets };
}

export function registerAssetServices(context: MainServicesContext, manager: ProjectManager, streams: AssetStreamRegistry, hasHistoricalAssetReferences?: (projectId: string, assetId: string) => Promise<boolean>): void {
  context.handle(IPC.assetsList, (projectId: string) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    await manager.readProject(project);
    return (await manager.readManifest(project)).assets;
  }));
  context.handle(IPC.assetsImportBuiltin, (projectId: string, modelKey: string) => manager.run(async () => {
    const model = findBuiltinModel(modelKey);
    if (!model) throw new ApplicationError('BUILTIN_MODEL_NOT_FOUND', '默认模型不在应用目录中。');
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    await manager.readProject(project);
    const manifest = await manager.readManifest(project);
    const existing = manifest.assets.find((asset) => matchesBuiltinModel(asset, model));
    if (existing) {
      for (const file of existing.files) {
        const status = await inspectAssetFile(project.session.rootPath, file);
        if (status.state !== 'ok') throw new ApplicationError('BUILTIN_MODEL_DAMAGED', '已入库的默认模型文件缺失或已改变，请在项目资源中诊断恢复，或处理引用后删除再重新添加。', file.path);
      }
      return existing;
    }

    const appDefaultModelsRoot = path.join(app.getAppPath(), 'resources', 'default-models');
    const fallbackDefaultModelsRoot = path.resolve(__dirname, '..', '..', 'resources', 'default-models');
    const root = app.isPackaged
      ? path.join(process.resourcesPath, 'default-models')
      : (await fs.stat(appDefaultModelsRoot).then((stat) => stat.isDirectory(), () => false))
        ? appDefaultModelsRoot
        : fallbackDefaultModelsRoot;
    const spec = await modelSpec(await projectPath(root, model.entry), 'model');
    for (const file of model.files.filter((item) => /\.txt$/i.test(item.path))) {
      spec.files.push({ source: await projectPath(root, file.path), sourceRoot: root, sourceRelative: file.path, relative: builtinPackagePath(file.path) });
    }
    if (spec.files.length !== model.files.length) throw new ApplicationError('BUILTIN_MODEL_INVALID', '默认模型的依赖清单与应用目录不一致。');
    for (const source of spec.files) {
      const expected = model.files.find((file) => builtinPackagePath(file.path) === source.relative);
      const actual = await digestFile(source.source);
      if (!expected || actual.sha256 !== expected.sha256 || actual.size !== expected.size) {
        throw new ApplicationError('BUILTIN_MODEL_INVALID', '默认模型或配套文件已改变，请恢复应用自带资源。', source.relative);
      }
      source.expected = { size: expected.size, sha256: expected.sha256 };
    }
    const names = new Set(manifest.assets.filter((asset) => asset.kind === 'model').map((asset) => normalizeName(asset.name)));
    spec.name = model.name;
    for (let suffix = 2; names.has(normalizeName(spec.name)); suffix++) spec.name = `${model.name}（默认 ${suffix}）`;
    spec.sourceUnit = 'm';
    spec.metadata = {
      ...spec.metadata, builtinKey: model.key, builtinRevision: model.revision, category: model.category,
      author: model.author, license: model.license, licenseUrl: BUILTIN_MODEL_LICENSE_URL, sourceUrl: model.sourceUrl
    };
    return (await commitImport(manager, project, [spec]))[0];
  }));
  context.handle(IPC.assetsInspect, (projectId: string, assetId: string) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    const manifest = await manager.readManifest(project);
    const asset = manifest.assets.find((item) => item.assetId === assetId);
    if (!asset) throw new ApplicationError('ASSET_NOT_FOUND', '资源不属于当前项目。');
    const result: AssetFileStatus[] = [];
    for (const file of asset.files) result.push(await inspectAssetFile(project.session.rootPath, file));
    return result;
  }));
  context.handle(IPC.assetsRepairFile, (projectId: string, assetId: string, filePath: string) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    manager.assertNotDirty();
    const manifest = await manager.readManifest(project);
    const asset = manifest.assets.find((item) => item.assetId === assetId);
    const file = asset?.files.find((item) => item.path === filePath);
    if (!asset || !file) throw new ApplicationError('ASSET_NOT_FOUND', '资源文件不属于当前项目。');
    if (streams.hasActive(projectId, assetId)) throw new ApplicationError('ASSET_BUSY', '资源正在被读取，请关闭相关视图后重试。');
    const issue = await inspectAssetFile(project.session.rootPath, file);
    if (issue.state !== 'missing') throw new ApplicationError('ASSET_NOT_MISSING', '只允许恢复缺失文件；现有或不安全的文件不会被覆盖。');
    const choice = await dialog.showOpenDialog(currentWindow(context), { title: `选择资源原文件：${path.basename(file.path)}`, properties: ['openFile'] });
    if (choice.canceled || !choice.filePaths[0]) return false;
    const source = await selectedFile(choice.filePaths[0]);
    const actual = await digestFile(source.fullPath);
    if (actual.size !== file.size || actual.sha256 !== file.sha256) {
      throw new ApplicationError('ASSET_REPAIR_MISMATCH', '所选文件与原资源的大小或摘要不一致，未进行恢复。');
    }
    manager.assertNotDirty();
    await manager.readManifest(project);
    if (streams.hasActive(projectId, assetId)) throw new ApplicationError('ASSET_BUSY', '资源正在被读取，请关闭相关视图后重试。');
    await ensureProjectDirectory(project.session.rootPath, '.twin/recovery/repair-staging');
    const stageDirRelative = `.twin/recovery/repair-staging/${randomUUID()}`;
    const stageDir = await projectPath(project.session.rootPath, stageDirRelative, true);
    await fs.mkdir(stageDir);
    const staged = path.join(stageDir, 'payload');
    let transaction: string | null = null;
    let transactionStarted = false;
    try {
      if (await projectPath(source.base, source.filename) !== source.fullPath) throw new ApplicationError('UNSAFE_SOURCE', '恢复源路径发生变化。');
      await copyFileExclusive(source.fullPath, staged);
      const copied = await digestFile(staged);
      if (copied.size !== file.size || copied.sha256 !== file.sha256) throw new ApplicationError('SOURCE_CHANGED', '恢复源文件在复制时发生变化。');
      if ((await inspectAssetFile(project.session.rootPath, file)).state !== 'missing') {
        throw new ApplicationError('FILE_CONFLICT', '目标文件已出现或不再安全，未覆盖任何文件。');
      }
      transactionStarted = true;
      transaction = await manager.beginTransaction(project, 'repair-asset-file', { assetId, path: file.path, sha256: file.sha256, stage: `${stageDirRelative}/payload` });
      const parent = path.posix.dirname(file.path);
      await ensureProjectDirectory(project.session.rootPath, parent);
      const target = await projectPath(project.session.rootPath, file.path, true);
      try { await fs.link(staged, target); }
      catch (error) {
        await fs.unlink(staged);
        await fs.rmdir(stageDir);
        await manager.finishTransaction(project, transaction);
        throw new ApplicationError('ASSET_REPAIR_COMMIT_FAILED', '无法以不覆盖现有文件的方式恢复资源，原状态保持不变。', error instanceof Error ? error.message : undefined);
      }
      await fs.unlink(staged);
      await fs.rmdir(stageDir);
      await manager.finishTransaction(project, transaction);
      return true;
    } finally {
      if (!transactionStarted) {
        try { await fs.unlink(staged); } catch (error) { if (!isMissing(error)) throw error; }
        await fs.rmdir(stageDir);
      }
    }
  }));
  context.handle(IPC.assetsReferences, (projectId: string, assetId: string) => manager.run(() => references(manager, manager.getOpenProject(projectId), assetId)));
  const importAssets = async (
    projectId: string,
    kind: ImportableAssetKind,
    options: BatchImportOptions | undefined,
    defaultApplyAll: boolean
  ): Promise<ProjectAsset[] | null> => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    const filters: Record<ImportableAssetKind, Electron.FileFilter[]> = {
      model: [{ name: 'glTF / GLB', extensions: ['gltf', 'glb'] }],
      environment: [{ name: 'glTF / GLB 环境模型', extensions: ['gltf', 'glb'] }],
      skybox: [{ name: '全景图片', extensions: ['hdr', 'exr', 'png', 'jpg', 'jpeg', 'webp'] }],
      image: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      dxf: [{ name: 'DXF', extensions: ['dxf'] }],
      script: [{ name: '脚本', extensions: ['js', 'mjs'] }]
    };
    if (kind === 'script') {
      const answer = await dialog.showMessageBox(currentWindow(context), { type: 'warning', title: '导入脚本', message: '脚本可能包含不受信任的代码。', detail: '仅复制脚本，不会在主进程执行；运行仍需要单独授权与受限执行环境。', buttons: ['取消', '选择脚本'], defaultId: 0, cancelId: 0, noLink: true });
      if (answer.response !== 1) return null;
    }
    const choice = await dialog.showOpenDialog(currentWindow(context), { title: '选择要导入的资源', filters: filters[kind], properties: ['openFile', 'multiSelections'] });
    if (choice.canceled || choice.filePaths.length === 0) return null;
    let applyToAll = options?.applyUnitToAll ?? defaultApplyAll;
    let batchUnit: ProjectAsset['sourceUnit'] | null = applyToAll && options?.defaultUnit ? options.defaultUnit : null;
    const specs: ImportSpec[] = [];
    for (let index = 0; index < choice.filePaths.length; index += 1) {
      const file = choice.filePaths[index];
      const remaining = choice.filePaths.length - index;
      const spec = await singleSpec(file, kind, context, {
        batchUnit,
        defaultUnit: options?.defaultUnit,
        allowApplyAll: !applyToAll && remaining > 1,
        onUnitChosen: (unit, checkedApplyAll) => {
          if (applyToAll || checkedApplyAll) {
            applyToAll = true;
            batchUnit = unit;
          }
        }
      });
      if (!spec) return null;
      if (kind === 'model' || kind === 'environment') {
        if (batchUnit) {
          spec.sourceUnit = batchUnit;
        } else {
          const unitChoice = await confirmModelUnit(context, file, options?.defaultUnit ?? 'm', !applyToAll && remaining > 1);
          if (!unitChoice) return null;
          spec.sourceUnit = unitChoice.unit;
          if (applyToAll || unitChoice.applyToAll) {
            applyToAll = true;
            batchUnit = unitChoice.unit;
          }
        }
        spec.metadata.unitSpecifiedByUser = true;
      }
      specs.push(spec);
    }
    return commitImport(manager, project, specs);
  });
  context.handle(IPC.assetsImport, (projectId: string, kind: ImportableAssetKind, options?: BatchImportOptions) => importAssets(projectId, kind, options, false));
  context.handle(IPC.assetsImportBatch, (projectId: string, kind: ImportableAssetKind, options?: BatchImportOptions) => importAssets(projectId, kind, options, true));
  context.handle(IPC.assetsReimportModel, (projectId: string, assetId: string) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    const manifest = await manager.readManifest(project);
    const original = manifest.assets.find((item) => item.assetId === assetId && item.kind === 'model');
    if (!original) throw new ApplicationError('ASSET_NOT_FOUND', '所选模型不属于当前项目。');
    const choice = await dialog.showOpenDialog(currentWindow(context), {
      title: '选择模型新版本', filters: [{ name: 'glTF / GLB', extensions: ['gltf', 'glb'] }], properties: ['openFile']
    });
    if (choice.canceled || !choice.filePaths[0]) return null;
    const spec = await singleSpec(choice.filePaths[0], 'model', context);
    if (!spec) return null;
    const unitChoice = await confirmModelUnit(context, choice.filePaths[0]);
    if (!unitChoice) return null;
    spec.sourceUnit = unitChoice.unit;
    spec.metadata.unitSpecifiedByUser = true;
    const names = new Set(manifest.assets.filter((item) => item.kind === 'model').map((item) => normalizeName(item.name)));
    const base = original.name.replace(/ - 新版本 \d+$/, '').slice(0, 180);
    let version = 2;
    while (names.has(normalizeName(`${base} - 新版本 ${version}`))) version++;
    spec.name = `${base} - 新版本 ${version}`;
    return (await commitImport(manager, project, [spec]))[0];
  }));
  context.handle(IPC.assetsImportCubemap, (projectId: string) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    const faces = ['px', 'nx', 'py', 'ny', 'pz', 'nz'] as const;
    const files: SourceFile[] = [];
    let hdr: boolean | null = null;
    let dimensions: { width: number; height: number } | null = null;
    const sources = new Set<string>();
    for (const face of faces) {
      const choice = await dialog.showOpenDialog(currentWindow(context), { title: `选择立方天空 ${face} 面`, filters: [{ name: '图片或 HDR', extensions: ['png', 'jpg', 'jpeg', 'webp', 'hdr'] }], properties: ['openFile'] });
      if (choice.canceled || !choice.filePaths[0]) return null;
      const selected = await selectedFile(choice.filePaths[0]);
      const ext = path.extname(selected.filename).toLowerCase().replace('.jpeg', '.jpg');
      const isHdr = ext === '.hdr';
      if (!['.png', '.jpg', '.webp', '.hdr'].includes(ext) || (hdr !== null && hdr !== isHdr)) throw new ApplicationError('CUBEMAP_FORMAT_MISMATCH', '六面必须全部为普通图片或全部为 HDR。');
      if (sources.has(selected.fullPath)) throw new ApplicationError('CUBEMAP_FACE_DUPLICATE', '六面图片不能重复选择同一个文件。');
      sources.add(selected.fullPath);
      hdr = isHdr;
      const before = await digestFile(selected.fullPath);
      const size = await imageDimensions(selected.fullPath);
      const after = await digestFile(selected.fullPath);
      if (before.sha256 !== after.sha256 || before.size !== after.size) throw new ApplicationError('SOURCE_CHANGED', `立方天空 ${face} 面在预检期间发生变化。`);
      if (size.width !== size.height || (dimensions && (size.width !== dimensions.width || size.height !== dimensions.height))) throw new ApplicationError('CUBEMAP_SIZE_MISMATCH', '六面图片必须为相同尺寸的正方形。');
      dimensions = size;
      files.push({ source: selected.fullPath, sourceRoot: selected.base, sourceRelative: selected.filename, relative: `${face}${ext}`, expected: after });
    }
    const first = path.basename(files[0].source, path.extname(files[0].source)).replace(/(?:[_ .-]?(?:px|nx|py|ny|pz|nz))$/i, '') || '立方天空';
    const spec: ImportSpec = { assetId: randomUUID(), name: cleanName(first), kind: 'skybox', entry: files[0].relative, files, metadata: { projection: 'cubemap', width: dimensions!.width, height: dimensions!.height } };
    return (await commitImport(manager, project, [spec]))[0];
  }));
  context.handle(IPC.assetsRemove, (projectId: string, assetId: string) => manager.run(async () => {
    const project = manager.getOpenProject(projectId);
    manager.requireWritable(project);
    manager.assertNotDirty();
    const manifest = await manager.readManifest(project);
    const asset = manifest.assets.find((item) => item.assetId === assetId);
    if (!asset) throw new ApplicationError('ASSET_NOT_FOUND', '资源不属于当前项目。');
    if (streams.hasActive(projectId, assetId)) throw new ApplicationError('ASSET_BUSY', '资源正在被读取，请关闭相关视图后重试。', undefined, true);
    const usedBy = await references(manager, project, assetId);
    if (usedBy.scenes.length) throw new ApplicationError('ASSET_IN_USE', '资源仍被场景引用，不能删除。', usedBy.scenes.map((scene) => scene.name).join('、'));
    if (usedBy.dependentAssets.length) throw new ApplicationError('ASSET_IN_USE', '资源仍被其他项目资源引用，不能删除。', usedBy.dependentAssets.map((item) => item.name).join('、'));
    if (!hasHistoricalAssetReferences) throw new ApplicationError('HISTORY_REFERENCE_UNKNOWN', '无法检查历史引用，为保护历史数据已阻止删除。');
    if (await hasHistoricalAssetReferences(projectId, assetId)) throw new ApplicationError('ASSET_IN_HISTORY', '资源仍被历史场景版本引用，不能删除。');
    const answer = await dialog.showMessageBox(currentWindow(context), { type: 'warning', title: '删除资源', message: `确定删除资源“${asset.name}”吗？`, detail: '资源将从项目清单移除，原文件保留在项目恢复目录。', buttons: ['取消', '删除'], defaultId: 0, cancelId: 0, noLink: true });
    if (answer.response !== 1) throw new ApplicationError('CANCELLED', '已取消删除资源。');
    manager.assertNotDirty();
    if (streams.hasActive(projectId, assetId)) throw new ApplicationError('ASSET_BUSY', '资源正在被读取，请关闭相关视图后重试。', undefined, true);
    const latestReferences = await references(manager, project, assetId);
    if (latestReferences.scenes.length || latestReferences.dependentAssets.length || await hasHistoricalAssetReferences(projectId, assetId)) throw new ApplicationError('ASSET_IN_USE', '资源已被场景、项目资源或历史版本引用，不能删除。');
    const recovery = `.twin/recovery/deleted-assets/${assetId}-${randomUUID()}`;
    const transaction = await manager.beginTransaction(project, 'remove-asset', { asset, packagePath: `assets/packages/${assetId}`, recoveryPath: recovery, baseRevision: manifest.revision });
    await manager.updateManifest(project, { ...manifest, assets: manifest.assets.filter((item) => item.assetId !== assetId) });
    await ensureProjectDirectory(project.session.rootPath, '.twin/recovery/deleted-assets');
    await fs.rename(await projectPath(project.session.rootPath, `assets/packages/${assetId}`), await projectPath(project.session.rootPath, recovery, true));
    await manager.finishTransaction(project, transaction);
  }));
}

function mimeFor(file: string): string {
  switch (path.extname(file).toLowerCase()) {
    case '.gltf': return 'model/gltf+json';
    case '.glb': return 'model/gltf-binary';
    case '.png': return 'image/png';
    case '.jpg': case '.jpeg': return 'image/jpeg';
    case '.webp': return 'image/webp';
    case '.hdr': return 'image/vnd.radiance';
    case '.exr': return 'image/x-exr';
    case '.json': return 'application/json';
    case '.js': case '.mjs': return 'text/plain';
    default: return 'application/octet-stream';
  }
}

export function registerAssetProtocol(manager: ProjectManager, streams: AssetStreamRegistry, targetProtocol: Electron.Protocol): void {
  targetProtocol.handle('twin-asset', async (request) => {
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
      const url = new URL(request.url);
      if (url.protocol !== 'twin-asset:' || url.username || url.password || url.port || url.search || url.hash || !uuidPattern.test(url.hostname)) throw new Error('bad url');
      const parts = url.pathname.split('/').slice(1);
      if (parts.length < 2 || parts.some((part) => !part || /%2f|%5c/i.test(part))) throw new Error('bad path');
      const assetId = decodeURIComponent(parts.shift()!);
      if (!uuidPattern.test(assetId)) throw new Error('bad asset');
      const relative = parts.map((part) => decodeURIComponent(part)).join('/');
      validateRelativePath(relative);
      const result = await manager.run(async () => {
        const project = manager.getOpenProject(url.hostname);
        await manager.readProject(project);
        const manifest = await manager.readManifest(project);
        const asset = manifest.assets.find((entry) => entry.assetId === assetId);
        const member = asset?.files.find((entry) => entry.path === `assets/packages/${assetId}/${relative}`);
        if (!member) throw new Error('not authorized');
        const opened = await openVerifiedFile(project.session.rootPath, member.path, member.sha256, member.size);
        const control = streams.track(project.session.project.projectId, assetId, opened);
        return { root: project.session.rootPath, opened, control };
      });
      try {
        if (manager.getOpenProject(url.hostname).session.rootPath !== result.root) throw new Error('project changed');
        return await fileResponse(result.opened, request, mimeFor(relative), result.control);
      } catch (error) {
        await result.opened.handle.close().catch(() => undefined);
        result.control.closed();
        throw error;
      }
    } catch {
      return new Response('资源不存在、未授权或已损坏。', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
    }
  });
}

export function registerHistoricalProtocol(context: MainServicesContext, telemetry: TelemetryMainService, streams: AssetStreamRegistry, targetProtocol: Electron.Protocol): void {
  targetProtocol.handle('twin-history', async (request) => {
    try {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
      const url = new URL(request.url);
      if (url.protocol !== 'twin-history:' || url.username || url.password || url.port || url.search || url.hash || !uuidPattern.test(url.hostname)) throw new Error('bad url');
      const segments = url.pathname.split('/').slice(1);
      if (segments.length < 3 || segments.some((segment) => !segment || /%2f|%5c/i.test(segment))) throw new Error('bad path');
      const sceneVersionId = decodeURIComponent(segments.shift()!);
      const assetId = decodeURIComponent(segments.shift()!);
      if (!uuidPattern.test(sceneVersionId) || !uuidPattern.test(assetId)) throw new Error('bad id');
      const relative = segments.map((segment) => decodeURIComponent(segment)).join('/');
      validateRelativePath(relative);
      const result = await context.withProjectLock(url.hostname, async () => {
        const session = await context.requireProject(url.hostname);
        // 历史服务校验版本和资源清单归属，并返回内容寻址的快照对象。
        const file = await telemetry.resolveHistoricalAsset(session.project.projectId, sceneVersionId, assetId, relative);
        const objectPath = path.relative(session.rootPath, file).split(path.sep).join('/');
        const match = /^history\/objects\/([a-f0-9]{64})$/.exec(objectPath);
        if (!match) throw new Error('unsafe historical object');
        const opened = await openVerifiedFile(session.rootPath, objectPath, match[1]);
        const control = streams.track(session.project.projectId, assetId, opened);
        return { root: session.rootPath, opened, control };
      });
      try {
        const current = await context.requireProject(url.hostname);
        if (current.rootPath !== result.root) throw new Error('project changed');
        return await fileResponse(result.opened, request, mimeFor(relative), result.control);
      } catch (error) {
        await result.opened.handle.close().catch(() => undefined);
        result.control.closed();
        throw error;
      }
    } catch {
      return new Response('历史资源不存在、未授权或已损坏。', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
    }
  });
}
