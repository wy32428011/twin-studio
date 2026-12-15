import { dialog } from 'electron';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { ApplicationError } from '../../../shared/errors';
import { AssetManifestSchema, ProjectDocumentSchema, normalizeName } from '../../../shared/schema';
import type { AssetFile, AssetManifest, ProjectAsset, SceneDocument } from '../../../shared/types';
import type { MainServicesContext } from '../../context';
import { copyFileExclusive, digest, digestFile, ensureProjectDirectory, parseJson, projectPath, readProjectFile, selectedFile, validateRelativePath } from '../../util/files';
import { containsAssetId, referencedAssetIds } from '../../util/asset-references';
import type { OpenProject } from '../projects';

interface ImportFileLocation {
  fullPath: string;
  base: string;
  filename: string;
}

export interface ImportedAssets {
  sourceRoot: string;
  projectHash: string;
  manifestHash: string;
  missing: ProjectAsset[];
  locations: Map<string, ImportFileLocation>;
  sceneName: string;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  return JSON.stringify(value);
}

export function assetIdentity(asset: ProjectAsset): string {
  return stable({
    kind: asset.kind,
    entry: asset.entry,
    files: [...asset.files].sort((a, b) => a.path.localeCompare(b.path)),
    sourceUnit: asset.sourceUnit,
    metadata: asset.metadata
  });
}

async function locateImportFile(context: MainServicesContext, asset: ProjectAsset, file: AssetFile, initialReason: string): Promise<ImportFileLocation> {
  let reason = initialReason;
  for (;;) {
    const window = context.getWindow();
    if (!window || window.isDestroyed()) throw new ApplicationError('WINDOW_UNAVAILABLE', '主窗口不可用。');
    const answer = await dialog.showMessageBox(window, {
      type: 'warning', title: '定位场景依赖', message: `资源“${asset.name}”的文件不可用或内容不一致。`,
      detail: `文件：${file.path}\n原因：${reason}\n请提供大小为 ${file.size} 字节、SHA-256 为 ${file.sha256} 的原文件。源项目不会被修改。`,
      buttons: ['取消导入', '选择原文件'], defaultId: 1, cancelId: 0, noLink: true
    });
    if (answer.response !== 1) throw new ApplicationError('CANCELLED', '已取消场景导入。');
    const choice = await dialog.showOpenDialog(window, { title: `选择原文件：${path.basename(file.path)}`, properties: ['openFile'] });
    if (choice.canceled || !choice.filePaths[0]) throw new ApplicationError('CANCELLED', '已取消场景导入。');
    try {
      const selected = await selectedFile(choice.filePaths[0]);
      const actual = await digestFile(selected.fullPath);
      if (actual.size !== file.size || actual.sha256 !== file.sha256) throw new Error('所选文件的大小或 SHA-256 与资源清单不一致');
      return selected;
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
  }
}

// 只能从用户明确选择的源场景所属项目读取依赖；替代文件必须由用户逐项选择。
export async function inspectImportedAssets(context: MainServicesContext, project: OpenProject, targetManifest: AssetManifest, scene: SceneDocument, sourceFile: string, referencedIds: Set<string>): Promise<ImportedAssets> {
  const canonicalFile = path.resolve(sourceFile);
  const sourceRoot = await fs.realpath(path.dirname(path.dirname(path.dirname(canonicalFile))));
  const expected = await projectPath(sourceRoot, `scenes/${scene.sceneId}/scene.json`);
  const samePath = process.platform === 'win32' ? expected.toLowerCase() === canonicalFile.toLowerCase() : expected === canonicalFile;
  if (!samePath) throw new ApplicationError('UNVERIFIED_ASSET_REFERENCE', '含资源引用的场景必须从其原项目的 scenes/<场景ID>/scene.json 选择，以核对资源来源。');
  const projectBytes = await readProjectFile(sourceRoot, 'project.json');
  const sourceProjectResult = ProjectDocumentSchema.safeParse(parseJson(projectBytes, '源项目清单'));
  if (!sourceProjectResult.success || sourceProjectResult.data.projectId !== scene.projectId) throw new ApplicationError('INVALID_SOURCE_PROJECT', '源项目清单无效或与场景不匹配。');
  const summary = sourceProjectResult.data.scenes.find((item) => item.sceneId === scene.sceneId);
  if (!summary) throw new ApplicationError('INVALID_SOURCE_PROJECT', '源场景不在源项目清单中。');
  const manifestBytes = await readProjectFile(sourceRoot, 'assets/manifest.json');
  const sourceManifestResult = AssetManifestSchema.safeParse(parseJson(manifestBytes, '源资源清单'));
  if (!sourceManifestResult.success || sourceManifestResult.data.projectId !== scene.projectId) throw new ApplicationError('INVALID_SOURCE_MANIFEST', '源资源清单无效或不属于源项目。');
  const sourceManifest = sourceManifestResult.data;
  if (new Set(sourceManifest.assets.map((asset) => asset.assetId.toLowerCase())).size !== sourceManifest.assets.length || sourceManifest.assets.some((asset) => new Set(asset.files.map((file) => file.path.toLowerCase())).size !== asset.files.length)) throw new ApplicationError('INVALID_SOURCE_MANIFEST', '源资源清单包含大小写冲突的 ID 或路径。');
  const required = new Set(referencedIds);
  for (const asset of sourceManifest.assets) if (containsAssetId(scene, asset.assetId)) required.add(asset.assetId);
  const missing: ProjectAsset[] = [];
  const locations = new Map<string, ImportFileLocation>();
  for (const id of required) {
    const source = sourceManifest.assets.find((asset) => asset.assetId === id);
    if (!source) throw new ApplicationError('MISSING_ASSET', '源项目中缺少场景引用的资源记录，无法确认版本。', id);
    for (const file of source.files) validateRelativePath(file.path);
    for (const dependency of referencedAssetIds(source.metadata)) required.add(dependency);
    const target = targetManifest.assets.find((asset) => asset.assetId.toLowerCase() === id.toLowerCase());
    if (target && assetIdentity(source) !== assetIdentity(target)) throw new ApplicationError('ASSET_ID_CONFLICT', `目标项目中的同 ID 资源与源资源不同：${source.name}。`, id);
    if (target) {
      for (const file of target.files) {
        try {
          const actual = await digestFile(await projectPath(project.session.rootPath, file.path));
          if (actual.sha256 !== file.sha256 || actual.size !== file.size) throw new Error('内容与资源清单不一致');
        } catch (error) {
          throw new ApplicationError('TARGET_ASSET_UNAVAILABLE', `目标资源 ${target.name} 不可用，请先在项目的“诊断与恢复”中检查。`, `${file.path}；${error instanceof Error ? error.message : String(error)}`);
        }
      }
      continue;
    }
    if ([...targetManifest.assets, ...missing].some((item) => item.kind === source.kind && normalizeName(item.name) === normalizeName(source.name))) {
      throw new ApplicationError('DUPLICATE_ASSET_NAME', `目标项目中已有同类型同名资源：${source.name}。`);
    }
    for (const file of source.files) {
      let location: ImportFileLocation;
      try {
        const fullPath = await projectPath(sourceRoot, file.path);
        const actual = await digestFile(fullPath);
        if (actual.sha256 !== file.sha256 || actual.size !== file.size) throw new Error('内容与源资源清单不一致');
        location = { base: sourceRoot, filename: file.path, fullPath };
      } catch (error) {
        location = await locateImportFile(context, source, file, error instanceof Error ? error.message : String(error));
      }
      locations.set(file.path, location);
    }
    missing.push(source);
  }
  return { sourceRoot, projectHash: digest(projectBytes), manifestHash: digest(manifestBytes), missing, locations, sceneName: summary.name };
}

export async function verifyImportSource(prepared: ImportedAssets): Promise<void> {
  try {
    const [project, manifest] = await Promise.all([
      readProjectFile(prepared.sourceRoot, 'project.json'),
      readProjectFile(prepared.sourceRoot, 'assets/manifest.json')
    ]);
    if (digest(project) !== prepared.projectHash || digest(manifest) !== prepared.manifestHash) throw new Error('源项目或资源清单已变化');
  } catch (error) {
    throw new ApplicationError('SOURCE_CHANGED', '导入期间源项目或资源清单不可用或已变化，未覆盖源文件。', error instanceof Error ? error.message : String(error));
  }
}

export async function verifyImportFiles(assets: ProjectAsset[], locations: Map<string, ImportFileLocation>): Promise<void> {
  for (const asset of assets) for (const file of asset.files) {
    const source = locations.get(file.path);
    if (!source) throw new ApplicationError('MISSING_ASSET_FILE', `资源 ${asset.name} 缺少已确认的源文件。`, file.path);
    try {
      if (await projectPath(source.base, source.filename) !== source.fullPath) throw new Error('源文件路径发生变化');
      const actual = await digestFile(source.fullPath);
      if (actual.sha256 !== file.sha256 || actual.size !== file.size) throw new Error('源文件内容与资源清单不一致');
    } catch (error) {
      throw new ApplicationError('SOURCE_CHANGED', `导入前资源 ${asset.name} 的源文件不可用或已变化。`, `${file.path}；${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export async function copyImportedAssets(project: OpenProject, assets: ProjectAsset[], locations: Map<string, ImportFileLocation>): Promise<void> {
  await ensureProjectDirectory(project.session.rootPath, 'assets/packages');
  for (const asset of assets) {
    const prefix = `assets/packages/${asset.assetId}`;
    await fs.mkdir(await projectPath(project.session.rootPath, prefix, true));
    for (const file of asset.files) {
      const relative = file.path.slice(`${prefix}/`.length);
      const segments = validateRelativePath(relative);
      if (segments.length > 1) await ensureProjectDirectory(project.session.rootPath, `${prefix}/${segments.slice(0, -1).join('/')}`);
      const source = locations.get(file.path);
      if (!source || await projectPath(source.base, source.filename) !== source.fullPath) throw new ApplicationError('UNSAFE_SOURCE', '导入源路径不可用或发生变化。', file.path);
      const destination = await projectPath(project.session.rootPath, file.path, true);
      await copyFileExclusive(source.fullPath, destination);
      if (await projectPath(source.base, source.filename) !== source.fullPath) throw new ApplicationError('UNSAFE_SOURCE', '复制期间源资源路径发生变化。', file.path);
      const actual = await digestFile(destination);
      if (actual.sha256 !== file.sha256 || actual.size !== file.size) throw new ApplicationError('SOURCE_CHANGED', `复制资源 ${asset.name} 期间内容发生变化。`, file.path);
    }
  }
}
