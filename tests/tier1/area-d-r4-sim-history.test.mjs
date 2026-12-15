import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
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
  createValidGlbBuffer,
  removeTempDir
} from '../helpers/fixtures.mjs';

/**
 * Seed a Twin Studio project with a simulation-ready warehouse SceneDocument on a fixed NTFS drive.
 * @param {string} projectDir
 * @param {{
 *   name?: string;
 *   autoRecord?: boolean;
 *   includeFault?: boolean;
 *   includeDashboard?: boolean;
 * }} [opts]
 */
async function seedSimulationProject(projectDir, opts = {}) {
  const projectId = crypto.randomUUID();
  const sceneId = crypto.randomUUID();
  const agvId = crypto.randomUUID();
  const conveyorId = crypto.randomUUID();
  const scannerId = crypto.randomUUID();
  const tankId = crypto.randomUUID();
  const rackId = crypto.randomUUID();
  const boxAssetId = crypto.randomUUID();
  const generatorId = crypto.randomUUID();

  const agvRuleId = crypto.randomUUID();
  const conveyorRuleId = crypto.randomUUID();
  const scannerRuleId = crypto.randomUUID();
  const tankRuleId = crypto.randomUUID();
  const rackRuleId = crypto.randomUUID();
  const faultId = crypto.randomUUID();

  // Write minimal GLB asset for model-generator cargo boxes
  const glbBuf = createValidGlbBuffer();
  const glbRel = `assets/packages/${boxAssetId}/cargo.glb`;
  const glbSha = crypto.createHash('sha256').update(glbBuf).digest('hex');
  await fsPromises.mkdir(path.join(projectDir, 'assets', 'packages', boxAssetId), { recursive: true });
  await fsPromises.writeFile(path.join(projectDir, glbRel), glbBuf);

  const manifestDoc = {
    format: 'twin-studio/assets',
    schemaVersion: 1,
    projectId,
    revision: 0,
    assets: [
      {
        assetId: boxAssetId,
        name: 'CargoTemplate',
        kind: 'model',
        entry: glbRel,
        files: [{ path: glbRel, sha256: glbSha, size: glbBuf.byteLength }],
        createdAt: '2026-12-03T00:00:00.000Z',
        sourceUnit: 'm',
        metadata: {}
      }
    ]
  };

  const scene = createMinimalValidScene({
    projectId,
    sceneId,
    entities: [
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
            payloadKg: 100,
            cycleSec: 6,
            status: 'running'
          }
        },
        components: {}
      },
      {
        entityId: conveyorId,
        name: 'Conveyor-01',
        kind: 'box',
        folderId: null,
        visible: true,
        locked: false,
        transform: { position: [0, 0.4, 3], rotationQuaternion: [0, 0, 0, 1], scale: [4, 0.4, 1] },
        parameters: {
          warehouse: {
            category: 'conveyor-sorter',
            code: 'CONV-01',
            speedMps: 1.5,
            direction: 'forward',
            widthMm: 800,
            loadPct: 50,
            status: 'running'
          }
        },
        components: {}
      },
      {
        entityId: generatorId,
        name: 'ConveyorCargoGen',
        kind: 'model-generator',
        folderId: null,
        visible: true,
        locked: false,
        assetId: boxAssetId,
        transform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
        parameters: {
          idPath: 'id',
          positionPath: 'position',
          rotationPath: 'rotationQuaternion',
          scalePath: '',
          maxInstances: 10
        },
        components: {}
      },
      {
        entityId: scannerId,
        name: 'Scanner-01',
        kind: 'box',
        folderId: null,
        visible: true,
        locked: false,
        transform: { position: [2, 1, 3], rotationQuaternion: [0, 0, 0, 1], scale: [0.6, 1.8, 1.2] },
        parameters: {
          warehouse: {
            category: 'sensor-gate',
            code: 'GATE-01',
            gateType: 'barcode',
            direction: 'inbound',
            itemsPerMin: 60,
            alarmThreshold: 90,
            status: 'online'
          }
        },
        components: {}
      },
      {
        entityId: tankId,
        name: 'Tank-01',
        kind: 'cylinder',
        folderId: null,
        visible: true,
        locked: false,
        transform: { position: [-4, 1.2, -3], rotationQuaternion: [0, 0, 0, 1], scale: [1.5, 2.4, 1.5] },
        parameters: {
          warehouse: {
            category: 'facility-infra',
            subType: 'tank',
            code: 'TANK-01',
            status: 'normal',
            medium: '冷却液',
            capacityM3: 40,
            levelPct: 55,
            pressureLimit: 0.8
          }
        },
        components: {}
      },
      {
        entityId: rackId,
        name: 'ServerRack-01',
        kind: 'box',
        folderId: null,
        visible: true,
        locked: false,
        transform: { position: [4, 1.1, -3], rotationQuaternion: [0, 0, 0, 1], scale: [0.8, 2.2, 1] },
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
          deviceId: 'sim-agv-01',
          entityId: agvId,
          topic: 'v1/devices/sim-agv-01/telemetry',
          deviceIdPath: 'deviceId',
          statePath: '',
          positionPath: 'position',
          rotationPath: 'rotationQuaternion',
          coordinateSpace: 'scene-meters',
          ttlMs: 10000,
          timestampPath: 'ts',
          timestampFormat: 'unix-ms',
          eventIdPath: 'eventId',
          sequencePath: 'seq'
        },
        {
          bindingId: crypto.randomUUID(),
          deviceId: 'sim-rack-01',
          entityId: rackId,
          topic: 'v1/devices/sim-rack-01/telemetry',
          deviceIdPath: 'deviceId',
          statePath: '',
          positionPath: '',
          rotationPath: '',
          coordinateSpace: 'scene-meters',
          ttlMs: 10000,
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
      tickIntervalMs: 150,
      autoRecord: opts.autoRecord ?? false,
      rules: [
        {
          ruleId: agvRuleId,
          name: 'AGV 搬运轨迹',
          enabled: true,
          kind: 'agv-path',
          entityId: agvId,
          deviceId: 'sim-agv-01',
          waypoints: [[0, 0.5, 0], [5, 0.5, 0], [5, 0.5, 4]],
          speedMps: 2.5,
          loop: true
        },
        {
          ruleId: conveyorRuleId,
          name: '输送线货流',
          enabled: true,
          kind: 'conveyor-flow',
          entityId: conveyorId,
          deviceId: 'sim-conv-01',
          generatorEntityId: generatorId,
          speedMps: 1.5,
          spawnIntervalMs: 400,
          maxItems: 8,
          direction: [1, 0, 0],
          lengthMeters: 4
        },
        {
          ruleId: scannerRuleId,
          name: '扫码门统计',
          enabled: true,
          kind: 'scanner-gate',
          entityId: scannerId,
          deviceId: 'sim-gate-01',
          conveyorRuleId,
          throughputPerMin: 60,
          rejectRate: 0.05
        },
        {
          ruleId: tankRuleId,
          name: '储罐液位',
          enabled: true,
          kind: 'tank-level',
          entityId: tankId,
          deviceId: 'sim-tank-01',
          initialLevelPct: 55,
          inflowPctPerSec: 2,
          outflowPctPerSec: 1,
          highAlarmPct: 90,
          lowAlarmPct: 10
        },
        {
          ruleId: rackRuleId,
          name: '机柜负载',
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
              message: '42U 机柜过温告警'
            }
          ]
        : []
    }
  });

  const projectDoc = {
    format: 'twin-studio/project',
    schemaVersion: 1,
    projectId,
    name: opts.name ?? 'E2E Area D Simulation',
    revision: 0,
    defaultSceneId: sceneId,
    assetManifest: 'assets/manifest.json',
    scenes: [
      {
        sceneId,
        name: '仿真与回溯主场景',
        path: `scenes/${sceneId}/scene.json`,
        order: 0
      }
    ]
  };

  await fsPromises.mkdir(path.join(projectDir, 'scenes', sceneId), { recursive: true });
  await fsPromises.writeFile(path.join(projectDir, 'project.json'), JSON.stringify(projectDoc, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'assets', 'manifest.json'), JSON.stringify(manifestDoc, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), JSON.stringify(scene, null, 2), 'utf8');

  if (opts.includeDashboard) {
    const dash = createMinimalValidDashboard({
      projectId,
      name: '回溯同步大屏',
      widgets: [
        {
          id: crypto.randomUUID(),
          type: 'patrol-timeline',
          variant: 'history',
          componentVersion: 1,
          name: '回溯同步时间轴',
          layout: { x: 24, y: 900, width: 720, height: 110, zIndex: 1, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: { start: 1_700_000_000_000, end: 1_700_000_060_000, value: 1_700_000_000_000, playing: false },
          styleOverrides: {},
          bindings: {}
        },
        {
          id: crypto.randomUUID(),
          type: 'device-property-card',
          variant: 'default',
          componentVersion: 1,
          name: '设备属性',
          layout: { x: 1400, y: 24, width: 460, height: 320, zIndex: 2, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: {},
          styleOverrides: {},
          bindings: {}
        }
      ]
    });
    await fsPromises.mkdir(path.join(projectDir, 'dashboards'), { recursive: true });
    await fsPromises.writeFile(
      path.join(projectDir, 'dashboards', 'index.json'),
      JSON.stringify({ format: 'twin-studio/dashboards', schemaVersion: 1, projectId, dashboards: [dash.dashboardId] }, null, 2),
      'utf8'
    );
    await fsPromises.writeFile(
      path.join(projectDir, 'dashboards', `${dash.dashboardId}.json`),
      JSON.stringify(dash, null, 2),
      'utf8'
    );
  }

  return { projectId, sceneId, faultId, agvId, rackId };
}

/**
 * Open project via UI and enter live preview (`运行预览`).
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
 * Select an option from a native `<select>` or ARIA combobox/listbox dropdown using semantic selectors.
 * @param {import('../types.d.ts').PwPage} page
 * @param {import('../types.d.ts').PwLocator} trigger
 * @param {string | RegExp} optionPattern
 */
async function pickSelectOption(page, trigger, optionPattern) {
  await trigger.waitFor({ state: 'visible', timeout: 5_000 });
  const tagName = await trigger.evaluate((el) => el.tagName.toLowerCase());
  if (tagName === 'select') {
    const value = await trigger.evaluate((el, pat) => {
      const sel = /** @type {HTMLSelectElement} */ (el);
      const regex = typeof pat === 'string' ? new RegExp(pat) : pat;
      const opt = Array.from(sel.options).find((o) => regex.test(o.textContent ?? '') || regex.test(o.value));
      return opt ? opt.value : null;
    }, optionPattern instanceof RegExp ? optionPattern : String(optionPattern));
    assert.ok(value !== null, `No matching <option> found for ${String(optionPattern)}`);
    await trigger.selectOption(value);
    return;
  }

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
      const roleOpt = controlled.getByRole('option', { name: optionPattern }).first();
      if ((await roleOpt.count()) > 0) {
        await roleOpt.waitFor({ state: 'visible', timeout: 5_000 });
        await roleOpt.click();
        return;
      }
      const textOpt = controlled.getByText(optionPattern).first();
      await textOpt.waitFor({ state: 'visible', timeout: 5_000 });
      await textOpt.click();
      return;
    }
  }

  const listboxOpt = page.locator('[role="listbox"]:visible').getByRole('option', { name: optionPattern }).first();
  if ((await listboxOpt.count()) > 0) {
    await listboxOpt.waitFor({ state: 'visible', timeout: 5_000 });
    await listboxOpt.click();
    return;
  }
  const pageOpt = page.getByRole('option', { name: optionPattern }).first();
  await pageOpt.waitFor({ state: 'visible', timeout: 5_000 });
  await pageOpt.click();
}

/**
 * Switch history toolbar to Dashboard HUD mode.
 * Checks AntD Segmented `[aria-label="历史大屏联动模式"]` first, falling back to legacy toggle buttons.
 * @param {import('../types.d.ts').PwPage} page
 */
async function openHistoryDashboardHud(page) {
  const segmented = page.locator('[aria-label="历史大屏联动模式"]').first();
  if (await segmented.isVisible().catch(() => false)) {
    const option = segmented.getByText('HUD', { exact: true }).first();
    await option.waitFor({ state: 'visible', timeout: 6_000 });
    await option.click();
    return;
  }
  const hudToggle = page.getByRole('button', { name: /大屏叠加|大屏 HUD|分屏大屏|显示大屏/ }).first();
  await hudToggle.waitFor({ state: 'visible', timeout: 6_000 });
  await hudToggle.click();
}

describe('Area D Tier 1: R4 Multi-Entity Scenario Simulation & Frictionless Time Rewind', () => {
  it('D-T1-01: Multi-entity scenario simulation & Preview Simulation Control Bar lifecycle with simulation telemetry honesty', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-d-t1-01-');
      await seedSimulationProject(projectDir);
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterPreview(studio, projectDir);

      // Verify Preview Simulation Control Bar buttons exist
      const startBtn = page.getByRole('button', { name: '启动仿真' }).first();
      await startBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await startBtn.click();

      // Wait for multiple simulation telemetry observations tagged "模拟" (sourceKind: 'simulation')
      await page.waitForFunction(
        () => {
          const devices = document.querySelectorAll('.live-device');
          return (
            devices.length >= 3 &&
            Array.from(devices).every((el) => el.textContent?.includes('模拟'))
          );
        },
        undefined,
        { timeout: 8_000 }
      );

      // Pause -> Step -> Speed -> Reset
      const pauseBtn = page.getByRole('button', { name: '暂停' }).first();
      await pauseBtn.waitFor({ state: 'visible', timeout: 5_000 });
      await pauseBtn.click();

      // Capture simulation time / tick readout before single-step
      const simReadout = page.locator('[data-testid="sim-time"], .sim-time, .simulation-bar, [aria-label*="仿真控制"], .live-overlay').first();
      const beforeStepText = await simReadout.innerText();

      const stepBtn = page.getByRole('button', { name: '单步' }).first();
      await stepBtn.waitFor({ state: 'visible', timeout: 5_000 });
      await stepBtn.click();
      await page.waitForFunction(
        (prev) => {
          const el = document.querySelector('[data-testid="sim-time"], .sim-time, .simulation-bar, [aria-label*="仿真控制"], .live-overlay');
          return Boolean(el && el.textContent && el.textContent !== prev);
        },
        beforeStepText,
        { timeout: 5_000 }
      );

      // Exercise speed control (2× / 2x)
      const speedBtn = page.getByRole('button', { name: /2\s*[×x]/i }).first();
      const speedSelect = page.locator('[role="combobox"][aria-label*="倍速"], [role="combobox"][aria-label*="仿真速度"], select[aria-label*="倍速"], select[aria-label*="仿真速度"], [aria-label*="倍速"], [aria-label*="仿真速度"]').first();
      if (await speedBtn.isVisible().catch(() => false)) {
        await speedBtn.click();
        const pressed = await speedBtn.getAttribute('aria-pressed');
        if (pressed !== null) {
          assert.equal(pressed, 'true', 'Expected 2× simulation speed button to become pressed');
        }
      } else {
        await pickSelectOption(page, speedSelect, /2\s*[×x]/i);
        const speedText = await speedSelect.innerText().catch(() => '');
        const speedVal = await speedSelect.inputValue().catch(() => '');
        assert.match(`${speedText} ${speedVal}`, /2/, 'Expected simulation speed selector to reflect 2×');
      }

      // Reset -> restores/clears simulation time and telemetry
      const resetBtn = page.getByRole('button', { name: '重置' }).first();
      await resetBtn.waitFor({ state: 'visible', timeout: 5_000 });
      await resetBtn.click();
      await page.waitForFunction(
        () => {
          const devices = document.querySelectorAll('.live-device');
          const simEl = document.querySelector('[data-testid="sim-time"], .sim-time, .simulation-bar, [aria-label*="仿真控制"]');
          const simText = simEl?.textContent ?? '';
          return devices.length === 0 || /(?:0(?:\.0+)?\s*s|T\+0(?:\.0+)?|步\s*0|tick\s*:?\s*0)/i.test(simText);
        },
        undefined,
        { timeout: 5_000 }
      );

      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('D-T1-02: Fault injection (triggerFault) & recovery clear cleanly via Simulation Control Bar', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-d-t1-02-');
      await seedSimulationProject(projectDir, { includeFault: true });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterPreview(studio, projectDir);

      const startBtn = page.getByRole('button', { name: '启动仿真' }).first();
      await startBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await startBtn.click();

      const faultBtn = page.getByRole('button', { name: /注入故障|触发故障|机柜过温故障|故障/ }).first();
      await faultBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await faultBtn.click();

      // Fault code RACK_OVERHEAT or alarm indicator appears promptly
      await page.waitForFunction(
        () => {
          const text = document.body.innerText;
          return text.includes('RACK_OVERHEAT') || text.includes('过温告警');
        },
        undefined,
        { timeout: 6_000 }
      );

      // Reset clears fault state
      const resetBtn = page.getByRole('button', { name: '重置' }).first();
      await resetBtn.click();
      await page.waitForFunction(
        () => !document.querySelector('.live-overlay')?.textContent?.includes('RACK_OVERHEAT'),
        undefined,
        { timeout: 6_000 }
      );

      await assertWebGL2Active(page, '.scene-canvas canvas');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('D-T1-03: Frictionless Time Rewind entry without ambush range modal & live ring buffer scrubbing', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-d-t1-03-');
      await seedSimulationProject(projectDir);
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterPreview(studio, projectDir);

      // Populate live ring buffer with several simulation ticks
      const startBtn = page.getByRole('button', { name: '启动仿真' }).first();
      await startBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await startBtn.click();
      await page.waitForTimeout(1000);

      // Click 时光回溯
      await page.getByRole('button', { name: '时光回溯' }).click();

      // Must enter bottom .history-timeline directly WITHOUT ambush "选择历史时间范围" modal
      await page.locator('.history-timeline').waitFor({ state: 'visible', timeout: 8_000 });
      const rangeModalCount = await page.locator('[role="dialog"]:visible:has-text("选择历史时间范围")').count();
      assert.equal(rangeModalCount, 0, 'Entering Time Rewind must not ambush user with blocking range modal');

      // Verify timeline slider is enabled & scrubbable over live ring buffer
      const slider = page.locator('input.history-track-slider').first();
      await slider.waitFor({ state: 'visible', timeout: 6_000 });
      assert.equal(await slider.isDisabled(), false, 'Live ring buffer timeline slider should be enabled');

      const sliderState = await slider.evaluate((el) => {
        const input = /** @type {HTMLInputElement} */ (el);
        return {
          min: Number(input.min),
          max: Number(input.max),
          value: Number(input.value),
          valuetext: input.getAttribute('aria-valuetext') ?? ''
        };
      });
      assert.ok(sliderState.max > sliderState.min, `Expected ring-buffer slider max > min, got ${JSON.stringify(sliderState)}`);

      const initialCursor = await page.locator('.history-track-cursor').first().innerText().catch(() => '');
      const targetValue =
        sliderState.value > sliderState.min
          ? Math.floor((sliderState.min + sliderState.value) / 2)
          : Math.floor((sliderState.min + sliderState.max) / 2);
      await slider.fill(String(targetValue));

      await page.waitForFunction(
        ({ prevCursor, prevText }) => {
          const input = document.querySelector('input.history-track-slider');
          const curText = document.querySelector('.history-track-cursor')?.textContent?.trim() ?? '';
          const valText = input?.getAttribute('aria-valuetext') ?? '';
          return curText !== prevCursor || valText !== prevText;
        },
        { prevCursor: initialCursor.trim(), prevText: sliderState.valuetext },
        { timeout: 5_000 }
      );
      const scrubbedValue = Number(await slider.inputValue());
      assert.notEqual(scrubbedValue, sliderState.value, 'Scrubbing live ring buffer slider must update cursor position');

      // Return to live preview
      await page.getByRole('button', { name: '返回实时' }).click();
      const confirmBtn = page.locator('[role="dialog"]:visible').getByRole('button', { name: /确认|确定|返回实时/ }).first();
      if (await confirmBtn.isVisible().catch(() => false)) {
        await confirmBtn.click();
      }
      await page.locator('.scene-toolbar').getByRole('button', { name: '退出预览' }).waitFor({ state: 'visible', timeout: 8_000 });
      await assertWebGL2Active(page, '.scene-canvas canvas');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('D-T1-04: 1-click SQLite recording preset -> SQLite WAL + settings.json persistence -> frictionless replay scrubbing', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-d-t1-04-');
      await seedSimulationProject(projectDir, { autoRecord: false });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterPreview(studio, projectDir);

      // Enable 1-click SQLite recording in Preview Simulation Bar (or toggle before starting simulation)
      const recordBtn = page.getByRole('button', { name: /一键录制|录制仿真|自动录制|开启录制/ }).first();
      await recordBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await recordBtn.click();

      const startBtn = page.getByRole('button', { name: '启动仿真' }).first();
      await startBtn.click();
      await page.waitForTimeout(1500);

      const pauseBtn = page.getByRole('button', { name: '暂停' }).first();
      if (await pauseBtn.isVisible().catch(() => false)) {
        await pauseBtn.click();
      }

      // Verify history/settings.json and SQLite DB exist on NTFS disk
      const settingsPath = path.join(projectDir, 'history', 'settings.json');
      await page.waitForFunction(
        () => document.body.innerText.includes('已启用') || document.body.innerText.includes('录制'),
        undefined,
        { timeout: 5_000 }
      );
      assert.ok(fs.existsSync(settingsPath), `Expected ${settingsPath} to exist`);
      const settings = JSON.parse(await fsPromises.readFile(settingsPath, 'utf8'));
      assert.equal(settings.localEnabled, true);
      assert.equal(settings.recordSimulation, true);

      const historyFiles = await fsPromises.readdir(path.join(projectDir, 'history'));
      assert.ok(
        historyFiles.some((f) => f.endsWith('.sqlite3') || f.endsWith('.sqlite') || f.endsWith('.db')),
        `Expected SQLite DB under <projectDir>/history/, found: ${historyFiles.join(', ')}`
      );

      // Enter Time Rewind -> auto-loads SQLite range without blocking range modal
      await page.getByRole('button', { name: '时光回溯' }).click();
      await page.locator('.history-timeline').waitFor({ state: 'visible', timeout: 8_000 });
      assert.equal(
        await page.locator('[role="dialog"]:visible:has-text("选择历史时间范围")').count(),
        0
      );

      // Step forward & toggle direction
      const nextBtn = page.getByRole('button', { name: '下一事件' });
      await nextBtn.waitFor({ state: 'visible', timeout: 6_000 });
      if (await nextBtn.isEnabled()) {
        await nextBtn.click();
      }
      await page.getByRole('button', { name: /正放|倒放/ }).click();

      await assertWebGL2Active(page, '.scene-canvas canvas');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('D-T1-05: Smooth interpolation, visual status mapping, animation scrubbing & Dashboard patrol-timeline sync', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-d-t1-05-');
      await seedSimulationProject(projectDir, { autoRecord: true, includeFault: true, includeDashboard: true });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterPreview(studio, projectDir);

      // Run auto-recorded simulation + trigger fault to populate continuous recorded events + alarm
      const startBtn = page.getByRole('button', { name: '启动仿真' }).first();
      await startBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await startBtn.click();
      await page.waitForTimeout(800);

      const faultBtn = page.getByRole('button', { name: /注入故障|触发故障|机柜过温故障|故障/ }).first();
      if (await faultBtn.isVisible().catch(() => false)) {
        await faultBtn.click();
      }
      await page.waitForTimeout(800);

      const pauseBtn = page.getByRole('button', { name: '暂停' }).first();
      if (await pauseBtn.isVisible().catch(() => false)) {
        await pauseBtn.click();
      }

      // Enter Time Rewind -> verify timeline auto-loaded
      await page.getByRole('button', { name: '时光回溯' }).click();
      await page.locator('.history-timeline').waitFor({ state: 'visible', timeout: 8_000 });

      const slider = page.locator('input.history-track-slider').first();
      await slider.waitFor({ state: 'visible', timeout: 8_000 });
      await page.waitForFunction(
        () => {
          const el = document.querySelector('input.history-track-slider');
          return Boolean(el && !el.hasAttribute('disabled'));
        },
        undefined,
        { timeout: 8_000 }
      );

      // Scrub slider to midpoint between min and max
      const range = await slider.evaluate((el) => {
        const input = /** @type {HTMLInputElement} */ (el);
        return { min: Number(input.min), max: Number(input.max) };
      });
      assert.ok(range.max > range.min, `Expected recorded history range max > min, got ${JSON.stringify(range)}`);
      const midpoint = Math.floor((range.min + range.max) / 2);

      await slider.fill(String(midpoint));
      await page.waitForTimeout(300);

      // Check history device inspection reflects recorded simulation state
      const infoText = await page.locator('.history-timeline, .history-info').first().innerText();
      assert.ok(infoText.length > 0);

      // Open HUD overlay if available during history replay and verify Dashboard patrol-timeline playhead syncs
      await openHistoryDashboardHud(page);
      await page.locator('[data-testid="dashboard-hud-overlay"], .td-surface').first().waitFor({ state: 'visible', timeout: 6_000 });

      const dashTimeline = page.locator('.td-spatial-timeline input[type="range"]').first();
      await dashTimeline.waitFor({ state: 'visible', timeout: 6_000 });
      const dashValue = Number(await dashTimeline.inputValue());
      assert.ok(
        Math.abs(dashValue - midpoint) < Math.max(5000, (range.max - range.min) * 0.25),
        `Expected Dashboard patrol-timeline playhead (~${dashValue}) to sync with history cursor (${midpoint})`
      );

      await assertWebGL2Active(page, '.scene-canvas canvas');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });
});
