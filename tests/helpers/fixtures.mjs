import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';

const HELPERS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(HELPERS_DIR, '../..');

export const DASHBOARD_THEME_IDS = [
  'glacier',
  'obsidian',
  'aurora',
  'champagne',
  'azure',
  'droplet',
  'airGlassCyan',
  'airGlassLight',
  'titaniumIceBlue'
];

/**
 * Read authoritative `VIEWER_RUNTIME_VERSION` dynamically from `src/viewer/manifest.ts`.
 * Keeps zero `src/` imports while staying synced with the built Viewer runtime.
 * @returns {string}
 */
export function getExpectedViewerRuntimeVersion() {
  const manifestPath = path.join(ROOT_DIR, 'src', 'viewer', 'manifest.ts');
  const source = fs.readFileSync(manifestPath, 'utf8');
  const match = /export\s+const\s+VIEWER_RUNTIME_VERSION\s*=\s*(['"])([^'"]+)\1/.exec(source);
  if (!match?.[2]) {
    throw new Error(`Could not parse VIEWER_RUNTIME_VERSION from ${manifestPath}`);
  }
  return match[2];
}

/**
 * Create a symlink-free temporary directory on the fixed NTFS drive (`os.tmpdir()`).
 * @param {string} [prefix]
 * @returns {Promise<string>}
 */
export async function createTempNtfsDir(prefix = 'twin-e2e-') {
  const created = await fsPromises.mkdtemp(path.join(os.tmpdir(), prefix));
  return fsPromises.realpath(created);
}

/**
 * Best-effort recursive removal of a temporary directory (retries briefly on Windows locks).
 * @param {string} dir
 */
export async function removeTempDir(dir) {
  for (let i = 0; i < 5; i += 1) {
    try {
      await fsPromises.rm(dir, { recursive: true, force: true });
      return;
    } catch {
      if (i === 4) return;
      await new Promise((resolve) => setTimeout(resolve, 120 * (i + 1)));
    }
  }
}

/**
 * Build a minimal valid SceneDocument accepted by both `SceneDocumentSchema` and `platform/scene-validator`.
 * @param {Record<string, any>} [opts]
 * @returns {Record<string, any>}
 */
export function createMinimalValidScene(opts = {}) {
  return {
    format: 'twin-studio/scene',
    schemaVersion: 1,
    sceneId: opts.sceneId ?? crypto.randomUUID(),
    projectId: opts.projectId ?? crypto.randomUUID(),
    revision: opts.revision ?? 0,
    modifiedAt: opts.modifiedAt ?? '2026-12-03T00:00:00.000Z',
    coordinateSystem: 'right-handed-y-up-meters',
    folders: opts.folders ?? [],
    entities: opts.entities ?? [],
    camera: opts.camera ?? {
      projection: 'perspective',
      position: [10, 8, 10],
      target: [0, 0, 0],
      fov: 50,
      near: 0.1,
      far: 2000,
      zoom: 1
    },
    regionViews: opts.regionViews ?? [],
    environment: opts.environment ?? {
      modelAssetId: null,
      modelTransform: {
        position: [0, 0, 0],
        rotationQuaternion: [0, 0, 0, 1],
        scale: [1, 1, 1]
      },
      modelVisible: true,
      modelOpacity: 1,
      modelVariant: null,
      background: {
        kind: 'color',
        visible: true,
        color: '#263b4b'
      },
      illumination: {
        kind: 'off'
      }
    },
    lighting: opts.lighting ?? {
      ambientIntensity: 0.8,
      shadows: true,
      exposure: 1,
      preset: 'default',
      rules: [],
      overrides: [],
      bake: {}
    },
    mqtt: opts.mqtt ?? {
      enabled: false,
      url: '',
      username: '',
      credentialRef: null,
      subscriptions: [],
      bindings: [],
      simulator: {
        enabled: false,
        deviceId: '',
        topic: '',
        intervalMs: 1000
      }
    },
    ...(opts.simulation !== undefined ? { simulation: opts.simulation } : {})
  };
}

/**
 * Build a legacy SceneDocument containing embedded MQTT credentials.
 * @param {Record<string, any>} [opts]
 * @returns {Record<string, any>}
 */
export function createLegacySceneWithEmbeddedCreds(opts = {}) {
  const base = createMinimalValidScene(opts);
  return {
    ...base,
    mqtt: {
      ...base.mqtt,
      enabled: true,
      url: 'mqtts://legacy:secret@broker.example:8883',
      username: 'legacy-admin'
    }
  };
}

/**
 * Build a legacy SceneDocument missing explicit `ttlMs` on `mqtt.bindings[0]`.
 * @param {Record<string, any>} [opts]
 * @returns {Record<string, any>}
 */
export function createLegacySceneMissingTtl(opts = {}) {
  const entityId = crypto.randomUUID();
  const base = createMinimalValidScene({
    ...opts,
    entities: [
      {
        entityId,
        name: 'Legacy Box',
        kind: 'box',
        folderId: null,
        visible: true,
        locked: false,
        transform: {
          position: [0, 0.5, 0],
          rotationQuaternion: [0, 0, 0, 1],
          scale: [1, 1, 1]
        },
        parameters: {},
        components: {}
      }
    ]
  });

  return {
    ...base,
    mqtt: {
      ...base.mqtt,
      bindings: [
        {
          bindingId: crypto.randomUUID(),
          deviceId: 'dev-legacy-1',
          entityId,
          topic: 'v1/devices/dev-legacy-1/telemetry',
          deviceIdPath: 'deviceId',
          statePath: 'state',
          positionPath: '',
          rotationPath: '',
          coordinateSpace: 'scene-meters',
          timestampPath: 'ts',
          timestampFormat: 'unix-ms',
          eventIdPath: 'eventId',
          sequencePath: 'seq'
        }
      ]
    }
  };
}

/**
 * Build a minimal valid DashboardDocument accepted by `DashboardDocumentSchema` and `platform/dashboard-validator`.
 * @param {Record<string, any>} [opts]
 * @returns {Record<string, any>}
 */
export function createMinimalValidDashboard(opts = {}) {
  return {
    format: 'twin-studio/dashboard',
    schemaVersion: 1,
    dashboardId: opts.dashboardId ?? crypto.randomUUID(),
    projectId: opts.projectId ?? crypto.randomUUID(),
    revision: opts.revision ?? 0,
    name: opts.name ?? 'E2E Dashboard',
    canvas: opts.canvas ?? {
      width: 1920,
      height: 1080,
      fit: 'contain',
      background: '#20384e'
    },
    appearance: opts.appearance ?? {
      themeId: opts.themeId ?? 'azure',
      motion: true,
      transparency: true
    },
    variables: opts.variables ?? [],
    groups: opts.groups ?? [],
    sources: opts.sources ?? [],
    queries: opts.queries ?? [],
    widgets: opts.widgets ?? [],
    rules: opts.rules ?? []
  };
}

/**
 * Create a minimal valid GLB 2.0 binary containing 1 triangle (passes JS & Go GLB validators).
 * @returns {Buffer}
 */
export function createValidGlbBuffer() {
  const gltf = {
    asset: { version: '2.0', generator: 'twin-studio-e2e' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    accessors: [
      {
        bufferView: 0,
        byteOffset: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [1, 1, 0]
      }
    ]
  };

  const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]);

  const binChunk = Buffer.alloc(36);
  const floats = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  for (let i = 0; i < floats.length; i += 1) {
    binChunk.writeFloatLE(floats[i], i * 4);
  }

  const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = Buffer.alloc(totalLength);
  let offset = 0;

  // GLB Header
  out.writeUInt32LE(0x46546c67, offset); // 'glTF'
  out.writeUInt32LE(2, offset + 4); // version 2
  out.writeUInt32LE(totalLength, offset + 8);
  offset += 12;

  // JSON Chunk Header + Payload
  out.writeUInt32LE(jsonChunk.length, offset);
  out.writeUInt32LE(0x4e4f534a, offset + 4); // 'JSON'
  jsonChunk.copy(out, offset + 8);
  offset += 8 + jsonChunk.length;

  // BIN Chunk Header + Payload
  out.writeUInt32LE(binChunk.length, offset);
  out.writeUInt32LE(0x004e4942, offset + 4); // 'BIN\0'
  binChunk.copy(out, offset + 8);

  return out;
}

/**
 * Patch Central Directory external file attributes in a store-mode ZIP buffer to simulate Unix symlinks.
 * @param {Uint8Array} zipBytes
 * @param {Set<string>} targetNames
 * @param {number} unixMode
 * @returns {Uint8Array}
 */
function patchCentralDirExternalMode(zipBytes, targetNames, unixMode) {
  const copy = new Uint8Array(zipBytes);
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  const decoder = new TextDecoder('utf-8');

  let eocd = -1;
  for (let i = copy.length - 22; i >= Math.max(0, copy.length - 65_557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === copy.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('EOCD not found in generated ZIP.');

  const count = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('Central Directory signature mismatch.');
    }
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const name = decoder.decode(copy.subarray(cursor + 46, cursor + 46 + nameLen));
    if (targetNames.has(name)) {
      view.setUint32(cursor + 38, (unixMode << 16) >>> 0, true);
    }
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return copy;
}

/**
 * Build a store-mode ZIP Buffer from filename -> string|Uint8Array entries.
 * Optionally marks specified entries as Unix symlinks (`0o120777`) in Central Directory.
 * @param {Record<string, string | Uint8Array>} entries
 * @param {{ level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9; symlinkEntryNames?: string[] }} [opts]
 * @returns {Buffer}
 */
export function createHistoryZip(entries, opts = {}) {
  /** @type {Record<string, Uint8Array>} */
  const encoded = {};
  for (const [name, content] of Object.entries(entries)) {
    encoded[name] = typeof content === 'string' ? strToU8(content) : content;
  }
  let bytes = /** @type {Uint8Array} */ (zipSync(encoded, { level: opts.level ?? 0 }));
  if (opts.symlinkEntryNames && opts.symlinkEntryNames.length > 0) {
    bytes = patchCentralDirExternalMode(bytes, new Set(opts.symlinkEntryNames), 0o120777);
  }
  return Buffer.from(bytes);
}

/**
 * Build valid history bundle file entries (`history-manifest.json`, `events.json`, `checkpoints.json`, `versions.json`)
 * with accurate SHA-256 digests and byte lengths.
 * @param {{
 *   projectId: string;
 *   sceneId: string;
 *   scene?: Record<string, any>;
 *   startUtcMs?: number;
 *   endUtcMsExclusive?: number;
 *   minViewerRuntime?: number;
 *   events?: any[];
 *   checkpoints?: any[];
 *   versions?: any[];
 * }} opts
 * @returns {Record<string, string>}
 */
export function createHistoryBundleEntries(opts) {
  const startUtcMs = opts.startUtcMs ?? 1_700_000_000_000;
  const endUtcMsExclusive = opts.endUtcMsExclusive ?? startUtcMs + 60_000;
  const scene = opts.scene ?? createMinimalValidScene({ projectId: opts.projectId, sceneId: opts.sceneId });

  const eventsJson = JSON.stringify(opts.events ?? []);
  const checkpointsJson = JSON.stringify(opts.checkpoints ?? []);
  const versionsJson = JSON.stringify(
    opts.versions ?? [
      {
        sceneVersionId: crypto.randomUUID(),
        projectId: opts.projectId,
        sceneId: opts.sceneId,
        effectiveFromUtcMs: startUtcMs,
        effectiveToUtcMs: null,
        scene,
        assets: []
      }
    ]
  );

  /**
   * @param {string} filePath
   * @param {string} text
   */
  const fileRecord = (filePath, text) => {
    const buf = Buffer.from(text, 'utf8');
    return {
      path: filePath,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      size: buf.byteLength
    };
  };

  /** @type {Record<string, any>} */
  const manifest = {
    format: 'twin-studio/history-bundle',
    schemaVersion: 1,
    projectId: opts.projectId,
    sceneId: opts.sceneId,
    startUtcMs,
    endUtcMsExclusive,
    createdAt: '2026-12-03T00:00:00.000Z',
    fidelity: 'full',
    coverageStatus: 'verified',
    coverage: [{ startUtcMs, endUtcMsExclusive }],
    gaps: [],
    eventsPath: 'events.json',
    checkpointsPath: 'checkpoints.json',
    versionsPath: 'versions.json',
    files: [
      fileRecord('events.json', eventsJson),
      fileRecord('checkpoints.json', checkpointsJson),
      fileRecord('versions.json', versionsJson)
    ]
  };
  if (opts.minViewerRuntime !== undefined) {
    manifest.minViewerRuntime = opts.minViewerRuntime;
  }

  return {
    'history-manifest.json': JSON.stringify(manifest),
    'events.json': eventsJson,
    'checkpoints.json': checkpointsJson,
    'versions.json': versionsJson
  };
}

/**
 * Copy built `out/viewer/` assets into `targetDir` and write `viewer-manifest.json` + `scenes/<sceneId>.json`.
 * @param {string} targetDir
 * @param {{
 *   projectId?: string;
 *   projectName?: string;
 *   entrySceneId?: string;
 *   scenes: Array<{ name: string; scene: Record<string, any> }>;
 * }} opts
 */
export async function createViewerExportDir(targetDir, opts) {
  const viewerDist = path.join(ROOT_DIR, 'out', 'viewer');
  if (!fs.existsSync(path.join(viewerDist, 'index.html'))) {
    throw new Error(`Built viewer not found at ${viewerDist}. Run "npm run build" first.`);
  }

  await fsPromises.mkdir(targetDir, { recursive: true });
  await fsPromises.cp(viewerDist, targetDir, { recursive: true });

  const scenesDir = path.join(targetDir, 'scenes');
  await fsPromises.mkdir(scenesDir, { recursive: true });

  const projectId = opts.projectId ?? opts.scenes[0]?.scene?.projectId ?? crypto.randomUUID();
  const manifestScenes = [];
  for (const item of opts.scenes) {
    /** @type {Record<string, any>} */
    const normalizedScene = {
      ...item.scene,
      projectId
    };
    const relPath = `scenes/${normalizedScene.sceneId}.json`;
    await fsPromises.writeFile(
      path.join(targetDir, relPath),
      JSON.stringify(normalizedScene, null, 2),
      'utf8'
    );
    manifestScenes.push({
      sceneId: normalizedScene.sceneId,
      name: item.name,
      path: relPath,
      revision: normalizedScene.revision ?? 0
    });
  }

  const viewerManifest = {
    format: 'twin-studio/viewer',
    schemaVersion: 1,
    projectId,
    projectName: opts.projectName ?? 'E2E Viewer Project',
    entrySceneId: opts.entrySceneId ?? manifestScenes[0].sceneId,
    scenes: manifestScenes,
    assets: [],
    files: {}
  };

  await fsPromises.writeFile(
    path.join(targetDir, 'viewer-manifest.json'),
    JSON.stringify(viewerManifest, null, 2),
    'utf8'
  );

  return viewerManifest;
}
