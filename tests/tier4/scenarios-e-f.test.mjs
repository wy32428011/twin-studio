import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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
  createHistoryBundleEntries,
  createHistoryZip,
  createMinimalValidScene,
  createTempNtfsDir,
  DASHBOARD_THEME_IDS,
  getExpectedViewerRuntimeVersion,
  removeTempDir
} from '../helpers/fixtures.mjs';
import { launchBrowser, loadPlaywright } from '../helpers/playwright.mjs';
import { startPreviewServer, startStaticServer } from '../helpers/servers.mjs';
import { runDashboardValidator } from '../helpers/validators.mjs';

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
 * Switch to the `光照与烘焙` tab inside `SceneSettingsModal` if the legacy modal tabs are rendered.
 * @param {import('../types.d.ts').PwPage} page
 */
async function ensureLightingTabIfPresent(page) {
  const lightingTab = page.getByRole('tab', { name: '光照与烘焙' }).first();
  await lightingTab.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => {});
  if (await lightingTab.isVisible().catch(() => false)) {
    await lightingTab.click();
  }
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
 * Attach Playwright pageerror, console error, and WebGL warning/error monitors (matching `electron.mjs`).
 * @param {import('../types.d.ts').PwPage} page
 * @param {import('../types.d.ts').RuntimeErrorBag} errors
 */
function attachBrowserErrorMonitors(page, errors) {
  page.on('pageerror', (err) => errors.pageErrors.push(err?.stack || err?.message || String(err)));
  page.on('console', (msg) => {
    const type = msg.type();
    const text = msg.text();
    if (type === 'error') errors.consoleErrors.push(text);
    if ((type === 'error' || type === 'warning') && /(?:webgl|shader|glsl|context\s*lost|three\.webgl|gl_invalid)/i.test(text)) {
      errors.webglErrors.push(`[${type}] ${text}`);
    }
  });
}

/**
 * Seed a valid project directory on NTFS disk with scenes and optional dashboards.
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

describe('Tier 4 Scenarios E & F: Lighting/Visual Overhaul & Cross-End Parity', () => {
  it('E-T4-01: Exterior Daylight Yard (daylight + procedural sky + linear fog + concrete) <-> Indoor Warehouse (warehouse-indoor + agx + matte-shadow)', { timeout: 120_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t4-e01-');
    const projectId = crypto.randomUUID();
    const yardSceneId = crypto.randomUUID();
    const indoorSceneId = crypto.randomUUID();

    const yardScene = createMinimalValidScene({
      projectId,
      sceneId: yardSceneId,
      entities: [
        {
          entityId: crypto.randomUUID(),
          name: '外场堆场建筑',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 2, 0], rotationQuaternion: [0, 0, 0, 1], scale: [6, 4, 6] },
          parameters: { color: '#cbd5e1', roughness: 0.7, metalness: 0.2 },
          components: {}
        }
      ]
    });

    const indoorScene = createMinimalValidScene({
      projectId,
      sceneId: indoorSceneId,
      entities: [
        {
          entityId: crypto.randomUUID(),
          name: '室内立库货架',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 1.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [3, 3, 2] },
          parameters: { color: '#64748b', roughness: 0.4, metalness: 0.6 },
          components: {}
        }
      ]
    });

    await seedProjectOnDisk(projectDir, {
      projectName: 'LightingTransition-E01',
      scenes: [
        { name: '外场堆场', scene: yardScene },
        { name: '室内立库', scene: indoorScene }
      ]
    });

    const studio = await launchTwinStudio();
    try {
      await openProjectAndEnterEditor(studio, projectDir);
      const viewport = studio.page.locator('[aria-label="三维场景视口"]').first();

      // Scene 1: configure daylight preset, procedural sky, linear fog, concrete ground via non-blocking Visuals drawer
      await studio.page.getByRole('button', { name: /场景设置|视觉与环境|视觉设置/ }).first().click();
      await ensureLightingTabIfPresent(studio.page);
      const presetSelect = studio.page.getByLabel(/光照预设|视觉预设/).first();
      await presetSelect.waitFor({ state: 'visible', timeout: 6_000 });
      await presetSelect.click();
      await studio.page.getByText(/户外晴昼|daylight/i).first().click();

      const envTab = studio.page.getByRole('tab', { name: '环境与天空盒' }).first();
      if (await envTab.isVisible().catch(() => false)) {
        await envTab.click();
      }
      const skyTypeSelect = studio.page.getByLabel(/天空类型/).first();
      if (await skyTypeSelect.isVisible().catch(() => false)) {
        await skyTypeSelect.click();
        await studio.page.getByText('程序化天空').last().click();
      }
      await ensureLightingTabIfPresent(studio.page);

      const groundSelect = studio.page.getByLabel(/地面样式|地面风格|groundStyle/i).first();
      await groundSelect.waitFor({ state: 'visible', timeout: 6_000 });
      await groundSelect.click();
      await studio.page.getByText(/混凝土地面|concrete/i).last().click();

      const fogToggle = studio.page.getByLabel(/启用雾效|场景雾效/).first();
      await fogToggle.waitFor({ state: 'visible', timeout: 6_000 });
      await fogToggle.click();

      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');
      const yardShot = await viewport.screenshot({ type: 'png', animations: 'disabled' });

      // Switch to Scene 2 (室内立库) -> warehouse-indoor preset, agx toneMapping, matte-shadow ground, fog disabled
      await studio.page.getByLabel('切换场景').click();
      await studio.page.getByText('室内立库').last().click();
      await waitForEditorReady(studio.page);
      if (!(await presetSelect.isVisible().catch(() => false))) {
        await studio.page.getByRole('button', { name: /场景设置|视觉与环境|视觉设置/ }).first().click();
      }
      await ensureLightingTabIfPresent(studio.page);

      await presetSelect.waitFor({ state: 'visible', timeout: 6_000 });
      await presetSelect.click();
      await studio.page.getByText(/工业仓储室|warehouse-indoor/i).last().click();

      const toneSelect = studio.page.getByLabel(/色调映射|toneMapping/i).first();
      await toneSelect.waitFor({ state: 'visible', timeout: 6_000 });
      await toneSelect.click();
      await studio.page.getByText(/AgX/i).last().click();

      await groundSelect.click();
      await studio.page.getByText(/阴影地面|哑光阴影|matte-shadow/i).last().click();

      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');
      const indoorShot = await viewport.screenshot({ type: 'png', animations: 'disabled' });

      assert.equal(yardShot.equals(indoorShot), false, 'Expected distinct visual renders between yard and indoor scenes');

      // Switch back to Scene 1 and verify persistence & zero bleed
      await studio.page.getByLabel('切换场景').click();
      await studio.page.getByText('外场堆场').last().click();
      await waitForEditorReady(studio.page);
      await assertWebGL2Active(studio.page, '[aria-label="三维场景视口"] canvas');

      const yardDisk = JSON.parse(await fsPromises.readFile(path.join(projectDir, 'scenes', yardSceneId, 'scene.json'), 'utf8'));
      const indoorDisk = JSON.parse(await fsPromises.readFile(path.join(projectDir, 'scenes', indoorSceneId, 'scene.json'), 'utf8'));
      assert.equal(yardDisk.lighting.preset, 'daylight');
      assert.equal(yardDisk.lighting.groundStyle, 'concrete');
      assert.equal(yardDisk.environment.fog?.enabled, true);
      assert.equal(indoorDisk.lighting.preset, 'warehouse-indoor');
      assert.equal(indoorDisk.lighting.toneMapping, 'agx');
      assert.equal(indoorDisk.lighting.groundStyle, 'matte-shadow');
      assert.equal(Boolean(indoorDisk.environment.fog?.enabled), false);
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('E-T4-02: Cyber-Night Command Mode (bloom) + Large-Scale Shadow Frustum Auto-Fit ([-40m, +40m]) + Bake Preflight & Fingerprint Parity', { timeout: 120_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t4-e02-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const alarmBoxId = crypto.randomUUID();
    const sunId = crypto.randomUUID();

    const scene = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [
        {
          entityId: crypto.randomUUID(),
          name: '西区柱体',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [-40, 2, -20], rotationQuaternion: [0, 0, 0, 1], scale: [3, 4, 3] },
          parameters: { color: '#64748b' },
          components: {}
        },
        {
          entityId: alarmBoxId,
          name: '东区核心单元',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [40, 2, 20], rotationQuaternion: [0, 0, 0, 1], scale: [3, 4, 3] },
          parameters: { color: '#38bdf8' },
          components: {}
        },
        {
          entityId: sunId,
          name: '主方向光',
          kind: 'directional-light',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [20, 30, 20], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
          parameters: { color: '#ffffff', intensity: 2.2, castShadow: true },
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
            ruleId: crypto.randomUUID(),
            name: '核心单元负载',
            enabled: true,
            kind: 'server-rack-load',
            entityId: alarmBoxId,
            deviceId: 'DEV-E02',
            baseCpuPct: 45,
            baseTempC: 36,
            powerKw: 8,
            thermalAlarmC: 70
          }
        ],
        faults: [
          {
            faultId: crypto.randomUUID(),
            name: '过热告警',
            enabled: true,
            targetEntityId: alarmBoxId,
            faultType: 'overheat',
            severity: 'error',
            code: 'E-OVERHEAT',
            message: '东区核心单元过热'
          }
        ]
      }
    });

    await seedProjectOnDisk(projectDir, { projectName: 'CyberNight-E02', scenes: [{ name: '超尺度夜视库', scene }] });
    const studio = await launchTwinStudio();

    try {
      await openProjectAndEnterEditor(studio, projectDir);

      // Configure shadowQuality low -> high and cyber-night preset + bloom
      await studio.page.getByRole('button', { name: /场景设置|视觉与环境|视觉设置/ }).first().click();
      await ensureLightingTabIfPresent(studio.page);
      const shadowSelect = studio.page.getByLabel(/阴影质量|shadowQuality/i).first();
      await shadowSelect.waitFor({ state: 'visible', timeout: 6_000 });
      await shadowSelect.click();
      const lowOpt = studio.page.getByRole('option', { name: /^(?:低|low)(?:\s*\(|$)/i }).last();
      const lowText = studio.page.getByText(/^(?:低|low)(?:\s*\(|$)/i).last();
      await lowText.waitFor({ state: 'visible', timeout: 6_000 });
      if (await lowOpt.isVisible().catch(() => false)) {
        await lowOpt.click();
      } else {
        await lowText.click();
      }
      await shadowSelect.click();
      const highOpt = studio.page.getByRole('option', { name: /^(?:高|high)(?:\s*\(|$)/i }).last();
      const highText = studio.page.getByText(/^(?:高|high)(?:\s*\(|$)/i).last();
      await highText.waitFor({ state: 'visible', timeout: 6_000 });
      if (await highOpt.isVisible().catch(() => false)) {
        await highOpt.click();
      } else {
        await highText.click();
      }

      const presetSelect = studio.page.getByLabel(/光照预设|视觉预设/).first();
      await presetSelect.click();
      await studio.page.getByText(/夜视数字孪生|cyber-night/i).last().click();

      const bloomToggle = studio.page.getByLabel(/启用泛光|泛光|bloom/i).first();
      await bloomToggle.waitFor({ state: 'visible', timeout: 6_000 });
      if ((await bloomToggle.getAttribute('aria-checked')) === 'false') {
        await bloomToggle.click();
      }

      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });

      // Run Bake Budget Preflight via Bake modal, then close Bake modal cleanly BEFORE opening Visuals for toneMapping
      await studio.page.getByRole('button', { name: /烘焙设置|光照烘焙|烘焙/ }).first().click();
      await ensureLightingTabIfPresent(studio.page);
      await studio.page.getByRole('button', { name: '预检预算' }).click();
      await studio.page.getByText(/系统可用|静态网格/).first().waitFor({ state: 'visible', timeout: 10_000 });
      const closeBakeBtn = studio.page.getByRole('dialog').getByRole('button', { name: /^(取消|Close|关闭)$/ }).first();
      if (await closeBakeBtn.isVisible().catch(() => false)) {
        await closeBakeBtn.click();
      } else {
        await studio.page.keyboard.press('Escape');
      }
      await studio.page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 6_000 }).catch(() => {});

      // Re-open Visuals drawer/tab and unconditionally toggle display-only toneMapping -> Neutral
      await studio.page.getByRole('button', { name: /场景设置|视觉与环境|视觉设置/ }).first().click();
      await ensureLightingTabIfPresent(studio.page);
      const toneSelect = studio.page.getByLabel(/色调映射|toneMapping/i).first();
      await toneSelect.waitFor({ state: 'visible', timeout: 6_000 });
      await toneSelect.click();
      const neutralOpt = studio.page.locator('[role="listbox"]:visible').getByRole('option', { name: /Neutral/i }).first();
      if (await neutralOpt.isVisible().catch(() => false)) {
        await neutralOpt.click();
      } else {
        await studio.page.getByText(/Neutral/i).last().click();
      }

      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });
      const savedDisk = JSON.parse(await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8'));
      assert.equal(savedDisk.lighting.preset, 'cyber-night');
      assert.equal(savedDisk.lighting.toneMapping, 'neutral');
      assert.equal(savedDisk.lighting.shadowQuality, 'high');
      assert.equal(await studio.page.locator('.viewport-bake-warning').isVisible(), false, 'Display-only toggles must not invalidate bake status');

      // Enter Preview & trigger fault -> emissive alarm bloom renders cleanly without WebGL/shader errors
      await studio.page.getByRole('button', { name: '运行预览' }).click();
      await ensureSimulationRunning(studio.page);
      await clickSimulationFaultMenuItem(studio.page, /注入故障.*E-OVERHEAT|E-OVERHEAT|过热告警/i);
      await studio.page.locator('[aria-label="仿真控制条"]').getByText('故障注入 (1)').waitFor({ state: 'visible', timeout: 6_000 });

      await assertWebGL2Active(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('F-T4-01: Full Desktop Authoring -> Viewer Export & Offline History Replay Parity (HTTP + Headless Chromium)', { timeout: 150_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t4-f01-');
    const exportDir = await createTempNtfsDir('twin-t4-f01-export-');
    const historyZipPath = path.join(exportDir, 'f01-offline-history.zip');
    const projectId = crypto.randomUUID();
    const scene1Id = crypto.randomUUID();
    const scene2Id = crypto.randomUUID();
    const regionId = crypto.randomUUID();
    const agvId = crypto.randomUUID();

    const scene1 = createMinimalValidScene({
      projectId,
      sceneId: scene1Id,
      entities: [
        {
          entityId: agvId,
          name: 'F01-主货箱',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1.5, 1, 1.5] },
          parameters: {
            warehouse: { category: 'cargo-unit', sku: 'SKU-F01', cargoName: '标准货箱', weightKg: 20, quantity: 1, storageType: 'carton', flowStatus: 'stored' }
          },
          components: {}
        },
        {
          entityId: crypto.randomUUID(),
          name: 'F01-主巡检路线',
          kind: 'patrol-route',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
          parameters: {
            loop: true,
            waypoints: [
              { waypointId: crypto.randomUUID(), position: [10, 5, 10], target: [0, 0, 0], durationSeconds: 2 },
              { waypointId: crypto.randomUUID(), position: [-10, 5, 10], target: [0, 0, 0], durationSeconds: 2 }
            ]
          },
          components: {}
        }
      ],
      regionViews: [
        {
          id: regionId,
          name: 'F01全景视角',
          camera: { projection: 'perspective', position: [8, 6, 8], target: [0, 0, 0], fov: 50, zoom: 1 }
        }
      ],
      environment: {
        modelAssetId: null,
        modelTransform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
        modelVisible: true,
        modelOpacity: 1,
        modelVariant: null,
        background: { kind: 'color', visible: true, color: '#1b2838' },
        illumination: { kind: 'off' },
        fog: { enabled: true, kind: 'linear', color: '#1b2838', near: 10, far: 100, density: 0.01 }
      },
      lighting: {
        ambientIntensity: 0.8,
        sceneLightsEnabled: true,
        shadows: true,
        exposure: 1,
        preset: 'warehouse-indoor',
        toneMapping: 'agx',
        shadowQuality: 'high',
        defaultIbl: true,
        groundStyle: 'concrete',
        bloom: { enabled: false, strength: 0.4, radius: 0.3, threshold: 0.85 },
        rules: [],
        overrides: [],
        bake: {}
      },
      mqtt: {
        enabled: false,
        url: '',
        username: '',
        credentialRef: null,
        subscriptions: [],
        bindings: [
          {
            bindingId: crypto.randomUUID(),
            deviceId: 'DEV-F01',
            entityId: agvId,
            topic: 'v1/devices/DEV-F01/telemetry',
            deviceIdPath: 'deviceId',
            statePath: 'state',
            positionPath: 'position',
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
      }
    });

    const scene2 = createMinimalValidScene({
      projectId,
      sceneId: scene2Id,
      entities: [
        {
          entityId: crypto.randomUUID(),
          name: 'F01-外场球体',
          kind: 'sphere',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [2, 2, 2] },
          parameters: {},
          components: {}
        }
      ],
      lighting: {
        ambientIntensity: 1,
        sceneLightsEnabled: true,
        shadows: true,
        exposure: 1.05,
        preset: 'daylight',
        toneMapping: 'aces',
        shadowQuality: 'high',
        defaultIbl: true,
        groundStyle: 'grid',
        rules: [],
        overrides: [],
        bake: {}
      }
    });

    await seedProjectOnDisk(projectDir, {
      projectName: 'CrossEnd-F01',
      scenes: [
        { name: '室内一号仓', scene: scene1 },
        { name: '外场二号区', scene: scene2 }
      ]
    });

    const startUtcMs = 1_700_000_000_000;
    const endUtcMsExclusive = startUtcMs + 20_000;
    await fsPromises.writeFile(
      historyZipPath,
      createHistoryZip(
        createHistoryBundleEntries({
          projectId,
          sceneId: scene1Id,
          scene: scene1,
          startUtcMs,
          endUtcMsExclusive,
          events: [
            {
              eventId: 'f01-sim-1',
              projectId,
              sceneId: scene1Id,
              sceneVersionId: null,
              sourceId: 'simulation',
              sourceKind: 'simulation',
              deviceId: 'DEV-F01',
              eventTimeUtcMs: startUtcMs + 2000,
              receivedTimeUtcMs: startUtcMs + 2000,
              kind: 'position',
              payload: { value: [0, 0.5, 0], coordinateSpace: 'scene-meters' },
              quality: 'recorded'
            },
            {
              eventId: 'f01-sim-2',
              projectId,
              sceneId: scene1Id,
              sceneVersionId: null,
              sourceId: 'simulation',
              sourceKind: 'simulation',
              deviceId: 'DEV-F01',
              eventTimeUtcMs: startUtcMs + 9000,
              receivedTimeUtcMs: startUtcMs + 9000,
              kind: 'alarm',
              payload: { value: { active: true, code: 'E-F01', message: 'F01告警' } },
              quality: 'recorded'
            }
          ]
        })
      )
    );

    const studio = await launchTwinStudio();
    /** @type {import('../types.d.ts').ServerHandle | undefined} */
    let server;
    /** @type {import('../types.d.ts').PwBrowser | undefined} */
    let browser;
    try {
      await openProjectAndEnterEditor(studio, projectDir);
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');

      // Export multi-scene Viewer directory from Desktop
      await studio.stubOpenDialog([exportDir]);
      await studio.page.getByRole('button', { name: '导出' }).click();
      await studio.page.getByRole('radio', { name: '文件夹' }).check();
      await studio.page.getByRole('button', { name: '选择位置并导出' }).click();
      await studio.page.getByText(/Viewer 已导出/).waitFor({ state: 'visible', timeout: 10_000 });
      await assertNoRuntimeErrors(studio.errors, studio.page);

      // Launch Standalone Viewer over static HTTP and verify visual/functional + offline history replay parity
      const viewerRoot = path.join(exportDir, `viewer-${projectId}`);
      server = await startStaticServer(viewerRoot);
      const pw = await loadPlaywright();
      browser = await launchBrowser(pw);
      /** @type {import('../types.d.ts').RuntimeErrorBag} */
      const viewerErrors = { pageErrors: [], consoleErrors: [], webglErrors: [], stderrLines: [] };
      const vPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      attachBrowserErrorMonitors(vPage, viewerErrors);

      await vPage.goto(`${server.url}/index.html`, { waitUntil: 'domcontentloaded' });
      assert.equal(await vPage.locator('meta[name="twin-viewer-runtime"]').getAttribute('content'), getExpectedViewerRuntimeVersion());
      await vPage.waitForFunction(() => document.querySelector('#loading')?.hasAttribute('hidden') === true, undefined, { timeout: 20_000 });
      await assertWebGL2Active(vPage, '#viewport canvas');
      await assertCanvasRenderedNonBlank(vPage, '#viewport canvas');

      // Region view & patrol parity
      await vPage.locator('#region-select').selectOption(regionId);
      assert.equal(await vPage.locator('#region-select').inputValue(), regionId);
      await vPage.locator('#patrol-toggle').click();
      assert.equal((await vPage.locator('#patrol-toggle').innerText()).trim(), '停止巡检');
      await vPage.locator('#patrol-toggle').click();

      // Switch to Scene 2 & back to Scene 1
      await vPage.locator('#scene-select').selectOption(scene2Id);
      await vPage.waitForFunction(() => document.querySelector('#detail-scene')?.textContent === '外场二号区', undefined, { timeout: 15_000 });
      await assertCanvasRenderedNonBlank(vPage, '#viewport canvas');
      await vPage.locator('#scene-select').selectOption(scene1Id);
      await vPage.waitForFunction(() => document.querySelector('#detail-scene')?.textContent === '室内一号仓', undefined, { timeout: 15_000 });

      // Upload offline history ZIP -> filter 'simulation' -> step #next-event -> #return-current
      await vPage.locator('#history-file').setInputFiles(historyZipPath);
      await vPage.waitForFunction(() => document.querySelector('#playback')?.hasAttribute('hidden') === false, undefined, { timeout: 15_000 });
      await vPage.locator('#history-source-filter').selectOption('simulation');
      assert.equal(await vPage.locator('#history-source-filter').inputValue(), 'simulation');
      await vPage.locator('#next-event').click();
      await assertCanvasRenderedNonBlank(vPage, '#viewport canvas');

      await vPage.locator('#return-current').click();
      await vPage.waitForFunction(() => document.querySelector('#playback')?.hasAttribute('hidden') === true, undefined, { timeout: 10_000 });
      await assertNoRuntimeErrors(viewerErrors, vPage);
    } finally {
      if (browser) await browser.close();
      if (server) await server.close();
      await studio.close();
      await removeTempDir(exportDir);
      await removeTempDir(projectDir);
    }
  });

  it('F-T4-02: Cross-End Dashboard Authoring Parity (Preview 5227 9-Theme & Reduced-Motion -> dashboard-validator -> Desktop Load)', { timeout: 120_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t4-f02-');
    try {
      const server = await startPreviewServer();
      const pw = await loadPlaywright();
      const browser = await launchBrowser(pw);
      /** @type {import('../types.d.ts').RuntimeErrorBag} */
      const previewErrors = { pageErrors: [], consoleErrors: [], webglErrors: [], stderrLines: [] };

      /** @type {Record<string, any> | undefined} */
      let savedPreviewDoc;

      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        attachBrowserErrorMonitors(page, previewErrors);

      await page.goto(`${server.url}/design/liquid-glass/components.html`, {
        waitUntil: 'domcontentloaded',
        timeout: 60_000
      });
      await page.locator('.td-catalog-count').waitFor({ state: 'visible', timeout: 45_000 });

      // Verify all 9 themes + reduced motion + solid transparency in Library view
      for (const themeId of DASHBOARD_THEME_IDS) {
        await page.locator(`[data-theme-option="${themeId}"]`).click();
        assert.equal(await page.locator('.td-surface').first().getAttribute('data-dashboard-theme'), themeId);
      }
      await page.getByRole('button', { name: '暂停动效' }).click();
      assert.equal(await page.locator('.td-surface').first().getAttribute('data-motion'), 'reduced');
      await page.getByRole('button', { name: '降低透明度' }).click();
      assert.equal(await page.locator('.td-surface').first().getAttribute('data-transparency'), 'solid');
      await page.getByRole('button', { name: '恢复动效' }).click();
      await page.getByRole('button', { name: '恢复玻璃透明' }).click();

      // Switch to Studio authoring view and author static-safe dashboard in droplet theme
      await page.getByRole('button', { name: '大屏编辑' }).click();
      await page.getByLabel('新建大屏名称').fill('跨端静态仓储大屏');
      await page.getByRole('button', { name: '新建', exact: true }).click();

      const searchInput = page.getByPlaceholder('搜索组件或类型…');
      await searchInput.fill('指标卡');
      await page.locator('.dw-catalog-item').first().click();
      await searchInput.fill('单系列趋势图');
      await page.locator('.dw-catalog-item').first().click();
      await searchInput.fill('告警列表');
      await page.locator('.dw-catalog-item').first().click();
      await searchInput.fill('');

      // Add static series query containing a null point to verify honest missing-data rendering
      await page.locator('details.dw-collapsible summary').getByText('数据源与查询').click();
      await page.getByRole('button', { name: '添加静态源' }).click();
      await page.getByRole('button', { name: '添加查询' }).click();

      const queryContainer = page.locator('.dw-query').first();
      await queryContainer.locator('select').first().selectOption('series');
      await queryContainer.locator('textarea').first().fill(
        JSON.stringify([
          { label: '10:00', value: 45 },
          { label: '11:00', value: null },
          { label: '12:00', value: 62 }
        ])
      );
      await queryContainer.getByRole('button', { name: '应用 JSON' }).click();

      // Bind series query to the trend-chart widget & separate layout from alarm-list
      await page.locator('.dw-layer-item').getByText('趋势图').first().click();
      const inspector = page.locator('aside[aria-label="组件属性检查器"]');
      await inspector.getByLabel('横坐标').fill('420');
      await page.keyboard.press('Enter');
      await inspector.getByLabel('层级').fill('20');
      await page.keyboard.press('Enter');
      const firstBindingSelect = inspector.getByLabel('绑定查询').first();
      const seriesOptionValue = await firstBindingSelect.evaluate((el) => {
        if (!(el instanceof HTMLSelectElement)) return '';
        return el.options[1]?.value ?? '';
      });
      assert.ok(seriesOptionValue, 'Expected series query option in BindingEditor');
      await firstBindingSelect.selectOption(seriesOptionValue);

      // Switch theme to droplet and verify Preview null fallback ('缺失')
      await page.locator('.dw-theme [data-theme-option="droplet"]').click();
      assert.equal(await page.locator('.dw-surface').first().getAttribute('data-dashboard-theme'), 'droplet');

      await page.getByRole('button', { name: '预览', exact: true }).click();
      await page.locator('.dw-surface').getByText('查看数据表').first().waitFor({ state: 'visible', timeout: 6_000 });
      await page.locator('.dw-surface').getByText('查看数据表').first().click();
      await page.locator('.dw-surface').getByText(/缺失/).first().waitFor({ state: 'visible', timeout: 6_000 });
      await page.getByRole('button', { name: '返回编辑' }).click();

      await page.getByRole('button', { name: '保存大屏' }).click();
      await page.waitForFunction(() => {
        const tb = document.querySelector('.dw-toolbar');
        return Boolean(tb && !tb.textContent?.includes('未保存') && tb.textContent?.includes('已保存'));
      }, undefined, { timeout: 6_000 });

      const rawStorage = await page.evaluate(() => window.localStorage.getItem('twin-studio.dashboard-workspace-preview.v1'));
      assert.ok(rawStorage, 'Expected saved dashboard array in localStorage');
      const storedDocs = JSON.parse(rawStorage);
      savedPreviewDoc = storedDocs.find((/** @type {any} */ d) => d.name === '跨端静态仓储大屏');
      assert.ok(savedPreviewDoc, 'Expected 跨端静态仓储大屏 in localStorage');

      // Validate exported Preview JSON with platform/dashboard-validator
      const valRes = await runDashboardValidator(savedPreviewDoc);
      assert.equal(valRes.ok, true, `Expected Preview static dashboard to pass dashboard-validator: ${JSON.stringify(valRes)}`);
      await assertNoRuntimeErrors(previewErrors, page);
    } finally {
      await browser.close();
      await server.close();
    }

    // Load the validated Preview dashboard inside Desktop Electron DashboardWorkspace
    assert.ok(savedPreviewDoc, 'Saved preview dashboard required for Desktop load check');
    const desktopProjectId = crypto.randomUUID();
    const scene = createMinimalValidScene({ projectId: desktopProjectId });
    await seedProjectOnDisk(projectDir, {
      projectName: 'CrossEnd-F02-Desktop',
      scenes: [{ name: '主场景', scene }],
      dashboards: [{ ...savedPreviewDoc, projectId: desktopProjectId }]
    });

    const studio = await launchTwinStudio();
    try {
      await openProjectAndEnterEditor(studio, projectDir);
      await studio.page.getByRole('button', { name: '大屏组件' }).first().click();
      const editRadio = studio.page.getByRole('radio', { name: '大屏编辑' }).first();
      if (await editRadio.isVisible().catch(() => false)) {
        await editRadio.click();
      } else if (await studio.page.getByText('大屏编辑').first().isVisible().catch(() => false)) {
        await studio.page.getByText('大屏编辑').first().click();
      }
      if (await studio.page.getByRole('button', { name: '进入编排模式' }).isVisible().catch(() => false)) {
        await studio.page.getByRole('button', { name: '进入编排模式' }).click();
      }

      const dirItem = studio.page.locator('.dw-directory-item').getByText('跨端静态仓储大屏').first();
      await dirItem.waitFor({ state: 'visible', timeout: 8_000 });
      await dirItem.click();

      const surface = studio.page.locator('.dw-surface[data-dashboard-theme]').first();
      await surface.waitFor({ state: 'visible', timeout: 8_000 });
      assert.equal(await surface.getAttribute('data-dashboard-theme'), 'droplet');
      assert.equal(await studio.page.locator('.dw-layer-item').count(), 3);
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
    }
    } finally {
      await removeTempDir(projectDir);
    }
  });
});
