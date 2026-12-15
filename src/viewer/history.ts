import { z } from 'zod';
import { JsonValueSchema, ProjectAssetSchema, SceneDocumentSchema } from '../shared/schema';
import type { HistoryCheckpoint, HistoryEvent, ProjectAsset, SceneVersionRecord } from '../shared/types';
import { parseArchiveJson, type CheckedArchive } from './archive';

const id = z.string().min(1).max(300).refine((value) => !value.includes('\0'));
const recordedId = z.string().min(1).max(4096).refine((value) => !value.includes('\0'));
const time = z.number().int().safe();
const quality = z.enum(['recorded', 'unknown', 'invalid']);
const sourceKind = z.enum(['device', 'simulation', 'unverified']);
const EventSchema = z.object({
  eventId: id, projectId: z.string().uuid(), sceneId: z.string().uuid(), sceneVersionId: recordedId.nullable(),
  sourceId: id, sourceKind, sourceEventId: id.optional(), sourceSequence: id.optional(), deviceId: id,
  entityId: recordedId.optional(), eventTimeUtcMs: time, receivedTimeUtcMs: time,
  timeBasis: z.enum(['source', 'received']).optional(),
  kind: z.enum(['state', 'position', 'rotation', 'alarm', 'spawn', 'despawn', 'quality']), payload: JsonValueSchema, quality
}).strict().refine((event) => event.timeBasis !== 'received' || (event.eventTimeUtcMs === event.receivedTimeUtcMs && event.quality !== 'recorded'), '接收时间记录不能冒充已确认的设备发生时间');
const CheckpointSchema = z.object({
  checkpointId: id, projectId: z.string().uuid(), sceneId: z.string().uuid(), sceneVersionId: recordedId.nullable(),
  timeUtcMs: time, state: z.record(z.string(), JsonValueSchema), quality: z.enum(['complete', 'partial']),
  sourceWatermarks: z.record(z.string(), z.string())
}).strict();
const VersionSchema = z.object({
  sceneVersionId: z.string().uuid(), projectId: z.string().uuid(), sceneId: z.string().uuid(),
  effectiveFromUtcMs: time, effectiveToUtcMs: time.nullable(), scene: SceneDocumentSchema,
  assets: z.array(ProjectAssetSchema).max(50_000)
}).strict();
const position = z.object({
  value: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
  coordinateSpace: z.enum(['scene-meters', 'unknown']), quality, eventTimeUtcMs: time, sourceKind
}).strict();
const rotation = z.object({
  value: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]).refine((q) => Math.hypot(...q) > 1e-12),
  coordinateSpace: z.enum(['scene-meters', 'unknown']), quality, eventTimeUtcMs: time, sourceKind
}).strict();
const statePayload = z.object({ value: JsonValueSchema }).strict();
const coordinateSpace = z.enum(['scene-meters', 'unknown']).default('unknown');
const positionPayload = position.pick({ value: true, coordinateSpace: true }).extend({ coordinateSpace });
const rotationPayload = rotation.pick({ value: true, coordinateSpace: true }).extend({ coordinateSpace });
const qualityPayload = z.object({ status: quality, reason: z.string().optional() }).strict();
const credentialKey = /(?:password|passwd|passphrase|credential|secret|token|jwt|username|authorization|api.?key|private.?key|cookie)/i;
function hasCredentials(root: unknown): boolean {
  const stack: unknown[] = [root];
  while (stack.length) {
    const value = stack.pop();
    if (typeof value === 'string' && (/-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(value) || /\b[a-z][a-z\d+.-]*:\/\/[^\s/@]+@/i.test(value))) {
      return true;
    } else if (typeof value === 'string' && /^[a-z][a-z\d+.-]*:\/\//i.test(value)) {
      try {
        const url = new URL(value);
        if (url.username || url.password || [...url.searchParams.keys()].some((key) => credentialKey.test(key))) return true;
      } catch { return true; }
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (credentialKey.test(key) && child !== null && child !== '' && child !== false && child !== undefined) return true;
        stack.push(child);
      }
    }
  }
  return false;
}

export { fieldIsCurrent, reconstructHistory as reconstruct, sceneForReplay } from '../shared/history-reconstruct';
export type {
  HistoricalField as ReplayField,
  HistoricalDevice as ReplayDevice,
  HistoricalState as ReplayState,
  HistoryReplayInput
} from '../shared/history-reconstruct';

export interface HistoryBundle {
  archive: CheckedArchive;
  events: HistoryEvent[];
  checkpoints: HistoryCheckpoint[];
  versions: SceneVersionRecord[];
  versionAvailable(version: SceneVersionRecord): boolean;
  createResolver(version: SceneVersionRecord): { resolve: (asset: ProjectAsset, file?: string) => string; dispose(): void };
}

function validateArchivedModel(asset: ProjectAsset, file: string, bytes: Uint8Array): void {
  let json = bytes;
  if (/\.glb$/i.test(file)) {
    if (bytes.byteLength < 20) throw new Error('历史 GLB 文件不完整。');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const jsonLength = view.getUint32(12, true);
    if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 ||
        view.getUint32(8, true) !== bytes.byteLength || view.getUint32(16, true) !== 0x4e4f534a || jsonLength > bytes.byteLength - 20) {
      throw new Error('历史 GLB 结构无效。');
    }
    json = bytes.subarray(20, 20 + jsonLength);
  }
  const object = parseArchiveJson(json);
  if (object && typeof object === 'object' && 'animations' in object) {
    const animations = (object as { animations?: unknown }).animations;
    if (!Array.isArray(animations)) throw new Error('历史模型动画定义无效。');
  }
  if (hasCredentials(object)) throw new Error('历史模型元数据包含疑似凭据。');
  const virtualBase = 'https://twin-studio-asset.invalid/';
  const entry = new URL(file.split('/').map(encodeURIComponent).join('/'), virtualBase);
  const allowed = new Set(asset.files.map((item) => item.path));
  const stack: unknown[] = [object];
  while (stack.length) {
    const item = stack.pop();
    if (!item || typeof item !== 'object') continue;
    for (const [key, value] of Object.entries(item)) {
      if (key === 'uri' && typeof value !== 'string') throw new Error('历史模型资源 URI 无效。');
      if (key !== 'uri' || typeof value !== 'string') { stack.push(value); continue; }
      if (/^data:/i.test(value)) {
        if (!/^data:(?:application\/(?:octet-stream|gltf-buffer)|image\/(?:png|jpeg|webp|avif|ktx2));base64,/i.test(value)) {
          throw new Error('历史模型包含不受支持或可执行的内嵌数据。');
        }
        continue;
      }
      if (!value || value.includes('\\') || /^(?:[a-z][a-z\d+.-]*:|\/)/i.test(value)) throw new Error('历史模型引用了外部资源。');
      let relative: string;
      try {
        const resolved = new URL(value, entry);
        if (resolved.origin !== entry.origin || resolved.search || resolved.hash) throw new Error();
        relative = resolved.pathname.slice(1).split('/').map(decodeURIComponent).join('/');
      } catch { throw new Error('历史模型依赖路径无效。'); }
      if (!allowed.has(relative)) throw new Error('历史模型依赖不在版本资源清单中。');
    }
  }
}

export function parseHistoryBundle(archive: CheckedArchive, projectId: string, sceneId: string): HistoryBundle {
  const manifest = archive.manifest;
  if (manifest.projectId !== projectId || manifest.sceneId !== sceneId) throw new Error('历史包不属于当前项目和场景。');
  const eventsResult = z.array(EventSchema).max(200_000).safeParse(archive.json(manifest.eventsPath));
  const checkpointsResult = z.array(CheckpointSchema).max(50_000).safeParse(archive.json(manifest.checkpointsPath));
  const versionsResult = z.array(VersionSchema).max(10_000).safeParse(archive.json(manifest.versionsPath));
  if (!eventsResult.success || !checkpointsResult.success || !versionsResult.success) {
    throw new Error('历史事件、快照或场景版本结构无效，不能安全回放。');
  }
  const events: HistoryEvent[] = eventsResult.data;
  const checkpoints: HistoryCheckpoint[] = checkpointsResult.data;
  const versions: SceneVersionRecord[] = versionsResult.data;
  for (const event of events) {
    const schema = event.kind === 'state' ? statePayload : event.kind === 'position' ? positionPayload :
      event.kind === 'rotation' ? rotationPayload : event.kind === 'quality' ? qualityPayload : null;
    if (schema && !schema.safeParse(event.payload).success && event.quality !== 'invalid') {
      throw new Error(`历史事件 ${event.eventId} 的 ${event.kind} 内容无效，且未标记为无效记录。`);
    }
  }
  if ([...events, ...checkpoints, ...versions].some((item) => item.projectId !== projectId || item.sceneId !== sceneId) ||
      events.some((event) => event.eventTimeUtcMs < manifest.startUtcMs || event.eventTimeUtcMs >= manifest.endUtcMsExclusive) ||
      checkpoints.some((checkpoint) => checkpoint.timeUtcMs < manifest.startUtcMs || checkpoint.timeUtcMs >= manifest.endUtcMsExclusive) ||
      versions.some((version) => version.scene.sceneId !== sceneId || version.scene.projectId !== projectId ||
        (version.effectiveToUtcMs !== null && version.effectiveToUtcMs <= version.effectiveFromUtcMs))) {
    throw new Error('历史包包含其他场景、无效时间或不匹配的场景版本。');
  }
  if (versions.some((version) => version.scene.mqtt.enabled || version.scene.mqtt.simulator.enabled || version.scene.mqtt.url !== '' ||
      version.scene.mqtt.username !== '' || version.scene.mqtt.credentialRef !== null)) {
    throw new Error('历史场景版本包含实时连接信息或凭据，不能导入。');
  }
  if (hasCredentials(events) || hasCredentials(checkpoints) || hasCredentials(versions)) {
    throw new Error('历史包包含疑似凭据，请重新导出脱敏后的历史包。');
  }
  if (new Set(checkpoints.map((checkpoint) => checkpoint.checkpointId)).size !== checkpoints.length ||
      new Set(versions.map((version) => version.sceneVersionId)).size !== versions.length) {
    throw new Error('历史包包含重复的快照或场景版本 ID。');
  }
  // 不能把 eventId 或无因果保证的 sourceSequence 当作去重依据。
  events.sort((a, b) => a.eventTimeUtcMs - b.eventTimeUtcMs || a.receivedTimeUtcMs - b.receivedTimeUtcMs);
  checkpoints.sort((a, b) => a.timeUtcMs - b.timeUtcMs);
  versions.sort((a, b) => a.effectiveFromUtcMs - b.effectiveFromUtcMs);
  const records = new Map(manifest.files.map((record) => [record.path, record]));
  const legalAssetPaths = new Set<string>();
  const available = new Map<string, boolean>();
  for (const version of versions) {
    let complete = true;
    const assetIds = new Set<string>();
    for (const asset of version.assets) {
      if (asset.kind === 'script') throw new Error('离线历史包不能包含可执行脚本资源。');
      if (assetIds.has(asset.assetId)) throw new Error('历史场景版本包含重复资源 ID。');
      assetIds.add(asset.assetId);
      for (const file of asset.files) {
        const archivePath = `versions/${version.sceneVersionId}/${file.path}`;
        legalAssetPaths.add(archivePath);
        const record = records.get(archivePath);
        const bytes = archive.files.get(archivePath);
        if (!record || record.sha256 !== file.sha256 || record.size !== file.size || !bytes) complete = false;
        else if (/\.(?:gltf|glb)$/i.test(file.path)) validateArchivedModel(asset, file.path, bytes);
      }
    }
    available.set(version.sceneVersionId, complete);
  }
  for (const filename of archive.files.keys()) {
    if (filename.startsWith('versions/') && !legalAssetPaths.has(filename)) throw new Error('历史包包含未声明所属版本的资源。');
  }
  return {
    archive, events, checkpoints, versions,
    versionAvailable: (version) => available.get(version.sceneVersionId) === true,
    createResolver(version) {
      if (!available.get(version.sceneVersionId)) throw new Error('历史场景版本所需资源缺失。');
      const urls = new Map<string, string>();
      const allow = new Map(version.assets.map((asset) => [asset.assetId, asset]));
      return {
        resolve(asset, file = asset.entry) {
          const original = allow.get(asset.assetId);
          if (!original || !original.files.some((entry) => entry.path === file)) throw new Error('历史资源路径不在版本清单中。');
          const key = `versions/${version.sceneVersionId}/${file}`;
          let url = urls.get(key);
          if (!url) {
            const bytes = archive.files.get(key);
            if (!bytes) throw new Error('历史资源文件缺失。');
            const extension = file.slice(file.lastIndexOf('.') + 1).toLowerCase();
            const mime: Record<string, string> = {
              png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
              avif: 'image/avif', gltf: 'model/gltf+json', glb: 'model/gltf-binary', json: 'application/json'
            };
            url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: mime[extension] ?? 'application/octet-stream' }));
            urls.set(key, url);
          }
          return url;
        },
        dispose() { for (const url of urls.values()) URL.revokeObjectURL(url); urls.clear(); }
      };
    }
  };
}

