import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import {
  assertCanvasRenderedNonBlank,
  assertNoRuntimeErrors,
  assertWebGL2Active
} from '../helpers/assertions.mjs';
import { launchTwinStudio } from '../helpers/electron.mjs';
import {
  createHistoryZip,
  createMinimalValidScene,
  createTempNtfsDir,
  createViewerExportDir,
  removeTempDir
} from '../helpers/fixtures.mjs';
import { launchBrowser, loadPlaywright } from '../helpers/playwright.mjs';
import { startStaticServer } from '../helpers/servers.mjs';

/**
 * Build a custom history bundle ZIP with explicit coverage, gaps, versions, and events.
 * @param {{
 *   projectId: string;
 *   sceneId: string;
 *   startUtcMs: number;
 *   endUtcMsExclusive: number;
 *   coverageStatus?: 'verified' | 'partial' | 'unknown';
 *   coverage?: Array<{ startUtcMs: number; endUtcMsExclusive: number }>;
 *   gaps?: Array<{ startUtcMs: number; endUtcMsExclusive: number }>;
 *   events: any[];
 *   versions: any[];
 *   checkpoints?: any[];
 * }} opts
 */
function buildCustomHistoryZip(opts) {
  const eventsJson = JSON.stringify(opts.events);
  const checkpointsJson = JSON.stringify(opts.checkpoints ?? []);
  const versionsJson = JSON.stringify(opts.versions);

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

  const manifest = {
    format: 'twin-studio/history-bundle',
    schemaVersion: 1,
    projectId: opts.projectId,
    sceneId: opts.sceneId,
    startUtcMs: opts.startUtcMs,
    endUtcMsExclusive: opts.endUtcMsExclusive,
    createdAt: '2026-12-03T00:00:00.000Z',
    fidelity: 'full',
    coverageStatus: opts.coverageStatus ?? 'partial',
    coverage: opts.coverage ?? [],
    gaps: opts.gaps ?? [],
    eventsPath: 'events.json',
    checkpointsPath: 'checkpoints.json',
    versionsPath: 'versions.json',
    files: [
      fileRecord('events.json', eventsJson),
      fileRecord('checkpoints.json', checkpointsJson),
      fileRecord('versions.json', versionsJson)
    ]
  };

  return createHistoryZip({
    'history-manifest.json': JSON.stringify(manifest),
    'events.json': eventsJson,
    'checkpoints.json': checkpointsJson,
    'versions.json': versionsJson
  });
}

/**
 * Seek Standalone Viewer to a UTC millisecond timestamp and wait until seek settles.
 * @param {import('../types.d.ts').PwPage} page
 * @param {number} utcMs
 */
async function seekViewerTo(page, utcMs) {
  const iso = new Date(utcMs).toISOString();
  await page.locator('#time-input').fill(iso);
  await page.locator('#time-go').click();
  await page.waitForFunction(
    (expectedIso) => {
      const loading = document.querySelector('#loading');
      const detailTime = document.querySelector('#detail-time')?.textContent?.trim();
      return Boolean(loading?.hasAttribute('hidden') && detailTime === expectedIso);
    },
    iso,
    { timeout: 15_000 }
  );
  // Allow async flushSeek -> renderReplay -> renderDevices to commit
  await page.waitForTimeout(150);
}

/**
 * Write a Desktop project with 1 scene and optional extra files.
 * @param {string} rootDir
 * @param {{
 *   projectId?: string;
 *   sceneId?: string;
 *   scene: Record<string, any>;
 *   extraFiles?: Record<string, string | Buffer>;
 * }} opts
 */
async function writeDiskProject(rootDir, opts) {
  const projectId = opts.projectId ?? opts.scene.projectId ?? crypto.randomUUID();
  const sceneId = opts.sceneId ?? opts.scene.sceneId ?? crypto.randomUUID();
  const normalized = { ...opts.scene, projectId, sceneId };
  const relScene = `scenes/${sceneId}/scene.json`;

  await fsPromises.mkdir(path.join(rootDir, 'assets'), { recursive: true });
  await fsPromises.writeFile(
    path.join(rootDir, 'assets', 'manifest.json'),
    JSON.stringify({ format: 'twin-studio/assets', schemaVersion: 1, projectId, revision: 0, assets: [] }, null, 2),
    'utf8'
  );
  await fsPromises.mkdir(path.join(rootDir, 'scenes', sceneId), { recursive: true });
  await fsPromises.writeFile(path.join(rootDir, relScene), JSON.stringify(normalized, null, 2), 'utf8');
  await fsPromises.writeFile(
    path.join(rootDir, 'project.json'),
    JSON.stringify(
      {
        format: 'twin-studio/project',
        schemaVersion: 1,
        projectId,
        name: 'Area D History Project',
        revision: 0,
        defaultSceneId: sceneId,
        assetManifest: 'assets/manifest.json',
        scenes: [{ sceneId, name: 'Sim History Scene', path: relScene, order: 0 }]
      },
      null,
      2
    ),
    'utf8'
  );

  if (opts.extraFiles) {
    for (const [rel, content] of Object.entries(opts.extraFiles)) {
      const target = path.join(rootDir, rel);
      await fsPromises.mkdir(path.dirname(target), { recursive: true });
      await fsPromises.writeFile(target, content);
    }
  }
}

/**
 * Attach pageerror & console.error collectors to a Playwright browser page (zero global filtering).
 * @param {import('../types.d.ts').PwPage} page
 */
function trackBrowserErrors(page) {
  /** @type {string[]} */
  const pageErrors = [];
  /** @type {string[]} */
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err?.stack || String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  return { pageErrors, consoleErrors };
}

/**
 * Seed a valid SCHEMA_VERSION = 3 SQLite WAL database (`history/history.sqlite3`) matching `src/main/services/history/worker.ts`.
 * @param {string} rootDir
 * @param {{
 *   projectId: string;
 *   sceneId: string;
 *   sceneName: string;
 *   sessions: Array<{
 *     sessionId: string;
 *     sceneVersionId: string | null;
 *     startedMs: number;
 *     lastHeartbeatMs: number;
 *     stoppedMs: number;
 *   }>;
 *   versions: Array<{
 *     sceneVersionId: string;
 *     effectiveFromUtcMs: number;
 *     effectiveToUtcMs: number;
 *     scene: Record<string, any>;
 *   }>;
 *   events: Array<{
 *     sessionId: string;
 *     eventId: string;
 *     sceneVersionId: string | null;
 *     sourceId: string;
 *     sourceKind: 'device' | 'simulation' | 'unverified';
 *     deviceId: string;
 *     eventTimeUtcMs: number;
 *     receivedTimeUtcMs: number;
 *     timeBasis: 'source' | 'received';
 *     kind: 'state' | 'position' | 'rotation' | 'alarm' | 'spawn' | 'despawn' | 'quality';
 *     payload: Record<string, any>;
 *     quality: 'recorded' | 'unknown' | 'invalid';
 *   }>;
 * }} opts
 */
async function seedHistorySqliteV3(rootDir, opts) {
  const historyDir = path.join(rootDir, 'history');
  await fsPromises.mkdir(historyDir, { recursive: true });
  const dbPath = path.join(historyDir, 'history.sqlite3');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA user_version = 3;');
    db.exec(`
      CREATE TABLE history_meta (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        schema_version INTEGER NOT NULL,
        project_id TEXT NOT NULL
      ) STRICT;
      CREATE TABLE capture_sessions (
        session_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        scene_id TEXT NOT NULL,
        scene_name TEXT NOT NULL,
        scene_version_id TEXT,
        started_ms INTEGER NOT NULL,
        last_heartbeat_ms INTEGER NOT NULL,
        stopped_ms INTEGER,
        stop_reason TEXT
      ) STRICT;
      CREATE TABLE coverage_segments (
        segment_id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES capture_sessions(session_id),
        scene_id TEXT NOT NULL,
        start_ms INTEGER NOT NULL,
        last_heartbeat_ms INTEGER NOT NULL,
        end_ms INTEGER,
        close_reason TEXT
      ) STRICT;
      CREATE TABLE scene_versions (
        scene_version_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        scene_id TEXT NOT NULL,
        effective_from_ms INTEGER NOT NULL,
        effective_to_ms INTEGER,
        record_json TEXT NOT NULL
      ) STRICT;
      CREATE TABLE scene_version_assets (
        scene_version_id TEXT NOT NULL REFERENCES scene_versions(scene_version_id),
        asset_id TEXT NOT NULL,
        PRIMARY KEY (scene_version_id, asset_id)
      ) STRICT;
      CREATE TABLE history_events (
        row_id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES capture_sessions(session_id),
        project_id TEXT NOT NULL,
        scene_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        source_event_id TEXT,
        device_id TEXT NOT NULL,
        event_kind TEXT NOT NULL,
        event_time_ms INTEGER NOT NULL,
        received_time_ms INTEGER NOT NULL,
        effective_quality TEXT NOT NULL,
        event_json TEXT NOT NULL,
        canonical_json TEXT NOT NULL
      ) STRICT;
      CREATE TABLE history_checkpoints (
        row_id INTEGER PRIMARY KEY AUTOINCREMENT,
        checkpoint_id TEXT NOT NULL UNIQUE,
        session_id TEXT NOT NULL REFERENCES capture_sessions(session_id),
        project_id TEXT NOT NULL,
        scene_id TEXT NOT NULL,
        scene_version_id TEXT,
        time_ms INTEGER NOT NULL,
        state_json TEXT NOT NULL,
        quality TEXT NOT NULL,
        watermarks_json TEXT NOT NULL,
        valid INTEGER NOT NULL CHECK (valid IN (0, 1))
      ) STRICT;
      CREATE TABLE history_gaps (
        gap_id INTEGER PRIMARY KEY AUTOINCREMENT,
        scene_id TEXT NOT NULL,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        device_ids_json TEXT,
        deleted_count INTEGER NOT NULL,
        created_ms INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE history_audit (
        audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT NOT NULL,
        time_ms INTEGER NOT NULL,
        project_id TEXT NOT NULL,
        scene_id TEXT NOT NULL,
        query_json TEXT NOT NULL,
        affected_count INTEGER
      ) STRICT;
      CREATE TABLE history_object_cleanup (
        scene_id TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        size INTEGER NOT NULL CHECK (size >= 0),
        PRIMARY KEY (scene_id, sha256)
      ) STRICT;
    `);

    db.prepare('INSERT INTO history_meta (singleton, schema_version, project_id) VALUES (1, 3, ?)').run(opts.projectId);

    for (const v of opts.versions) {
      const record = {
        sceneVersionId: v.sceneVersionId,
        projectId: opts.projectId,
        sceneId: opts.sceneId,
        effectiveFromUtcMs: v.effectiveFromUtcMs,
        effectiveToUtcMs: v.effectiveToUtcMs,
        scene: v.scene,
        assets: []
      };
      db.prepare(
        'INSERT INTO scene_versions (scene_version_id, project_id, scene_id, effective_from_ms, effective_to_ms, record_json) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(v.sceneVersionId, opts.projectId, opts.sceneId, v.effectiveFromUtcMs, v.effectiveToUtcMs, JSON.stringify(record));
    }

    for (const s of opts.sessions) {
      db.prepare(
        'INSERT INTO capture_sessions (session_id, project_id, scene_id, scene_name, scene_version_id, started_ms, last_heartbeat_ms, stopped_ms, stop_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(s.sessionId, opts.projectId, opts.sceneId, opts.sceneName, s.sceneVersionId, s.startedMs, s.lastHeartbeatMs, s.stoppedMs, 'stopped');

      db.prepare(
        'INSERT INTO coverage_segments (session_id, scene_id, start_ms, last_heartbeat_ms, end_ms, close_reason) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(s.sessionId, opts.sceneId, s.startedMs, s.lastHeartbeatMs, s.stoppedMs, 'stopped');
    }

    for (const ev of opts.events) {
      const eventObj = {
        eventId: ev.eventId,
        projectId: opts.projectId,
        sceneId: opts.sceneId,
        sceneVersionId: ev.sceneVersionId,
        sourceId: ev.sourceId,
        sourceKind: ev.sourceKind,
        deviceId: ev.deviceId,
        eventTimeUtcMs: ev.eventTimeUtcMs,
        receivedTimeUtcMs: ev.receivedTimeUtcMs,
        timeBasis: ev.timeBasis,
        kind: ev.kind,
        payload: ev.payload,
        quality: ev.quality
      };
      db.prepare(
        `INSERT INTO history_events
          (session_id, project_id, scene_id, event_id, source_id, source_kind, source_event_id, device_id, event_kind,
           event_time_ms, received_time_ms, effective_quality, event_json, canonical_json)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, '')`
      ).run(
        ev.sessionId,
        opts.projectId,
        opts.sceneId,
        ev.eventId,
        ev.sourceId,
        ev.sourceKind,
        ev.deviceId,
        ev.kind,
        ev.eventTimeUtcMs,
        ev.receivedTimeUtcMs,
        ev.quality,
        JSON.stringify(eventObj)
      );
    }
  } finally {
    db.close();
  }
}

describe('Area D Tier 2: R4 Simulation & Time-Rewind Honesty, Version & Policy Boundaries', () => {
  it('D-T2-01: preserves unknown device state across data gaps, received-only timestamps, and unverified sources', { timeout: 90_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-d-t2-01-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const entityId = crypto.randomUUID();
    const versionId = crypto.randomUUID();

    const scene = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [
        {
          entityId,
          name: 'Tracked Box',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
          parameters: {},
          components: {}
        }
      ],
      mqtt: {
        enabled: false,
        url: '',
        username: '',
        credentialRef: null,
        subscriptions: [],
        bindings: [
          {
            bindingId: crypto.randomUUID(),
            deviceId: 'dev-1',
            entityId,
            topic: 'v1/devices/dev-1/telemetry',
            deviceIdPath: 'deviceId',
            statePath: 'state',
            positionPath: 'pos',
            rotationPath: '',
            coordinateSpace: 'scene-meters',
            ttlMs: 60_000,
            timestampPath: 'ts',
            timestampFormat: 'unix-ms',
            eventIdPath: 'eventId',
            sequencePath: 'seq'
          }
        ],
        simulator: { enabled: false, deviceId: '', topic: '', intervalMs: 1000 }
      }
    });

    await createViewerExportDir(tmpDir, {
      projectId,
      projectName: 'Gap & Provenance Honesty',
      entrySceneId: sceneId,
      scenes: [{ name: 'Gap Scene', scene }]
    });

    const server = await startStaticServer(tmpDir);
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);

    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const { pageErrors, consoleErrors } = trackBrowserErrors(page);

      await page.goto(`${server.url}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => {
          const choose = document.querySelector('#choose-history');
          const loading = document.querySelector('#loading');
          return Boolean(choose instanceof HTMLButtonElement && !choose.disabled && loading?.hasAttribute('hidden'));
        },
        undefined,
        { timeout: 20_000 }
      );

      const t0 = 1_700_000_000_000;
      const t1 = t0 + 10_000;
      const t2 = t0 + 20_000;
      const t3 = t0 + 30_000;
      const t5 = t0 + 50_000;

      const zipBuf = buildCustomHistoryZip({
        projectId,
        sceneId,
        startUtcMs: t0,
        endUtcMsExclusive: t5,
        coverageStatus: 'partial',
        coverage: [
          { startUtcMs: t0, endUtcMsExclusive: t2 },
          { startUtcMs: t3, endUtcMsExclusive: t5 }
        ],
        gaps: [{ startUtcMs: t2, endUtcMsExclusive: t3 }],
        versions: [
          {
            sceneVersionId: versionId,
            projectId,
            sceneId,
            effectiveFromUtcMs: t0,
            effectiveToUtcMs: t5,
            scene,
            assets: []
          }
        ],
        events: [
          {
            eventId: 'evt-pos-1',
            projectId,
            sceneId,
            sceneVersionId: versionId,
            sourceId: 'src-dev',
            sourceKind: 'device',
            deviceId: 'dev-1',
            entityId,
            eventTimeUtcMs: t0,
            receivedTimeUtcMs: t0,
            timeBasis: 'source',
            kind: 'position',
            payload: { value: [0, 0, 0], coordinateSpace: 'scene-meters' },
            quality: 'recorded'
          },
          {
            eventId: 'evt-received-only',
            projectId,
            sceneId,
            sceneVersionId: versionId,
            sourceId: 'src-dev',
            sourceKind: 'device',
            deviceId: 'dev-1',
            entityId,
            eventTimeUtcMs: t1,
            receivedTimeUtcMs: t1,
            timeBasis: 'received',
            kind: 'state',
            payload: { value: { status: 'running' } },
            quality: 'unknown'
          },
          {
            eventId: 'evt-unverified',
            projectId,
            sceneId,
            sceneVersionId: versionId,
            sourceId: 'src-unv',
            sourceKind: 'unverified',
            deviceId: 'dev-unv',
            eventTimeUtcMs: t1 + 100,
            receivedTimeUtcMs: t1 + 100,
            timeBasis: 'source',
            kind: 'state',
            payload: { value: { temp: 42 } },
            quality: 'unknown'
          },
          {
            eventId: 'evt-pos-2',
            projectId,
            sceneId,
            sceneVersionId: versionId,
            sourceId: 'src-dev',
            sourceKind: 'device',
            deviceId: 'dev-1',
            entityId,
            eventTimeUtcMs: t3 + 500,
            receivedTimeUtcMs: t3 + 500,
            timeBasis: 'source',
            kind: 'position',
            payload: { value: [10, 0, 0], coordinateSpace: 'scene-meters' },
            quality: 'recorded'
          }
        ]
      });

      await page.locator('#history-file').setInputFiles({
        name: 'gap-honesty.zip',
        mimeType: 'application/zip',
        buffer: zipBuf
      });
      await page.locator('#playback').waitFor({ state: 'visible', timeout: 15_000 });

      // 1. Inside gap [t2, t3): coverage shows gap, position never interpolated
      await seekViewerTo(page, t2 + 500);
      assert.equal((await page.locator('#detail-coverage').innerText()).trim(), '数据缺口：设备状态未知');
      const gapDevicesText = await page.locator('#device-list').innerText();
      assert.doesNotMatch(gapDevicesText, /已记录（插值）/);
      assert.match(gapDevicesText, /位置：.*未知（仅显示最后记录）/);

      // 2. At t1 (received-only event): state shows '未知（仅记录接收时刻）' and event list shows '接收时点（发生时间未知）'
      await seekViewerTo(page, t1);
      assert.match(await page.locator('#device-list').innerText(), /未知（仅记录接收时刻）/);
      assert.match(await page.locator('#event-list').innerText(), /接收时点（发生时间未知）/);

      // 3. At t1 + 100 (unverified source): shows '未验证来源' and '未知'
      await seekViewerTo(page, t1 + 100);
      const unvText = await page.locator('#device-list').innerText();
      assert.match(unvText, /未验证来源/);
      assert.match(unvText, /未知/);

      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);
    } finally {
      await browser.close();
      await server.close();
      await removeTempDir(tmpDir);
    }
  });

  it('D-T2-02: blocks silent scene substitution across version gaps and requires explicit degraded fallback confirmation', { timeout: 120_000 }, async () => {
    const tmpDirViewer = await createTempNtfsDir('twin-d-t2-02-viewer-');
    const tmpDirDesktop = await createTempNtfsDir('twin-d-t2-02-desktop-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const v1Id = crypto.randomUUID();
    const v2Id = crypto.randomUUID();

    // Distinct scene states for v1 (revision 1: 1 box at [-4,0.5,0]), v2 (revision 2: 2 entities at [4,1,0] & [0,0.8,4]), and current (revision 3)
    const v1Scene = createMinimalValidScene({
      projectId,
      sceneId,
      revision: 1,
      entities: [
        {
          entityId: crypto.randomUUID(),
          name: 'V1 Single Box',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [-4, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
          parameters: { color: '#ef4444' },
          components: {}
        }
      ]
    });
    const v2Scene = createMinimalValidScene({
      projectId,
      sceneId,
      revision: 2,
      entities: [
        {
          entityId: crypto.randomUUID(),
          name: 'V2 Alpha Box',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [4, 1.0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1.5, 1.5, 1.5] },
          parameters: { color: '#3b82f6' },
          components: {}
        },
        {
          entityId: crypto.randomUUID(),
          name: 'V2 Beta Sphere',
          kind: 'sphere',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 0.8, 4], rotationQuaternion: [0, 0, 0, 1], scale: [1.2, 1.2, 1.2] },
          parameters: { color: '#10b981' },
          components: {}
        }
      ]
    });
    const currentScene = createMinimalValidScene({
      projectId,
      sceneId,
      revision: 3,
      entities: [
        {
          entityId: crypto.randomUUID(),
          name: 'Current Fallback Box',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
          parameters: {},
          components: {}
        }
      ]
    });

    await createViewerExportDir(tmpDirViewer, {
      projectId,
      projectName: 'Version Gap Viewer',
      entrySceneId: sceneId,
      scenes: [{ name: 'Versioned Scene', scene: currentScene }]
    });

    const t0 = 1_700_000_000_000;
    const t1 = t0 + 10_000;
    const t2 = t0 + 20_000;
    const t3 = t0 + 30_000;
    const s1Id = crypto.randomUUID();
    const s2Id = crypto.randomUUID();
    const s3Id = crypto.randomUUID();

    await writeDiskProject(tmpDirDesktop, { projectId, sceneId, scene: currentScene });
    await seedHistorySqliteV3(tmpDirDesktop, {
      projectId,
      sceneId,
      sceneName: 'Sim History Scene',
      sessions: [
        { sessionId: s1Id, sceneVersionId: v1Id, startedMs: t0, lastHeartbeatMs: t1 - 1, stoppedMs: t1 },
        { sessionId: s2Id, sceneVersionId: null, startedMs: t1, lastHeartbeatMs: t2 - 1, stoppedMs: t2 },
        { sessionId: s3Id, sceneVersionId: v2Id, startedMs: t2, lastHeartbeatMs: t3 - 1, stoppedMs: t3 }
      ],
      versions: [
        { sceneVersionId: v1Id, effectiveFromUtcMs: t0, effectiveToUtcMs: t1, scene: v1Scene },
        { sceneVersionId: v2Id, effectiveFromUtcMs: t2, effectiveToUtcMs: t3, scene: v2Scene }
      ],
      events: [
        {
          sessionId: s1Id,
          eventId: 'e-v1',
          sceneVersionId: v1Id,
          sourceId: 'src-1',
          sourceKind: 'device',
          deviceId: 'dev-1',
          eventTimeUtcMs: t0,
          receivedTimeUtcMs: t0,
          timeBasis: 'source',
          kind: 'state',
          payload: { value: 'v1' },
          quality: 'recorded'
        },
        {
          sessionId: s2Id,
          eventId: 'e-gap-ver',
          sceneVersionId: null,
          sourceId: 'src-1',
          sourceKind: 'device',
          deviceId: 'dev-1',
          eventTimeUtcMs: t1 + 500,
          receivedTimeUtcMs: t1 + 500,
          timeBasis: 'source',
          kind: 'state',
          payload: { value: 'no-version' },
          quality: 'recorded'
        },
        {
          sessionId: s3Id,
          eventId: 'e-v2',
          sceneVersionId: v2Id,
          sourceId: 'src-1',
          sourceKind: 'device',
          deviceId: 'dev-1',
          eventTimeUtcMs: t2 + 500,
          receivedTimeUtcMs: t2 + 500,
          timeBasis: 'source',
          kind: 'state',
          payload: { value: 'v2' },
          quality: 'recorded'
        }
      ]
    });

    const server = await startStaticServer(tmpDirViewer);
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;

    try {
      // Part A: Standalone Viewer cross-version switch & #degraded-mode opt-in
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const { pageErrors, consoleErrors } = trackBrowserErrors(page);

      await page.goto(`${server.url}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => {
          const choose = document.querySelector('#choose-history');
          const loading = document.querySelector('#loading');
          return Boolean(choose instanceof HTMLButtonElement && !choose.disabled && loading?.hasAttribute('hidden'));
        },
        undefined,
        { timeout: 20_000 }
      );

      const zipBuf = buildCustomHistoryZip({
        projectId,
        sceneId,
        startUtcMs: t0,
        endUtcMsExclusive: t3,
        coverageStatus: 'verified',
        coverage: [{ startUtcMs: t0, endUtcMsExclusive: t3 }],
        versions: [
          {
            sceneVersionId: v1Id,
            projectId,
            sceneId,
            effectiveFromUtcMs: t0,
            effectiveToUtcMs: t1,
            scene: v1Scene,
            assets: []
          },
          // Intentional version gap in [t1, t2)
          {
            sceneVersionId: v2Id,
            projectId,
            sceneId,
            effectiveFromUtcMs: t2,
            effectiveToUtcMs: t3,
            scene: v2Scene,
            assets: []
          }
        ],
        events: [
          {
            eventId: 'e-v1',
            projectId,
            sceneId,
            sceneVersionId: v1Id,
            sourceId: 'src-1',
            sourceKind: 'device',
            deviceId: 'dev-1',
            eventTimeUtcMs: t0,
            receivedTimeUtcMs: t0,
            timeBasis: 'source',
            kind: 'state',
            payload: { value: 'v1' },
            quality: 'recorded'
          },
          {
            eventId: 'e-gap-ver',
            projectId,
            sceneId,
            sceneVersionId: null,
            sourceId: 'src-1',
            sourceKind: 'device',
            deviceId: 'dev-1',
            eventTimeUtcMs: t1 + 500,
            receivedTimeUtcMs: t1 + 500,
            timeBasis: 'source',
            kind: 'state',
            payload: { value: 'no-version' },
            quality: 'recorded'
          },
          {
            eventId: 'e-v2',
            projectId,
            sceneId,
            sceneVersionId: v2Id,
            sourceId: 'src-1',
            sourceKind: 'device',
            deviceId: 'dev-1',
            eventTimeUtcMs: t2 + 500,
            receivedTimeUtcMs: t2 + 500,
            timeBasis: 'source',
            kind: 'state',
            payload: { value: 'v2' },
            quality: 'recorded'
          }
        ]
      });

      await page.locator('#history-file').setInputFiles({
        name: 'version-gap.zip',
        mimeType: 'application/zip',
        buffer: zipBuf
      });
      await page.locator('#playback').waitFor({ state: 'visible', timeout: 15_000 });

      // Cross-sceneVersionId switch: v1 -> v2
      await seekViewerTo(page, t0);
      assert.equal(
        (await page.locator('#detail-version').innerText()).trim(),
        `历史版本 ${v1Id.slice(0, 8)} · r1`,
        'Viewer must load v1 sceneVersionId at t0'
      );
      await seekViewerTo(page, t2 + 500);
      assert.equal(
        (await page.locator('#detail-version').innerText()).trim(),
        `历史版本 ${v2Id.slice(0, 8)} · r2`,
        'Viewer must switch to v2 sceneVersionId at t2 + 500'
      );
      await assertCanvasRenderedNonBlank(page);

      // Seek into version-missing window [t1, t2)
      await seekViewerTo(page, t1 + 500);
      await page.locator('#degraded-mode').waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal((await page.locator('#detail-version').innerText()).trim(), '未知 / 版本或资源缺失');
      assert.doesNotMatch(await page.locator('#mode-badge').innerText(), /降级|当前场景/);

      // User explicitly opts into degraded fallback
      await page.locator('#degraded-mode').click();
      await page.waitForFunction(
        () => (document.querySelector('#detail-version')?.textContent ?? '').includes('当前场景（降级，非历史版本）'),
        undefined,
        { timeout: 10_000 }
      );
      assert.match(await page.locator('#history-warning').innerText(), /当前场景 \+ 历史设备数据/);

      // Moving to t2 + 500 preserves explicit degraded indicator once opted in
      await seekViewerTo(page, t2 + 500);
      assert.match(await page.locator('#detail-version').innerText(), /当前场景（降级，非历史版本）/);
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);

      // Part B: Desktop HistoryPanel.tsx cross-version switch & "确认使用当前场景" / "确认降级回放" modal flow
      handle = await launchTwinStudio();
      const dPage = handle.page;
      await handle.stubOpenDialog([tmpDirDesktop]);
      await dPage.getByRole('button', { name: '打开项目' }).first().click();

      await dPage.getByRole('button', { name: '历史归档' }).waitFor({ state: 'visible', timeout: 20_000 });
      await dPage.getByRole('button', { name: '历史归档' }).click();

      const archiveCard = dPage.locator('.history-archive-card').first();
      await archiveCard.waitFor({ state: 'visible', timeout: 15_000 });
      await archiveCard.getByRole('button', { name: '打开回放' }).click();

      await dPage.locator('.history-panel').waitFor({ state: 'visible', timeout: 20_000 });
      const rangeModal = dPage.getByRole('dialog', { name: '选择历史时间范围' });
      await rangeModal.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
      if ((await rangeModal.count()) > 0 && (await rangeModal.isVisible())) {
        const useKnownBtn = rangeModal.getByRole('button', { name: '使用已知事件范围' });
        await useKnownBtn.waitFor({ state: 'visible', timeout: 15_000 });
        await dPage.waitForFunction(
          () => {
            const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('使用已知事件范围'));
            return Boolean(btn && !btn.hasAttribute('disabled'));
          },
          undefined,
          { timeout: 15_000 }
        );
        await useKnownBtn.click();
        await rangeModal.getByRole('button', { name: '查询本地记录' }).click();
        await rangeModal.waitFor({ state: 'hidden', timeout: 15_000 });
      }

      // 1. Initial seek lands at t0 (v1Id)
      await dPage.waitForFunction(
        (id) => (document.querySelector('.history-info')?.textContent ?? '').includes(`场景版本：${id}`),
        v1Id,
        { timeout: 20_000 }
      );
      assert.match(await dPage.locator('.history-info').innerText(), /还原质量：历史场景/);
      await assertCanvasRenderedNonBlank(dPage, '[aria-label="三维场景视口"] canvas');

      // 2. Seek to v2 (t2 + 500 -> first event in descending #history-event-list)
      const eventButtons = dPage.locator('#history-event-list .history-event-card .history-event-button');
      assert.equal(await eventButtons.count(), 3);
      await eventButtons.nth(0).click();
      await dPage.waitForFunction(
        (id) => (document.querySelector('.history-info')?.textContent ?? '').includes(`场景版本：${id}`),
        v2Id,
        { timeout: 20_000 }
      );
      assert.match(await dPage.locator('.history-info').innerText(), /还原质量：历史场景/);
      await assertCanvasRenderedNonBlank(dPage, '[aria-label="三维场景视口"] canvas');

      // 3. Seek into version-missing window (t1 + 500 -> middle event nth(1)) -> shows non-blocking .history-version-banner without silent substitution
      await eventButtons.nth(1).click();
      const versionBanner = dPage.locator('.history-version-banner');
      await versionBanner.waitFor({ state: 'visible', timeout: 10_000 });
      assert.match(await versionBanner.innerText(), /缺少对应时刻的历史场景版本/);
      const infoBeforeOptIn = await dPage.locator('.history-info').innerText();
      assert.doesNotMatch(infoBeforeOptIn, /当前场景 \+ 历史设备数据/);
      assert.doesNotMatch(infoBeforeOptIn, /还原质量：当前场景降级/);

      await versionBanner.getByRole('button', { name: '使用当前场景降级回放' }).click();
      await versionBanner.waitFor({ state: 'hidden', timeout: 10_000 });

      await dPage.waitForFunction(
        () => {
          const text = document.querySelector('.history-info')?.textContent ?? '';
          return text.includes('当前场景 + 历史设备数据') && text.includes('还原质量：当前场景降级');
        },
        undefined,
        { timeout: 15_000 }
      );
      const degradedInfoText = await dPage.locator('.history-info').innerText();
      assert.match(degradedInfoText, /当前场景 \+ 历史设备数据/);
      assert.match(degradedInfoText, /还原质量：当前场景降级/);

      await dPage.locator('.history-info').getByRole('button', { name: '返回归档' }).click();
      await dPage.locator('.history-archive').waitFor({ state: 'visible', timeout: 15_000 });
      await assertNoRuntimeErrors(handle.errors, dPage);
    } finally {
      await handle?.close();
      await browser.close();
      await server.close();
      await removeTempDir(tmpDirViewer);
      await removeTempDir(tmpDirDesktop);
    }
  });

  it('D-T2-03: enforces exact TTL expiry boundary (t = eventTime + ttlMs) and separates multi-source conflicts', { timeout: 90_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-d-t2-03-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const entityId = crypto.randomUUID();
    const versionId = crypto.randomUUID();

    const scene = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [
        {
          entityId,
          name: 'TTL & Conflict Box',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
          parameters: {},
          components: {}
        }
      ],
      mqtt: {
        enabled: false,
        url: '',
        username: '',
        credentialRef: null,
        subscriptions: [],
        bindings: [
          {
            bindingId: crypto.randomUUID(),
            deviceId: 'dev-1',
            entityId,
            topic: 'v1/devices/dev-1/telemetry',
            deviceIdPath: 'deviceId',
            statePath: 'state',
            positionPath: 'pos',
            rotationPath: '',
            coordinateSpace: 'scene-meters',
            ttlMs: 5000,
            timestampPath: 'ts',
            timestampFormat: 'unix-ms',
            eventIdPath: 'eventId',
            sequencePath: 'seq'
          }
        ],
        simulator: { enabled: false, deviceId: '', topic: '', intervalMs: 1000 }
      }
    });

    await createViewerExportDir(tmpDir, {
      projectId,
      projectName: 'TTL & Conflict Viewer',
      entrySceneId: sceneId,
      scenes: [{ name: 'TTL Scene', scene }]
    });

    const server = await startStaticServer(tmpDir);
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);

    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const { pageErrors, consoleErrors } = trackBrowserErrors(page);

      await page.goto(`${server.url}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => {
          const choose = document.querySelector('#choose-history');
          const loading = document.querySelector('#loading');
          return Boolean(choose instanceof HTMLButtonElement && !choose.disabled && loading?.hasAttribute('hidden'));
        },
        undefined,
        { timeout: 20_000 }
      );

      const t0 = 1_700_000_000_000;
      const tConflict = t0 + 10_000;
      const tEnd = t0 + 15_000;

      const zipBuf = buildCustomHistoryZip({
        projectId,
        sceneId,
        startUtcMs: t0,
        endUtcMsExclusive: tEnd,
        coverageStatus: 'verified',
        coverage: [{ startUtcMs: t0, endUtcMsExclusive: tEnd }],
        versions: [
          {
            sceneVersionId: versionId,
            projectId,
            sceneId,
            effectiveFromUtcMs: t0,
            effectiveToUtcMs: tEnd,
            scene,
            assets: []
          }
        ],
        events: [
          {
            eventId: 'evt-init-state',
            projectId,
            sceneId,
            sceneVersionId: versionId,
            sourceId: 'src-a',
            sourceKind: 'device',
            deviceId: 'dev-1',
            entityId,
            eventTimeUtcMs: t0,
            receivedTimeUtcMs: t0,
            timeBasis: 'source',
            kind: 'state',
            payload: { value: 'running' },
            quality: 'recorded'
          },
          {
            eventId: 'evt-init-pos',
            projectId,
            sceneId,
            sceneVersionId: versionId,
            sourceId: 'src-a',
            sourceKind: 'device',
            deviceId: 'dev-1',
            entityId,
            eventTimeUtcMs: t0,
            receivedTimeUtcMs: t0,
            timeBasis: 'source',
            kind: 'position',
            payload: { value: [5, 0, 0], coordinateSpace: 'scene-meters' },
            quality: 'recorded'
          },
          {
            eventId: 'evt-conflict-dev',
            projectId,
            sceneId,
            sceneVersionId: versionId,
            sourceId: 'src-a',
            sourceKind: 'device',
            deviceId: 'dev-1',
            entityId,
            eventTimeUtcMs: tConflict,
            receivedTimeUtcMs: tConflict,
            timeBasis: 'source',
            kind: 'state',
            payload: { value: 'ok' },
            quality: 'recorded'
          },
          {
            eventId: 'evt-conflict-sim',
            projectId,
            sceneId,
            sceneVersionId: versionId,
            sourceId: 'sim-1',
            sourceKind: 'simulation',
            deviceId: 'dev-1',
            entityId,
            eventTimeUtcMs: tConflict,
            receivedTimeUtcMs: tConflict,
            timeBasis: 'source',
            kind: 'state',
            payload: { value: 'alarm' },
            quality: 'recorded'
          }
        ]
      });

      await page.locator('#history-file').setInputFiles({
        name: 'ttl-conflict.zip',
        mimeType: 'application/zip',
        buffer: zipBuf
      });
      await page.locator('#playback').waitFor({ state: 'visible', timeout: 15_000 });

      // 1. t = t0 + 4999 (1ms before ttlMs=5000 expiry) -> still recorded
      await seekViewerTo(page, t0 + 4999);
      assert.match(await page.locator('#device-list').innerText(), /已记录/);

      // 2. t = t0 + 5000 (exact TTL expiry) -> expired, displays '未知（仅显示最后记录）'
      await seekViewerTo(page, t0 + 5000);
      assert.match(await page.locator('#device-list').innerText(), /未知（仅显示最后记录）/);

      // 3. t = tConflict -> two separate provenance entries (src-a device + sim-1 simulation), never merged
      await seekViewerTo(page, tConflict);
      const items = page.locator('#device-list .device-item');
      assert.equal(await items.count(), 2, 'Device and simulation sources must be shown separately on conflict');
      const listText = await page.locator('#device-list').innerText();
      assert.match(listText, /src-a/);
      assert.match(listText, /sim-1/);
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);
    } finally {
      await browser.close();
      await server.close();
      await removeTempDir(tmpDir);
    }
  });

  it('D-T2-04: blocks SQLite creation in read-only projects and logs removeRange & purgeScene audit records', { timeout: 120_000 }, async () => {
    const dirReadOnly = await createTempNtfsDir('twin-d-t2-04-ro-');
    const dirWritable = await createTempNtfsDir('twin-d-t2-04-rw-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const roPid = crypto.randomUUID();
      const roSid = crypto.randomUUID();
      await writeDiskProject(dirReadOnly, {
        projectId: roPid,
        sceneId: roSid,
        scene: createMinimalValidScene({ projectId: roPid, sceneId: roSid }),
        extraFiles: {
          '.twin/transactions/pending-test.json': JSON.stringify({ format: 'twin-studio/transaction', version: 1, operation: 'save-scene' })
        }
      });

      const rwPid = crypto.randomUUID();
      const rwSid = crypto.randomUUID();
      const entityId = crypto.randomUUID();
      const rwScene = createMinimalValidScene({
        projectId: rwPid,
        sceneId: rwSid,
        entities: [
          {
            entityId,
            name: 'Sim Box',
            kind: 'box',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: {},
            components: {}
          }
        ],
        mqtt: {
          enabled: false,
          url: '',
          username: '',
          credentialRef: null,
          subscriptions: [],
          bindings: [
            {
              bindingId: crypto.randomUUID(),
              deviceId: 'sim-1',
              entityId,
              topic: 'v1/devices/sim-1/telemetry',
              deviceIdPath: 'deviceId',
              statePath: 'state',
              positionPath: '',
              rotationPath: '',
              coordinateSpace: 'scene-meters',
              ttlMs: 5000,
              timestampPath: 'ts',
              timestampFormat: 'unix-ms',
              eventIdPath: 'eventId',
              sequencePath: 'seq'
            }
          ],
          simulator: { enabled: true, deviceId: 'sim-1', topic: 'v1/devices/sim-1/telemetry', intervalMs: 200 }
        }
      });
      await writeDiskProject(dirWritable, { projectId: rwPid, sceneId: rwSid, scene: rwScene });

      handle = await launchTwinStudio();
      const { page } = handle;

      // Part A: Read-only project blocks enabling local SQLite history
      await handle.stubMessageBox(0); // 只读打开
      await handle.stubOpenDialog([dirReadOnly]);
      await page.getByRole('button', { name: '打开项目' }).first().click();

      await page.getByText('项目存在未完成事务，当前为只读').first().waitFor({ state: 'visible', timeout: 15_000 });
      const previewBtn = page.getByRole('button', { name: '项目预览' });
      if ((await previewBtn.count()) > 0 && (await previewBtn.isVisible())) {
        await previewBtn.click();
      } else {
        await page.locator('[aria-label="三维场景视口"]').waitFor({ state: 'visible', timeout: 20_000 });
        await page.getByRole('button', { name: '运行预览' }).click();
      }

      await page.getByRole('button', { name: '历史设置' }).waitFor({ state: 'visible', timeout: 15_000 });
      await page.getByRole('button', { name: '历史设置' }).click();

      const settingsModal = page.getByRole('dialog', { name: '历史记录设置' });
      await settingsModal.waitFor({ state: 'visible', timeout: 10_000 });
      await settingsModal.locator('[aria-labelledby="history-local-label"]').click();
      await settingsModal.getByText('只读项目不能启用本地记录').waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(await settingsModal.getByRole('button', { name: '保存设置' }).isDisabled(), true);

      let sqliteExistsInRo = true;
      try {
        await fsPromises.access(path.join(dirReadOnly, 'history', 'history.sqlite3'));
      } catch {
        sqliteExistsInRo = false;
      }
      assert.equal(sqliteExistsInRo, false, 'Read-only project must not create history/history.sqlite3');

      await settingsModal.getByRole('button', { name: /^取\s*消$/ }).click();
      await page.getByRole('button', { name: '退出预览' }).click();
      await page.waitForFunction(
        () =>
          Boolean(document.querySelector('[aria-label="返回场景列表"]')) ||
          Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.includes('返回项目工作台')),
        undefined,
        { timeout: 15_000 }
      );
      const backToScenes = page.locator('[aria-label="返回场景列表"]');
      if ((await backToScenes.count()) > 0 && (await backToScenes.isVisible())) {
        await backToScenes.click();
      }
      await page.getByRole('button', { name: '返回项目工作台' }).waitFor({ state: 'visible', timeout: 15_000 });
      await page.getByRole('button', { name: '返回项目工作台' }).click();
      await page.getByRole('button', { name: '打开项目' }).first().waitFor({ state: 'visible', timeout: 15_000 });

      // Part B: Writable NTFS project records simulator events, deletes range, purges scene, and logs audit entries
      await handle.stubOpenDialog([dirWritable]);
      await page.getByRole('button', { name: '打开项目' }).first().click();

      await page.waitForFunction(
        () =>
          Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === '进入场景') ||
          Boolean(document.querySelector('[aria-label="三维场景视口"]')),
        undefined,
        { timeout: 20_000 }
      );
      const enterBtn = page.getByRole('button', { name: '进入场景', exact: true }).first();
      if ((await enterBtn.count()) > 0 && (await enterBtn.isVisible())) {
        await enterBtn.click();
      }
      await page.locator('[aria-label="三维场景视口"]').waitFor({ state: 'visible', timeout: 20_000 });
      await assertWebGL2Active(page, '[aria-label="三维场景视口"] canvas');

      await page.getByRole('button', { name: '运行预览' }).click();
      await page.getByRole('button', { name: '历史设置' }).waitFor({ state: 'visible', timeout: 15_000 });
      await page.getByRole('button', { name: '历史设置' }).click();

      await settingsModal.waitFor({ state: 'visible', timeout: 10_000 });
      await settingsModal.locator('[aria-labelledby="history-local-label"]').click();
      await settingsModal.locator('[aria-labelledby="history-simulation-label"]').click();
      await settingsModal.getByText('已确认符合当前本地 WAL 存储策略').waitFor({ state: 'visible', timeout: 10_000 });
      await settingsModal.getByRole('button', { name: '保存设置' }).click();
      await settingsModal.waitFor({ state: 'hidden', timeout: 10_000 });

      // Wait for simulator to emit live device observations while local recording is active
      await page.locator('.live-device').first().waitFor({ state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(1000);
      await page.getByRole('button', { name: '退出预览' }).click();
      await page.locator('[aria-label="返回场景列表"]').waitFor({ state: 'visible', timeout: 15_000 });
      await page.locator('[aria-label="返回场景列表"]').click();
      await page.getByRole('button', { name: '历史归档' }).waitFor({ state: 'visible', timeout: 15_000 });
      await page.getByRole('button', { name: '历史归档' }).click();

      const archiveCard = page.locator('.history-archive-card').first();
      await archiveCard.waitFor({ state: 'visible', timeout: 15_000 });

      // 1. removeRange + check audit ('清理事件')
      await archiveCard.getByRole('button', { name: '导出 / 清理' }).click();
      const rangeDialog = page.getByRole('dialog', { name: '选择历史范围' });
      await rangeDialog.waitFor({ state: 'visible', timeout: 10_000 });
      await rangeDialog.getByRole('button', { name: '删除范围' }).click();

      const confirmRangeDialog = page.getByRole('dialog', { name: '再次确认删除历史' });
      await confirmRangeDialog.waitFor({ state: 'visible', timeout: 10_000 });
      await handle.stubMessageBox(1); // 删除历史
      await confirmRangeDialog.getByRole('button', { name: '永久删除' }).click();
      await confirmRangeDialog.waitFor({ state: 'hidden', timeout: 15_000 });
      await page.waitForTimeout(300);
      if (await rangeDialog.isVisible()) {
        await rangeDialog.getByRole('button', { name: /^取\s*消$/ }).click();
      }
      await rangeDialog.waitFor({ state: 'hidden', timeout: 10_000 });

      await archiveCard.getByRole('button', { name: '查看审计' }).click();
      const auditDialog = page.getByRole('dialog', { name: '历史读取与清理审计' });
      await auditDialog.waitFor({ state: 'visible', timeout: 10_000 });
      await auditDialog.locator('.history-audit-list').waitFor({ state: 'visible', timeout: 10_000 });
      assert.match(await auditDialog.locator('.history-audit-list').innerText(), /清理事件/);
      await auditDialog.getByRole('button', { name: /^关\s*闭$/ }).last().click();
      await auditDialog.waitFor({ state: 'hidden', timeout: 10_000 });

      // 2. purgeScene + check audit ('清空场景历史')
      await archiveCard.getByRole('button', { name: '清空场景历史' }).click();
      const purgeDialog = page.getByRole('dialog', { name: '清空场景全部历史' });
      await purgeDialog.waitFor({ state: 'visible', timeout: 10_000 });
      await purgeDialog.getByRole('checkbox').check();
      await handle.stubMessageBox(1); // 清空场景历史
      await purgeDialog.getByRole('button', { name: '清空场景历史' }).click();
      await purgeDialog.waitFor({ state: 'hidden', timeout: 15_000 });

      const purgeResultOk = page.getByRole('button', { name: /^(?:知道了|确定|OK)$/ }).first();
      if ((await purgeResultOk.count()) > 0 && (await purgeResultOk.isVisible())) {
        await purgeResultOk.click();
      }

      await archiveCard.getByRole('button', { name: '查看审计' }).click();
      await auditDialog.waitFor({ state: 'visible', timeout: 10_000 });
      await auditDialog.locator('.history-audit-list').waitFor({ state: 'visible', timeout: 10_000 });
      assert.match(await auditDialog.locator('.history-audit-list').innerText(), /清空场景历史/);
      await auditDialog.getByRole('button', { name: /^关\s*闭$/ }).last().click();
      await auditDialog.waitFor({ state: 'hidden', timeout: 10_000 });

      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(dirReadOnly);
      await removeTempDir(dirWritable);
    }
  });

  it('D-T2-05: pauses playback immediately on visibilitychange=hidden and WebGL context loss, then recovers cleanly', { timeout: 120_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-d-t2-05-viewer-');
    const tmpDirDesktop = await createTempNtfsDir('twin-d-t2-05-desktop-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const scene = createMinimalValidScene({ projectId, sceneId });

    await createViewerExportDir(tmpDir, {
      projectId,
      projectName: 'Pause Guarantee Viewer',
      entrySceneId: sceneId,
      scenes: [{ name: 'Playback Scene', scene }]
    });

    const t0 = 1_700_000_000_000;
    const tEnd = t0 + 30_000;
    const desktopSessionId = crypto.randomUUID();
    await writeDiskProject(tmpDirDesktop, { projectId, sceneId, scene });
    await seedHistorySqliteV3(tmpDirDesktop, {
      projectId,
      sceneId,
      sceneName: 'Sim History Scene',
      sessions: [{ sessionId: desktopSessionId, sceneVersionId: versionId, startedMs: t0, lastHeartbeatMs: tEnd - 1, stoppedMs: tEnd }],
      versions: [{ sceneVersionId: versionId, effectiveFromUtcMs: t0, effectiveToUtcMs: tEnd, scene }],
      events: [
        {
          sessionId: desktopSessionId,
          eventId: 'e1',
          sceneVersionId: versionId,
          sourceId: 'src-1',
          sourceKind: 'device',
          deviceId: 'dev-1',
          eventTimeUtcMs: t0,
          receivedTimeUtcMs: t0,
          timeBasis: 'source',
          kind: 'state',
          payload: { value: 'start' },
          quality: 'recorded'
        },
        {
          sessionId: desktopSessionId,
          eventId: 'e2',
          sceneVersionId: versionId,
          sourceId: 'src-1',
          sourceKind: 'device',
          deviceId: 'dev-1',
          eventTimeUtcMs: tEnd - 1000,
          receivedTimeUtcMs: tEnd - 1000,
          timeBasis: 'source',
          kind: 'state',
          payload: { value: 'end' },
          quality: 'recorded'
        }
      ]
    });

    const server = await startStaticServer(tmpDir);
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;

    try {
      // Part A: Standalone Viewer visibilitychange + WEBGL_lose_context pause guarantee
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const { pageErrors, consoleErrors } = trackBrowserErrors(page);

      await page.goto(`${server.url}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => {
          const choose = document.querySelector('#choose-history');
          const loading = document.querySelector('#loading');
          return Boolean(choose instanceof HTMLButtonElement && !choose.disabled && loading?.hasAttribute('hidden'));
        },
        undefined,
        { timeout: 20_000 }
      );

      const zipBuf = buildCustomHistoryZip({
        projectId,
        sceneId,
        startUtcMs: t0,
        endUtcMsExclusive: tEnd,
        coverageStatus: 'verified',
        coverage: [{ startUtcMs: t0, endUtcMsExclusive: tEnd }],
        versions: [
          {
            sceneVersionId: versionId,
            projectId,
            sceneId,
            effectiveFromUtcMs: t0,
            effectiveToUtcMs: tEnd,
            scene,
            assets: []
          }
        ],
        events: [
          {
            eventId: 'e1',
            projectId,
            sceneId,
            sceneVersionId: versionId,
            sourceId: 'src-1',
            sourceKind: 'device',
            deviceId: 'dev-1',
            eventTimeUtcMs: t0,
            receivedTimeUtcMs: t0,
            timeBasis: 'source',
            kind: 'state',
            payload: { value: 'start' },
            quality: 'recorded'
          },
          {
            eventId: 'e2',
            projectId,
            sceneId,
            sceneVersionId: versionId,
            sourceId: 'src-1',
            sourceKind: 'device',
            deviceId: 'dev-1',
            eventTimeUtcMs: tEnd - 1000,
            receivedTimeUtcMs: tEnd - 1000,
            timeBasis: 'source',
            kind: 'state',
            payload: { value: 'end' },
            quality: 'recorded'
          }
        ]
      });

      await page.locator('#history-file').setInputFiles({
        name: 'pause-test.zip',
        mimeType: 'application/zip',
        buffer: zipBuf
      });
      await page.locator('#playback').waitFor({ state: 'visible', timeout: 15_000 });

      // 1. Start playback -> '播放中'
      await page.locator('#play-toggle').click();
      await page.waitForFunction(
        () => (document.querySelector('#play-state')?.textContent ?? '').includes('播放中'),
        undefined,
        { timeout: 5_000 }
      );

      // 2. Simulated visibilitychange -> hidden
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForFunction(
        () => (document.querySelector('#play-state')?.textContent ?? '').includes('已暂停'),
        undefined,
        { timeout: 5_000 }
      );
      const timeWhenHidden = (await page.locator('#detail-time').innerText()).trim();
      await page.waitForTimeout(600);
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      assert.equal((await page.locator('#play-state').innerText()).trim(), '已暂停');
      assert.equal((await page.locator('#detail-time').innerText()).trim(), timeWhenHidden);

      // 3. Resume playback, then simulate WebGL context loss (slice errors strictly AFTER loseContext())
      await page.locator('#play-toggle').click();
      await page.waitForFunction(
        () => (document.querySelector('#play-state')?.textContent ?? '').includes('播放中'),
        undefined,
        { timeout: 5_000 }
      );

      const preLossConsoleIdx = consoleErrors.length;
      assert.deepEqual(consoleErrors.slice(0, preLossConsoleIdx), [], 'Zero console errors allowed before loseContext()');

      const lostTriggered = await page.evaluate(() => {
        const canvas = document.querySelector('canvas');
        const gl = canvas?.getContext('webgl2') || canvas?.getContext('webgl');
        const ext = gl?.getExtension('WEBGL_lose_context');
        /** @type {Record<string, any>} */ (globalThis).__e2eLoseCtx = ext;
        if (!ext) return false;
        ext.loseContext();
        return true;
      });
      assert.equal(lostTriggered, true, 'WEBGL_lose_context extension must be available');

      await page.locator('#context-recovery').waitFor({ state: 'visible', timeout: 10_000 });
      assert.match(await page.locator('#context-title').innerText(), /图形上下文已丢失/);
      assert.equal((await page.locator('#play-state').innerText()).trim(), '已暂停');

      await page.evaluate(() => {
        /** @type {Record<string, any>} */ (globalThis).__e2eLoseCtx?.restoreContext();
      });
      await page.locator('#context-recovery').waitFor({ state: 'hidden', timeout: 15_000 });
      assert.equal((await page.locator('#play-state').innerText()).trim(), '已暂停');

      await assertWebGL2Active(page);
      await assertCanvasRenderedNonBlank(page);
      const unexpectedPostLossViewerErrors = consoleErrors
        .slice(preLossConsoleIdx)
        .filter((msg) => !/context[\s_-]*lost|context[\s_-]*restored|loseContext/i.test(msg));
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(unexpectedPostLossViewerErrors, []);

      // Part B: Desktop HistoryPanel.tsx visibilitychange=hidden pause guarantee
      handle = await launchTwinStudio();
      const dPage = handle.page;
      await handle.stubOpenDialog([tmpDirDesktop]);
      await dPage.getByRole('button', { name: '打开项目' }).first().click();

      await dPage.getByRole('button', { name: '历史归档' }).waitFor({ state: 'visible', timeout: 20_000 });
      await dPage.getByRole('button', { name: '历史归档' }).click();
      await dPage.locator('.history-archive-card').first().getByRole('button', { name: '打开回放' }).click();
      await dPage.locator('.history-panel').waitFor({ state: 'visible', timeout: 20_000 });

      const rangeModal = dPage.getByRole('dialog', { name: '选择历史时间范围' });
      await rangeModal.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
      if ((await rangeModal.count()) > 0 && (await rangeModal.isVisible())) {
        await dPage.waitForFunction(
          () => {
            const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('使用已知事件范围'));
            return Boolean(btn && !btn.hasAttribute('disabled'));
          },
          undefined,
          { timeout: 15_000 }
        );
        await rangeModal.getByRole('button', { name: '使用已知事件范围' }).click();
        await rangeModal.getByRole('button', { name: '查询本地记录' }).click();
        await rangeModal.waitFor({ state: 'hidden', timeout: 15_000 });
      }

      await dPage.waitForFunction(
        () => (document.querySelector('.history-play-state')?.textContent ?? '').includes('已暂停'),
        undefined,
        { timeout: 15_000 }
      );
      await dPage.getByRole('button', { name: '播放回放' }).click();
      await dPage.waitForFunction(
        () => (document.querySelector('.history-play-state')?.textContent ?? '').includes('正向播放中'),
        undefined,
        { timeout: 5_000 }
      );

      await dPage.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await dPage.waitForFunction(
        () => (document.querySelector('.history-play-state')?.textContent ?? '').includes('已暂停'),
        undefined,
        { timeout: 5_000 }
      );
      assert.match(await dPage.locator('.history-notice').innerText(), /窗口在后台，回放已暂停/);
      const desktopHiddenTime = (await dPage.locator('.history-current-time').innerText()).trim();
      await dPage.waitForTimeout(600);
      await dPage.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      assert.equal((await dPage.locator('.history-play-state').innerText()).trim(), '已暂停');
      assert.equal((await dPage.locator('.history-current-time').innerText()).trim(), desktopHiddenTime);

      await dPage.locator('.history-info').getByRole('button', { name: '返回归档' }).click();
      await dPage.locator('.history-archive').waitFor({ state: 'visible', timeout: 15_000 });
      await assertNoRuntimeErrors(handle.errors, dPage);
    } finally {
      await handle?.close();
      await browser.close();
      await server.close();
      await removeTempDir(tmpDir);
      await removeTempDir(tmpDirDesktop);
    }
  });
});
