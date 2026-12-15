import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { AssetManifestSchema, SceneDocumentSchema } from '../../../shared/schema';
import { ApplicationError } from '../../../shared/errors';
import type { ProjectAsset, ProjectSession, SceneDocument, SceneVersionRecord } from '../../../shared/types';
import { copyFileExclusive, digestFile, ensureProjectDirectory, isMissing, parseJson, projectPath, readProjectFile } from '../../util/files';
import { referencedAssets, validateAssetDependencies } from '../export/dependencies';

const sensitiveKey = /(?:password|passwd|passphrase|credential|secret|token|jwt|username|authorization|api.?key|private.?key|cookie)/i;

// 任意场景参数和设备 payload 没有可信的脱敏 schema；发现疑似凭据时拒绝持久化而非猜测。
export function assertNoSensitiveData(value: unknown): void {
  const inspect = (item: unknown): void => {
    if (typeof item === 'string') {
      if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(item) || /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/i.test(item)) {
        throw new ApplicationError('HISTORY_SENSITIVE_DATA', '数据可能包含凭据，拒绝写入历史。');
      }
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(item)) {
        let url: URL;
        try { url = new URL(item); } catch { throw new ApplicationError('HISTORY_SENSITIVE_DATA', '无法确认 URL 是否含有凭据。'); }
        if (url.username || url.password || [...url.searchParams].some(([key]) => sensitiveKey.test(key))) {
          throw new ApplicationError('HISTORY_SENSITIVE_DATA', '数据中的 URL 包含凭据，拒绝写入历史。');
        }
      }
    } else if (Array.isArray(item)) {
      for (const entry of item) inspect(entry);
    } else if (item && typeof item === 'object') {
      for (const [key, entry] of Object.entries(item)) {
        if (sensitiveKey.test(key) && entry !== null && entry !== undefined && entry !== '') {
          throw new ApplicationError('HISTORY_SENSITIVE_DATA', '数据包含疑似敏感字段，拒绝写入历史。', key);
        }
        inspect(entry);
      }
    }
  };
  inspect(value);
}

export async function checkAssetContents(file: string): Promise<void> {
  let carry = '';
  for await (const chunk of createReadStream(file)) {
    const text = carry + (chunk as Buffer).toString('latin1');
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(text) ||
        /["'](?:password|passwd|passphrase|credential|secret|access[_-]?token|api[_-]?key|private[_-]?key)["']\s*:\s*["'][^"']+/i.test(text) ||
        /\b(?:https?|mqtts?|wss?):\/\/[^\s/@]+@/i.test(text) ||
        /\b(?:https?|mqtts?|wss?):\/\/[^\s"'<>]*[?&](?:password|secret|token|credential|api[_-]?key)=/i.test(text)) {
      throw new ApplicationError('HISTORY_SENSITIVE_ASSET', '资源文件可能包含凭据，不能写入历史快照。');
    }
    carry = text.slice(-1024);
  }
}

async function ensureObject(root: string, asset: ProjectAsset, file: ProjectAsset['files'][number]): Promise<void> {
  const source = await projectPath(root, file.path);
  const sourceStat = await fs.lstat(source);
  if (!sourceStat.isFile() || sourceStat.size !== file.size) throw new ApplicationError('HISTORY_ASSET_CHANGED', '历史版本资源与清单不一致。', file.path);
  // 即使旧内容寻址对象已存在，也要证明当前运行资源仍与清单一致。
  const sourceDigest = await digestFile(source);
  const sourceAfter = await fs.lstat(source);
  if (sourceAfter.isSymbolicLink() || sourceAfter.dev !== sourceStat.dev || sourceAfter.ino !== sourceStat.ino ||
      sourceAfter.size !== sourceStat.size || sourceAfter.mtimeMs !== sourceStat.mtimeMs ||
      sourceDigest.size !== file.size || sourceDigest.sha256 !== file.sha256) {
    throw new ApplicationError('HISTORY_ASSET_CHANGED', '运行资源已改变或与清单摘要不一致。', file.path);
  }
  const relative = `history/objects/${file.sha256}`;
  await ensureProjectDirectory(root, 'history/objects');
  try {
    const existing = await projectPath(root, relative);
    const calculated = await digestFile(existing);
    if (calculated.sha256 !== file.sha256 || calculated.size !== file.size) throw new ApplicationError('HISTORY_ASSET_CHANGED', '已有历史资源快照已损坏。', file.path);
    await checkAssetContents(existing);
    return;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const dir = await projectPath(root, 'history/objects');
  const tmp = path.join(dir, `.${randomUUID()}.tmp`);
  try {
    await copyFileExclusive(source, tmp);
    const calculated = await digestFile(tmp);
    if (calculated.sha256 !== file.sha256 || calculated.size !== file.size) throw new ApplicationError('HISTORY_ASSET_CHANGED', '保存时资源内容发生变化。', file.path);
    await checkAssetContents(tmp);
    const dest = await projectPath(root, relative, true);
    try { await fs.link(tmp, dest); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const checked = await projectPath(root, relative);
      const previous = await digestFile(checked);
      if (previous.sha256 !== file.sha256 || previous.size !== file.size) throw new ApplicationError('HISTORY_ASSET_CHANGED', '历史资源快照冲突。', file.path);
    }
  } finally {
    try { await fs.unlink(tmp); } catch (error) { if (!isMissing(error)) throw error; }
  }
}

export async function removeHistoricalObject(root: string, file: { sha256: string; size: number }): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size < 0) {
    throw new ApplicationError('HISTORY_DATABASE_INVALID', '待清理历史资源记录无效。');
  }
  const relative = `history/objects/${file.sha256}`;
  let target: string;
  let before: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    target = await projectPath(root, relative);
    before = await fs.lstat(target);
  } catch (error) { if (isMissing(error)) return false; throw error; }
  if (!before.isFile() || before.size !== file.size) throw new ApplicationError('HISTORY_ASSET_CHANGED', '待清理历史资源已改变，未删除。', relative);
  const actual = await digestFile(target);
  await projectPath(root, relative);
  const after = await fs.lstat(target);
  if (after.isSymbolicLink() || after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || actual.sha256 !== file.sha256 || actual.size !== file.size) {
    throw new ApplicationError('HISTORY_ASSET_CHANGED', '待清理历史资源已改变，未删除。', relative);
  }
  await fs.unlink(target);
  return true;
}

export async function prepareSceneVersion(session: ProjectSession, scene: SceneDocument, runtimeAssets: ProjectAsset[], effectiveFromUtcMs: number): Promise<SceneVersionRecord> {
  const parsedScene = SceneDocumentSchema.safeParse(scene);
  if (!parsedScene.success || scene.projectId !== session.project.projectId) throw new ApplicationError('HISTORY_INVALID_SCENE', '运行场景不符合项目数据结构。');
  const safeScene: SceneDocument = structuredClone(parsedScene.data);
  safeScene.mqtt.enabled = false;
  safeScene.mqtt.url = '';
  safeScene.mqtt.username = '';
  safeScene.mqtt.credentialRef = null;
  safeScene.mqtt.simulator.enabled = false;
  if (safeScene.simulation) safeScene.simulation.enabled = false;
  assertNoSensitiveData(safeScene);

  const manifest = AssetManifestSchema.safeParse(parseJson(await readProjectFile(session.rootPath, 'assets/manifest.json'), '资源清单'));
  if (!manifest.success || manifest.data.projectId !== session.project.projectId) throw new ApplicationError('HISTORY_INVALID_ASSET_MANIFEST', '资源清单无效或不属于当前项目。');
  const runtimeManifest = AssetManifestSchema.safeParse({
    format: 'twin-studio/assets', schemaVersion: 1, projectId: session.project.projectId, revision: 0, assets: runtimeAssets
  });
  if (!runtimeManifest.success) throw new ApplicationError('HISTORY_RUNTIME_ASSETS_INVALID', '运行时资源清单无效或包含重复资源。');
  const assets = referencedAssets([safeScene], manifest.data);
  const loaded = referencedAssets([safeScene], runtimeManifest.data);
  const canonical = (item: unknown): string => JSON.stringify(item, (_key, value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    }
    return value;
  });
  const runtimeById = new Map(loaded.map((asset) => [asset.assetId, asset]));
  if (assets.length !== loaded.length || assets.some((asset) => canonical(asset) !== canonical(runtimeById.get(asset.assetId)))) {
    throw new ApplicationError('HISTORY_RUNTIME_ASSETS_CHANGED', '运行时加载的资源版本与当前项目清单不一致，不能创建历史场景版本。');
  }
  for (const entity of safeScene.entities) {
    if (entity.kind !== 'model' || entity.parameters.scriptAssetId === undefined) continue;
    const scriptId = entity.parameters.scriptAssetId;
    const script = typeof scriptId === 'string' ? runtimeById.get(scriptId) : undefined;
    const file = script?.files.find((item) => item.path === script.entry);
    if (!script || script.kind !== 'script' || !file || Object.hasOwn(entity.parameters, '__twinHistoryScript')) {
      throw new ApplicationError('HISTORY_INVALID_SCRIPT_REFERENCE', '历史场景中的脚本引用无效或与保留字段冲突。', entity.name);
    }
    entity.parameters.__twinHistoryScript = { id: script.assetId, sha256: file.sha256 };
    delete entity.parameters.scriptAssetId;
  }
  const historicalAssets = referencedAssets([safeScene], manifest.data);
  for (const asset of historicalAssets) {
    if (asset.kind === 'script' || asset.files.some((file) => /\.(?:js|mjs|cjs|html?|svg|wasm|exe|dll|bat|cmd|ps1|sh|php|py|jar|com|scr)$/i.test(file.path))) {
      throw new ApplicationError('HISTORY_EXECUTABLE_ASSET', '历史快照不能包含脚本或可执行资源。', asset.name);
    }
    assertNoSensitiveData(asset.metadata);
  }
  await validateAssetDependencies(session.rootPath, historicalAssets, new AbortController().signal, [safeScene]);
  for (const asset of historicalAssets) for (const file of asset.files) await ensureObject(session.rootPath, asset, file);
  return {
    sceneVersionId: randomUUID(), projectId: session.project.projectId, sceneId: scene.sceneId,
    effectiveFromUtcMs, effectiveToUtcMs: null, scene: safeScene, assets: historicalAssets
  };
}
