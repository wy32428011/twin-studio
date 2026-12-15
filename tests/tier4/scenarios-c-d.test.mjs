import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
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
  removeTempDir
} from '../helpers/fixtures.mjs';

/**
 * Wait until the 3D editor viewport canvas is rendered and interactive.
 * @param {import('../types.d.ts').PwPage} page
 * @param {number} [timeoutMs]
 */
async function waitForEditorReady(page, timeoutMs = 15_000) {
  await page.locator('[aria-label="三维场景视口"]').waitFor({ state: 'visible', timeout: timeoutMs });
  await page.waitForFunction(() => {
    const canvas = document.querySelector('[aria-label="三维场景视口"] canvas');
    return (
      canvas instanceof HTMLCanvasElement &&
      canvas.width > 0 &&
      canvas.height > 0 &&
      !document.querySelector('.viewport-loading')
    );
  }, undefined, { timeout: timeoutMs });
}

/**
 * Open an existing project directory and enter the default/first scene in editor.
 * @param {import('../types.d.ts').TwinStudioHandle} studio
 * @param {string} projectDir
 */
async function openProjectAndEnterEditor(studio, projectDir) {
  const { page } = studio;
  await studio.stubOpenDialog([projectDir]);
  await page.getByRole('button', { name: '打开项目' }).first().click();

  await page.waitForFunction(() => {
    return Boolean(
      document.querySelector('[aria-label="三维场景视口"]') ||
        Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.includes('进入场景'))
    );
  }, undefined, { timeout: 15_000 });

  if (!(await page.locator('[aria-label="三维场景视口"]').isVisible())) {
    const enterBtn = page.getByRole('button', { name: '进入场景' }).first();
    await enterBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await enterBtn.click();
  }
  await waitForEditorReady(page);
}

/**
 * Activate Dashboard HUD mode in Preview/History (`<Segmented aria-label="大屏联动模式">` `'HUD'` or legacy button fallback).
 * @param {import('../types.d.ts').PwPage} page
 */
async function openDashboardHud(page) {
  const segRadio = page.locator('.dashboard-mode-control').getByRole('radio', { name: 'HUD' }).first();
  if (await segRadio.isVisible().catch(() => false)) {
    await segRadio.click();
    return;
  }
  const segText = page.locator('.dashboard-mode-control').getByText('HUD').first();
  if (await segText.isVisible().catch(() => false)) {
    await segText.click();
    return;
  }
  const legacyBtn = page.getByRole('button', { name: /大屏叠加|大屏 HUD/ }).first();
  await legacyBtn.waitFor({ state: 'visible', timeout: 6_000 });
  await legacyBtn.click();
}

/**
 * Ensure scenario simulation is running in Preview without racing against `useRealtime` auto-start.
 * @param {import('../types.d.ts').PwPage} page
 */
async function ensureSimulationRunning(page) {
  const simBar = page.locator('[aria-label="仿真控制条"]').first();
  await simBar.waitFor({ state: 'visible', timeout: 8_000 });
  await page.waitForFunction(() => {
    const bar = document.querySelector('[aria-label="仿真控制条"]');
    if (!bar) return false;
    const text = bar.textContent ?? '';
    if (text.includes('仿真运行中')) return true;
    return Array.from(bar.querySelectorAll('button')).some((b) =>
      /^(启动仿真|继续|开始仿真)$/.test((b.textContent ?? '').trim())
    );
  }, undefined, { timeout: 2_500 }).catch(() => {});
  await simBar.getByText('仿真运行中').waitFor({ state: 'visible', timeout: 2_500 }).catch(() => {});
  const alreadyRunning = await simBar.evaluate((el) => {
    const text = el.textContent ?? '';
    return text.includes('仿真运行中') || Array.from(el.querySelectorAll('button')).some((b) => (b.textContent ?? '').trim() === '暂停');
  });
  if (!alreadyRunning) {
    const startBtn = simBar.getByRole('button', { name: /启动仿真|继续|开始仿真/ }).first();
    if (await startBtn.isVisible().catch(() => false)) {
      try {
        await startBtn.click({ timeout: 5_000 });
      } catch (err) {
        const transitioned = await simBar.evaluate((el) => (el.textContent ?? '').includes('仿真运行中')).catch(() => false);
        if (!transitioned) throw err;
      }
    }
  }
  await simBar.getByText('仿真运行中').waitFor({ state: 'visible', timeout: 8_000 });
}

/**
 * Open the `SimulationBar` fault injection dropdown and click the matching `[role="menuitem"]`.
 * @param {import('../types.d.ts').PwPage} page
 * @param {RegExp} [itemPattern]
 */
async function clickSimulationFaultMenuItem(page, itemPattern = /注入故障|E-JAM|E-SCAN-JAM|E-CONV-JAM|E-OVERHEAT|FAULT_/i) {
  const simBar = page.locator('[aria-label="仿真控制条"]').first();
  const dropdownBtn = simBar.getByRole('button', { name: /故障注入/ }).first();
  await dropdownBtn.waitFor({ state: 'visible', timeout: 6_000 });
  await dropdownBtn.click();
  const menu = page.locator('[role="menu"]:visible').last();
  await menu.waitFor({ state: 'visible', timeout: 6_000 });
  const menuItem = menu.getByRole('menuitem', { name: itemPattern }).first();
  await menuItem.waitFor({ state: 'visible', timeout: 6_000 });
  await menuItem.click();
  await menu.waitFor({ state: 'hidden', timeout: 4_000 }).catch(() => {});
}

/**
 * Ensure local SQLite recording is active in Preview (`SQLite 录制中` tag or `历史设置` fallback).
 * @param {import('../types.d.ts').PwPage} page
 */
async function ensureSqliteRecordingActive(page) {
  const simBar = page.locator('[aria-label="仿真控制条"]').first();
  await simBar.waitFor({ state: 'visible', timeout: 8_000 });
  const activeTag = simBar.getByText('SQLite 录制中').first();
  await activeTag.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => {});
  if (await activeTag.isVisible().catch(() => false)) {
    return;
  }
  await page.getByRole('button', { name: '历史设置' }).first().click();
  const dialog = page.getByRole('dialog').last();
  await dialog.waitFor({ state: 'visible', timeout: 6_000 });
  const localSwitch = dialog.locator('[aria-labelledby="history-local-label"]').first();
  if ((await localSwitch.getAttribute('aria-checked')) !== 'true') {
    await localSwitch.click();
  }
  const simSwitch = dialog.locator('[aria-labelledby="history-simulation-label"]').first();
  if ((await simSwitch.getAttribute('aria-checked')) !== 'true') {
    await simSwitch.click();
  }
  const saveBtn = dialog.getByRole('button', { name: '保存设置' }).first();
  await page.waitForFunction(() => {
    const dlg = Array.from(document.querySelectorAll('[role="dialog"]')).pop();
    const btn = dlg ? Array.from(dlg.querySelectorAll('button')).find((b) => b.textContent?.includes('保存设置')) : null;
    return Boolean(btn && !btn.disabled);
  }, undefined, { timeout: 8_000 });
  await saveBtn.click();
  await dialog.waitFor({ state: 'hidden', timeout: 6_000 }).catch(() => {});
  await activeTag.waitFor({ state: 'visible', timeout: 8_000 });
}

/**
 * Seed a project directory on NTFS disk with scenes and optional dashboards.
 * @param {string} projectDir
 * @param {{
 *   projectName: string;
 *   scenes: Array<{ name: string; scene: Record<string, any> }>;
 *   dashboards?: Array<Record<string, any>>;
 * }} opts
 */
async function seedProjectOnDisk(projectDir, opts) {
  const projectId = opts.scenes[0].scene.projectId;
  const sceneSummaries = opts.scenes.map((item, idx) => ({
    sceneId: item.scene.sceneId,
    name: item.name,
    path: `scenes/${item.scene.sceneId}/scene.json`,
    order: idx
  }));
  const projectDoc = {
    format: 'twin-studio/project',
    schemaVersion: 1,
    projectId,
    name: opts.projectName,
    revision: 0,
    defaultSceneId: sceneSummaries[0].sceneId,
    assetManifest: 'assets/manifest.json',
    scenes: sceneSummaries
  };
  await fsPromises.mkdir(path.join(projectDir, 'assets', 'packages'), { recursive: true });
  await fsPromises.mkdir(path.join(projectDir, 'scenes'), { recursive: true });
  await fsPromises.writeFile(path.join(projectDir, 'project.json'), JSON.stringify(projectDoc, null, 2), 'utf8');
  await fsPromises.writeFile(
    path.join(projectDir, 'assets', 'manifest.json'),
    JSON.stringify({ format: 'twin-studio/assets', schemaVersion: 1, projectId, revision: 0, assets: [] }, null, 2),
    'utf8'
  );
  for (const item of opts.scenes) {
    const sDir = path.join(projectDir, 'scenes', item.scene.sceneId);
    await fsPromises.mkdir(sDir, { recursive: true });
    await fsPromises.writeFile(path.join(sDir, 'scene.json'), JSON.stringify(item.scene, null, 2), 'utf8');
  }
  if (opts.dashboards && opts.dashboards.length > 0) {
    const dashDir = path.join(projectDir, 'dashboards');
    await fsPromises.mkdir(dashDir, { recursive: true });
    const ids = [];
    for (const d of opts.dashboards) {
      /** @type {Record<string, any>} */
      const normalized = { ...d, projectId };
      ids.push(normalized.dashboardId);
      await fsPromises.writeFile(path.join(dashDir, `${normalized.dashboardId}.json`), JSON.stringify(normalized, null, 2), 'utf8');
    }
    await fsPromises.writeFile(
      path.join(dashDir, 'index.json'),
      JSON.stringify({ format: 'twin-studio/dashboards', schemaVersion: 1, projectId, dashboards: ids }, null, 2),
      'utf8'
    );
  }
}

describe('Tier 4 Scenarios C & D: Dashboard Command Center, Fault Triage & Simulation/Time Rewind', () => {
  it('C-T4-01: Warehouse Operations Command Center (HUD Overlay -> spatial-layer-control -> scene-markers -> Live Simulation KPI Feed)', { timeout: 120_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t4-c01-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const receiveFolderId = crypto.randomUUID();
    const sortFolderId = crypto.randomUUID();
    const scannerId = crypto.randomUUID();
    const conveyorId = crypto.randomUUID();
    const bindingScannerId = crypto.randomUUID();

    const scene = createMinimalValidScene({
      projectId,
      sceneId,
      folders: [
        { folderId: receiveFolderId, name: '收货区', parentFolderId: null, visible: true, locked: false },
        { folderId: sortFolderId, name: '分拣区', parentFolderId: null, visible: true, locked: false }
      ],
      entities: [
        {
          entityId: scannerId,
          name: '收货扫描门-01',
          kind: 'box',
          folderId: receiveFolderId,
          visible: true,
          locked: false,
          transform: { position: [-4, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1.2, 2, 1.2] },
          parameters: {
            warehouse: {
              category: 'sensor-gate',
              code: 'GATE-C01',
              gateType: 'barcode',
              direction: 'inbound',
              itemsPerMin: 95,
              alarmThreshold: 150,
              status: 'online'
            }
          },
          components: {}
        },
        {
          entityId: conveyorId,
          name: '分拣主线-01',
          kind: 'box',
          folderId: sortFolderId,
          visible: true,
          locked: false,
          transform: { position: [3, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [4, 0.6, 1.2] },
          parameters: {
            warehouse: {
              category: 'conveyor-sorter',
              code: 'CONV-C01',
              speedMps: 1.6,
              direction: 'forward',
              widthMm: 900,
              loadPct: 72,
              status: 'running'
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
            bindingId: bindingScannerId,
            deviceId: 'DEV-GATE-C01',
            entityId: scannerId,
            topic: 'v1/devices/DEV-GATE-C01/telemetry',
            deviceIdPath: 'deviceId',
            statePath: 'state',
            positionPath: '',
            rotationPath: '',
            coordinateSpace: 'scene-meters',
            ttlMs: 10_000,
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
        tickIntervalMs: 250,
        autoRecord: false,
        rules: [
          {
            ruleId: crypto.randomUUID(),
            name: '扫描门吞吐',
            enabled: true,
            kind: 'scanner-gate',
            entityId: scannerId,
            deviceId: 'DEV-GATE-C01',
            throughputPerMin: 95,
            rejectRate: 0.02
          },
          {
            ruleId: crypto.randomUUID(),
            name: '分拣线流转',
            enabled: true,
            kind: 'conveyor-flow',
            entityId: conveyorId,
            deviceId: 'DEV-CONV-C01',
            speedMps: 1.6,
            spawnIntervalMs: 500,
            maxItems: 12
          }
        ],
        faults: []
      }
    });

    await seedProjectOnDisk(projectDir, { projectName: 'CommandCenter-C01', scenes: [{ name: '仓储总控区', scene }] });
    const studio = await launchTwinStudio();

    try {
      await openProjectAndEnterEditor(studio, projectDir);

      // Open Dashboard studio to author structured ExternalQueryEditor binding & Warehouse Preset
      const dashTrigger = studio.page.getByRole('button', { name: /大屏叠加|大屏 HUD|大屏组件/ }).first();
      await dashTrigger.click();
      if (await studio.page.getByRole('button', { name: '进入编排模式' }).isVisible()) {
        await studio.page.getByRole('button', { name: '进入编排模式' }).click();
      }
      if (await studio.page.getByText('大屏编辑').first().isVisible()) {
        await studio.page.getByText('大屏编辑').first().click();
      }

      await studio.page.getByLabel('新建大屏名称').fill('仓储指挥大屏');
      await studio.page.getByRole('button', { name: '新建', exact: true }).click();
      await studio.page.getByRole('button', { name: '+ 仓储孪生预设' }).click();

      // Verify structured ExternalQueryEditor (desktop-mqtt live source uses structured picker, not raw JSON textarea)
      const dsSummary = studio.page.locator('details.dw-collapsible summary').getByText('数据源与查询').first();
      await dsSummary.click();
      const addLiveBtn = studio.page.getByRole('button', { name: '添加实时源' });
      await addLiveBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await addLiveBtn.click();
      await studio.page.getByRole('button', { name: '添加查询' }).last().click();

      const bindingSelect = studio.page.getByLabel('选择 MQTT 设备绑定').first();
      await bindingSelect.waitFor({ state: 'visible', timeout: 6_000 });
      await bindingSelect.selectOption(bindingScannerId);
      await studio.page.getByLabel('状态字段路径（fieldPath）').first().fill('itemsPerMin');
      await studio.page.getByRole('button', { name: '应用查询参数' }).first().click();

      await studio.page.getByRole('button', { name: '保存大屏' }).click();
      await studio.page.waitForFunction(() => {
        const tb = document.querySelector('.dw-toolbar');
        return Boolean(tb && !tb.textContent?.includes('未保存') && tb.textContent?.includes('已保存'));
      }, undefined, { timeout: 6_000 });

      // Close modal/studio if blocking and enter Preview with HUD Overlay active
      if (await studio.page.getByRole('button', { name: '关闭工作区' }).isVisible()) {
        await studio.page.getByRole('button', { name: '关闭工作区' }).click();
      } else if (await studio.page.getByRole('dialog').getByRole('button', { name: /^(Close|关闭)$/ }).first().isVisible()) {
        await studio.page.getByRole('dialog').getByRole('button', { name: /^(Close|关闭)$/ }).first().click();
      } else {
        await studio.page.keyboard.press('Escape');
      }
      await studio.page.getByRole('button', { name: '运行预览' }).click({ timeout: 6_000 });

      await ensureSimulationRunning(studio.page);

      await openDashboardHud(studio.page);

      const hudWorkspace = studio.page.locator('.dw-hud-overlay, [data-testid="dashboard-hud-overlay"], .dw-workspace.is-hud, .dw-workspace.is-split').first();
      await hudWorkspace.waitFor({ state: 'visible', timeout: 6_000 });

      // Verify zero fake campus defaults on real warehouse scene
      const hudText = await hudWorkspace.innerText();
      assertNoFakeCampusDefaults(hudText);

      // Toggle 分拣区 layer off/on via spatial-layer-control & verify live 3D viewport remains active
      const sortLayerToggle = hudWorkspace.getByLabel(/分拣区/).first();
      await sortLayerToggle.waitFor({ state: 'visible', timeout: 6_000 });
      await sortLayerToggle.click();
      await sortLayerToggle.click();

      // Click 收货扫描门-01 marker and verify device-property-card displays real warehouse attributes
      await hudWorkspace.getByText('收货扫描门-01').first().click();
      await studio.page.waitForFunction(() => {
        const text = document.querySelector('.dw-surface')?.textContent ?? '';
        return text.includes('GATE-C01') || text.includes('95');
      }, undefined, { timeout: 6_000 });

      await assertWebGL2Active(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('C-T4-02: Fault Triage Loop & Multi-Theme Dashboard Authoring (alarm-list -> 3D Highlight/Focus + azure->droplet->obsidian Save/Reload)', { timeout: 120_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t4-c02-');
    const userDataDir = await createTempNtfsDir('twin-t4-c02-ud-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const scannerId = crypto.randomUUID();
    const faultId = crypto.randomUUID();
    const ruleId = crypto.randomUUID();

    const scene = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [
        {
          entityId: scannerId,
          name: '安检扫描门-T02',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [2, 1, -2], rotationQuaternion: [0, 0, 0, 1], scale: [1.5, 2, 1] },
          parameters: {
            warehouse: {
              category: 'sensor-gate',
              code: 'GATE-T02',
              gateType: 'rfid-uhf',
              direction: 'bidirectional',
              itemsPerMin: 110,
              alarmThreshold: 120,
              status: 'online'
            }
          },
          components: {}
        }
      ],
      simulation: {
        enabled: true,
        speed: 1,
        tickIntervalMs: 250,
        autoRecord: false,
        rules: [
          {
            ruleId,
            name: '扫描门仿真',
            enabled: true,
            kind: 'scanner-gate',
            entityId: scannerId,
            deviceId: 'DEV-GATE-T02',
            throughputPerMin: 110,
            rejectRate: 0.05
          }
        ],
        faults: [
          {
            faultId,
            name: '扫描门堵塞告警',
            enabled: true,
            targetRuleId: ruleId,
            targetEntityId: scannerId,
            faultType: 'jam',
            severity: 'error',
            code: 'E-SCAN-JAM',
            message: '扫码通道堵塞'
          }
        ]
      }
    });

    const dashId = crypto.randomUUID();
    const alarmWidgetId = crypto.randomUUID();
    const propWidgetId = crypto.randomUUID();
    const dashboard = createMinimalValidDashboard({
      dashboardId: dashId,
      projectId,
      name: '告警排查大屏',
      themeId: 'azure',
      widgets: [
        {
          id: alarmWidgetId,
          type: 'alarm-list',
          variant: 'default',
          componentVersion: 1,
          name: '实时告警列表',
          layout: { x: 24, y: 24, width: 380, height: 340, zIndex: 1, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: { title: '仓储告警', state: 'ready', error: '' },
          styleOverrides: {},
          bindings: {}
        },
        {
          id: propWidgetId,
          type: 'device-property-card',
          variant: 'default',
          componentVersion: 1,
          name: '设备属性卡',
          layout: { x: 1480, y: 24, width: 380, height: 360, zIndex: 2, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: { title: '设备详情' },
          styleOverrides: {},
          bindings: {}
        }
      ],
      rules: [
        {
          id: crypto.randomUUID(),
          sourceWidgetId: alarmWidgetId,
          enabled: true,
          event: 'select',
          actions: [
            { type: 'highlightEntity', entityId: scannerId, level: 'alarm' },
            { type: 'focusEntity', entityId: scannerId, durationMs: 400 }
          ]
        }
      ]
    });

    await seedProjectOnDisk(projectDir, { projectName: 'FaultTriage-C02', scenes: [{ name: '排查库区', scene }], dashboards: [dashboard] });
    let studio = await launchTwinStudio({ userDataDir });

    try {
      await openProjectAndEnterEditor(studio, projectDir);

      // Cycle themes azure -> droplet -> obsidian & save dashboard
      const hudTrigger = studio.page.getByRole('button', { name: /大屏组件|大屏叠加|大屏 HUD/ }).first();
      await hudTrigger.click();
      const editRadio = studio.page.getByRole('radio', { name: '大屏编辑' }).first();
      if (await editRadio.isVisible().catch(() => false)) {
        await editRadio.click();
      } else if (await studio.page.getByText('大屏编辑').first().isVisible().catch(() => false)) {
        await studio.page.getByText('大屏编辑').first().click();
      }
      if (await studio.page.getByRole('button', { name: '进入编排模式' }).isVisible().catch(() => false)) {
        await studio.page.getByRole('button', { name: '进入编排模式' }).click();
      }
      const dashItem = studio.page.locator('.dw-directory-item').getByText('告警排查大屏').first();
      await dashItem.waitFor({ state: 'visible', timeout: 6_000 });
      await dashItem.click();

      const surface = studio.page.locator('.dw-surface[data-dashboard-theme]').first();
      await surface.waitFor({ state: 'visible', timeout: 6_000 });
      assert.equal(await surface.getAttribute('data-dashboard-theme'), 'azure');

      await studio.page.locator('.dw-theme [data-theme-option="droplet"]').click();
      assert.equal(await surface.getAttribute('data-dashboard-theme'), 'droplet');

      await studio.page.locator('.dw-theme [data-theme-option="obsidian"]').click();
      assert.equal(await surface.getAttribute('data-dashboard-theme'), 'obsidian');

      await studio.page.getByRole('button', { name: '保存大屏' }).click();
      await studio.page.waitForFunction(() => {
        const tb = document.querySelector('.dw-toolbar');
        return Boolean(tb && !tb.textContent?.includes('未保存') && tb.textContent?.includes('已保存'));
      }, undefined, { timeout: 6_000 });

      if (await studio.page.getByRole('button', { name: '关闭工作区' }).isVisible().catch(() => false)) {
        await studio.page.getByRole('button', { name: '关闭工作区' }).click();
      } else if (await studio.page.getByRole('dialog').getByRole('button', { name: /^(Close|关闭)$/ }).first().isVisible().catch(() => false)) {
        await studio.page.getByRole('dialog').getByRole('button', { name: /^(Close|关闭)$/ }).first().click();
      } else {
        await studio.page.keyboard.press('Escape');
      }

      // Enter Preview -> start sim -> inject fault -> open HUD -> click alarm select button -> 3D focus + property card
      await studio.page.getByRole('button', { name: '运行预览' }).click();
      await ensureSimulationRunning(studio.page);
      await clickSimulationFaultMenuItem(studio.page, /注入故障.*E-SCAN-JAM|E-SCAN-JAM|扫描门堵塞/i);

      await openDashboardHud(studio.page);
      await studio.page.locator('.dw-hud-overlay, [data-testid="dashboard-hud-overlay"], .dw-workspace.is-hud, .dw-workspace.is-split').first().waitFor({ state: 'visible', timeout: 6_000 });

      const alarmItem = studio.page.locator('.dw-surface li:has-text("E-SCAN-JAM"), .dw-surface li:has-text("扫码通道堵塞")').first();
      await alarmItem.waitFor({ state: 'visible', timeout: 6_000 });
      const detailBtn = alarmItem.getByRole('button', { name: '详情' }).first();
      if (await detailBtn.isVisible().catch(() => false)) {
        await detailBtn.click();
      } else {
        await alarmItem.click();
      }

      await studio.page.waitForFunction(() => {
        const text = document.querySelector('.dw-surface')?.textContent ?? '';
        return text.includes('GATE-T02') || text.includes('安检扫描门-T02');
      }, undefined, { timeout: 6_000 });
      await assertNoRuntimeErrors(studio.errors, studio.page);

      // Close and reopen project -> verify saved dashboard retains themeId === 'obsidian'
      await studio.close();
      studio = await launchTwinStudio({ userDataDir });
      await openProjectAndEnterEditor(studio, projectDir);
      const savedDashRaw = await fsPromises.readFile(path.join(projectDir, 'dashboards', `${dashId}.json`), 'utf8');
      const savedDash = JSON.parse(savedDashRaw);
      assert.equal(savedDash.appearance.themeId, 'obsidian');
      assert.equal(savedDash.rules.length, 1);
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(userDataDir);
      await removeTempDir(projectDir);
    }
  });

  it('D-T4-01: Full Shift Multi-Entity Simulation (agv-path, conveyor-flow, scanner-gate, tank-level) -> 2x Speed -> Ring Buffer Rewind -> Return to Live', { timeout: 120_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t4-d01-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const agvId = crypto.randomUUID();
    const conveyorId = crypto.randomUUID();
    const scannerId = crypto.randomUUID();
    const tankId = crypto.randomUUID();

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
          transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 0.5, 1.4] },
          parameters: {
            warehouse: { category: 'robot-agv', code: 'AGV-01', stationCode: 'ST-01', mode: 'amr-nav', payloadKg: 150, cycleSec: 5, status: 'running', batteryPct: 90, maxSpeedMps: 3, workRadiusM: 15 }
          },
          components: {}
        },
        {
          entityId: conveyorId,
          name: 'Conveyor-1',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [4, 0.4, 0], rotationQuaternion: [0, 0, 0, 1], scale: [5, 0.6, 1] },
          parameters: {
            warehouse: { category: 'conveyor-sorter', code: 'CONV-01', speedMps: 1.5, direction: 'forward', widthMm: 800, loadPct: 50, status: 'running' }
          },
          components: {}
        },
        {
          entityId: scannerId,
          name: 'Scanner-1',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [4, 1.2, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1.2, 1.8, 1.2] },
          parameters: {
            warehouse: { category: 'sensor-gate', code: 'SCAN-01', gateType: 'barcode', direction: 'inbound', itemsPerMin: 80, alarmThreshold: 120, status: 'online' }
          },
          components: {}
        },
        {
          entityId: tankId,
          name: 'Tank-1',
          kind: 'cylinder',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [-4, 1, -3], rotationQuaternion: [0, 0, 0, 1], scale: [1.2, 2, 1.2] },
          parameters: {
            warehouse: { category: 'facility-infra', subType: 'tank', code: 'TANK-01', status: 'normal', medium: '冷却水', capacityM3: 40, levelPct: 60, pressureLimit: 1 }
          },
          components: {}
        }
      ],
      simulation: {
        enabled: true,
        speed: 1,
        tickIntervalMs: 200,
        autoRecord: false,
        rules: [
          {
            ruleId: crypto.randomUUID(),
            name: 'AGV巡航路径',
            enabled: true,
            kind: 'agv-path',
            entityId: agvId,
            deviceId: 'DEV-AGV-01',
            waypoints: [[0, 0.5, 0], [8, 0.5, 0], [8, 0.5, 6]],
            speedMps: 2.5,
            loop: true
          },
          {
            ruleId: crypto.randomUUID(),
            name: '输送带流转',
            enabled: true,
            kind: 'conveyor-flow',
            entityId: conveyorId,
            deviceId: 'DEV-CONV-01',
            speedMps: 1.5,
            spawnIntervalMs: 400,
            maxItems: 10
          },
          {
            ruleId: crypto.randomUUID(),
            name: '扫描门计数',
            enabled: true,
            kind: 'scanner-gate',
            entityId: scannerId,
            deviceId: 'DEV-SCAN-01',
            throughputPerMin: 80,
            rejectRate: 0.02
          },
          {
            ruleId: crypto.randomUUID(),
            name: '储罐液位',
            enabled: true,
            kind: 'tank-level',
            entityId: tankId,
            deviceId: 'DEV-TANK-01',
            initialLevelPct: 60,
            inflowPctPerSec: 1.2,
            outflowPctPerSec: 0.4
          }
        ],
        faults: []
      }
    });

    await seedProjectOnDisk(projectDir, { projectName: 'FullShift-D01', scenes: [{ name: '全班次库区', scene }] });
    const studio = await launchTwinStudio();

    try {
      await openProjectAndEnterEditor(studio, projectDir);
      await studio.page.getByRole('button', { name: '运行预览' }).click();

      // Start simulation & verify >= 3 simulation-tagged ('模拟') devices and actual progression at 1x -> 2x
      await ensureSimulationRunning(studio.page);

      await studio.page.waitForFunction(() => {
        const devices = document.querySelectorAll('.live-device');
        return devices.length >= 3 && Array.from(devices).every((el) => el.textContent?.includes('模拟'));
      }, undefined, { timeout: 8_000 });

      const simReadoutLoc = studio.page.locator('[data-testid="sim-time"], .sim-time, .simulation-bar, [aria-label*="仿真控制"], .live-devices').first();
      const t1xStartText = await simReadoutLoc.innerText();
      await studio.page.waitForTimeout(1200);
      const t1xEndText = await simReadoutLoc.innerText();
      assert.notEqual(t1xEndText, t1xStartText, 'Expected live simulation telemetry/state progression at 1x speed');

      const speedBtn = studio.page.getByRole('button', { name: /2\s*[×x]/i }).first();
      const speedControl = studio.page.getByLabel(/仿真倍速|倍速/).first();
      if (await speedBtn.isVisible().catch(() => false)) {
        await speedBtn.click();
      } else {
        await speedControl.waitFor({ state: 'visible', timeout: 6_000 });
        await speedControl.click();
        const opt2x = studio.page.getByRole('option', { name: /2\s*[×x]/i }).first();
        if (await opt2x.isVisible().catch(() => false)) {
          await opt2x.click();
        } else {
          await studio.page.getByText(/2\s*[×x]/i).last().click();
        }
      }

      const t2xStartText = await simReadoutLoc.innerText();
      await studio.page.waitForTimeout(1500);
      const t2xEndText = await simReadoutLoc.innerText();
      assert.notEqual(t2xEndText, t2xStartText, 'Expected simulation telemetry/motion progression at 2x speed');

      // Pause simulation -> enter 时光回溯 directly (NO 15-field ambush modal!)
      await studio.page.locator('[aria-label="仿真控制条"]').getByRole('button', { name: /暂停/ }).first().click();
      await studio.page.getByRole('button', { name: '时光回溯' }).click();

      await studio.page.locator('[aria-label="历史时间轴"]').waitFor({ state: 'visible', timeout: 6_000 });
      assert.equal(await studio.page.locator('.history-range-modal').isVisible(), false, 'Should not ambush user with 15-field range modal');

      const slider = studio.page.locator('input.history-track-slider');
      await slider.waitFor({ state: 'visible', timeout: 6_000 });
      await studio.page.waitForFunction(() => {
        const el = document.querySelector('input.history-track-slider');
        return el instanceof HTMLInputElement && !el.disabled && Number(el.max) > Number(el.min);
      }, undefined, { timeout: 10_000 });
      assert.equal(await slider.isEnabled(), true);

      const sliderRange = await slider.evaluate((el) => {
        const input = /** @type {HTMLInputElement} */ (el);
        return { min: Number(input.min), max: Number(input.max), value: Number(input.value) };
      });
      assert.ok(sliderRange.max > sliderRange.min, `Expected ring-buffer range max > min, got ${JSON.stringify(sliderRange)}`);

      // Scrub slider & verify cursor/time updates and canvas renders cleanly
      const beforeCursor = await studio.page.locator('.history-track-cursor, .history-current-time').first().innerText().catch(() => '');
      const targetVal = Math.floor((sliderRange.min + sliderRange.max) / 2);
      await slider.fill(String(targetVal));
      await studio.page.waitForFunction(
        (prev) => {
          const cur = document.querySelector('.history-track-cursor, .history-current-time')?.textContent?.trim() ?? '';
          return cur !== prev;
        },
        beforeCursor.trim(),
        { timeout: 5_000 }
      );
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');

      // Return to live preview
      await studio.page.getByRole('button', { name: '返回实时' }).click();
      const confirmLive = studio.page.getByRole('button', { name: '返回实时' }).last();
      if (await confirmLive.isVisible()) await confirmLive.click();
      await studio.page.getByRole('button', { name: '退出预览' }).waitFor({ state: 'visible', timeout: 6_000 });
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('D-T4-02: Fault Post-Mortem via 1-Click SQLite Recording -> V1->V2 Cross-Version Replay -> Alarm Marker -> Offline History ZIP Export', { timeout: 150_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t4-d02-');
    const exportDir = await createTempNtfsDir('twin-t4-d02-zip-');
    const zipOutPath = path.join(exportDir, 'post-mortem-history.zip');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const agv1Id = crypto.randomUUID();
    const conveyorId = crypto.randomUUID();
    const conveyorRuleId = crypto.randomUUID();
    const jamFaultId = crypto.randomUUID();

    const sceneV1 = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [
        {
          entityId: agv1Id,
          name: 'AGV-V1',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 0.6, 1.4] },
          parameters: {
            warehouse: { category: 'robot-agv', code: 'AGV-1', stationCode: 'ST-1', mode: 'amr-nav', payloadKg: 100, cycleSec: 5, status: 'running' }
          },
          components: {}
        },
        {
          entityId: conveyorId,
          name: '分拣线-主段',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [4, 0.4, 0], rotationQuaternion: [0, 0, 0, 1], scale: [5, 0.6, 1] },
          parameters: {
            warehouse: { category: 'conveyor-sorter', code: 'CONV-1', speedMps: 1.5, direction: 'forward', widthMm: 800, loadPct: 40, status: 'running' }
          },
          components: {}
        }
      ],
      simulation: {
        enabled: true,
        speed: 1,
        tickIntervalMs: 250,
        autoRecord: true,
        rules: [
          {
            ruleId: crypto.randomUUID(),
            name: 'AGV-1路径',
            enabled: true,
            kind: 'agv-path',
            entityId: agv1Id,
            deviceId: 'DEV-AGV-1',
            waypoints: [[0, 0.5, 0], [5, 0.5, 0]],
            speedMps: 2,
            loop: true
          },
          {
            ruleId: conveyorRuleId,
            name: '输送带-1',
            enabled: true,
            kind: 'conveyor-flow',
            entityId: conveyorId,
            deviceId: 'DEV-CONV-1',
            speedMps: 1.5,
            spawnIntervalMs: 500,
            maxItems: 8
          }
        ],
        faults: [
          {
            faultId: jamFaultId,
            name: '输送带卡料故障',
            enabled: true,
            targetRuleId: conveyorRuleId,
            targetEntityId: conveyorId,
            faultType: 'jam',
            severity: 'error',
            code: 'E-CONV-JAM',
            message: '分拣主线发生卡料拥堵'
          }
        ]
      }
    });

    await seedProjectOnDisk(projectDir, { projectName: 'PostMortem-D02', scenes: [{ name: '故障复盘库区', scene: sceneV1 }] });
    const studio = await launchTwinStudio();

    try {
      await openProjectAndEnterEditor(studio, projectDir);

      // Version 1: Enter preview, verify SQLite recording active (autoRecord: true or 历史设置), run, inject & clear conveyor jam fault
      await studio.page.getByRole('button', { name: '运行预览' }).click();
      await ensureSimulationRunning(studio.page);
      await ensureSqliteRecordingActive(studio.page);
      await studio.page.waitForTimeout(1200);

      // Inject conveyor jam fault at T1 -> assert fault active in UI -> clear at T2
      await clickSimulationFaultMenuItem(studio.page, /注入故障.*E-CONV-JAM|E-CONV-JAM|输送带卡料/i);
      await studio.page.waitForFunction(
        () => {
          const text = document.body.innerText;
          return text.includes('故障注入 (1)') || text.includes('jammed') || text.includes('E-CONV-JAM') || text.includes('分拣主线发生卡料拥堵');
        },
        undefined,
        { timeout: 6_000 }
      );
      await studio.page.waitForTimeout(600);
      await clickSimulationFaultMenuItem(studio.page, /解除故障.*E-CONV-JAM|E-CONV-JAM|输送带卡料/i);
      await studio.page.waitForTimeout(1000);

      // Exit preview -> add 2nd entity (AGV-V2) -> save (Version 2) -> re-enter preview & record
      await studio.page.getByRole('button', { name: '退出预览' }).click();
      await studio.page.getByRole('button', { name: '创建' }).click();
      await studio.page.getByText('立方体').click();
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 3, undefined, { timeout: 8_000 });
      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });

      await studio.page.getByRole('button', { name: '运行预览' }).click();
      await ensureSimulationRunning(studio.page);
      await ensureSqliteRecordingActive(studio.page);
      await studio.page.waitForTimeout(1500);

      // Enter History -> auto-load SQLite range -> assert E-CONV-JAM alarm in UI & V1->V2 boundary replay
      await studio.page.getByRole('button', { name: '时光回溯' }).click();
      await studio.page.locator('[aria-label="历史时间轴"]').waitFor({ state: 'visible', timeout: 6_000 });
      await studio.page.waitForFunction(
        () => {
          const evList = document.querySelector('#history-event-list')?.textContent ?? '';
          return evList.includes('告警事件') || evList.includes('E-CONV-JAM') || evList.includes('DEV-CONV-1');
        },
        undefined,
        { timeout: 10_000 }
      );

      const slider = studio.page.locator('input.history-track-slider');
      await slider.waitFor({ state: 'visible', timeout: 6_000 });
      await studio.page.waitForFunction(() => {
        const el = document.querySelector('input.history-track-slider');
        return el instanceof HTMLInputElement && !el.disabled && Number(el.max) > Number(el.min);
      }, undefined, { timeout: 10_000 });
      const vRange = await slider.evaluate((el) => {
        const input = /** @type {HTMLInputElement} */ (el);
        return { min: Number(input.min), max: Number(input.max) };
      });
      assert.ok(vRange.max > vRange.min, 'Expected recorded SQLite range max > min');

      // Inspect V1 (start) vs V2 (end) scene version in .history-info
      await slider.fill(String(vRange.min));
      await studio.page.waitForFunction(() => {
        const playState = document.querySelector('.history-play-state')?.textContent ?? '';
        const info = document.querySelector('.history-info')?.textContent ?? '';
        return Boolean(playState) && !playState.includes('正在定位') && /场景版本：[0-9a-f-]+/i.test(info);
      }, undefined, { timeout: 8_000 });
      const v1Info = await studio.page.locator('.history-info').innerText();
      assert.match(v1Info, /还原质量：历史场景/, 'Expected V1 replay frame to restore historical scene version');
      const v1Ver = v1Info.match(/场景版本：([0-9a-f-]+)/i)?.[1] ?? '';
      assert.match(
        v1Ver,
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        `Expected valid UUID for V1 sceneVersionId, got "${v1Ver}"`
      );

      await studio.page.getByRole('button', { name: '下一事件' }).click();
      await slider.fill(String(vRange.max));
      await studio.page.waitForFunction((prevVer) => {
        const playState = document.querySelector('.history-play-state')?.textContent ?? '';
        const info = document.querySelector('.history-info')?.textContent ?? '';
        const match = info.match(/场景版本：([0-9a-f-]+)/i);
        return Boolean(playState) && !playState.includes('正在定位') && Boolean(match?.[1]) && match?.[1] !== prevVer;
      }, v1Ver, { timeout: 8_000 });
      const v2Info = await studio.page.locator('.history-info').innerText();
      assert.match(v2Info, /还原质量：历史场景/, 'Expected V2 replay frame to restore historical scene version');
      const v2Ver = v2Info.match(/场景版本：([0-9a-f-]+)/i)?.[1] ?? '';
      assert.match(
        v2Ver,
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        `Expected valid UUID for V2 sceneVersionId, got "${v2Ver}"`
      );
      assert.notEqual(v2Ver, v1Ver, 'Expected V2 sceneVersionId to differ from V1 sceneVersionId');
      assert.notEqual(v2Info, v1Info, 'Expected HistoryInfo to reflect V1->V2 transition across replay timeline');
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');

      // Exit History & Preview -> navigate to 历史归档 -> export Offline History ZIP (uncheck includeVersions across V1->V2 capture gap)
      await studio.page.getByRole('button', { name: '返回实时' }).click();
      const confirmLive = studio.page.getByRole('button', { name: '返回实时' }).last();
      if (await confirmLive.isVisible()) await confirmLive.click();
      await studio.page.getByRole('button', { name: '退出预览' }).click();
      await studio.page.getByRole('button', { name: '返回场景列表' }).click();

      await studio.page.getByRole('button', { name: '历史归档' }).click();
      await studio.page.getByRole('button', { name: '导出 / 清理' }).first().waitFor({ state: 'visible', timeout: 8_000 });
      await studio.page.getByRole('button', { name: '导出 / 清理' }).first().click();

      const includeVersionsCb = studio.page.getByRole('checkbox', { name: /导出场景版本和相关资源/ }).first();
      await includeVersionsCb.waitFor({ state: 'visible', timeout: 6_000 });
      if (await includeVersionsCb.isVisible().catch(() => false)) {
        await includeVersionsCb.uncheck();
      }
      await studio.stubSaveDialog(zipOutPath);
      await studio.page.getByRole('button', { name: '导出离线包' }).click();
      await studio.page.getByText(/历史包已导出/).waitFor({ state: 'visible', timeout: 25_000 });

      // Inspect exported ZIP contents on disk: E-CONV-JAM alarm + simulation provenance + device-data-only manifest
      const zipBytes = new Uint8Array(await fsPromises.readFile(zipOutPath));
      const unzipped = unzipSync(zipBytes);
      assert.ok(unzipped['history-manifest.json'], 'Expected history-manifest.json in ZIP');
      assert.ok(unzipped['events.json'], 'Expected events.json in ZIP');
      assert.ok(unzipped['versions.json'], 'Expected versions.json in ZIP');

      const manifest = JSON.parse(strFromU8(unzipped['history-manifest.json']));
      const events = JSON.parse(strFromU8(unzipped['events.json']));
      assert.equal(manifest.format, 'twin-studio/history-bundle');
      assert.equal(manifest.fidelity, 'device-data-only');
      assert.ok(Array.isArray(events) && events.length > 0, 'Expected non-empty events.json');
      assert.ok(events.every((/** @type {any} */ e) => e.sourceKind === 'simulation'), 'Expected simulation provenance on all events');
      assert.ok(
        events.some((/** @type {any} */ e) => e.kind === 'alarm' && JSON.stringify(e.payload).includes('E-CONV-JAM')),
        'Expected E-CONV-JAM alarm event in events.json'
      );
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(exportDir);
      await removeTempDir(projectDir);
    }
  });
});
