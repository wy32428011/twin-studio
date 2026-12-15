import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  assertCanvasRenderedNonBlank,
  assertNoFakeCampusDefaults,
  assertNoRuntimeErrors,
  assertWebGL2Active
} from '../helpers/assertions.mjs';
import { launchTwinStudio } from '../helpers/electron.mjs';
import {
  createMinimalValidDashboard,
  createMinimalValidScene,
  createTempNtfsDir,
  DASHBOARD_THEME_IDS,
  removeTempDir
} from '../helpers/fixtures.mjs';
import { launchBrowser, loadPlaywright } from '../helpers/playwright.mjs';
import { startPreviewServer } from '../helpers/servers.mjs';

/**
 * Seed a Twin Studio project with a warehouse SceneDocument and DashboardDocument(s) on disk.
 * @param {string} projectDir
 * @param {{
 *   name?: string;
 *   scene?: Record<string, any>;
 *   dashboards?: Array<Record<string, any>>;
 * }} [opts]
 */
async function seedDashboardProject(projectDir, opts = {}) {
  const projectId = opts.scene?.projectId ?? crypto.randomUUID();
  const sceneId = opts.scene?.sceneId ?? crypto.randomUUID();
  const scene = opts.scene
    ? { ...opts.scene, projectId, sceneId }
    : createMinimalValidScene({ projectId, sceneId });

  /** @type {Array<Record<string, any>>} */
  const dashboards = (opts.dashboards ?? [createMinimalValidDashboard({ projectId })]).map((d) => ({
    ...d,
    projectId
  }));

  const projectDoc = {
    format: 'twin-studio/project',
    schemaVersion: 1,
    projectId,
    name: opts.name ?? 'E2E Area C Dashboard',
    revision: 0,
    defaultSceneId: sceneId,
    assetManifest: 'assets/manifest.json',
    scenes: [
      {
        sceneId,
        name: '仓储联动主场景',
        path: `scenes/${sceneId}/scene.json`,
        order: 0
      }
    ]
  };

  const manifestDoc = {
    format: 'twin-studio/assets',
    schemaVersion: 1,
    projectId,
    revision: 0,
    assets: []
  };

  const dashboardIndex = {
    format: 'twin-studio/dashboards',
    schemaVersion: 1,
    projectId,
    dashboards: dashboards.map((d) => d.dashboardId)
  };

  await fsPromises.mkdir(path.join(projectDir, 'assets', 'packages'), { recursive: true });
  await fsPromises.mkdir(path.join(projectDir, 'scenes', sceneId), { recursive: true });
  await fsPromises.mkdir(path.join(projectDir, 'dashboards'), { recursive: true });

  await fsPromises.writeFile(path.join(projectDir, 'project.json'), JSON.stringify(projectDoc, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'assets', 'manifest.json'), JSON.stringify(manifestDoc, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), JSON.stringify(scene, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'dashboards', 'index.json'), JSON.stringify(dashboardIndex, null, 2), 'utf8');

  for (const dash of dashboards) {
    await fsPromises.writeFile(
      path.join(projectDir, 'dashboards', `${dash.dashboardId}.json`),
      JSON.stringify(dash, null, 2),
      'utf8'
    );
  }

  return { projectId, sceneId, dashboards };
}

/**
 * Open a seeded project and enter live preview (`运行预览`).
 * @param {import('../types.d.ts').TwinStudioHandle} studio
 * @param {string} projectDir
 */
async function openProjectAndEnterPreview(studio, projectDir) {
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
    { timeout: 10_000 }
  );

  if (!(await viewport.isVisible()) && (await enterSceneBtn.isVisible())) {
    await enterSceneBtn.click();
  }

  await viewport.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(() => !document.querySelector('.viewport-loading'), undefined, { timeout: 10_000 });
  await assertWebGL2Active(page, '.scene-canvas canvas');

  const previewBtn = page.locator('.scene-toolbar').getByRole('button', { name: '运行预览' });
  if (await previewBtn.isVisible().catch(() => false)) {
    await previewBtn.click();
  }
  await page.locator('.scene-toolbar').getByRole('button', { name: '退出预览' }).waitFor({ state: 'visible', timeout: 8_000 });
  await assertWebGL2Active(page, '.scene-canvas canvas');
}

/**
 * Build a warehouse SceneDocument with entities, folder, regionViews, and patrol-route.
 */
function buildWarehouseLinkageScene() {
  const projectId = crypto.randomUUID();
  const sceneId = crypto.randomUUID();
  const folderId = crypto.randomUUID();
  const agvId = crypto.randomUUID();
  const rackId = crypto.randomUUID();
  const patrolId = crypto.randomUUID();
  const regionAId = crypto.randomUUID();
  const regionBId = crypto.randomUUID();
  const agvRuleId = crypto.randomUUID();
  const rackRuleId = crypto.randomUUID();
  const rackBindingId = crypto.randomUUID();

  const scene = createMinimalValidScene({
    projectId,
    sceneId,
    folders: [{ folderId, name: '货架区图层', parentFolderId: null, visible: true, locked: false }],
    entities: [
      {
        entityId: agvId,
        name: 'AGV-01',
        kind: 'box',
        folderId: null,
        visible: true,
        locked: false,
        transform: { position: [-2, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
        parameters: {
          warehouse: {
            category: 'robot-agv',
            code: 'AGV-01',
            stationCode: 'ST-A01',
            mode: 'agv-track',
            payloadKg: 120,
            cycleSec: 8,
            status: 'running',
            batteryPct: 88
          }
        },
        components: {}
      },
      {
        entityId: rackId,
        name: 'Rack-01',
        kind: 'box',
        folderId,
        visible: true,
        locked: false,
        transform: { position: [3, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 2, 1] },
        parameters: {
          warehouse: {
            category: 'facility-infra',
            subType: 'server-rack',
            code: 'RACK-01',
            status: 'normal',
            rackCode: 'DC-A01',
            totalU: 42,
            usedU: 28,
            powerKw: 8.5,
            doorOpenDeg: 0
          }
        },
        components: {}
      },
      {
        entityId: patrolId,
        name: '主仓巡检路线',
        kind: 'patrol-route',
        folderId: null,
        visible: true,
        locked: false,
        transform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
        parameters: {
          loop: true,
          waypoints: [
            { waypointId: crypto.randomUUID(), position: [10, 6, 10], target: [0, 0, 0], durationSeconds: 2 },
            { waypointId: crypto.randomUUID(), position: [-10, 6, 10], target: [0, 0, 0], durationSeconds: 2 }
          ]
        },
        components: {}
      }
    ],
    regionViews: [
      {
        id: regionAId,
        name: 'A区入库视角',
        camera: { projection: 'perspective', position: [8, 6, 8], target: [0, 0, 0], fov: 50, zoom: 1 }
      },
      {
        id: regionBId,
        name: 'B区机柜视角',
        camera: { projection: 'perspective', position: [6, 5, -8], target: [3, 1, 0], fov: 50, zoom: 1 }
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
          bindingId: rackBindingId,
          deviceId: 'sim-rack-01',
          entityId: rackId,
          topic: 'v1/devices/sim-rack-01/telemetry',
          deviceIdPath: 'deviceId',
          statePath: '',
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
      simulator: { enabled: false, deviceId: '', topic: '', intervalMs: 1000 }
    },
    simulation: {
      enabled: true,
      speed: 1,
      tickIntervalMs: 200,
      autoRecord: false,
      rules: [
        {
          ruleId: agvRuleId,
          name: 'AGV 巡航',
          enabled: true,
          kind: 'agv-path',
          entityId: agvId,
          deviceId: 'sim-agv-01',
          waypoints: [[-2, 0.5, 0], [2, 0.5, 0], [2, 0.5, 3]],
          speedMps: 2,
          loop: true
        },
        {
          ruleId: rackRuleId,
          name: '机柜负载模拟',
          enabled: true,
          kind: 'server-rack-load',
          entityId: rackId,
          deviceId: 'sim-rack-01',
          baseCpuPct: 45,
          baseTempC: 36,
          powerKw: 12.4,
          thermalAlarmC: 75,
          doorOpenOnAlarm: true
        }
      ],
      faults: []
    }
  });

  return { scene, projectId, sceneId, folderId, agvId, rackId, patrolId, regionAId, regionBId, rackBindingId };
}

/**
 * Assert the 3D canvas center is unobstructed by any blocking modal/drawer mask or dialog
 * using real `document.elementFromPoint(cx, cy)` pointer hit-testing.
 * @param {import('../types.d.ts').PwPage} page
 */
async function assertViewportCenterUnblocked(page) {
  const canvasBox = await page.locator('.scene-canvas canvas').first().boundingBox();
  assert.ok(canvasBox && canvasBox.width > 0 && canvasBox.height > 0, 'Live 3D canvas must remain visible under HUD/Split');
  const cx = canvasBox.x + canvasBox.width / 2;
  const cy = canvasBox.y + canvasBox.height / 2;

  const probe = await page.evaluate(
    ({ x, y }) => {
      const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter((el) => {
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.left <= x && x <= rect.right && rect.top <= y && y <= rect.bottom;
      });
      const hit = document.elementFromPoint(x, y);
      return {
        overlappingDialogCount: dialogs.length,
        hitCanvas: hit instanceof HTMLCanvasElement && Boolean(hit.closest('.scene-canvas')),
        hitTag: hit ? hit.tagName : null,
        hitRole: hit ? hit.getAttribute('role') : null
      };
    },
    { x: cx, y: cy }
  );

  assert.equal(
    probe.overlappingDialogCount,
    0,
    `Dashboard HUD/Split must not cover 3D canvas center (${cx}, ${cy}) with [role="dialog"], found ${probe.overlappingDialogCount}`
  );
  assert.equal(
    probe.hitCanvas,
    true,
    `Expected document.elementFromPoint(${cx}, ${cy}) to hit .scene-canvas canvas, got tag=${probe.hitTag}, role=${probe.hitRole}`
  );
}

/**
 * Switch preview toolbar to Dashboard HUD or Split mode.
 * Checks AntD Segmented `[aria-label="大屏联动模式"]` first, falling back to legacy toggle buttons.
 * @param {import('../types.d.ts').PwPage} page
 * @param {'HUD' | '分屏'} [mode]
 */
async function openDashboardHudOrSplit(page, mode = 'HUD') {
  const segmented = page.locator('[aria-label="大屏联动模式"]').first();
  if (await segmented.isVisible().catch(() => false)) {
    const option = segmented.getByText(mode, { exact: true }).first();
    await option.waitFor({ state: 'visible', timeout: 6_000 });
    await option.click();
    return;
  }
  const hudToggle = page.getByRole('button', { name: /大屏叠加|大屏 HUD|分屏大屏|显示大屏/ }).first();
  await hudToggle.waitFor({ state: 'visible', timeout: 6_000 });
  await hudToggle.click();
}

/**
 * Close any visible dialog via its accessible Close button or Escape.
 * @param {import('../types.d.ts').PwPage} page
 */
async function closeVisibleDialogIfPresent(page) {
  const visibleDialog = page.locator('[role="dialog"]:visible').first();
  if (await visibleDialog.isVisible().catch(() => false)) {
    const closeBtn = visibleDialog.getByRole('button', { name: /Close|关闭/ }).first();
    if (await closeBtn.isVisible().catch(() => false)) {
      await closeBtn.click();
    } else {
      await page.keyboard.press('Escape');
    }
  }
}

describe('Area C Tier 1: R3 Dashboard <-> 3D Linkage, HUD/Split Overlay & 9 Themes', () => {
  it('C-T1-01: Non-blocking Dashboard HUD Overlay & Split-Pane over live 3D scene with azure default theme', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-c-t1-01-');
      const setup = buildWarehouseLinkageScene();
      const dash = createMinimalValidDashboard({
        projectId: setup.projectId,
        name: '仓储指挥 HUD',
        themeId: 'azure',
        widgets: [
          {
            id: crypto.randomUUID(),
            type: 'scene-viewport',
            variant: 'default',
            componentVersion: 1,
            name: '主三维视窗',
            layout: { x: 24, y: 24, width: 960, height: 640, zIndex: 1, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '实时仓储视窗' },
            styleOverrides: {},
            bindings: {}
          },
          {
            id: crypto.randomUUID(),
            type: 'device-property-card',
            variant: 'default',
            componentVersion: 1,
            name: '设备属性卡',
            layout: { x: 1380, y: 24, width: 480, height: 320, zIndex: 2, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: {},
            styleOverrides: {},
            bindings: {}
          }
        ]
      });

      await seedDashboardProject(projectDir, { scene: setup.scene, dashboards: [dash] });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterPreview(studio, projectDir);

      // Verify WebGL2 and non-blank render BEFORE opening HUD overlay
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      // Open non-blocking Dashboard HUD / Split Overlay
      await openDashboardHudOrSplit(page, 'HUD');

      // Verify HUD surface is visible alongside live 3D canvas with real pointer hit-test unblocked
      await page.locator('[data-testid="dashboard-hud-overlay"], .td-surface').first().waitFor({ state: 'visible', timeout: 6_000 });
      const hudSurface = page
        .locator('[data-testid="dashboard-hud-overlay"].td-surface, [data-testid="dashboard-hud-overlay"] .td-surface, .dw-workspace.is-hud .td-surface, .dw-workspace.is-split .td-surface, .td-surface')
        .first();
      await hudSurface.waitFor({ state: 'visible', timeout: 6_000 });
      assert.equal(await hudSurface.getAttribute('data-dashboard-theme'), 'azure');
      await assertViewportCenterUnblocked(page);

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('C-T1-02: Bidirectional selection & camera focus (Dashboard focusEntity/switchRegionView <-> 3D marker -> DevicePropertyCard)', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-c-t1-02-');
      const setup = buildWarehouseLinkageScene();
      const viewportWidgetId = crypto.randomUUID();
      const propCardId = crypto.randomUUID();
      const regionControlId = crypto.randomUUID();
      const regionQueryId = crypto.randomUUID();
      const staticSourceId = crypto.randomUUID();

      const dash = createMinimalValidDashboard({
        projectId: setup.projectId,
        name: '双向联动大屏',
        sources: [{ id: staticSourceId, name: '区域列表', kind: 'static' }],
        queries: [
          {
            id: regionQueryId,
            name: '区域选项',
            sourceId: staticSourceId,
            shape: 'rows',
            mode: 'static',
            staticValue: [
              { value: setup.regionAId, label: 'A区入库视角' },
              { value: setup.regionBId, label: 'B区机柜视角' }
            ]
          }
        ],
        variables: [
          { name: 'selectedDeviceId', label: '选中设备', valueType: 'string', defaultValue: null },
          { name: 'activeRegionId', label: '当前区域', valueType: 'string', defaultValue: setup.regionAId }
        ],
        widgets: [
          {
            id: viewportWidgetId,
            type: 'scene-viewport',
            variant: 'default',
            componentVersion: 1,
            name: '主视窗',
            layout: { x: 24, y: 24, width: 960, height: 640, zIndex: 1, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '三维联动视窗' },
            styleOverrides: {},
            bindings: {}
          },
          {
            id: propCardId,
            type: 'device-property-card',
            variant: 'default',
            componentVersion: 1,
            name: '设备属性卡',
            layout: { x: 1020, y: 24, width: 480, height: 320, zIndex: 2, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: {},
            styleOverrides: {},
            bindings: {}
          },
          {
            id: regionControlId,
            type: 'segmented-control',
            variant: 'default',
            componentVersion: 1,
            name: '区域视角切换',
            layout: { x: 24, y: 700, width: 520, height: 90, zIndex: 3, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { label: '区域视角', value: setup.regionAId, disabled: false },
            styleOverrides: {},
            bindings: { options: { queryId: regionQueryId } }
          }
        ],
        rules: [
          {
            id: crypto.randomUUID(),
            sourceWidgetId: viewportWidgetId,
            enabled: true,
            event: 'selectDevice',
            actions: [
              { type: 'setVariable', name: 'selectedDeviceId', value: { source: 'event', path: 'value.id' } },
              { type: 'focusEntity', entityId: { source: 'event', path: 'value.id' } },
              { type: 'highlightEntity', entityId: { source: 'event', path: 'value.id' }, level: 'selected' }
            ]
          },
          {
            id: crypto.randomUUID(),
            sourceWidgetId: regionControlId,
            enabled: true,
            event: 'change',
            actions: [
              { type: 'setVariable', name: 'activeRegionId', value: { source: 'event', path: 'value' } },
              { type: 'switchRegionView', regionId: { source: 'event', path: 'value' } }
            ]
          }
        ]
      });

      await seedDashboardProject(projectDir, { scene: setup.scene, dashboards: [dash] });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterPreview(studio, projectDir);

      await openDashboardHudOrSplit(page, 'HUD');
      await page.locator('[data-testid="dashboard-hud-overlay"], .td-surface').first().waitFor({ state: 'visible', timeout: 6_000 });

      // Switch region view via segmented control -> triggers switchRegionView on 3D host
      const regionABtn = page.locator('.td-surface').getByRole('button', { name: 'A区入库视角' }).first();
      const regionBBtn = page.locator('.td-surface').getByRole('button', { name: 'B区机柜视角' }).first();
      await regionBBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await regionBBtn.click();
      assert.equal(await regionBBtn.getAttribute('aria-pressed'), 'true', 'Region B segmented button should become active (aria-pressed="true")');
      if (await regionABtn.isVisible().catch(() => false)) {
        assert.equal(await regionABtn.getAttribute('aria-pressed'), 'false', 'Region A segmented button should become inactive');
      }
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      // Click projected 3D marker -> triggers focusEntity + highlightEntity + updates DevicePropertyCard
      const agvMarker = page.locator('button.td-spatial-marker:has-text("AGV-01")').first();
      await agvMarker.waitFor({ state: 'visible', timeout: 6_000 });
      await agvMarker.click();

      assert.equal(await agvMarker.getAttribute('aria-pressed'), 'true');
      const rackMarker = page.locator('button.td-spatial-marker:has-text("Rack-01")').first();
      if (await rackMarker.isVisible().catch(() => false)) {
        assert.notEqual(await rackMarker.getAttribute('aria-pressed'), 'true', 'Sibling Rack-01 marker must not be marked selected');
      }

      const propCard = page.locator('.td-spatial-device').first();
      await propCard.waitFor({ state: 'visible', timeout: 5_000 });
      const propText = await propCard.innerText();
      assert.match(propText, /AGV-01/);
      assert.match(propText, /ST-A01|120\s*kg|agv-track/);

      await assertWebGL2Active(page, '.scene-canvas canvas');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('C-T1-03: Layer visibility (SpatialLayerControl), patrol control (PatrolTimeline) & zero fake campus defaults', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-c-t1-03-');
      const setup = buildWarehouseLinkageScene();
      const viewportWidgetId = crypto.randomUUID();
      const layerWidgetId = crypto.randomUUID();
      const patrolWidgetId = crypto.randomUUID();
      const alarmWidgetId = crypto.randomUUID();

      const dash = createMinimalValidDashboard({
        projectId: setup.projectId,
        name: '图层与巡检控制',
        widgets: [
          {
            id: viewportWidgetId,
            type: 'scene-viewport',
            variant: 'default',
            componentVersion: 1,
            name: '联动视窗',
            layout: { x: 420, y: 24, width: 900, height: 640, zIndex: 1, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '图层联动视窗' },
            styleOverrides: {},
            bindings: {}
          },
          {
            id: layerWidgetId,
            type: 'spatial-layer-control',
            variant: 'default',
            componentVersion: 1,
            name: '图层控制',
            layout: { x: 24, y: 24, width: 320, height: 220, zIndex: 2, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: {},
            styleOverrides: {},
            bindings: {}
          },
          {
            id: patrolWidgetId,
            type: 'patrol-timeline',
            variant: 'patrol',
            componentVersion: 1,
            name: '巡检时间控制',
            layout: { x: 24, y: 880, width: 680, height: 110, zIndex: 3, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { start: 0, end: 10000, value: 0, playing: false },
            styleOverrides: {},
            bindings: {}
          },
          {
            id: alarmWidgetId,
            type: 'alarm-list',
            variant: 'default',
            componentVersion: 1,
            name: '告警列表',
            layout: { x: 1400, y: 24, width: 460, height: 320, zIndex: 4, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '仓区告警', state: 'ready', error: '' },
            styleOverrides: {},
            bindings: {}
          }
        ],
        rules: [
          {
            id: crypto.randomUUID(),
            sourceWidgetId: layerWidgetId,
            enabled: true,
            event: 'layerChange',
            actions: [
              {
                type: 'setLayerVisibility',
                folderId: { source: 'event', path: 'value.id' },
                visible: { source: 'event', path: 'value.visible' }
              }
            ]
          },
          {
            id: crypto.randomUUID(),
            sourceWidgetId: patrolWidgetId,
            enabled: true,
            event: 'playingChange',
            actions: [{ type: 'controlPatrol', command: 'start', routeId: setup.patrolId }]
          }
        ]
      });

      await seedDashboardProject(projectDir, { scene: setup.scene, dashboards: [dash] });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterPreview(studio, projectDir);

      await openDashboardHudOrSplit(page, 'HUD');
      await page.locator('[data-testid="dashboard-hud-overlay"], .td-surface').first().waitFor({ state: 'visible', timeout: 6_000 });

      const surface = page.locator('.td-surface').first();
      await surface.waitFor({ state: 'visible', timeout: 6_000 });
      assertNoFakeCampusDefaults(await surface.innerText());

      // Toggle layer visibility checkbox (货架区图层 -> hides Rack-01 in 3D scene & projected markers)
      const rackMarker = page.locator('button.td-spatial-marker:has-text("Rack-01")');
      await rackMarker.first().waitFor({ state: 'visible', timeout: 6_000 });

      const layerCheckbox = page.locator('fieldset.td-spatial-layers input[type="checkbox"]').first();
      await layerCheckbox.waitFor({ state: 'visible', timeout: 6_000 });
      const wasChecked = await layerCheckbox.evaluate((el) => /** @type {HTMLInputElement} */ (el).checked);
      await layerCheckbox.click();
      assert.equal(
        await layerCheckbox.evaluate((el) => /** @type {HTMLInputElement} */ (el).checked),
        !wasChecked
      );
      await page.waitForFunction(
        () => document.querySelectorAll('button.td-spatial-marker').length === 1 &&
          !Array.from(document.querySelectorAll('button.td-spatial-marker')).some((el) => el.textContent?.includes('Rack-01')),
        undefined,
        { timeout: 5_000 }
      );
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      // Start patrol playback via PatrolTimeline -> verify UI state AND 3D host toolbar patrol state
      const patrolBtn = page.locator('.td-spatial-timeline button.td-spatial-button').first();
      await patrolBtn.waitFor({ state: 'visible', timeout: 6_000 });
      const initialPatrolText = (await patrolBtn.innerText()).trim();
      await patrolBtn.click();
      await page.waitForFunction(
        (prev) => {
          const btn = document.querySelector('.td-spatial-timeline button.td-spatial-button');
          return Boolean(btn && btn.textContent?.trim() !== prev);
        },
        initialPatrolText,
        { timeout: 5_000 }
      );
      await page.locator('.scene-toolbar').getByRole('button', { name: '停止巡检' }).waitFor({ state: 'visible', timeout: 5_000 });
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      // Verify saved dashboard JSON on disk has zero fake campus defaults
      const diskDash = await fsPromises.readFile(
        path.join(projectDir, 'dashboards', `${dash.dashboardId}.json`),
        'utf8'
      );
      assertNoFakeCampusDefaults(diskDash);

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('C-T1-04: Structured ExternalQueryEditor & live simulation data flow into Dashboard MetricCard', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-c-t1-04-');
      const setup = buildWarehouseLinkageScene();
      const mqttSourceId = crypto.randomUUID();
      const liveQueryId = crypto.randomUUID();

      const dash = createMinimalValidDashboard({
        projectId: setup.projectId,
        name: '实时仿真遥测大屏',
        sources: [{ id: mqttSourceId, name: '桌面实时源', kind: 'desktop-mqtt' }],
        queries: [
          {
            id: liveQueryId,
            name: '机柜功耗查询',
            sourceId: mqttSourceId,
            shape: 'scalar',
            mode: 'live',
            params: {
              sceneId: setup.sceneId,
              bindingId: setup.rackBindingId,
              deviceId: 'sim-rack-01',
              fieldPath: 'powerKw'
            }
          }
        ],
        widgets: [
          {
            id: crypto.randomUUID(),
            type: 'metric-card',
            variant: 'default',
            componentVersion: 1,
            name: '机柜实时功耗',
            layout: { x: 32, y: 32, width: 340, height: 200, zIndex: 1, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '机柜功耗', unit: 'kW', description: '', value: null, state: 'ready', error: '' },
            styleOverrides: {},
            bindings: { value: { queryId: liveQueryId, fieldPath: 'value' } }
          }
        ]
      });

      await seedDashboardProject(projectDir, { scene: setup.scene, dashboards: [dash] });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterPreview(studio, projectDir);

      // Open Dashboard Studio to inspect ExternalQueryEditor structured controls
      const studioBtn = page.getByRole('button', { name: '大屏组件' }).first();
      await studioBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await studioBtn.click();

      const modeRadio = page.getByRole('radio', { name: '大屏编辑' }).first();
      await modeRadio.waitFor({ state: 'visible', timeout: 6_000 });
      await modeRadio.click();
      await page.locator('.dw-directory-item:has-text("实时仿真遥测大屏")').first().click({ timeout: 8_000 });

      const dataSection = page.locator('details.dw-collapsible:has-text("数据源与查询")').first();
      await dataSection.waitFor({ state: 'visible', timeout: 6_000 });
      const isOpen = await dataSection.evaluate((el) => el.hasAttribute('open'));
      if (!isOpen) await dataSection.locator('summary').first().click();

      const queryPanel = page.locator('.dw-query').first();
      await queryPanel.waitFor({ state: 'visible', timeout: 5_000 });
      // Verify structured picker controls (select MQTT binding & fieldPath) are visible directly, not raw JSON textarea
      await queryPanel.getByText('选择 MQTT 设备绑定').waitFor({ state: 'visible', timeout: 5_000 });
      assert.equal(await queryPanel.locator('> textarea').count(), 0, 'ExternalQueryEditor must use structured pickers instead of top-level raw JSON textarea');

      // Close Studio modal if it opened in modal
      await closeVisibleDialogIfPresent(page);

      // Start scenario simulation in Preview & open HUD overlay
      const simStartBtn = page.getByRole('button', { name: '启动仿真' }).first();
      await simStartBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await simStartBtn.click();

      await openDashboardHudOrSplit(page, 'HUD');

      // Verify MetricCard specifically renders a finite numeric .td-metric-value (not stuck at disconnected / loading / empty)
      const surface = page.locator('.td-surface').first();
      await surface.waitFor({ state: 'visible', timeout: 6_000 });
      await page.waitForFunction(
        () => {
          const surf = document.querySelector('.td-surface');
          const text = surf?.textContent ?? '';
          const metricValEl = surf?.querySelector('.td-metric .td-metric-value strong');
          const rawNum = metricValEl?.textContent?.replace(/,/g, '').trim() ?? '';
          const parsed = rawNum.length > 0 ? Number(rawNum) : Number.NaN;
          return (
            text.includes('机柜功耗') &&
            !text.includes('未提供活动实时会话') &&
            !text.includes('数据加载中') &&
            !text.includes('暂无数据') &&
            Number.isFinite(parsed)
          );
        },
        undefined,
        { timeout: 8_000 }
      );
      assertNoFakeCampusDefaults(await surface.innerText());

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('C-T1-05: All 9 DASHBOARD_THEME_IDS switch across Desktop & Preview (5227) and persist in dashboards/<id>.json', { timeout: 90_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    /** @type {import('../types.d.ts').ServerHandle | null} */
    let server = null;
    /** @type {import('../types.d.ts').PwBrowser | null} */
    let browser = null;
    /** @type {import('../types.d.ts').RuntimeErrorBag} */
    const previewErrors = { pageErrors: [], consoleErrors: [], webglErrors: [], stderrLines: [] };

    try {
      projectDir = await createTempNtfsDir('twin-c-t1-05-');
      const initialDash = createMinimalValidDashboard({ name: '九主题持久化大屏', themeId: 'azure' });
      await seedDashboardProject(projectDir, { dashboards: [initialDash] });

      studio = await launchTwinStudio();
      server = await startPreviewServer();
      const pw = await loadPlaywright();
      browser = await launchBrowser(pw);

      // Part A: Desktop Dashboard Studio 9-theme switching + persistence
      const { page, errors } = studio;
      await studio.stubOpenDialog([projectDir]);
      await page.getByRole('button', { name: '打开项目' }).first().click();
      await page.waitForTimeout(400);

      await page.getByRole('button', { name: '大屏组件' }).first().click();
      await page.getByRole('radio', { name: '大屏编辑' }).first().click();
      await page.locator('.dw-directory-item:has-text("九主题持久化大屏")').first().click();
      await page.locator('.dw-surface').first().waitFor({ state: 'visible', timeout: 8_000 });

      for (const themeId of DASHBOARD_THEME_IDS) {
        await page.locator(`.dw-theme [data-theme-option="${themeId}"]`).click();
        assert.equal(await page.locator('.dw-surface').first().getAttribute('data-dashboard-theme'), themeId);
      }

      // Select titaniumIceBlue and save
      await page.locator('.dw-theme [data-theme-option="titaniumIceBlue"]').click();
      await page.getByRole('button', { name: '保存大屏' }).click();
      await page.waitForFunction(
        () => document.querySelector('.dw-toolbar')?.textContent?.includes('已保存'),
        undefined,
        { timeout: 6_000 }
      );

      const savedDisk = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'dashboards', `${initialDash.dashboardId}.json`), 'utf8')
      );
      assert.equal(savedDisk.appearance.themeId, 'titaniumIceBlue');

      // Reload by closing modal, returning home, reopening project and verifying persisted theme
      await closeVisibleDialogIfPresent(page);

      const leaveWorkspace = page.getByRole('button', { name: /返回场景列表/ }).first();
      if (await leaveWorkspace.isVisible().catch(() => false)) await leaveWorkspace.click();
      const leaveProject = page.getByRole('button', { name: /返回项目工作台/ }).first();
      if (await leaveProject.isVisible().catch(() => false)) await leaveProject.click();

      await studio.stubOpenDialog([projectDir]);
      await page.getByRole('button', { name: '打开项目' }).first().click();
      await page.getByRole('button', { name: '大屏组件' }).first().click();
      await page.getByRole('radio', { name: '大屏编辑' }).first().click();
      await page.locator('.dw-directory-item:has-text("九主题持久化大屏")').first().click();
      assert.equal(await page.locator('.dw-surface').first().getAttribute('data-dashboard-theme'), 'titaniumIceBlue');

      // Part B: Preview server (5227 config) 9-theme switching — runs BEFORE Desktop runtime error assertion
      const previewPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      previewPage.on('pageerror', (err) => previewErrors.pageErrors.push(err?.stack || String(err)));
      previewPage.on('console', (msg) => {
        if (msg.type() === 'error') previewErrors.consoleErrors.push(msg.text());
      });
      await previewPage.goto(`${server.url}/design/liquid-glass/components.html`, { waitUntil: 'domcontentloaded' });
      await previewPage.getByRole('button', { name: '大屏编辑' }).click();
      await previewPage.getByLabel('新建大屏名称').fill('Preview九主题测试');
      await previewPage.getByRole('button', { name: '新建' }).click();
      await previewPage.locator('.dw-surface').first().waitFor({ state: 'visible', timeout: 8_000 });

      for (const themeId of DASHBOARD_THEME_IDS) {
        await previewPage.locator(`.dw-theme [data-theme-option="${themeId}"]`).click();
        assert.equal(
          await previewPage.locator('.dw-surface').first().getAttribute('data-dashboard-theme'),
          themeId
        );
      }

      await assertNoRuntimeErrors(errors, page);
      await assertNoRuntimeErrors(previewErrors, previewPage);
    } finally {
      if (browser) await browser.close().catch(() => {});
      if (server) await server.close().catch(() => {});
      if (studio) await studio.close().catch(() => {});
      if (projectDir) await removeTempDir(projectDir);
    }
  });
});
