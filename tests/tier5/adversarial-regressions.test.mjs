import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  assertCanvasRenderedNonBlank,
  assertNoRuntimeErrors,
  assertWebGL2Active
} from '../helpers/assertions.mjs';
import { launchTwinStudio } from '../helpers/electron.mjs';
import {
  createMinimalValidDashboard,
  createMinimalValidScene,
  createTempNtfsDir,
  removeTempDir
} from '../helpers/fixtures.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const require = createRequire(import.meta.url);

/**
 * Seed a simulation- and dashboard-ready project on NTFS disk.
 * @param {string} projectDir
 * @param {{
 *   includeFault?: boolean;
 *   includePatrol?: boolean;
 *   includeDashboard?: boolean;
 *   dashboardMode?: 'patrol' | 'sim-control';
 *   entities?: any[];
 *   simulation?: any;
 * }} [opts]
 */
async function seedAdversarialProject(projectDir, opts = {}) {
  const projectId = crypto.randomUUID();
  const sceneId = crypto.randomUUID();
  const agvId = crypto.randomUUID();
  const rackId = crypto.randomUUID();
  const patrolId = crypto.randomUUID();
  const ruleId = crypto.randomUUID();
  const rackRuleId = crypto.randomUUID();
  const faultId = crypto.randomUUID();
  const regionAId = crypto.randomUUID();
  const regionBId = crypto.randomUUID();

  const entities = opts.entities ?? [
    {
      entityId: agvId,
      name: 'AGV-01',
      kind: 'box',
      folderId: null,
      visible: true,
      locked: false,
      transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
      parameters: {
        warehouse: {
          category: 'robot-agv',
          code: 'AGV-01',
          stationCode: 'ST-01',
          mode: 'agv-track',
          payloadKg: 120,
          cycleSec: 6,
          status: 'running'
        }
      },
      components: {}
    },
    {
      entityId: rackId,
      name: 'Rack-01',
      kind: 'box',
      folderId: null,
      visible: true,
      locked: false,
      transform: { position: [4, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 2, 1] },
      parameters: {
        warehouse: {
          category: 'facility-infra',
          subType: 'server-rack',
          code: 'RACK-01',
          status: 'normal',
          rackCode: 'DC-01',
          totalU: 42,
          usedU: 24,
          powerKw: 8.5,
          doorOpenDeg: 0
        }
      },
      components: {}
    }
  ];

  if (opts.includePatrol) {
    entities.push({
      entityId: patrolId,
      name: '巡检路线-A',
      kind: 'patrol-route',
      folderId: null,
      visible: true,
      locked: false,
      transform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
      parameters: {
        loop: true,
        waypoints: [
          { waypointId: crypto.randomUUID(), position: [8, 5, 8], target: [0, 0, 0], durationSeconds: 2 },
          { waypointId: crypto.randomUUID(), position: [-8, 5, 8], target: [0, 0, 0], durationSeconds: 2 }
        ]
      },
      components: {}
    });
  }

  const hasCustomEntities = Boolean(opts.entities);
  const simulation = opts.simulation !== undefined
    ? opts.simulation
    : hasCustomEntities
      ? undefined
      : {
          enabled: true,
          speed: 1,
          tickIntervalMs: 150,
          autoRecord: false,
          rules: [
            {
              ruleId,
              name: 'AGV-Path',
              enabled: true,
              kind: 'agv-path',
              entityId: agvId,
              deviceId: 'sim-agv-01',
              waypoints: [[0, 0.5, 0], [10, 0.5, 0]],
              speedMps: 2,
              loop: true
            },
            {
              ruleId: rackRuleId,
              name: 'Rack-Load',
              enabled: true,
              kind: 'server-rack-load',
              entityId: rackId,
              deviceId: 'sim-rack-01',
              baseCpuPct: 45,
              baseTempC: 36,
              powerKw: 8.5,
              thermalAlarmC: 70,
              doorOpenOnAlarm: true
            }
          ],
          faults: opts.includeFault
            ? [
                {
                  faultId,
                  name: '机柜过温故障',
                  enabled: true,
                  targetRuleId: rackRuleId,
                  targetEntityId: rackId,
                  faultType: 'overheat',
                  severity: 'error',
                  code: 'RACK_OVERHEAT',
                  message: '机柜过温告警'
                }
              ]
            : []
        };

  const scene = createMinimalValidScene({
    projectId,
    sceneId,
    entities,
    regionViews: [
      {
        id: regionAId,
        name: '区域A',
        camera: { projection: 'perspective', position: [8, 6, 8], target: [0, 0, 0], fov: 50, zoom: 1 }
      },
      {
        id: regionBId,
        name: '区域B',
        camera: { projection: 'perspective', position: [-8, 6, -8], target: [0, 0, 0], fov: 50, zoom: 1 }
      }
    ],
    mqtt: {
      enabled: false,
      url: '',
      username: '',
      credentialRef: null,
      subscriptions: [],
      bindings: hasCustomEntities
        ? []
        : [
            {
              bindingId: crypto.randomUUID(),
              deviceId: 'sim-agv-01',
              entityId: agvId,
              topic: 'v1/devices/sim-agv-01/telemetry',
              deviceIdPath: 'deviceId',
              statePath: '',
              positionPath: 'position',
              rotationPath: 'rotationQuaternion',
              coordinateSpace: 'scene-meters',
              ttlMs: 30000,
              timestampPath: 'ts',
              timestampFormat: 'unix-ms',
              eventIdPath: 'eventId',
              sequencePath: 'seq'
            }
          ],
      simulator: { enabled: false, deviceId: '', topic: '', intervalMs: 1000 }
    },
    ...(simulation ? { simulation } : {})
  });

  const projectDoc = {
    format: 'twin-studio/project',
    schemaVersion: 1,
    projectId,
    name: 'Tier5 Adversarial Project',
    revision: 0,
    defaultSceneId: sceneId,
    assetManifest: 'assets/manifest.json',
    scenes: [{ sceneId, name: '主仓库场景', path: `scenes/${sceneId}/scene.json`, order: 0 }]
  };

  const manifestDoc = {
    format: 'twin-studio/assets',
    schemaVersion: 1,
    projectId,
    revision: 0,
    assets: []
  };

  await fsPromises.mkdir(path.join(projectDir, 'assets', 'packages'), { recursive: true });
  await fsPromises.mkdir(path.join(projectDir, 'scenes', sceneId), { recursive: true });
  await fsPromises.writeFile(path.join(projectDir, 'project.json'), JSON.stringify(projectDoc, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'assets', 'manifest.json'), JSON.stringify(manifestDoc, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), JSON.stringify(scene, null, 2), 'utf8');

  let dashboardId = null;
  if (opts.includeDashboard) {
    const viewportId = crypto.randomUUID();
    const patrolWidgetId = crypto.randomUUID();
    const stepBtnId = crypto.randomUUID();
    const faultBtnId = crypto.randomUUID();
    const dash = createMinimalValidDashboard({
      projectId,
      name: 'Tier5 Dashboard',
      widgets: [
        {
          id: viewportId,
          type: 'scene-viewport',
          variant: 'default',
          componentVersion: 1,
          name: '三维主视窗',
          layout: { x: 20, y: 20, width: 640, height: 420, zIndex: 1, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: { title: '三维主视窗' },
          styleOverrides: {},
          bindings: {}
        },
        {
          id: patrolWidgetId,
          type: 'patrol-timeline',
          variant: 'patrol',
          componentVersion: 1,
          name: '巡检进度控制',
          layout: { x: 20, y: 460, width: 640, height: 90, zIndex: 2, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: { start: 0, end: 10000, value: 0, playing: false },
          styleOverrides: {},
          bindings: {}
        },
        {
          id: stepBtnId,
          type: 'dashboard-button',
          variant: 'default',
          componentVersion: 1,
          name: '大屏单步仿真',
          layout: { x: 680, y: 20, width: 180, height: 60, zIndex: 3, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: { label: '大屏单步仿真', disabled: false },
          styleOverrides: {},
          bindings: {}
        },
        {
          id: faultBtnId,
          type: 'dashboard-button',
          variant: 'default',
          componentVersion: 1,
          name: '大屏切换故障',
          layout: { x: 680, y: 100, width: 180, height: 60, zIndex: 4, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: { label: '大屏切换故障', disabled: false },
          styleOverrides: {},
          bindings: {}
        }
      ],
      rules: [
        {
          id: crypto.randomUUID(),
          sourceWidgetId: stepBtnId,
          enabled: true,
          event: 'click',
          actions: [{ type: 'controlSimulation', command: 'step' }]
        },
        {
          id: crypto.randomUUID(),
          sourceWidgetId: faultBtnId,
          enabled: true,
          event: 'click',
          actions: [{ type: 'controlSimulation', command: 'triggerFault', faultId }]
        }
      ]
    });
    dashboardId = dash.dashboardId;
    await fsPromises.mkdir(path.join(projectDir, 'dashboards'), { recursive: true });
    await fsPromises.writeFile(
      path.join(projectDir, 'dashboards', 'index.json'),
      JSON.stringify({ format: 'twin-studio/dashboards', schemaVersion: 1, projectId, dashboards: [dashboardId] }, null, 2),
      'utf8'
    );
    await fsPromises.writeFile(
      path.join(projectDir, 'dashboards', `${dashboardId}.json`),
      JSON.stringify(dash, null, 2),
      'utf8'
    );
  }

  return { projectId, sceneId, agvId, rackId, patrolId, faultId, regionAId, regionBId, dashboardId };
}

/**
 * Open seeded project via UI and enter 3D scene editor.
 * @param {import('../types.d.ts').TwinStudioHandle} studio
 * @param {string} projectDir
 */
async function openProjectAndEnterEditor(studio, projectDir) {
  const { page } = studio;
  await studio.stubOpenDialog([projectDir]);
  await page.getByRole('button', { name: '打开项目' }).first().click();

  const viewport = page.locator('[aria-label="三维场景视口"]');
  const enterSceneBtn = page.getByRole('button', { name: '进入场景' }).first();
  await page.waitForFunction(
    () =>
      Boolean(document.querySelector('[aria-label="三维场景视口"]')) ||
      Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.includes('进入场景')),
    undefined,
    { timeout: 15_000 }
  );

  if (!(await viewport.isVisible()) && (await enterSceneBtn.isVisible())) {
    await enterSceneBtn.click();
  }
  await viewport.waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForFunction(() => !document.querySelector('.viewport-loading'), undefined, { timeout: 15_000 });
  await assertWebGL2Active(page, '.scene-canvas canvas');
}

/**
 * Enter live preview mode from editor.
 * @param {import('../types.d.ts').TwinStudioHandle} studio
 */
async function enterPreviewFromEditor(studio) {
  const { page } = studio;
  const previewBtn = page.locator('.scene-toolbar').getByRole('button', { name: '运行预览' });
  await previewBtn.waitFor({ state: 'visible', timeout: 8_000 });
  await previewBtn.click();
  await page.locator('.scene-toolbar').getByRole('button', { name: '退出预览' }).waitFor({ state: 'visible', timeout: 8_000 });
  await assertWebGL2Active(page, '.scene-canvas canvas');
}

/**
 * Open Dashboard Studio Drawer and switch to `大屏编辑` + `预览`.
 * @param {import('../types.d.ts').PwPage} page
 */
async function openDashboardWorkspaceAndPreview(page) {
  await page.getByRole('button', { name: '大屏组件' }).first().click();
  const tabGroup = page.locator('[aria-label="大屏工作区"]').first();
  await tabGroup.waitFor({ state: 'visible', timeout: 8_000 });
  await tabGroup.getByText('大屏编辑', { exact: true }).click();
  await page.locator('.dw-workspace').waitFor({ state: 'visible', timeout: 8_000 });
  const dashItem = page.locator('.dw-directory-item:has-text("Tier5 Dashboard")').first();
  await dashItem.waitFor({ state: 'visible', timeout: 8_000 });
  await dashItem.click();
  await page.locator('.dw-surface').first().waitFor({ state: 'visible', timeout: 8_000 });

  const previewBtn = page.locator('.dw-workspace').getByRole('button', { name: '预览', exact: true }).first();
  if (await previewBtn.isVisible().catch(() => false)) {
    await previewBtn.click();
  }
}

/**
 * Select an option from an Ant Design Select using aria-controls/listbox fallback.
 * @param {import('../types.d.ts').PwPage} page
 * @param {import('../types.d.ts').PwLocator} trigger
 * @param {string | RegExp} optionPattern
 */
async function pickSelectOption(page, trigger, optionPattern) {
  await trigger.waitFor({ state: 'visible', timeout: 5_000 });
  await trigger.click();
  const controlsId = await trigger.evaluate((el) => {
    const cb = el.getAttribute('role') === 'combobox' ? el : el.querySelector('[role="combobox"]');
    return cb?.getAttribute('aria-controls') || cb?.getAttribute('aria-owns') || null;
  });
  if (controlsId) {
    const listSibling = page.locator(`[id="${controlsId}"] ~ *`);
    if ((await listSibling.count()) > 0) {
      const opt = listSibling.getByText(optionPattern).first();
      await opt.waitFor({ state: 'visible', timeout: 5_000 });
      await opt.click();
      return;
    }
    const controlled = page.locator(`[id="${controlsId}"]`);
    if ((await controlled.count()) > 0) {
      const opt = controlled.getByText(optionPattern).first();
      await opt.waitFor({ state: 'visible', timeout: 5_000 });
      await opt.click();
      return;
    }
  }
  const listboxOpt = page.locator('[role="listbox"]:visible').getByText(optionPattern).first();
  await listboxOpt.waitFor({ state: 'visible', timeout: 5_000 });
  await listboxOpt.click();
}

/**
 * Bundle a tiny TypeScript harness in a temp directory using local vite (Rolldown/Oxc).
 * @param {string} workDir
 * @param {string} name
 * @param {Array<{ find: string | RegExp; replacement: string }>} [extraAliases]
 */
async function bundleTs(workDir, name, extraAliases = []) {
  const entry = path.join(workDir, `${name}.ts`);
  const outfile = path.join(workDir, `${name}.cjs`);
  const { build } = await import('vite');
  await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: [
        ...extraAliases,
        { find: '@shared', replacement: path.join(REPO_ROOT, 'src', 'shared') }
      ]
    },
    ssr: { noExternal: true },
    build: {
      ssr: entry,
      target: 'node22',
      outDir: workDir,
      emptyOutDir: false,
      minify: false,
      rollupOptions: {
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: `${name}.cjs`, inlineDynamicImports: true }
      }
    }
  });
  return outfile;
}

describe('Tier 5 Adversarial Regressions (White-Box Bug Traps)', () => {
  it('T5-01 [BUG-01 & BUG-07]: SimulationRingBuffer enforces gap across real IPC step order, +1ms alarm deltas, paused->running resume, & whole-timestamp eviction', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let workDir = null;
    try {
      workDir = await createTempNtfsDir('twin-t5-01-');
      const entryPath = path.join(workDir, 'ring_probe.ts');
      const source = `
        import { SimulationRingBuffer } from ${JSON.stringify(path.join(REPO_ROOT, 'src/renderer/src/features/runtime/SimulationRingBuffer.ts'))};
        import { fieldIsCurrent, reconstructHistory } from ${JSON.stringify(path.join(REPO_ROOT, 'src/shared/history-reconstruct.ts'))};
        import { createEmptyScene } from ${JSON.stringify(path.join(REPO_ROOT, 'src/shared/schema.ts'))};

        export function runRingChecks() {
          const pid = '11111111-1111-4111-8111-111111111111';
          const sid = '22222222-2222-4222-8222-222222222222';
          const eid = '33333333-3333-4333-8333-333333333333';
          const bid = '44444444-4444-4444-8444-444444444444';
          const sessId = '55555555-5555-4555-8555-555555555555';

          const scene = createEmptyScene(pid, sid);
          scene.entities.push({
            entityId: eid, name: 'AGV-1', kind: 'box', folderId: null, visible: true, locked: false,
            transform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            components: {}, parameters: {}
          });
          scene.mqtt.bindings.push({
            bindingId: bid, deviceId: 'agv-1', entityId: eid, topic: 't',
            deviceIdPath: 'deviceId', statePath: 'state', positionPath: 'position',
            rotationPath: 'rotationQuaternion', coordinateSpace: 'scene-meters', ttlMs: 30000,
            timestampPath: 'ts', timestampFormat: 'unix-ms', eventIdPath: 'id', sequencePath: 'seq'
          });

          // (1) Two consecutive manual steps while paused, 5000ms apart
          const buf = new SimulationRingBuffer();
          const now = Date.now();
          const st1 = {
            projectId: pid, sceneId: sid, sessionId: sessId,
            playback: 'paused' as const, speed: 1, simTimeMs: 250, startedAtUtcMs: now - 5000, tickCount: 1,
            activeFaultIds: [], activeFaults: []
          };
          buf.recordStatusTransition(pid, sid, st1, scene, []);
          buf.recordObservation({
            projectId: pid, sceneId: sid, sessionId: sessId, bindingId: bid, deviceId: 'agv-1', entityId: eid,
            sourceId: 'sim-1', sourceKind: 'simulation', topic: 't',
            receivedTimeUtcMs: now - 5000, eventTimeUtcMs: now - 5000, coordinateSpace: 'scene-meters',
            position: [0, 0, 0], state: { status: 'moving' }
          }, scene, [], st1);

          const st2 = { ...st1, simTimeMs: 500, tickCount: 2 };
          buf.recordStatusTransition(pid, sid, st2, scene, []);
          buf.recordObservation({
            projectId: pid, sceneId: sid, sessionId: sessId, bindingId: bid, deviceId: 'agv-1', entityId: eid,
            sourceId: 'sim-1', sourceKind: 'simulation', topic: 't',
            receivedTimeUtcMs: now, eventTimeUtcMs: now, coordinateSpace: 'scene-meters',
            position: [10, 0, 0], state: { status: 'moving' }
          }, scene, [], st2);

          const ds = buf.toReplayDataset(pid, sid)!;
          const mid = reconstructHistory({ ...ds, versionAvailable: () => true }, now - 2500, { interpolate: true });

          // (2) Capacity eviction must drop complete timestamp groups so verified coverage never starts at a truncated tick
          const small = new SimulationRingBuffer(100);
          const runSt = { ...st1, playback: 'running' as const };
          small.recordStatusTransition(pid, sid, runSt, scene, []);
          for (let i = 0; i < 34; i++) {
            small.recordObservation({
              projectId: pid, sceneId: sid, sessionId: sessId, bindingId: bid, deviceId: 'agv-1', entityId: eid,
              sourceId: 'sim-1', sourceKind: 'simulation', topic: 't',
              receivedTimeUtcMs: 10000 + i * 100, eventTimeUtcMs: 10000 + i * 100, coordinateSpace: 'scene-meters',
              state: { i }, position: [i, 0, 0], rotationQuaternion: [0, 0, 0, 1]
            }, scene, [], runSt);
          }
          const smallDs = small.toReplayDataset(pid, sid)!;
          const firstTs = smallDs.events[0].eventTimeUtcMs;
          const kindsAtFirstTs = smallDs.events.filter((e) => e.eventTimeUtcMs === firstTs).map((e) => e.kind);

          // (3) BUG-07 regression checks with deterministic Date.now()
          const realNow = Date.now;
          let fakeNow = 1700000000000;
          Date.now = () => fakeNow;
          try {
            // (3a) Mode A: Real IPC order on idle -> step #1 -> wait 5s -> step #2
            // (Step #2 observation arrives BEFORE commitStatus/recordStatusTransition)
            const bufA = new SimulationRingBuffer();
            const t1 = 1700000000000;
            const t2 = 1700000005000;
            const sa1 = {
              projectId: pid, sceneId: sid, sessionId: sessId,
              playback: 'paused' as const, speed: 1, simTimeMs: 250, startedAtUtcMs: t1, tickCount: 1,
              activeFaultIds: [], activeFaults: []
            };
            bufA.recordStatusTransition(pid, sid, sa1, scene, []);
            bufA.recordObservation({
              projectId: pid, sceneId: sid, sessionId: sessId, bindingId: bid, deviceId: 'agv-1', entityId: eid,
              sourceId: 'sim-1', sourceKind: 'simulation', topic: 't',
              receivedTimeUtcMs: t1, eventTimeUtcMs: t1, coordinateSpace: 'scene-meters',
              position: [0, 0, 0], state: { status: 'moving' }
            }, scene, [], sa1);

            fakeNow = t2;
            const sa2 = { ...sa1, simTimeMs: 500, tickCount: 2 };
            bufA.recordObservation({
              projectId: pid, sceneId: sid, sessionId: sessId, bindingId: bid, deviceId: 'agv-1', entityId: eid,
              sourceId: 'sim-1', sourceKind: 'simulation', topic: 't',
              receivedTimeUtcMs: t2, eventTimeUtcMs: t2, coordinateSpace: 'scene-meters',
              position: [10, 0, 0], state: { status: 'moving' }
            }, scene, [], sa1);
            bufA.recordStatusTransition(pid, sid, sa2, scene, []);
            const dsA = bufA.toReplayDataset(pid, sid)!;
            const inpA = { ...dsA, versionAvailable: () => true };
            const midA = reconstructHistory(inpA, t1 + 2500, { interpolate: true });
            const midCurrentA = midA.devices[0]?.position ? fieldIsCurrent(inpA, midA.devices[0].position, t1 + 2500, 'agv-1') : false;

            // (3b) Mode B: step() with alarm delta where renderer Date.now() ticks +1ms before recordStepDeltas
            const bufB = new SimulationRingBuffer();
            fakeNow = 1700000010000;
            const sb1 = { ...sa1, startedAtUtcMs: 1700000010000 };
            bufB.recordStatusTransition(pid, sid, sb1, scene, []);
            bufB.recordObservation({
              projectId: pid, sceneId: sid, sessionId: sessId, bindingId: bid, deviceId: 'agv-1', entityId: eid,
              sourceId: 'sim-1', sourceKind: 'simulation', topic: 't',
              receivedTimeUtcMs: 1700000010000, eventTimeUtcMs: 1700000010000, coordinateSpace: 'scene-meters',
              position: [0, 0, 0], state: { status: 'moving' }
            }, scene, [], sb1);

            fakeNow = 1700000010001;
            const sb2 = { ...sb1, simTimeMs: 500, tickCount: 2 };
            bufB.recordStatusTransition(pid, sid, sb2, scene, []);
            bufB.recordStepDeltas(pid, sid, {
              status: sb2,
              simTimeUtcMs: 500,
              deltas: [{ entityId: eid, deviceId: 'agv-1', alarm: { active: true, severity: 'warning', code: 'HIGH_TEMP', message: 'Hot' } }]
            } as any, scene, []);

            fakeNow = 1700000015000;
            const sb3 = { ...sb1, simTimeMs: 750, tickCount: 3 };
            bufB.recordObservation({
              projectId: pid, sceneId: sid, sessionId: sessId, bindingId: bid, deviceId: 'agv-1', entityId: eid,
              sourceId: 'sim-1', sourceKind: 'simulation', topic: 't',
              receivedTimeUtcMs: 1700000015000, eventTimeUtcMs: 1700000015000, coordinateSpace: 'scene-meters',
              position: [10, 0, 0], state: { status: 'moving' }
            }, scene, [], sb2);
            bufB.recordStatusTransition(pid, sid, sb3, scene, []);
            const dsB = bufB.toReplayDataset(pid, sid)!;
            const inpB = { ...dsB, versionAvailable: () => true };
            const midB = reconstructHistory(inpB, 1700000012500, { interpolate: true });
            const midCurrentB = midB.devices[0]?.position ? fieldIsCurrent(inpB, midB.devices[0].position, 1700000012500, 'agv-1') : false;

            // (3c) Mode C: idle -> step #1 (paused) -> wait 5s -> resume (running) -> continuous ticks
            const bufD = new SimulationRingBuffer();
            fakeNow = 1700000020000;
            const sd1 = { ...sa1, startedAtUtcMs: 1700000020000 };
            bufD.recordStatusTransition(pid, sid, sd1, scene, []);
            bufD.recordObservation({
              projectId: pid, sceneId: sid, sessionId: sessId, bindingId: bid, deviceId: 'agv-1', entityId: eid,
              sourceId: 'sim-1', sourceKind: 'simulation', topic: 't',
              receivedTimeUtcMs: 1700000020000, eventTimeUtcMs: 1700000020000, coordinateSpace: 'scene-meters',
              position: [0, 0, 0], state: { status: 'moving' }
            }, scene, [], sd1);

            fakeNow = 1700000025000;
            const sdRun = { ...sd1, playback: 'running' as const, simTimeMs: 500, tickCount: 2 };
            bufD.recordStatusTransition(pid, sid, sdRun, scene, []);
            bufD.recordObservation({
              projectId: pid, sceneId: sid, sessionId: sessId, bindingId: bid, deviceId: 'agv-1', entityId: eid,
              sourceId: 'sim-1', sourceKind: 'simulation', topic: 't',
              receivedTimeUtcMs: 1700000025000, eventTimeUtcMs: 1700000025000, coordinateSpace: 'scene-meters',
              position: [10, 0, 0], state: { status: 'moving' }
            }, scene, [], sdRun);
            fakeNow = 1700000025200;
            bufD.recordObservation({
              projectId: pid, sceneId: sid, sessionId: sessId, bindingId: bid, deviceId: 'agv-1', entityId: eid,
              sourceId: 'sim-1', sourceKind: 'simulation', topic: 't',
              receivedTimeUtcMs: 1700000025200, eventTimeUtcMs: 1700000025200, coordinateSpace: 'scene-meters',
              position: [12, 0, 0], state: { status: 'moving' }
            }, scene, [], sdRun);

            const dsD = bufD.toReplayDataset(pid, sid)!;
            const inpD = { ...dsD, versionAvailable: () => true };
            const midD = reconstructHistory(inpD, 1700000022500, { interpolate: true });
            const midCurrentD = midD.devices[0]?.position ? fieldIsCurrent(inpD, midD.devices[0].position, 1700000022500, 'agv-1') : false;
            const runningMidD = reconstructHistory(inpD, 1700000025100, { interpolate: true });

            return {
              pausedGaps: ds.gaps,
              midpointPos: mid.devices[0]?.position,
              evictedFirstTs: firstTs,
              evictedKindsAtFirstTs: kindsAtFirstTs,
              evictedCoverageStart: smallDs.coverage[0]?.startUtcMs ?? null,
              gapsA: dsA.gaps,
              midCoverageA: midA.coverage,
              midCurrentA,
              midInterpolatedA: midA.devices[0]?.position?.interpolated ?? false,
              gapsB: dsB.gaps,
              midCoverageB: midB.coverage,
              midCurrentB,
              midInterpolatedB: midB.devices[0]?.position?.interpolated ?? false,
              gapsD: dsD.gaps,
              midCoverageD: midD.coverage,
              midCurrentD,
              midInterpolatedD: midD.devices[0]?.position?.interpolated ?? false,
              runningMidInterpolatedD: runningMidD.devices[0]?.position?.interpolated ?? false
            };
          } finally {
            Date.now = realNow;
          }
        }
      `;
      await fsPromises.writeFile(entryPath, source, 'utf8');
      const outPath = await bundleTs(workDir, 'ring_probe');
      const { runRingChecks } = require(outPath);
      const res = runRingChecks();

      assert.ok(
        res.pausedGaps.length >= 1,
        `Expected paused step -> paused step gap to be recorded, got gaps=${JSON.stringify(res.pausedGaps)}`
      );
      assert.notEqual(
        res.midpointPos?.interpolated,
        true,
        `Must NOT interpolate across paused manual step gap, got ${JSON.stringify(res.midpointPos)}`
      );
      assert.equal(
        res.evictedKindsAtFirstTs.length,
        3,
        `Capacity eviction truncated boundary timestamp ${res.evictedFirstTs} to partial kinds ${JSON.stringify(res.evictedKindsAtFirstTs)}`
      );
      assert.ok(
        res.evictedCoverageStart >= res.evictedFirstTs,
        `Coverage start ${res.evictedCoverageStart} must not precede complete boundary timestamp ${res.evictedFirstTs}`
      );

      // BUG-07 Mode A assertions
      assert.ok(res.gapsA.length >= 1, `Case A (real IPC order step#1->step#2) must record pause gap, got ${JSON.stringify(res.gapsA)}`);
      assert.equal(res.midCoverageA, 'gap', 'Case A midpoint inside pause must report gap coverage');
      assert.equal(res.midCurrentA, false, 'Case A midpoint inside pause must not treat prior step position as current');
      assert.equal(res.midInterpolatedA, false, 'Case A midpoint inside pause gap must not fabricate interpolated position');

      // BUG-07 Mode B assertions
      assert.ok(res.gapsB.length >= 1, `Case B (step with alarm delta +1ms clock advance) must record pause gap, got ${JSON.stringify(res.gapsB)}`);
      assert.equal(res.midCoverageB, 'gap', 'Case B midpoint inside pause must report gap coverage');
      assert.equal(res.midCurrentB, false, 'Case B midpoint inside pause must not treat prior step position as current');
      assert.equal(res.midInterpolatedB, false, 'Case B midpoint inside pause gap must not fabricate interpolated position');

      // BUG-07 Mode C assertions
      assert.ok(res.gapsD.length >= 1, `Case D (idle->step#1->wait->resume) must record pause gap, got ${JSON.stringify(res.gapsD)}`);
      assert.equal(res.midCoverageD, 'gap', 'Case D midpoint inside pause must report gap coverage');
      assert.equal(res.midCurrentD, false, 'Case D midpoint inside pause must not treat prior step position as current');
      assert.equal(res.midInterpolatedD, false, 'Case D midpoint inside pause gap must not fabricate interpolated position');
      assert.equal(res.runningMidInterpolatedD, true, 'Case D continuous running ticks after resume must interpolate normally');
    } finally {
      if (workDir) await removeTempDir(workDir);
    }
  });

  it('T5-02 [BUG-02]: Dashboard PatrolTimeline tick=1 (0.01%) does not jump patrol progress to 100%', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-t5-02-');
      await seedAdversarialProject(projectDir, { includePatrol: true, includeDashboard: true });
      studio = await launchTwinStudio();
      const { page, errors } = studio;

      await openProjectAndEnterEditor(studio, projectDir);
      await openDashboardWorkspaceAndPreview(page);

      const patrolSlider = page.locator('input[aria-label="巡检时间"]').first();
      await patrolSlider.waitFor({ state: 'visible', timeout: 8_000 });

      // Set slider to value="1" (1 / 10000 = 0.01% -> rounded 0%), NOT 100%!
      await patrolSlider.evaluate((el, v) => {
        const input = /** @type {HTMLInputElement} */ (el);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, v);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }, '1');
      await page.waitForTimeout(200);

      const outputText = await page.locator('.td-spatial-timeline output').first().innerText();
      assert.ok(
        !/100%/.test(outputText),
        `Patrol slider tick=1 erroneously jumped to 100%: output="${outputText}"`
      );
      assert.match(outputText, /0%/, `Expected patrol slider tick=1 to display ~0%, got "${outputText}"`);

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('T5-03 [BUG-03]: TwinSceneCanvas disposes patrol route BufferGeometry & LineBasicMaterial on updates', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let workDir = null;
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      workDir = await createTempNtfsDir('twin-t5-03-probe-');
      // (1) Static/structural AST + Three.js disposal check via TwinSceneCanvas source behavior
      const canvasSource = await fsPromises.readFile(
        path.join(REPO_ROOT, 'src', 'ui', 'dashboard', 'TwinSceneCanvas.tsx'),
        'utf8'
      );
      assert.ok(
        /routeGroup\.children[\s\S]{0,400}\.dispose\(/.test(canvasSource) ||
          /disposeGroupChildren\s*\(\s*routeGroup/.test(canvasSource),
        'TwinSceneCanvas must explicitly dispose previous Line geometries/materials before clearing routeGroup'
      );

      // (2) Live Electron Studio test: toggle layer/selection 15 times with patrolRoute active without WebGL errors
      projectDir = await createTempNtfsDir('twin-t5-03-e2e-');
      await seedAdversarialProject(projectDir, { includePatrol: true, includeDashboard: true });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);
      await openDashboardWorkspaceAndPreview(page);
      await assertWebGL2Active(page, '.td-spatial-viewport canvas, .scene-canvas canvas');

      const patrolSlider = page.locator('input[aria-label="巡检时间"]').first();
      await patrolSlider.waitFor({ state: 'visible', timeout: 8_000 });
      for (let step = 1; step <= 10; step += 1) {
        await patrolSlider.evaluate((el, v) => {
          const input = /** @type {HTMLInputElement} */ (el);
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          setter?.call(input, v);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }, String(step * 500));
      }
      await assertWebGL2Active(page, '.td-spatial-viewport canvas, .scene-canvas canvas');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
      if (workDir) await removeTempDir(workDir);
    }
  });

  it('T5-04 [BUG-04 & BUG-08]: SimulationBar prevents stale speed/fault closures, ref desync on failed quick-fault, & unguarded setOptimisticSpeed(null) under rapid clicks', { timeout: 90_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {string | null} */
    let probeDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-t5-04-');
      const seeded = await seedAdversarialProject(projectDir, { includeFault: true });
      studio = await launchTwinStudio();
      const { page, errors } = studio;

      await openProjectAndEnterEditor(studio, projectDir);
      await enterPreviewFromEditor(studio);

      // (1) While idle, select 2x speed and IMMEDIATELY click 启动仿真 in the same JS turn before async mutateScene finishes
      const speedControl = page.locator('[aria-label="仿真倍速"]').first();
      await speedControl.waitFor({ state: 'visible', timeout: 6_000 });
      const opt2x = speedControl.getByRole('button', { name: /2\s*[×x]/i }).first();
      await opt2x.waitFor({ state: 'visible', timeout: 4_000 });

      await page.evaluate(() => {
        const speedGroup = document.querySelector('[aria-label="仿真倍速"]');
        const btn2x = Array.from(speedGroup?.querySelectorAll('button') ?? []).find((b) => /2\s*[×x]/i.test(b.textContent ?? ''));
        const btnStart = Array.from(document.querySelectorAll('.preview-sim-bar button')).find((b) => b.textContent?.includes('启动仿真'));
        if (!(btn2x instanceof HTMLButtonElement) || !(btnStart instanceof HTMLButtonElement)) {
          throw new Error('SimulationBar 2x or start button missing');
        }
        btn2x.click();
        btnStart.click();
      });

      await page.getByRole('button', { name: '暂停' }).first().waitFor({ state: 'visible', timeout: 6_000 });
      // Verify live backend simulation status actually started with speed === 2 (not stale closure speed === 1)
      const runtimeStatus = await page.evaluate(
        async ({ projectId, sceneId }) => /** @type {any} */ (window).twinStudio.simulation.getState(projectId, sceneId),
        { projectId: seeded.projectId, sceneId: seeded.sceneId }
      );
      assert.equal(runtimeStatus.ok, true);
      assert.equal(
        runtimeStatus.data.speed,
        2,
        `Expected start() after rapid 2x change to launch at speed 2, got ${runtimeStatus.data.speed}`
      );

      // (2) While running, rapidly change speed 4x -> 8x -> must settle cleanly on 8x
      await page.evaluate(() => {
        const speedGroup = document.querySelector('[aria-label="仿真倍速"]');
        const btn4x = Array.from(speedGroup?.querySelectorAll('button') ?? []).find((b) => /4\s*[×x]/i.test(b.textContent ?? ''));
        const btn8x = Array.from(speedGroup?.querySelectorAll('button') ?? []).find((b) => /8\s*[×x]/i.test(b.textContent ?? ''));
        if (!(btn4x instanceof HTMLButtonElement) || !(btn8x instanceof HTMLButtonElement)) {
          throw new Error('SimulationBar 4x or 8x button missing');
        }
        btn4x.click();
        btn8x.click();
      });

      await page.waitForFunction(
        async ({ projectId, sceneId }) => {
          const res = await /** @type {any} */ (window).twinStudio.simulation.getState(projectId, sceneId);
          return res.ok && res.data.speed === 8;
        },
        { projectId: seeded.projectId, sceneId: seeded.sceneId },
        { timeout: 6_000 }
      );
      const barText = await page.locator('[aria-label="仿真控制条"]').innerText();
      assert.match(barText, /8\s*[×x]/i, `Expected SimulationBar readout to reflect 8×, got: ${barText}`);

      // (3) Rapid fault toggle twice -> net effect must be inactive (0 active faults), not double-activated
      await page.evaluate(() => {
        const btnFault = Array.from(document.querySelectorAll('.preview-sim-bar button')).find((b) => b.textContent?.includes('触发故障'));
        if (!(btnFault instanceof HTMLButtonElement)) throw new Error('触发故障 button missing');
        btnFault.click();
        btnFault.click();
      });
      await page.waitForFunction(
        async ({ projectId, sceneId }) => {
          const res = await /** @type {any} */ (window).twinStudio.simulation.getState(projectId, sceneId);
          return res.ok && res.data.tickCount >= 1 && res.data.activeFaultIds.length === 0;
        },
        { projectId: seeded.projectId, sceneId: seeded.sceneId },
        { timeout: 6_000 }
      );

      // (4) BUG-08 live E2E check: reset to idle at 1x, then click 2x + 触发故障 in one JS turn -> must start at 2x with 1 active fault, then 4x updates live speed to 4
      await page.getByRole('button', { name: '重置' }).first().click();
      await page.waitForFunction(
        async ({ projectId, sceneId }) => {
          const res = await /** @type {any} */ (window).twinStudio.simulation.getState(projectId, sceneId);
          return res.ok && res.data.playback === 'idle';
        },
        { projectId: seeded.projectId, sceneId: seeded.sceneId },
        { timeout: 6_000 }
      );
      await speedControl.getByRole('button', { name: /^1\s*[×x]$/i }).first().click();
      await page.waitForFunction(
        () => {
          const speedGroup = document.querySelector('[aria-label="仿真倍速"]');
          const btn1x = Array.from(speedGroup?.querySelectorAll('button') ?? []).find((b) => /^1\s*[×x]$/i.test(b.textContent ?? ''));
          return btn1x?.getAttribute('aria-pressed') === 'true';
        },
        undefined,
        { timeout: 6_000 }
      );
      await page.evaluate(() => {
        const speedGroup = document.querySelector('[aria-label="仿真倍速"]');
        const btn2x = Array.from(speedGroup?.querySelectorAll('button') ?? []).find((b) => /^2\s*[×x]$/i.test(b.textContent ?? ''));
        const btnFault = Array.from(document.querySelectorAll('.preview-sim-bar button')).find((b) => b.textContent?.includes('触发故障'));
        if (!(btn2x instanceof HTMLButtonElement) || !(btnFault instanceof HTMLButtonElement)) {
          throw new Error('SimulationBar 2x or 触发故障 button missing');
        }
        btn2x.click();
        btnFault.click();
      });
      await page.waitForFunction(
        async ({ projectId, sceneId }) => {
          const res = await /** @type {any} */ (window).twinStudio.simulation.getState(projectId, sceneId);
          return res.ok && res.data.playback === 'running' && res.data.speed === 2 && res.data.activeFaultIds.length === 1;
        },
        { projectId: seeded.projectId, sceneId: seeded.sceneId },
        { timeout: 6_000 }
      );
      await speedControl.getByRole('button', { name: /^4\s*[×x]$/i }).first().click();
      await page.waitForFunction(
        async ({ projectId, sceneId }) => {
          const res = await /** @type {any} */ (window).twinStudio.simulation.getState(projectId, sceneId);
          return res.ok && res.data.speed === 4;
        },
        { projectId: seeded.projectId, sceneId: seeded.sceneId },
        { timeout: 6_000 }
      );

      await assertNoRuntimeErrors(errors, page);

      // (5) BUG-08 deterministic white-box probe against compiled SimulationBar.tsx:
      // handleSpeedChange(2) -> handleQuickFaultTrigger() -> failed triggerFault() -> handleSpeedChange(4) in one turn
      // Verifies start() receives latest speed=2 AND simStatusRef.current is updated right after start() so setSpeed(4) still runs even when triggerFault() throws.
      probeDir = await createTempNtfsDir('twin-t5-04-probe-');
      await fsPromises.writeFile(
        path.join(probeDir, 'react-stub.ts'),
        `
        export function useRef<T>(initial: T) { return { current: initial }; }
        export function useState<T>(initial: T): [T, (v: T) => void] { return [initial, () => {}]; }
        export function useEffect() {}
        export function useCallback<T>(fn: T): T { return fn; }
        export function useDebugValue() {}
        export function useSyncExternalStore<T>(_sub: unknown, getSnapshot: () => T): T { return getSnapshot(); }
        export default { useRef, useState, useEffect, useCallback, useDebugValue, useSyncExternalStore };
        `,
        'utf8'
      );
      await fsPromises.writeFile(
        path.join(probeDir, 'jsx-stub.ts'),
        `
        export const Fragment = Symbol('Fragment');
        export function jsx(type: unknown, props: Record<string, unknown>) { return { type, props }; }
        export const jsxs = jsx;
        export const jsxDEV = jsx;
        `,
        'utf8'
      );
      await fsPromises.writeFile(
        path.join(probeDir, 'antd-stub.ts'),
        `
        export const messageLog: Array<[string, ...unknown[]]> = [];
        export const App = {
          useApp() {
            return {
              message: {
                info: (...args: unknown[]) => messageLog.push(['info', ...args]),
                warning: (...args: unknown[]) => messageLog.push(['warn', ...args]),
                success: (...args: unknown[]) => messageLog.push(['success', ...args])
              }
            };
          }
        };
        export function Button(props: Record<string, unknown>) { return { type: 'Button', props }; }
        export function Dropdown(props: Record<string, unknown>) { return { type: 'Dropdown', props }; }
        export function Tag(props: Record<string, unknown>) { return { type: 'Tag', props }; }
        export function Tooltip(props: Record<string, unknown>) { return { type: 'Tooltip', props }; }
        `,
        'utf8'
      );
      await fsPromises.writeFile(
        path.join(probeDir, 'icons-stub.ts'),
        `
        const Icon = () => null;
        export const BugOutlined = Icon;
        export const DatabaseOutlined = Icon;
        export const HistoryOutlined = Icon;
        export const PauseOutlined = Icon;
        export const PlayCircleOutlined = Icon;
        export const ReloadOutlined = Icon;
        export const SettingOutlined = Icon;
        export const StepForwardOutlined = Icon;
        export const ThunderboltOutlined = Icon;
        export const WarningOutlined = Icon;
        `,
        'utf8'
      );
      await fsPromises.writeFile(
        path.join(probeDir, 'quick_fault_probe.ts'),
        `
        import { SimulationBar } from ${JSON.stringify(path.join(REPO_ROOT, 'src/renderer/src/features/runtime/SimulationBar.tsx'))};
        import { useAppStore } from ${JSON.stringify(path.join(REPO_ROOT, 'src/renderer/src/store/app.ts'))};
        import { createEmptyScene } from ${JSON.stringify(path.join(REPO_ROOT, 'src/shared/schema.ts'))};
        import { createDefaultSimulationScenario } from ${JSON.stringify(path.join(REPO_ROOT, 'src/shared/simulation.ts'))};
        import { messageLog } from './antd-stub';

        function collectButtons(node: any, out: any[] = []): any[] {
          if (!node || typeof node !== 'object') return out;
          if (Array.isArray(node)) {
            for (const item of node) collectButtons(item, out);
            return out;
          }
          if (node.props && typeof node.props.onClick === 'function') {
            out.push(node);
          }
          if (node.props && 'children' in node.props) {
            collectButtons(node.props.children, out);
          }
          return out;
        }

        function textOf(children: any): string {
          if (children === null || children === undefined || typeof children === 'boolean') return '';
          if (typeof children === 'string' || typeof children === 'number') return String(children);
          if (Array.isArray(children)) return children.map(textOf).join('');
          if (typeof children === 'object' && children.props && 'children' in children.props) {
            return textOf(children.props.children);
          }
          return '';
        }

        export async function runQuickFaultBug08Probe() {
          const pid = '11111111-1111-4111-8111-111111111111';
          const sid = '22222222-2222-4222-8222-222222222222';
          const eid = '33333333-3333-4333-8333-333333333333';
          const ruleId = '44444444-4444-4444-8444-444444444444';
          const faultId = '55555555-5555-4555-8555-555555555555';
          const sessionId = '66666666-6666-4666-8666-666666666666';

          const scene = createEmptyScene(pid, sid);
          scene.entities.push({
            entityId: eid, name: 'AGV-1', kind: 'box', folderId: null, visible: true, locked: false,
            transform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            components: {}, parameters: {}
          });
          const scenario = createDefaultSimulationScenario();
          scenario.speed = 1;
          scenario.rules = [{
            ruleId, name: 'AGV-Path', enabled: true, kind: 'agv-path',
            entityId: eid, deviceId: 'sim-agv-01', waypoints: [[0, 0, 0], [5, 0, 0]], speedMps: 2, loop: true
          }];
          scenario.faults = [{
            faultId, name: 'F1', enabled: true, targetRuleId: ruleId, targetEntityId: eid,
            faultType: 'offline', severity: 'error', code: 'E_OFFLINE', message: 'offline'
          }];
          scene.simulation = scenario;

          let liveStatus: any = {
            projectId: pid, sceneId: sid, sessionId: null, playback: 'idle', speed: 1,
            simTimeMs: 0, startedAtUtcMs: null, tickCount: 0, activeFaultIds: [], activeFaults: []
          };
          const startedPayloads: Array<{ passedSpeed: number; storeSpeedAtStartTime: number | undefined }> = [];
          const setSpeedCalls: number[] = [];

          const prevWindow = (globalThis as any).window;
          (globalThis as any).window = {
            twinStudio: {
              app: {
                setDirty: async () => ({ ok: true, data: undefined })
              },
              simulation: {
                getState: async () => ({ ok: true, data: liveStatus })
              }
            }
          };

          try {
            useAppStore.setState({
              session: {
                project: {
                  format: 'twin-studio/project', schemaVersion: 1, projectId: pid, name: 'Probe',
                  revision: 0, defaultSceneId: sid, assetManifest: 'assets/manifest.json', scenes: []
                },
                projectPath: 'probe', readOnly: false, recoveryRequired: false,
                recoveryReasons: [], dirty: false, activeSceneId: sid
              } as any
            });
            useAppStore.getState().setScene(scene);

            const realtime: any = {
              simulationStatus: liveStatus,
              recording: false,
              ringBufferStats: { count: 0 },
              simulationControls: {
                start: async (sc: any) => {
                  startedPayloads.push({
                    passedSpeed: sc.speed,
                    storeSpeedAtStartTime: useAppStore.getState().scene?.simulation?.speed
                  });
                  liveStatus = {
                    projectId: pid, sceneId: sid, sessionId, playback: 'running', speed: sc.speed,
                    simTimeMs: 0, startedAtUtcMs: Date.now(), tickCount: 0, activeFaultIds: [], activeFaults: []
                  };
                  return liveStatus;
                },
                pause: async () => liveStatus,
                resume: async () => liveStatus,
                step: async () => ({ status: liveStatus, simTimeUtcMs: 0, deltas: [] }),
                reset: async () => liveStatus,
                setSpeed: async (s: number) => {
                  setSpeedCalls.push(s);
                  liveStatus = { ...liveStatus, speed: s };
                  return liveStatus;
                },
                triggerFault: async () => {
                  throw new Error('simulated transient fault failure');
                }
              }
            };

            const tree = SimulationBar({
              scene, readOnly: false, dirty: false, realtime,
              scenarioOpen: false, onToggleScenario: () => {}
            });
            const buttons = collectButtons(tree);
            const btn2x = buttons.find((b) => textOf(b.props.children) === '2×');
            const btn4x = buttons.find((b) => textOf(b.props.children) === '4×');
            const btnQuickFault = buttons.find((b) => textOf(b.props.children).includes('触发故障'));
            if (!btn2x || !btn4x || !btnQuickFault) {
              throw new Error('Failed to locate SimulationBar button handlers in probe tree');
            }

            // Same JS turn before any React re-render: 2x -> quick fault (triggerFault fails) -> 4x
            btn2x.props.onClick();
            btnQuickFault.props.onClick();
            btn4x.props.onClick();
            await new Promise((resolve) => setTimeout(resolve, 100));

            // Also verify handlePrimaryPlayToggle respects rules added to store before re-render
            const emptyRuleScene = createEmptyScene(pid, sid);
            emptyRuleScene.simulation = { ...createDefaultSimulationScenario(), rules: [] };
            let toggledScenario = false;
            const playStartCalls: number[] = [];
            liveStatus = {
              projectId: pid, sceneId: sid, sessionId: null, playback: 'idle', speed: 1,
              simTimeMs: 0, startedAtUtcMs: null, tickCount: 0, activeFaultIds: [], activeFaults: []
            };
            const treeNoRules = SimulationBar({
              scene: emptyRuleScene, readOnly: false, dirty: false,
              realtime: {
                ...realtime,
                simulationStatus: liveStatus,
                simulationControls: {
                  ...realtime.simulationControls,
                  start: async (sc: any) => {
                    playStartCalls.push(sc.rules.length);
                    return { ...liveStatus, sessionId, playback: 'running' };
                  }
                }
              },
              scenarioOpen: false,
              onToggleScenario: () => { toggledScenario = true; }
            });
            const playBtn = collectButtons(treeNoRules).find((b) => textOf(b.props.children).includes('启动仿真'));
            if (!playBtn) throw new Error('Failed to locate primary play button in probe tree');
            useAppStore.setState({ scene: { ...emptyRuleScene, simulation: scenario } });
            playBtn.props.onClick();
            await new Promise((resolve) => setTimeout(resolve, 50));

            return {
              messages: messageLog,
              startedPayloads,
              finalStoreSpeed: useAppStore.getState().scene?.simulation?.speed,
              setSpeedCalls,
              toggledScenario,
              playStartCalls
            };
          } finally {
            (globalThis as any).window = prevWindow;
          }
        }
        `,
        'utf8'
      );

      const probeOut = await bundleTs(probeDir, 'quick_fault_probe', [
        { find: /^react\/jsx-runtime$/, replacement: path.join(probeDir, 'jsx-stub.ts') },
        { find: /^react\/jsx-dev-runtime$/, replacement: path.join(probeDir, 'jsx-stub.ts') },
        { find: /^react$/, replacement: path.join(probeDir, 'react-stub.ts') },
        { find: /^antd$/, replacement: path.join(probeDir, 'antd-stub.ts') },
        { find: /^@ant-design\/icons$/, replacement: path.join(probeDir, 'icons-stub.ts') },
        { find: /\.\.\/workspace$/, replacement: path.join(REPO_ROOT, 'src', 'renderer', 'src', 'features', 'workspace', 'types.ts') }
      ]);
      const { runQuickFaultBug08Probe } = require(probeOut);
      const probeResult = await runQuickFaultBug08Probe();

      assert.equal(
        probeResult.startedPayloads[0]?.passedSpeed,
        2,
        `Expected handleQuickFaultTrigger to start with latest Zustand speed=2, got ${probeResult.startedPayloads[0]?.passedSpeed}`
      );
      assert.equal(
        probeResult.startedPayloads[0]?.storeSpeedAtStartTime,
        2,
        `Expected Zustand store speed to be 2 at start time, got ${probeResult.startedPayloads[0]?.storeSpeedAtStartTime}`
      );
      assert.deepEqual(
        probeResult.setSpeedCalls,
        [4],
        `Expected subsequent speed=4 click after start()+failed triggerFault() to call setSpeed(4), got ${JSON.stringify(probeResult.setSpeedCalls)}`
      );
      assert.ok(
        probeResult.messages.some((/** @type {any[]} */ m) => m[0] === 'warn' && String(m[1]).includes('simulated transient fault failure')),
        `Expected failed triggerFault() warning toast, got ${JSON.stringify(probeResult.messages)}`
      );
      assert.equal(
        probeResult.toggledScenario,
        false,
        'Expected handlePrimaryPlayToggle to read latest store rules without toggling scenario drawer when rules exist in store'
      );
      assert.deepEqual(
        probeResult.playStartCalls,
        [1],
        `Expected handlePrimaryPlayToggle to start with 1 rule from latest store, got ${JSON.stringify(probeResult.playStartCalls)}`
      );
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
      if (probeDir) await removeTempDir(probeDir);
    }
  });

  it('T5-05 [BUG-05]: Dashboard controlSimulation step feeds live ring buffer deltas & switchRegionView errors safely', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-t5-05-');
      await seedAdversarialProject(projectDir, { includeFault: true, includePatrol: true, includeDashboard: true });
      studio = await launchTwinStudio();
      const { page, errors } = studio;

      await openProjectAndEnterEditor(studio, projectDir);
      await enterPreviewFromEditor(studio);

      // Open Dashboard HUD overlay in Preview so TwinSceneHostAdapter is active
      const modeGroup = page.locator('[aria-label="大屏联动模式"]').first();
      await modeGroup.waitFor({ state: 'visible', timeout: 8_000 });
      await modeGroup.getByText('HUD', { exact: true }).click();
      await page.locator('.td-surface').first().waitFor({ state: 'visible', timeout: 8_000 });

      // Trigger step + fault via Dashboard controlSimulation button rules
      await page.getByRole('button', { name: '大屏单步仿真' }).click();
      await page.waitForTimeout(300);
      await page.getByRole('button', { name: '大屏切换故障' }).click();
      await page.waitForTimeout(300);

      // Close dashboard overlay and enter 时光回溯 -> ring buffer must contain the step & alarm events produced via Dashboard
      await modeGroup.getByText('大屏关', { exact: true }).click();

      const rewindBtn = page.locator('.scene-toolbar').getByRole('button', { name: '时光回溯' }).first();
      await rewindBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await rewindBtn.click();
      await page.locator('.history-timeline').waitFor({ state: 'visible', timeout: 8_000 });
      const sliderCount = await page.locator('input.history-track-slider').count();
      assert.equal(sliderCount, 1, 'Expected live ring buffer timeline slider after Dashboard-driven step/fault');

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('T5-06 [BUG-06]: FacilityInfraPanel aligns area/usedU fallback bounds and Select handlers cleanly', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-t5-06-');
      const bldgId = crypto.randomUUID();
      const smallRackId = crypto.randomUUID();
      const seeded = await seedAdversarialProject(projectDir, {
        entities: [
          {
            entityId: bldgId,
            name: 'PartialBuilding',
            kind: 'box',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [0, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: {
              warehouse: {
                category: 'facility-infra',
                subType: 'building',
                code: 'BLDG-PARTIAL'
                // area omitted intentionally to test draft default alignment (4800 vs 0)
              }
            },
            components: {}
          },
          {
            entityId: smallRackId,
            name: 'CompactRack-12U',
            kind: 'box',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [4, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: {
              warehouse: {
                category: 'facility-infra',
                subType: 'server-rack',
                totalU: 12
                // usedU omitted intentionally: must clamp <= 12 instead of defaulting to 24!
              }
            },
            components: {}
          }
        ]
      });

      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      // Select PartialBuilding -> check area draft isn't wrongly forced to 0
      await page.locator('.tree-name:has-text("PartialBuilding")').click();
      const areaInput = page.locator('input[aria-label="建筑面积 (㎡)"]').first();
      await areaInput.waitFor({ state: 'visible', timeout: 6_000 });
      const initialAreaVal = await areaInput.inputValue();
      assert.notEqual(initialAreaVal.trim(), '0', `Building area draft should default to 4800 (not 0), got "${initialAreaVal}"`);

      // Select CompactRack-12U -> focus/blur usedU without typing -> must NOT trigger usedU > totalU error toast
      await page.locator('.tree-name:has-text("CompactRack-12U")').click();
      const usedUInput = page.locator('input[aria-label="已用机位"]').first();
      await usedUInput.waitFor({ state: 'visible', timeout: 6_000 });
      const usedVal = Number(await usedUInput.inputValue());
      assert.ok(usedVal <= 12, `Expected CompactRack-12U usedU default <= totalU (12), got ${usedVal}`);

      await usedUInput.evaluate((el) => /** @type {HTMLElement} */ (el).focus());
      await page.waitForTimeout(50);
      await usedUInput.evaluate((el) => /** @type {HTMLElement} */ (el).blur());
      await page.waitForTimeout(200);
      assert.equal(await page.locator('.ant-message-error').count(), 0, 'Focusing/blurring CompactRack usedU must not cause schema error');

      // Change status on CompactRack-12U and save -> verify persistence in scene.json
      const statusSelect = page.locator('.warehouse-inspector [aria-label="运行状态"]').first();
      await pickSelectOption(page, statusSelect, /告警|alarm/i);
      await page.locator('.scene-toolbar button:has-text("保存")').click();
      await page.waitForFunction(
        () => Boolean(Array.from(document.querySelectorAll('.scene-toolbar button')).find((b) => b.textContent?.includes('保存'))?.hasAttribute('disabled')),
        undefined,
        { timeout: 6_000 }
      );

      const savedScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', seeded.sceneId, 'scene.json'), 'utf8')
      );
      const savedRack = savedScene.entities.find((/** @type {any} */ e) => e.entityId === smallRackId);
      assert.equal(savedRack.parameters.warehouse.status, 'alarm');

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });
});
