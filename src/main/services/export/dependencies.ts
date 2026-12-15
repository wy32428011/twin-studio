import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { gltfLightingPartKeys, gltfMaterialVariants, gltfModelParameterPack, modelAssetVersion, modelParameterPack, resolveModelParameters } from '../../../engine/capabilities';
import { BakeResultSchema, bakeSourceFingerprint } from '../../../shared/bake';
import { ApplicationError } from '../../../shared/errors';
import type { AssetManifest, JsonValue, ProjectAsset, SceneDocument } from '../../../shared/types';
import { checkCancelled, digest, projectFile, readProjectFile, safeRelative } from './files';

const MAX_GLTF_JSON = 64 * 1024 * 1024;
const faces = ['px', 'nx', 'py', 'ny', 'pz', 'nz'] as const;

function collectAssetIds(value: unknown, ids: Set<string>, required: boolean, key = ''): void {
  if (/assetids?$/i.test(key)) {
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      if (item === null || item === undefined) continue;
      if (typeof item !== 'string' || !item) {
        if (required) throw new ApplicationError('EXPORT_INVALID_REFERENCE', '场景或资源中存在无效的资源引用。', key);
        continue;
      }
      ids.add(item);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAssetIds(item, ids, required);
  } else if (value && typeof value === 'object') {
    // modelParameters 的键是用户参数名，不应按资源字段后缀解释。
    for (const [childKey, child] of Object.entries(value)) collectAssetIds(child, ids, required, key === 'modelParameters' ? '' : childKey);
  }
}

function expandAssets(wanted: Set<string>, lookup: Map<string, ProjectAsset>, required: boolean,
  projectAsset?: (asset: ProjectAsset) => ProjectAsset): void {
  for (const id of wanted) {
    const asset = lookup.get(id);
    if (!asset) {
      if (required) throw new ApplicationError('EXPORT_MISSING_ASSET', '场景引用的资源不在项目清单中。', id);
      continue;
    }
    const selected = projectAsset ? projectAsset(asset) : asset;
    if (selected !== asset) lookup.set(id, selected);
    collectAssetIds(selected.metadata, wanted, required);
  }
}

// 只投影可达资产，再沿实际交付的元数据遍历。本地历史采集省略投影，保留原始依赖。
export function referencedAssets(scenes: SceneDocument[], manifest: Pick<AssetManifest, 'assets'>,
  projectAsset?: (asset: ProjectAsset) => ProjectAsset): ProjectAsset[] {
  const lookup = new Map(manifest.assets.map((asset) => [asset.assetId, asset]));
  const wanted = new Set<string>();
  for (const scene of scenes) {
    // MQTT 配置不会随 Viewer 导出，也不是可执行的历史数据源。
    const { mqtt: _mqtt, ...renderData } = scene;
    collectAssetIds(renderData, wanted, true);
  }
  expandAssets(wanted, lookup, true, projectAsset);
  for (const scene of scenes) {
    const background = scene.environment.background;
    if (background.kind === 'cubemap') {
      const asset = lookup.get(background.assetId);
      if (!asset || asset.kind !== 'skybox' || asset.metadata.projection === 'equirectangular') {
        throw new ApplicationError('EXPORT_INVALID_SKYBOX', '立方天空引用的不是六面天空盒资源。', background.assetId);
      }
      checkCubemap(asset, true);
    } else if (background.kind === 'equirectangular') {
      const asset = lookup.get(background.assetId);
      if (asset && (asset.metadata.projection === 'cubemap' || asset.metadata.faces)) {
        throw new ApplicationError('EXPORT_INVALID_SKYBOX', '全景天空不能引用六面立方天空盒。', background.assetId);
      }
    }
  }
  const assets: ProjectAsset[] = [];
  for (const [id, asset] of lookup) if (wanted.has(id)) assets.push(asset);
  return assets;
}

function checkCubemap(asset: ProjectAsset, required = false): void {
  const value = asset.metadata.faces;
  if (!required && asset.metadata.projection !== 'cubemap' && !value) return;
  if (asset.metadata.projection === 'equirectangular' || !value || Array.isArray(value) || typeof value !== 'object') {
    throw new ApplicationError('EXPORT_INVALID_SKYBOX', '天空盒缺少六面文件映射。', asset.name);
  }
  const files = new Set(asset.files.map((file) => file.path));
  const paths: string[] = [];
  for (const face of faces) {
    const filename = value[face];
    if (typeof filename !== 'string' || !files.has(filename)) {
      throw new ApplicationError('EXPORT_INVALID_SKYBOX', `天空盒缺少 ${face} 面或未将其列入资源清单。`, asset.name);
    }
    paths.push(filename);
  }
  const extensions = paths.map((file) => path.posix.extname(file).slice(1).toLowerCase());
  if (new Set(paths).size !== 6 || !(extensions.every((ext) => ext === 'hdr') ||
      extensions.every((ext) => ['jpg', 'jpeg', 'png', 'webp'].includes(ext)))) {
    throw new ApplicationError('EXPORT_INVALID_SKYBOX', '天空盒六面必须是不同文件，且格式为普通图片或六张 HDR。', asset.name);
  }
}

// 历史对象以摘要命名，文件格式与 URI 的基准路径始终取自该修订的逻辑文件名。
export async function validateModelFile(source: string, asset: ProjectAsset, file: string, size: number, signal: AbortSignal): Promise<unknown> {
  checkCancelled(signal);
  let document: unknown;
  const handle = await fs.open(source, 'r');
  try {
    const readExact = async (buffer: Buffer, position: number): Promise<void> => {
      let offset = 0;
      while (offset < buffer.length) {
        checkCancelled(signal);
        const { bytesRead } = await handle.read(buffer, offset, Math.min(buffer.length - offset, 1024 * 1024), position + offset);
        if (!bytesRead) throw new Error('模型文件不完整');
        offset += bytesRead;
      }
    };
    let json: Buffer;
    if (file.toLowerCase().endsWith('.glb')) {
      const header = Buffer.alloc(20);
      await readExact(header, 0);
      if (header.readUInt32LE(0) !== 0x46546c67 ||
          header.readUInt32LE(4) !== 2 || header.readUInt32LE(8) !== size || header.readUInt32LE(16) !== 0x4e4f534a) {
        throw new Error('无效的 glTF 2.0 二进制头');
      }
      const length = header.readUInt32LE(12);
      if (length > MAX_GLTF_JSON || length > size - 20) throw new Error('glTF JSON 块大小无效');
      json = Buffer.alloc(length);
      await readExact(json, 20);
    } else {
      if (size > MAX_GLTF_JSON) throw new Error('glTF JSON 过大');
      if ((await handle.stat()).size !== size) throw new Error('模型文件大小与清单不一致');
      json = Buffer.alloc(size);
      await readExact(json, 0);
    }
    checkCancelled(signal);
    document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json).replace(/\0+$/, '')) as unknown;
  } catch (error) {
    checkCancelled(signal);
    throw new ApplicationError('EXPORT_INVALID_MODEL', '无法解析模型依赖。', `${file}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await handle.close();
  }
  checkModelUris(document, asset, file);
  return document;
}

function checkModelUris(value: unknown, asset: ProjectAsset, modelFile: string): void {
  const assetRoot = `assets/packages/${asset.assetId}/`;
  const listed = new Set(asset.files.map((file) => file.path));
  const pending: { item: unknown; depth: number }[] = [{ item: value, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const { item, depth } = pending.pop()!;
    if (++count > 2_000_000 || depth > 64) throw new ApplicationError('EXPORT_INVALID_MODEL', '模型结构过大或嵌套过深。', modelFile);
    if (!item || typeof item !== 'object') continue;
    for (const [key, child] of Object.entries(item)) {
      if (!Array.isArray(item) && ['__proto__', 'prototype', 'constructor'].includes(key.toLowerCase())) {
        throw new ApplicationError('EXPORT_INVALID_MODEL', '模型包含不安全的对象键。', modelFile);
      }
      if (sensitiveKey.test(key) && child !== null && child !== '' && child !== false && child !== undefined) {
        throw new ApplicationError('EXPORT_MODEL_CONTAINS_SECRET', '模型元数据包含疑似凭据，请移除后重新导入。', modelFile);
      }
      if (key === 'uri' && typeof child !== 'string') {
        throw new ApplicationError('EXPORT_INVALID_MODEL_DEPENDENCY', '模型资源 URI 必须是字符串。', modelFile);
      }
      if (key === 'uri' && typeof child === 'string') {
        if (/^data:/i.test(child)) {
          if (!/^data:(?:application\/(?:octet-stream|gltf-buffer)|image\/(?:png|jpeg|webp|avif|ktx2));base64,/i.test(child)) {
            throw new ApplicationError('EXPORT_INVALID_MODEL_DEPENDENCY', '模型包含不受支持或可执行的内嵌数据。', modelFile);
          }
          continue;
        }
        if (!child || child.includes('?') || child.includes('#') || child.includes('\\') ||
            child.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(child)) {
          throw new ApplicationError('EXPORT_INVALID_MODEL_DEPENDENCY', '模型引用了外部或不安全的资源。', `${modelFile}: ${child.slice(0, 200)}`);
        }
        let decoded: string;
        try { decoded = decodeURIComponent(child); } catch {
          throw new ApplicationError('EXPORT_INVALID_MODEL_DEPENDENCY', '模型依赖路径编码无效。', modelFile);
        }
        if (decoded.includes('\\') || decoded.includes('\0') || decoded.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(decoded)) {
          throw new ApplicationError('EXPORT_INVALID_MODEL_DEPENDENCY', '模型依赖路径不安全。', modelFile);
        }
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(modelFile), decoded));
        if (!resolved.startsWith(assetRoot) || !safeRelative(resolved) || !listed.has(resolved)) {
          throw new ApplicationError('EXPORT_MISSING_MODEL_DEPENDENCY', '模型依赖不在资源包清单中。', `${modelFile}: ${child.slice(0, 200)}`);
        }
      } else {
        pending.push({ item: child, depth: depth + 1 });
      }
    }
  }
}

async function validateDxf(root: string, asset: ProjectAsset, signal: AbortSignal): Promise<void> {
  const entry = asset.files.find((file) => file.path === asset.entry);
  if (!entry || entry.size > 16 * 1024 * 1024) throw new ApplicationError('EXPORT_INVALID_DXF', 'DXF 入口缺失或超过 16 MiB 解析上限。', asset.name);
  checkCancelled(signal);
  const data = await readProjectFile(root, entry.path, 16 * 1024 * 1024);
  if (data.byteLength !== entry.size || digest(data) !== entry.sha256) throw new ApplicationError('EXPORT_ASSET_VERSION_CHANGED', 'DXF 内容与资源清单不一致。', asset.name);
  checkCancelled(signal);
  await new Promise<void>((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'dxf-validator.js'), { resourceLimits: { maxOldGenerationSizeMb: 512 } });
    let settled = false;
    const finish = (failure?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      void worker.terminate().then(() => failure ? reject(failure) : resolve(), reject);
    };
    const abort = () => finish(new ApplicationError('EXPORT_CANCELLED', '导出已取消。'));
    const timer = setTimeout(() => finish(new ApplicationError('EXPORT_INVALID_DXF', 'DXF 解析超时，请检查文件复杂度。', asset.name)), 15000);
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', (reply: { ok: boolean; message?: string }) => {
      if (reply.ok) finish();
      else finish(new ApplicationError('EXPORT_INVALID_DXF', 'DXF 不能在 Viewer 中显示。', `${asset.name}：${reply.message ?? '解析失败'}`));
    });
    worker.once('error', (error) => finish(new ApplicationError('EXPORT_INVALID_DXF', 'DXF 校验服务不可用。', error.message)));
    worker.once('exit', (code) => { if (!settled) finish(new ApplicationError('EXPORT_INVALID_DXF', 'DXF 校验服务意外退出。', `退出码：${code}`)); });
    const bytes = Uint8Array.from(data).buffer;
    try { worker.postMessage(bytes, [bytes]); }
    catch (error) { finish(new ApplicationError('EXPORT_INVALID_DXF', '无法提交 DXF 校验任务。', error instanceof Error ? error.message : undefined)); }
    if (signal.aborted) abort();
  });
}

export async function validateAssetDependencies(root: string, assets: ProjectAsset[], signal: AbortSignal, scenes: SceneDocument[]): Promise<void> {
  const variantsByAsset = new Map<string, string[]>();
  const partsByAsset = new Map<string, Set<string>>();
  const assetsById = new Map(assets.map((asset) => [asset.assetId, asset]));
  for (const scene of scenes) for (const entity of scene.entities) {
    if (entity.kind !== 'model' || !entity.assetId) continue;
    const asset = assetsById.get(entity.assetId);
    if (!asset) continue;
    try {
      const parameters = resolveModelParameters(asset, entity.parameters.modelParameters, assets);
      if (parameters.incompatible.length) throw new Error(`不兼容的参数：${parameters.incompatible.join('、')}`);
    } catch (error) {
      throw new ApplicationError('EXPORT_INVALID_MODEL_PARAMETERS', `模型 ${entity.name} 的实例参数无效。`, error instanceof Error ? error.message : undefined);
    }
  }
  const partAssets = new Set<string>();
  for (const scene of scenes) for (const override of scene.lighting.overrides) {
    if (override.partPath === null) continue;
    const id = override.entityId === null ? scene.environment.modelAssetId : scene.entities.find((entity) => entity.entityId === override.entityId)?.assetId;
    if (id) partAssets.add(id);
  }
  for (const asset of assets) {
    checkCancelled(signal);
    checkCubemap(asset);
    if (asset.kind === 'dxf') await validateDxf(root, asset, signal);
    const collisions = new Set<string>();
    for (const file of asset.files) {
      checkCancelled(signal);
      const folded = file.path.normalize('NFC').toLowerCase();
      if (collisions.has(folded)) throw new ApplicationError('EXPORT_INVALID_PATH', '资源包含无法跨平台区分的文件名。', file.path);
      collisions.add(folded);
      if (/\.(?:gltf|glb)$/i.test(file.path)) {
        const json = await validateModelFile(await projectFile(root, file.path), asset, file.path, file.size, signal);
        if (json && typeof json === 'object' && 'animations' in json) {
          const animations = (json as { animations?: unknown }).animations;
          if (!Array.isArray(animations)) throw new ApplicationError('EXPORT_INVALID_MODEL', '模型动画定义无效。', file.path);
        }
        try {
          const variants = gltfMaterialVariants(json);
          if (file.path === asset.entry) {
            if (asset.kind === 'model' && asset.metadata.modelParameterPack !== undefined &&
                JSON.stringify(gltfModelParameterPack(json)) !== JSON.stringify(modelParameterPack(asset))) {
              throw new Error('模型参数声明与资源清单不一致');
            }
            variantsByAsset.set(asset.assetId, variants.names);
            if (partAssets.has(asset.assetId)) partsByAsset.set(asset.assetId, gltfLightingPartKeys(json));
          }
        } catch (error) {
          throw new ApplicationError('EXPORT_INVALID_MODEL', '模型部件或材质变体定义无效。', `${file.path}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }
  for (const scene of scenes) {
    const { modelAssetId, modelVariant } = scene.environment;
    if (modelVariant !== null && (!modelAssetId || !variantsByAsset.get(modelAssetId)?.includes(modelVariant))) {
      throw new ApplicationError('EXPORT_INVALID_MODEL_VARIANT', '环境模型不包含所选材质变体。', modelVariant);
    }
    for (const override of scene.lighting.overrides) {
      if (override.partPath === null) continue;
      const entity = override.entityId === null ? null : scene.entities.find((item) => item.entityId === override.entityId);
      const assetId = override.entityId === null ? scene.environment.modelAssetId : entity?.assetId;
      const asset = assetId ? assetsById.get(assetId) : undefined;
      if (!asset || (override.entityId !== null && entity?.kind !== 'model') ||
          modelAssetVersion(asset) !== override.assetVersion || !partsByAsset.get(asset.assetId)?.has(override.partPath)) {
        throw new ApplicationError('EXPORT_INVALID_LIGHTING_PART', '光照部件例外已失效，请重新选择或移除后再导出。', override.partPath);
      }
    }
  }
}

// 凭据和实时连接不应进入可公开部署的 Viewer 包。
const sensitiveKey = /(?:password|passwd|passphrase|credential|secret|token|jwt|username|authorization|api.?key|private.?key|cookie)/i;
// 场景几何参数保留；临时业务消息和历史状态不是 Viewer 包的场景真源。
const businessDataKey = /^(?:history|historicalData|events|eventLog|telemetry|liveData|businessData|deviceState|deviceStates|messages)$/i;
function sanitizeText(item: string, preserveUrlSpelling = false): string {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(item)) return '[已移除敏感信息]';
  return item.replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>]+/gi, (candidate) => {
    try {
      const url = new URL(candidate);
      const original = url.href;
      url.username = '';
      url.password = '';
      url.search = '';
      url.hash = '';
      return preserveUrlSpelling && url.href === original ? candidate : url.href;
    } catch { return '[已移除无效地址]'; }
  });
}

export function sanitizeJson<T>(value: T): T {
  const scrub = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(scrub);
    if (typeof item === 'string') return sanitizeText(item);
    if (!item || typeof item !== 'object') return item;
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, child] of Object.entries(item)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key.toLowerCase())) {
        throw new ApplicationError('EXPORT_INVALID_DOCUMENT', '场景或资源包含不安全的对象键。', key);
      }
      if (!sensitiveKey.test(key) && !businessDataKey.test(key)) result[key] = scrub(child);
    }
    return result;
  };
  return scrub(value) as T;
}

export function editorCadEntityIds(scene: SceneDocument): Set<string> {
  return new Set(scene.entities.filter((entity) => entity.kind === 'dxf').map((entity) => entity.entityId));
}

// 只投影公开副本。编辑器与历史采集仍保留图纸和完整的运行版本。
export function withoutEditorCad(scene: SceneDocument, cad: ReadonlySet<string> = editorCadEntityIds(scene)): SceneDocument {
  if (!cad.size) return scene;
  return {
    ...scene, entities: scene.entities.filter((entity) => !cad.has(entity.entityId)),
    mqtt: { ...scene.mqtt, bindings: scene.mqtt.bindings.filter((binding) => !cad.has(binding.entityId)) },
    lighting: { ...scene.lighting, overrides: scene.lighting.overrides.filter((item) => item.entityId === null || !cad.has(item.entityId)) }
  };
}

// 图纸可能和模型共用依赖。对舍弃的数据只辨认能解析的引用，不要求编辑用图纸的清单或文件仍然齐全。
export function removedCadReferences(source: SceneDocument, cad: ReadonlySet<string>, manifest: Pick<AssetManifest, 'assets'>,
  keptAssets?: ProjectAsset[]): Set<string> {
  const removed = new Set<string>();
  // 只检查交付资产及图纸资产的逻辑文件表。旧历史版本本身就是采集时的可达清单。
  const delivered = keptAssets && new Set(keptAssets.map((asset) => asset.assetId));
  for (const asset of manifest.assets) {
    const drawing = asset.kind === 'dxf' || /\.dxf$/i.test(asset.entry);
    if (drawing) removed.add(asset.assetId.toLowerCase());
    if (!drawing && delivered && !delivered.has(asset.assetId)) continue;
    const prefix = `assets/packages/${asset.assetId}/`;
    for (const file of asset.files) if (/\.dxf$/i.test(file.path)) {
      removed.add(file.path.toLowerCase());
      removed.add(file.path.slice(prefix.length).toLowerCase());
    }
  }
  if (!cad.size) return removed;
  for (const id of cad) removed.add(id.toLowerCase());
  for (const binding of source.mqtt.bindings) if (cad.has(binding.entityId)) removed.add(binding.bindingId.toLowerCase());
  const lookup = new Map(manifest.assets.map((asset) => [asset.assetId, asset]));
  const drawings = new Set<string>();
  collectAssetIds(source.entities.filter((entity) => cad.has(entity.entityId)), drawings, false);
  expandAssets(drawings, lookup, false);
  const kept = delivered ?? new Set<string>();
  if (!keptAssets) {
    // 纯设备历史包只需区分图纸专属与共享 ID，不校验或打开其不交付的模型和天空盒。
    const { mqtt: _mqtt, ...renderData } = withoutEditorCad(source, cad);
    collectAssetIds(renderData, kept, false);
    expandAssets(kept, lookup, false);
  }
  for (const id of drawings) if (!kept.has(id)) removed.add(id.toLowerCase());
  return removed;
}

// 检查 UUID、图纸逻辑路径和映射键，包含 entity:<id> 与封装为 JSON 字符串的引用。
export function containsRemovedReference(value: unknown, removed: ReadonlySet<string>): boolean {
  if (!removed.size) return false;
  if (typeof value === 'string') {
    for (const [id] of value.matchAll(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gi)) if (removed.has(id.toLowerCase())) return true;
    if (/\.dxf\b/i.test(value)) {
      const pathRemoved = (text: string) => removed.has(text.toLowerCase().replace(/^\.\//, ''));
      if (pathRemoved(value)) return true;
      for (const [, file] of value.matchAll(/"([^"\r\n]*\.dxf)"/gi)) if (pathRemoved(file)) return true;
    }
  } else if (Array.isArray(value)) return value.some((item) => containsRemovedReference(item, removed));
  else if (value && typeof value === 'object') {
    return Object.entries(value).some(([key, item]) => containsRemovedReference(key, removed) || containsRemovedReference(item, removed));
  }
  return false;
}

export function publishedResources(source: SceneDocument, scene: SceneDocument, manifest: Pick<AssetManifest, 'assets'>,
  projectAsset: (asset: ProjectAsset) => ProjectAsset, cad: ReadonlySet<string>, removedReferences?: ReadonlySet<string>): { scene: SceneDocument; assets: ProjectAsset[] } {
  const assets = referencedAssets([scene], manifest, projectAsset);
  const removed = removedReferences ?? removedCadReferences(source, cad, manifest, assets);
  if (removed.size && (containsRemovedReference(scene, removed) || assets.some((asset) => containsRemovedReference(asset.metadata, removed)))) {
    throw new ApplicationError('EXPORT_CAD_DEPENDENCY', '公开场景或运行资源仍引用图纸对象、绑定或专属资源。', scene.sceneId);
  }
  if (!scene.lighting.overrides.some((item) => item.assetVersion) && !Object.keys(scene.lighting.bake).length) return { scene, assets };
  const originals = new Map(manifest.assets.map((asset) => [asset.assetId, asset]));
  const changed = new Map<string, { before: string; after: string }>();
  for (const asset of assets) {
    const original = originals.get(asset.assetId)!;
    if (original.files.length !== asset.files.length) changed.set(asset.assetId, { before: modelAssetVersion(original), after: modelAssetVersion(asset) });
  }
  if (!changed.size) return { scene, assets };
  // 只有已验证的原部件版本才能迁移。原本过期的部件或烘焙不能借裁剪图纸变为有效。
  const modelIds = new Map(scene.entities.map((entity) => [entity.entityId, entity.assetId]));
  function migratePart<T extends { entityId: string | null; assetVersion: string | null }>(target: T): T {
    const id = target.entityId === null ? scene.environment.modelAssetId : modelIds.get(target.entityId);
    const change = id ? changed.get(id) : undefined;
    if (!change) return target;
    if (change.before === target.assetVersion) return { ...target, assetVersion: change.after };
    if (change.after === target.assetVersion) throw new ApplicationError('EXPORT_INVALID_LIGHTING_PART', '裁剪图纸会使原本过期的部件版本重新生效，请核对光照设置。', id ?? undefined);
    return target;
  }
  const lighting = { ...scene.lighting, overrides: scene.lighting.overrides.map(migratePart) };
  const result = { ...scene, lighting };
  if (Object.keys(lighting.bake).length) {
    const bake = BakeResultSchema.parse(lighting.bake);
    const originalFiles = assets.map((asset) => ({ ...asset, files: originals.get(asset.assetId)!.files }));
    const publishedHash = bakeSourceFingerprint(result, assets);
    let verified = false;
    if (bakeSourceFingerprint(scene, originalFiles) === bake.sourceHash) {
      // 原始场景和脱敏副本都必须与旧签名一致。已过滤字段引用了缺失资产时，旧签名无法确证。
      try { verified = bakeSourceFingerprint(source, manifest.assets) === bake.sourceHash; } catch { /* 保持过期 */ }
    }
    if (verified) lighting.bake = { ...bake, sourceHash: publishedHash, targets: bake.targets.map(migratePart) };
    else if (publishedHash === bake.sourceHash) throw new ApplicationError('EXPORT_INVALID_BAKE', '裁剪图纸会使无法验证的旧烘焙重新生效，请重新烘焙或移除结果。', scene.sceneId);
  }
  return { scene: result, assets };
}

export function offlineMqtt(bindings: SceneDocument['mqtt']['bindings']): SceneDocument['mqtt'] {
  return { enabled: false, url: '', username: '', credentialRef: null, subscriptions: [], bindings,
    simulator: { enabled: false, deviceId: '', topic: '', intervalMs: 1000 } };
}

export function exportedScene(scene: SceneDocument, includeMqttBindings: boolean): SceneDocument {
  const safe = sanitizeJson({ ...scene, mqtt: null }) as Omit<SceneDocument, 'mqtt'> & { mqtt: null };
  for (const [index, view] of scene.regionViews.entries()) {
    if (safe.regionViews[index].name === view.name) continue;
    if (sanitizeText(view.name, true) !== view.name) {
      throw new ApplicationError('EXPORT_REGION_VIEW_NAME_CHANGED', '区域视角名称包含发布时需要过滤的内容，请改名后再导出。');
    }
    safe.regionViews[index].name = view.name;
  }
  for (const entity of scene.entities) {
    if (entity.kind !== 'model') continue;
    const exported = safe.entities.find((item) => item.entityId === entity.entityId);
    if (JSON.stringify(entity.parameters.modelParameters) !== JSON.stringify(exported?.parameters.modelParameters)) {
      throw new ApplicationError('EXPORT_MODEL_PARAMETER_CONTAINS_SECRET', `模型 ${entity.name} 的参数包含不能安全导出的内容，请检查后重试。`);
    }
  }
  const bindings = includeMqttBindings ? sanitizeJson(scene.mqtt.bindings) : [];
  if (includeMqttBindings && JSON.stringify(bindings) !== JSON.stringify(scene.mqtt.bindings)) {
    throw new ApplicationError('EXPORT_BINDING_CONTAINS_SECRET', '设备绑定包含不能安全导出的敏感内容，请移除后重试。');
  }
  return { ...safe, mqtt: offlineMqtt(bindings) };
}

// 独立图纸或非 CAD 资源的图纸入口都不能满足公开场景的运行依赖。
// 混合包只裁剪附带图纸。模型的 URI 会再用裁剪后的文件表校验，历史修订亦然。
export function publicAsset(asset: ProjectAsset): ProjectAsset {
  const drawing = /\.dxf$/i;
  if (asset.kind === 'dxf' || drawing.test(asset.entry)) {
    throw new ApplicationError('EXPORT_CAD_DEPENDENCY', '公开场景的运行资源仍依赖 DXF，请解除引用或重新导入该资源。', `${asset.name} (${asset.assetId})`);
  }
  if (!asset.files.some((file) => drawing.test(file.path))) return asset;
  const projected = { ...asset, files: asset.files.filter((file) => !drawing.test(file.path)) };
  checkCubemap(projected);
  return projected;
}

export function exportedAsset(asset: ProjectAsset): ProjectAsset {
  const metadata = sanitizeJson(asset.metadata) as Record<string, JsonValue>;
  if (JSON.stringify(metadata.modelParameterPack) !== JSON.stringify(asset.metadata.modelParameterPack)) {
    throw new ApplicationError('EXPORT_MODEL_PARAMETER_CONTAINS_SECRET', `模型 ${asset.name} 的参数声明包含不能安全导出的内容。`);
  }
  return publicAsset({ ...asset, metadata });
}
