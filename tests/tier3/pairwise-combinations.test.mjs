import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  assertCanvasRenderedNonBlank,
  assertNoFakeCampusDefaults,
  assertNoRuntimeErrors,
  assertToolbarOutsideCanvas,
  assertViewportHeightRatio,
  assertWebGL2Active
} from '../helpers/assertions.mjs';
import { launchTwinStudio } from '../helpers/electron.mjs';
import {
  createMinimalValidDashboard,
  createMinimalValidScene,
  createTempNtfsDir,
  getExpectedViewerRuntimeVersion,
  removeTempDir
} from '../helpers/fixtures.mjs';
import { launchBrowser, loadPlaywright } from '../helpers/playwright.mjs';
import { startPreviewServer, startStaticServer } from '../helpers/servers.mjs';
import { runDashboardValidator, runSceneValidator } from '../helpers/validators.mjs';

/**
 * Wait until the 3D editor viewport canvas is rendered and interactive.
 * @param {import('../types.d.ts').PwPage} page
 * @param {number} [timeoutMs]
 */
async function waitForEditorReady(page, timeoutMs = 20_000) {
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
 * Create a new project and enter the 3D editor.
 * Supports both post-M5 auto-entry and pre-M5 explicit scene creation for downstream B-F tests.
 * @param {import('../types.d.ts').TwinStudioHandle} studio
 * @param {string} projectDir
 * @param {string} projectName
 * @param {string} [sceneName]
 */
async function createProjectAndEnterEditor(studio, projectDir, projectName, sceneName = '仓储场景') {
  const { page } = studio;
  await page.getByRole('button', { name: '新建项目' }).first().waitFor({ state: 'visible', timeout: 20_000 });
  await studio.stubOpenDialog([projectDir]);
  await page.getByRole('button', { name: '新建项目' }).first().click();

  const createDialog = page.getByRole('dialog', { name: '新建项目' });
  await createDialog.waitFor({ state: 'visible', timeout: 10_000 });
  const nameInput = createDialog.locator('#project-name');
  await nameInput.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(() => {
    const input = document.querySelector('#project-name');
    const modal = input?.closest('.ant-modal');
    if (!input || !modal) return false;
    return !modal.className.includes('enter') && !modal.className.includes('appear') && getComputedStyle(modal).opacity === '1';
  }, undefined, { timeout: 3_000 }).catch(() => {});
  await page.waitForTimeout(100);

  await nameInput.fill(projectName);
  if ((await nameInput.inputValue()) !== projectName) {
    await nameInput.fill(projectName);
  }
  assert.equal(await nameInput.inputValue(), projectName, 'Project name input must match expected projectName');

  await createDialog.getByRole('button', { name: '选择位置并创建' }).click();

  await page.waitForFunction(() => {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
    const createDlg = dialogs.find((d) => d.textContent?.includes('选择位置并创建'));
    if (!createDlg) return true;
    const err = document.querySelector('.ant-message-error, .ant-message-warning, .ant-modal-confirm-error .ant-modal-confirm-content');
    if (err?.textContent?.trim()) {
      throw new Error(`Project creation failed inside dialog: ${err.textContent.trim()}`);
    }
    return false;
  }, undefined, { timeout: 15_000 });
  await createDialog.waitFor({ state: 'hidden', timeout: 10_000 });

  await page.waitForFunction(() => {
    if (document.querySelector('[aria-label="三维场景视口"]')) return true;
    if (Array.from(document.querySelectorAll('button')).some((b) => (b.textContent ?? '').replace(/\s+/g, '').includes('新建场景'))) {
      return true;
    }
    const err = document.querySelector('.project-load-error .ant-alert-description, .boot-error-alert .ant-alert-description');
    if (err?.textContent?.trim()) {
      throw new Error(`Project workspace failed after creation: ${err.textContent.trim()}`);
    }
    return false;
  }, undefined, { timeout: 25_000 });

  const inEditor = await page.locator('[aria-label="三维场景视口"]').isVisible();
  if (!inEditor) {
    await page.getByRole('button', { name: '新建场景' }).first().click();
    await page.locator('#scene-name').waitFor({ state: 'visible', timeout: 8_000 });
    await page.locator('#scene-name').fill(sceneName);
    const defaultCb = page.getByRole('checkbox', { name: '设为项目启动场景' });
    if (await defaultCb.isVisible()) await page.getByText('设为项目启动场景').click();
    await page.getByRole('button', { name: '创建场景' }).click();
    const enterBtn = page.getByRole('button', { name: '进入场景' }).first();
    await enterBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await enterBtn.click();
  }
  await waitForEditorReady(page, 25_000);
}

/**
 * Open an existing project directory and enter the first/default scene in editor.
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
  }, undefined, { timeout: 25_000 });

  if (!(await page.locator('[aria-label="三维场景视口"]').isVisible())) {
    const enterBtn = page.getByRole('button', { name: '进入场景' }).first();
    await enterBtn.waitFor({ state: 'visible', timeout: 10_000 });
    await enterBtn.click();
  }
  await waitForEditorReady(page, 25_000);
}

/**
 * Drag a builtin model card from AssetPanel onto the 3D viewport canvas via HTML5 DnD events.
 * Expands the collapsed-by-default AssetPanel and selects the `默认模型` tab first if needed.
 * @param {import('../types.d.ts').PwPage} page
 * @param {string} modelKey
 * @param {{ xRatio?: number; yRatio?: number }} [pos]
 */
async function dragBuiltinModelToViewport(page, modelKey, pos = {}) {
  const card = page.locator(`[data-builtin-model="${modelKey}"]`).first();
  if (!(await card.isVisible().catch(() => false))) {
    const expandBtn = page.locator('button[aria-label*="展开资源"], .asset-panel button[aria-label*="展开"]').first();
    if (await expandBtn.isVisible().catch(() => false)) {
      await expandBtn.click();
    }
    const builtinTab = page.locator('.asset-categories').getByRole('tab', { name: '默认模型' }).first();
    if (await builtinTab.isVisible().catch(() => false)) {
      await builtinTab.click();
    }
  }
  await card.waitFor({ state: 'visible', timeout: 8_000 });
  const viewport = page.locator('[aria-label="三维场景视口"]').first();
  const box = await viewport.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, 'Viewport bounding box unavailable for drag-drop');
  const clientX = box.x + box.width * (pos.xRatio ?? 0.5);
  const clientY = box.y + box.height * (pos.yRatio ?? 0.55);

  const dispatched = await page.evaluate(
    ({ key, x, y }) => {
      const source = document.querySelector(`[data-builtin-model="${key}"]`);
      const target = document.querySelector('[aria-label="三维场景视口"]');
      if (!source || !target) return false;
      const dt = new DataTransfer();
      source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      source.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return true;
    },
    { key: modelKey, x: clientX, y: clientY }
  );
  assert.equal(dispatched, true, `Failed to dispatch drag-drop for builtin model ${modelKey}`);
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
 * Read the first scene document from `<projectDir>/scenes/<id>/scene.json`.
 * @param {string} projectDir
 * @returns {Promise<{ project: Record<string, any>; scene: Record<string, any>; scenePath: string }>}
 */
async function readSavedProjectAndScene(projectDir) {
  const projectRaw = await fsPromises.readFile(path.join(projectDir, 'project.json'), 'utf8');
  /** @type {Record<string, any>} */
  const project = JSON.parse(projectRaw);
  const scenesDir = path.join(projectDir, 'scenes');
  const entries = await fsPromises.readdir(scenesDir, { withFileTypes: true });
  const sceneFolder = entries.find((e) => e.isDirectory());
  assert.ok(sceneFolder, 'Expected at least one scene folder in projectDir/scenes');
  const scenePath = path.join(scenesDir, sceneFolder.name, 'scene.json');
  const sceneRaw = await fsPromises.readFile(scenePath, 'utf8');
  return { project, scene: JSON.parse(sceneRaw), scenePath };
}

/**
 * Seed a valid project on disk with custom scenes and optional dashboards.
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

describe('Tier 3: Pairwise Cross-Feature Combinations (A–F)', () => {
  it('T3-01 [A×B]: Builtin Drag-Drop (R1) + Warehouse Inspector Persistence (R2)', { timeout: 90_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-01-');
    const userDataDir = await createTempNtfsDir('twin-t3-01-ud-');
    let studio = await launchTwinStudio({ userDataDir });
    try {
      await studio.page.getByRole('button', { name: '新建项目' }).first().waitFor({ state: 'visible', timeout: 20_000 });
      await studio.stubOpenDialog([projectDir]);
      await studio.page.getByRole('button', { name: '新建项目' }).first().click();
      const createDialog = studio.page.getByRole('dialog', { name: '新建项目' });
      await createDialog.waitFor({ state: 'visible', timeout: 10_000 });
      const nameInput = createDialog.locator('#project-name');
      await nameInput.waitFor({ state: 'visible', timeout: 10_000 });
      await studio.page.waitForFunction(() => {
        const input = document.querySelector('#project-name');
        const modal = input?.closest('.ant-modal');
        if (!input || !modal) return false;
        return !modal.className.includes('enter') && !modal.className.includes('appear') && getComputedStyle(modal).opacity === '1';
      }, undefined, { timeout: 3_000 }).catch(() => {});
      await studio.page.waitForTimeout(100);
      await nameInput.fill('Pairwise-AB-项目');
      if ((await nameInput.inputValue()) !== 'Pairwise-AB-项目') {
        await nameInput.fill('Pairwise-AB-项目');
      }
      assert.equal(await nameInput.inputValue(), 'Pairwise-AB-项目', 'Project name input must match expected projectName');
      await createDialog.getByRole('button', { name: '选择位置并创建' }).click();
      await studio.page.waitForFunction(() => {
        const errEl = document.querySelector('.ant-message-error');
        if (errEl && errEl.textContent?.trim()) {
          throw new Error(`Project creation failed: ${errEl.textContent.trim()}`);
        }
        return !document.querySelector('[role="dialog"][aria-label="新建项目"], .ant-modal');
      }, undefined, { timeout: 15_000 });
      await createDialog.waitFor({ state: 'hidden', timeout: 5_000 });

      // R1 Target: auto-enter default warehouse scene editor directly
      await waitForEditorReady(studio.page, 25_000);
      await dragBuiltinModelToViewport(studio.page, 'industrial-robot');
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 1, undefined, { timeout: 10_000 });
      await studio.page.locator('.tree-name').first().click();

      // Select placed entity and verify R2 robot-agv Inspector fields
      const stationInput = studio.page.getByLabel(/工位编号|工位编码|stationCode/i).first();
      await stationInput.waitFor({ state: 'visible', timeout: 8_000 });
      await stationInput.fill('ST-PAIR-01');
      await studio.page.keyboard.press('Enter');

      const payloadInput = studio.page.getByLabel(/额定负载|负载|payloadKg/i).first();
      await payloadInput.waitFor({ state: 'visible', timeout: 6_000 });
      await payloadInput.fill('85');
      await studio.page.keyboard.press('Enter');

      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });
      await assertNoRuntimeErrors(studio.errors, studio.page);

      await studio.close();
      studio = await launchTwinStudio({ userDataDir });
      await openProjectAndEnterEditor(studio, projectDir);

      const { scene } = await readSavedProjectAndScene(projectDir);
      assert.equal(scene.entities.length, 1);
      const entity = scene.entities[0];
      assert.equal(entity.parameters?.warehouse?.category, 'robot-agv');
      assert.equal(entity.parameters?.warehouse?.stationCode, 'ST-PAIR-01');
      assert.equal(entity.parameters?.warehouse?.payloadKg, 85);
      assert.equal(Object.keys(entity.components ?? {}).length, 0);

      await studio.page.locator('.tree-name').getByText(entity.name).first().click();
      const reloadedStation = await studio.page.getByLabel(/工位编号|工位编码|stationCode/i).first().inputValue();
      assert.equal(reloadedStation, 'ST-PAIR-01');
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(userDataDir);
      await removeTempDir(projectDir);
    }
  });

  it('T3-02 [A×C]: Collapsible AssetPanel (R1) + Dashboard HUD/Split-Pane Coexistence (R3)', { timeout: 90_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-02-');
    const studio = await launchTwinStudio();
    try {
      await createProjectAndEnterEditor(studio, projectDir, 'Pairwise-AC-项目');
      await dragBuiltinModelToViewport(studio.page, 'cargo-box');
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 1, undefined, { timeout: 8_000 });

      // R1: Collapse expanded AssetPanel and assert viewport >= 75% height & transform toolbar outside canvas
      const collapseBtn = studio.page.locator('button[aria-label*="收起资源"], .asset-panel button[aria-label*="收起"], button[aria-label*="收起面板"]').first();
      await collapseBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await collapseBtn.click();
      await studio.page.locator('[data-builtin-model="cargo-box"]').first().waitFor({ state: 'hidden', timeout: 6_000 });
      await assertViewportHeightRatio(studio.page, 0.75);
      await assertToolbarOutsideCanvas(studio.page);

      // R3: Enter Preview and activate non-blocking Dashboard HUD over live 3D viewport
      await studio.page.getByRole('button', { name: '运行预览' }).click();
      await openDashboardHud(studio.page);
      const hudEmpty = studio.page.locator('.dashboard-hud-empty').first();
      await studio.page.waitForFunction(() => {
        return Boolean(
          document.querySelector('.dw-hud-overlay, [data-testid="dashboard-hud-overlay"], .dw-workspace.is-hud, .dw-workspace.is-split') ||
            document.querySelector('.dashboard-hud-empty')
        );
      }, undefined, { timeout: 6_000 });
      if (await hudEmpty.isVisible().catch(() => false)) {
        await studio.page.getByRole('button', { name: '打开大屏编排' }).first().click();
        await studio.page.getByLabel('新建大屏名称').fill('AC联动大屏');
        await studio.page.getByRole('button', { name: '新建', exact: true }).click();
        await studio.page.getByRole('button', { name: '+ 仓储孪生预设' }).click();
        await studio.page.getByRole('button', { name: '保存大屏' }).click();
        await studio.page.waitForFunction(() => {
          const tb = document.querySelector('.dw-toolbar');
          return Boolean(tb && !tb.textContent?.includes('未保存') && tb.textContent?.includes('已保存'));
        }, undefined, { timeout: 6_000 });
        if (await studio.page.getByRole('button', { name: '关闭工作区' }).isVisible().catch(() => false)) {
          await studio.page.getByRole('button', { name: '关闭工作区' }).click();
        } else {
          await studio.page.keyboard.press('Escape');
        }
      }
      const nonBlockingWorkspace = studio.page.locator('.dw-hud-overlay, [data-testid="dashboard-hud-overlay"], .dw-workspace.is-hud, .dw-workspace.is-split').first();
      await nonBlockingWorkspace.waitFor({ state: 'visible', timeout: 6_000 });

      // 3D canvas must stay visible and WebGL2 active behind/beside HUD
      await assertWebGL2Active(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('T3-03 [A×D]: Save/Undo Scene Version (R1) + Preview Simulation & Ring-Buffer Rewind (R4)', { timeout: 90_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-03-');
    const studio = await launchTwinStudio();
    try {
      await createProjectAndEnterEditor(studio, projectDir, 'Pairwise-AD-项目');
      const saveBtn = studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' });
      const savedToast = studio.page.getByText('场景已保存');

      await dragBuiltinModelToViewport(studio.page, 'belt-conveyor', { xRatio: 0.45 });
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 1, undefined, { timeout: 8_000 });
      await saveBtn.click();
      await savedToast.waitFor({ state: 'visible', timeout: 8_000 });
      await studio.page.waitForFunction(() => {
        const btn = Array.from(document.querySelectorAll('.scene-toolbar button')).find(
          (b) => (b.textContent ?? '').replace(/\s+/g, '') === '保存'
        );
        return Boolean(btn instanceof HTMLButtonElement && btn.disabled);
      }, undefined, { timeout: 8_000 });
      await savedToast.waitFor({ state: 'hidden', timeout: 8_000 });

      await dragBuiltinModelToViewport(studio.page, 'cargo-scanner', { xRatio: 0.6 });
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 2, undefined, { timeout: 8_000 });
      await studio.page.waitForFunction(() => {
        const btn = Array.from(document.querySelectorAll('.scene-toolbar button')).find(
          (b) => (b.textContent ?? '').replace(/\s+/g, '') === '保存'
        );
        return Boolean(btn instanceof HTMLButtonElement && !btn.disabled);
      }, undefined, { timeout: 8_000 });
      await saveBtn.click();
      await savedToast.waitFor({ state: 'visible', timeout: 8_000 });
      await studio.page.waitForFunction(() => {
        const btn = Array.from(document.querySelectorAll('.scene-toolbar button')).find(
          (b) => (b.textContent ?? '').replace(/\s+/g, '') === '保存'
        );
        return Boolean(btn instanceof HTMLButtonElement && btn.disabled);
      }, undefined, { timeout: 8_000 });

      // Enter Preview -> generate & apply warehouse simulation rules -> start simulation -> rewind ring buffer
      await studio.page.getByRole('button', { name: '运行预览' }).click();
      const simBar = studio.page.locator('[aria-label="仿真控制条"]').first();
      await simBar.waitFor({ state: 'visible', timeout: 8_000 });
      await simBar.getByRole('button', { name: /仿真编排/ }).first().click();
      const scenarioDrawer = studio.page.locator('.sim-scenario-drawer').first();
      await scenarioDrawer.waitFor({ state: 'visible', timeout: 6_000 });
      await scenarioDrawer.getByRole('button', { name: '从场景仓储实体一键生成' }).click();
      await scenarioDrawer.getByRole('button', { name: '应用到场景' }).click();
      await studio.page.getByText(/仿真编排已应用到当前场景/).waitFor({ state: 'visible', timeout: 6_000 });
      await scenarioDrawer.getByRole('button', { name: '关闭', exact: true }).click();
      await scenarioDrawer.waitFor({ state: 'hidden', timeout: 6_000 });
      await ensureSimulationRunning(studio.page);
      await studio.page.waitForTimeout(2500);

      await studio.page.getByRole('button', { name: '时光回溯' }).click();
      // R4: Frictionless entry — timeline opens directly WITHOUT ambush 15-field range modal
      await studio.page.locator('[aria-label="历史时间轴"]').waitFor({ state: 'visible', timeout: 6_000 });
      assert.equal(await studio.page.locator('.history-range-modal').isVisible(), false, 'History entry should not ambush with range modal');

      const slider = studio.page.locator('input.history-track-slider');
      await slider.waitFor({ state: 'visible', timeout: 6_000 });
      await studio.page.waitForFunction(() => {
        const el = document.querySelector('input.history-track-slider');
        return el instanceof HTMLInputElement && !el.disabled;
      }, undefined, { timeout: 8_000 });
      assert.equal(await slider.isEnabled(), true, 'Ring-buffer timeline slider must be enabled');

      await studio.page.getByRole('button', { name: '返回实时' }).click();
      const confirmLiveDialog = studio.page.getByRole('dialog', { name: '返回实时预览？' });
      await confirmLiveDialog.waitFor({ state: 'visible', timeout: 6_000 });
      await confirmLiveDialog.getByRole('button', { name: '返回实时' }).click();
      await confirmLiveDialog.waitFor({ state: 'hidden', timeout: 6_000 });
      await studio.page.getByRole('button', { name: '退出预览' }).waitFor({ state: 'visible', timeout: 10_000 });
      await studio.page.getByRole('button', { name: '退出预览' }).click();

      // Verify Ctrl+Z undo in editor remains intact after preview+history roundtrip
      const beforeUndo = await studio.page.locator('.tree-name').count();
      await studio.page.locator('[aria-label="三维场景视口"]').click();
      await studio.page.keyboard.press('Control+z');
      await studio.page.waitForFunction(
        (prev) => document.querySelectorAll('.tree-name').length < prev,
        beforeUndo,
        { timeout: 6_000 }
      );
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('T3-04 [A×E]: Non-Blocking Visuals Drawer (R1) + Live Lighting Preset & Fog Updates (R5)', { timeout: 90_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-04-');
    const studio = await launchTwinStudio();
    try {
      await createProjectAndEnterEditor(studio, projectDir, 'Pairwise-AE-项目');
      await dragBuiltinModelToViewport(studio.page, 'server-rack');
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 1, undefined, { timeout: 8_000 });

      const viewport = studio.page.locator('[aria-label="三维场景视口"]').first();
      const beforeShot = await viewport.screenshot({ type: 'png', animations: 'disabled' });

      // R1 + R5: Open Visuals drawer (non-blocking) and verify viewport stays unobscured and interactive
      await studio.page.getByRole('button', { name: /场景设置|视觉与环境|视觉设置/ }).first().click();
      await ensureLightingTabIfPresent(studio.page);
      const presetControl = studio.page.getByLabel(/光照预设|视觉预设/).first();
      await presetControl.waitFor({ state: 'visible', timeout: 6_000 });

      // Ensure no blocking modal mask blocks direct canvas pointer interaction
      const vpBox = await viewport.boundingBox();
      assert.ok(vpBox, 'Viewport boundingBox required');
      const hitCanvas = await studio.page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        return Boolean(el && el.closest('[aria-label="三维场景视口"]'));
      }, { x: vpBox.x + vpBox.width * 0.35, y: vpBox.y + vpBox.height * 0.5 });
      assert.equal(hitCanvas, true, 'Visuals drawer must be non-blocking over the 3D viewport');

      // Switch preset live to warehouse-indoor and toggle fog on without closing drawer
      await presetControl.click();
      await studio.page.getByText(/工业仓储室|warehouse-indoor/).first().click();
      const fogToggle = studio.page.getByLabel(/启用雾效|场景雾效/).first();
      await fogToggle.waitFor({ state: 'visible', timeout: 6_000 });
      await fogToggle.click();

      await studio.page.waitForTimeout(300);
      const afterShot = await viewport.screenshot({ type: 'png', animations: 'disabled' });
      assert.equal(beforeShot.equals(afterShot), false, 'Expected immediate live canvas change when switching preset/fog');

      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });

      const { scene } = await readSavedProjectAndScene(projectDir);
      assert.equal(scene.lighting.preset, 'warehouse-indoor');
      assert.equal(scene.environment.fog?.enabled, true);
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('T3-05 [A×F]: Builtin Model Scene Authoring (R1) + Viewer Export & scene-validator Contract Check (F)', { timeout: 120_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-05-');
    const exportDir = await createTempNtfsDir('twin-t3-05-export-');
    const studio = await launchTwinStudio();
    /** @type {import('../types.d.ts').ServerHandle | undefined} */
    let server;
    /** @type {import('../types.d.ts').PwBrowser | undefined} */
    let browser;
    try {
      await createProjectAndEnterEditor(studio, projectDir, 'Pairwise-AF-项目');
      await dragBuiltinModelToViewport(studio.page, 'cargo-box');
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 1, undefined, { timeout: 8_000 });

      // Add a box primitive via toolbar
      await studio.page.getByRole('button', { name: '创建' }).click();
      await studio.page.getByText('立方体').click();
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 2, undefined, { timeout: 8_000 });

      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });

      // Export Viewer directory
      await studio.stubOpenDialog([exportDir]);
      await studio.page.getByRole('button', { name: '导出' }).click();
      await studio.page.getByRole('radio', { name: '文件夹' }).check();
      await studio.page.getByRole('button', { name: '选择位置并导出' }).click();
      await studio.page.getByText(/Viewer 已导出/).waitFor({ state: 'visible', timeout: 10_000 });
      await assertNoRuntimeErrors(studio.errors, studio.page);

      const exportEntries = await fsPromises.readdir(exportDir, { withFileTypes: true });
      const viewerFolder = exportEntries.find((entry) => entry.isDirectory() && entry.name.startsWith('viewer-'));
      assert.ok(viewerFolder, 'Expected viewer-<projectId> subfolder in exportDir');
      const viewerRoot = path.join(exportDir, viewerFolder.name);

      // Serve exported directory and verify in headless Chromium
      server = await startStaticServer(viewerRoot);
      const pw = await loadPlaywright();
      browser = await launchBrowser(pw);
      /** @type {import('../types.d.ts').RuntimeErrorBag} */
      const viewerErrors = { pageErrors: [], consoleErrors: [], webglErrors: [], stderrLines: [] };
      const vPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      attachBrowserErrorMonitors(vPage, viewerErrors);

      await vPage.goto(`${server.url}/index.html`, { waitUntil: 'domcontentloaded' });
      assert.equal(await vPage.locator('meta[name="twin-viewer-runtime"]').getAttribute('content'), getExpectedViewerRuntimeVersion());
      await vPage.waitForFunction(() => {
        const loading = document.querySelector('#loading');
        return Boolean(loading && loading.hasAttribute('hidden'));
      }, undefined, { timeout: 20_000 });
      await assertWebGL2Active(vPage, '#viewport canvas');
      await assertCanvasRenderedNonBlank(vPage, '#viewport canvas');
      await assertNoRuntimeErrors(viewerErrors, vPage);

      // Primitive-only scene passes platform/scene-validator
      const validatorRes = await runSceneValidator(createMinimalValidScene({
        entities: [{
          entityId: crypto.randomUUID(),
          name: 'Gate Box',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
          parameters: {},
          components: {}
        }]
      }));
      assert.equal(validatorRes.ok, true);
    } finally {
      if (browser) await browser.close();
      if (server) await server.close();
      await studio.close();
      await removeTempDir(exportDir);
      await removeTempDir(projectDir);
    }
  });

  it('T3-06 [B×C]: Warehouse Differentiated Selection (R2) + Dashboard device-property-card Linkage (R3)', { timeout: 90_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-06-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const rackId = crypto.randomUUID();
    const tankId = crypto.randomUUID();

    const scene = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [
        {
          entityId: rackId,
          name: '核心机柜-A1',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [-2, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 2, 1] },
          parameters: {
            warehouse: {
              category: 'facility-infra',
              subType: 'server-rack',
              code: 'RACK-A1',
              status: 'normal',
              rackCode: 'DC-A01',
              totalU: 42,
              usedU: 30,
              powerKw: 11.2,
              doorOpenDeg: 0
            }
          },
          components: {}
        },
        {
          entityId: tankId,
          name: '冷媒储罐-T1',
          kind: 'cylinder',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [3, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 2, 1] },
          parameters: {
            warehouse: {
              category: 'facility-infra',
              subType: 'tank',
              code: 'TANK-T1',
              status: 'normal',
              medium: '液氮冷媒',
              capacityM3: 60,
              levelPct: 75,
              pressureLimit: 1.2
            }
          },
          components: {}
        }
      ]
    });

    await seedProjectOnDisk(projectDir, { projectName: 'Pairwise-BC-项目', scenes: [{ name: '仓库主区', scene }] });
    const studio = await launchTwinStudio();
    studio.page.on('dialog', (d) => {
      void /** @type {any} */ (d).dismiss().catch(() => {});
    });
    try {
      await openProjectAndEnterEditor(studio, projectDir);

      // Open Dashboard Studio modal, create & preview warehouse preset, verify scoped .dw-surface clicks without fake campus defaults
      const studioBtn = studio.page.getByRole('button', { name: /大屏组件|大屏叠加|大屏 HUD/ }).first();
      await studioBtn.click();
      const editRadio = studio.page.getByRole('radio', { name: '大屏编辑' }).first();
      if (await editRadio.isVisible().catch(() => false)) {
        await editRadio.click();
      } else if (await studio.page.getByText('大屏编辑').first().isVisible().catch(() => false)) {
        await studio.page.getByText('大屏编辑').first().click();
      }
      if (await studio.page.getByRole('button', { name: '进入编排模式' }).isVisible().catch(() => false)) {
        await studio.page.getByRole('button', { name: '进入编排模式' }).click();
      }
      await studio.page.getByLabel('新建大屏名称').fill('BC联动大屏');
      await studio.page.getByRole('button', { name: '新建', exact: true }).click();
      await studio.page.getByRole('button', { name: '+ 仓储孪生预设' }).click();
      await studio.page.getByRole('button', { name: '预览', exact: true }).click();

      const dwSurface = studio.page.locator('.dw-surface').first();
      await dwSurface.waitFor({ state: 'visible', timeout: 6_000 });
      const bodyText = await dwSurface.innerText();
      assertNoFakeCampusDefaults(bodyText);

      // Click nodes strictly inside .dw-surface -> verify device-property-card updates with real warehouse attributes
      await dwSurface.getByText('核心机柜-A1').first().click();
      await studio.page.waitForFunction(() => {
        const text = document.querySelector('.dw-surface')?.textContent ?? '';
        return text.includes('RACK-A1') || text.includes('30/42 U') || text.includes('11.2 kW');
      }, undefined, { timeout: 6_000 });

      await dwSurface.getByText('冷媒储罐-T1').first().click();
      await studio.page.waitForFunction(() => {
        const text = document.querySelector('.dw-surface')?.textContent ?? '';
        return text.includes('TANK-T1') || text.includes('75%') || text.includes('60 m³');
      }, undefined, { timeout: 6_000 });

      // Save dashboard and close Dashboard Studio modal cleanly before interacting with SceneTree
      await studio.page.getByRole('button', { name: '返回编辑' }).click();
      await studio.page.getByRole('button', { name: '保存大屏' }).click();
      await studio.page.waitForFunction(() => {
        const tb = document.querySelector('.dw-toolbar');
        return Boolean(tb && !tb.textContent?.includes('未保存') && tb.textContent?.includes('已保存'));
      }, undefined, { timeout: 6_000 });
      const closeStudioBtn = studio.page.getByRole('dialog').getByRole('button', { name: /^(Close|关闭)$/ }).first();
      if (await closeStudioBtn.isVisible().catch(() => false)) {
        await closeStudioBtn.click();
      } else {
        await studio.page.keyboard.press('Escape');
      }
      await studio.page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 6_000 }).catch(() => {});

      // Verify SceneTree & 3D viewport are unobstructed after closing modal
      await studio.page.locator('.tree-name').getByText('核心机柜-A1').first().click();
      assert.equal(await studio.page.locator('#entity-name').inputValue(), '核心机柜-A1');
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('T3-07 [B×D]: 1-Click Inline Warehouse Binding (R2) + Scenario Simulation Visual Hook (R4)', { timeout: 90_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-07-');
    const studio = await launchTwinStudio();
    try {
      await createProjectAndEnterEditor(studio, projectDir, 'Pairwise-BD-项目');
      await dragBuiltinModelToViewport(studio.page, 'server-rack', { xRatio: 0.45 });
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 1, undefined, { timeout: 8_000 });
      await dragBuiltinModelToViewport(studio.page, 'belt-conveyor', { xRatio: 0.6 });
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 2, undefined, { timeout: 8_000 });

      // Select server-rack and trigger 1-click inline binding in Inspector
      await studio.page.locator('.tree-name').first().click();
      const inlineBindBtn = studio.page.getByRole('button', { name: /一键绑定|绑定设备|生成设备绑定/ }).first();
      await inlineBindBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await inlineBindBtn.click();

      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });

      const { scene } = await readSavedProjectAndScene(projectDir);
      assert.ok(scene.mqtt.bindings.length >= 1, 'Expected 1-click inline binding to add mqtt.bindings entry');
      assert.ok(
        typeof scene.mqtt.bindings[0].ttlMs === 'number' && scene.mqtt.bindings[0].ttlMs > 0,
        'Expected explicit finite positive ttlMs on inline binding'
      );

      // Enter Preview -> ensure simulation running -> add fault via SimulationScenarioPanel if 0 faults -> trigger fault
      await studio.page.getByRole('button', { name: '运行预览' }).click();
      await ensureSimulationRunning(studio.page);

      const scenarioBtn = studio.page.getByRole('button', { name: /仿真编排/ }).first();
      if ((await scenarioBtn.innerText()).includes('0 故障')) {
        await scenarioBtn.click();
        await studio.page.getByRole('button', { name: '添加故障' }).first().click();
        await studio.page.getByRole('button', { name: '应用到场景' }).first().click();
        await studio.page.getByText(/仿真编排已应用到当前场景/).waitFor({ state: 'visible', timeout: 6_000 });
        await studio.page.getByRole('dialog').getByRole('button', { name: '关闭' }).first().click();
      }

      await clickSimulationFaultMenuItem(studio.page, /注入故障|FAULT_/i);

      const simBar = studio.page.locator('[aria-label="仿真控制条"]').first();
      await simBar.getByText('故障注入 (1)').waitFor({ state: 'visible', timeout: 6_000 });
      await simBar.getByRole('button', { name: /故障注入/ }).first().click();
      const faultMenu = studio.page.locator('[role="menu"]:visible').last();
      await faultMenu.waitFor({ state: 'visible', timeout: 6_000 });
      await faultMenu.getByRole('menuitem', { name: /解除故障：/ }).first().waitFor({ state: 'visible', timeout: 6_000 });
      await studio.page.keyboard.press('Escape');
      await faultMenu.waitFor({ state: 'hidden', timeout: 4_000 }).catch(() => {});
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('T3-08 [B×E]: Warehouse Instance Isolation / Door Hook (R2) + studio vs cyber-night + Bloom (R5)', { timeout: 90_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-08-');
    const studio = await launchTwinStudio();
    try {
      await createProjectAndEnterEditor(studio, projectDir, 'Pairwise-BE-项目');
      await dragBuiltinModelToViewport(studio.page, 'server-rack', { xRatio: 0.4 });
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 1, undefined, { timeout: 8_000 });
      await dragBuiltinModelToViewport(studio.page, 'server-rack', { xRatio: 0.65 });
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 2, undefined, { timeout: 8_000 });

      // Modify Instance 1 doorOpenDeg / status; leave Instance 2 untouched
      await studio.page.locator('.tree-name').first().click();
      const doorInput = studio.page.getByLabel(/柜门开角|门开角|doorOpenDeg/i).first();
      await doorInput.waitFor({ state: 'visible', timeout: 6_000 });
      await doorInput.fill('90');
      await studio.page.keyboard.press('Enter');

      // Switch preset studio -> cyber-night with bloom
      await studio.page.getByRole('button', { name: /场景设置|视觉与环境|视觉设置/ }).first().click();
      await ensureLightingTabIfPresent(studio.page);
      const presetSelect = studio.page.getByLabel(/光照预设|视觉预设/).first();
      await presetSelect.waitFor({ state: 'visible', timeout: 6_000 });
      await presetSelect.click();
      await studio.page.getByText(/展厅棚拍|studio/i).first().click();
      await studio.page.waitForTimeout(200);

      await presetSelect.click();
      await studio.page.getByText(/夜视数字孪生|cyber-night/i).first().click();
      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });

      const { scene } = await readSavedProjectAndScene(projectDir);
      assert.equal(scene.entities.length, 2);
      assert.equal(scene.entities[0].parameters?.warehouse?.doorOpenDeg, 90);
      assert.equal(scene.entities[1].parameters?.warehouse?.doorOpenDeg, 0);
      assert.equal(scene.lighting.preset, 'cyber-night');

      await assertWebGL2Active(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('T3-09 [B×F]: Warehouse Profile Export in Viewer (R2) + scene-validator Boundary Check (F)', { timeout: 120_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-09-');
    const exportDir = await createTempNtfsDir('twin-t3-09-export-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const cargoId = crypto.randomUUID();

    const warehouseBoxScene = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [
        {
          entityId: cargoId,
          name: '冷链托盘-09',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1.5, 1, 1.5] },
          parameters: {
            warehouse: {
              category: 'cargo-unit',
              sku: 'SKU-VIEWER-09',
              cargoName: '冷链托盘货物',
              weightKg: 42,
              quantity: 12,
              storageType: 'cold-chain',
              flowStatus: 'stored'
            }
          },
          components: {}
        }
      ]
    });

    // (1) scene-validator accepts primitive entities carrying parameters.warehouse
    const okRes = await runSceneValidator(warehouseBoxScene);
    assert.equal(okRes.ok, true, `Expected primitive scene with warehouse profile to pass validator: ${JSON.stringify(okRes)}`);

    // (2) scene-validator rejects model entities with UNSUPPORTED_SCENE
    const modelRes = await runSceneValidator(createMinimalValidScene({
      entities: [{
        entityId: crypto.randomUUID(),
        name: 'Warehouse Model',
        kind: 'model',
        folderId: null,
        visible: true,
        locked: false,
        assetId: crypto.randomUUID(),
        transform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
        parameters: warehouseBoxScene.entities[0].parameters,
        components: {}
      }]
    }));
    assert.deepEqual(modelRes, { ok: false, code: 'UNSUPPORTED_SCENE' });

    // (3) Export Viewer via Electron and render in Chromium
    await seedProjectOnDisk(projectDir, { projectName: 'Pairwise-BF-项目', scenes: [{ name: '冷链库区', scene: warehouseBoxScene }] });
    const studio = await launchTwinStudio();
    /** @type {import('../types.d.ts').ServerHandle | undefined} */
    let server;
    /** @type {import('../types.d.ts').PwBrowser | undefined} */
    let browser;
    try {
      await openProjectAndEnterEditor(studio, projectDir);
      await studio.stubOpenDialog([exportDir]);
      await studio.page.getByRole('button', { name: '导出' }).click();
      await studio.page.getByRole('radio', { name: '文件夹' }).check();
      await studio.page.getByRole('button', { name: '选择位置并导出' }).click();
      await studio.page.getByText(/Viewer 已导出/).waitFor({ state: 'visible', timeout: 10_000 });

      const viewerRoot = path.join(exportDir, `viewer-${projectId}`);
      const exportedSceneRaw = await fsPromises.readFile(path.join(viewerRoot, 'scenes', `${sceneId}.json`), 'utf8');
      const exportedScene = JSON.parse(exportedSceneRaw);
      assert.equal(exportedScene.entities[0].parameters.warehouse.sku, 'SKU-VIEWER-09');

      server = await startStaticServer(viewerRoot);
      const pw = await loadPlaywright();
      browser = await launchBrowser(pw);
      /** @type {import('../types.d.ts').RuntimeErrorBag} */
      const viewerErrors = { pageErrors: [], consoleErrors: [], webglErrors: [], stderrLines: [] };
      const vPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      attachBrowserErrorMonitors(vPage, viewerErrors);
      await vPage.goto(`${server.url}/index.html`, { waitUntil: 'domcontentloaded' });
      await vPage.waitForFunction(() => document.querySelector('#loading')?.hasAttribute('hidden') === true, undefined, { timeout: 20_000 });
      await assertWebGL2Active(vPage, '#viewport canvas');
      await assertCanvasRenderedNonBlank(vPage, '#viewport canvas');
      await assertNoRuntimeErrors(viewerErrors, vPage);
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      if (browser) await browser.close();
      if (server) await server.close();
      await studio.close();
      await removeTempDir(exportDir);
      await removeTempDir(projectDir);
    }
  });

  it('T3-10 [C×D]: Dashboard patrol-timeline / controlSimulation (R3) + Simulation & History Sync (R4)', { timeout: 90_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-10-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const agvId = crypto.randomUUID();
    const ruleId = crypto.randomUUID();

    const scene = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [
        {
          entityId: agvId,
          name: 'AGV-同步车',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 0.6, 1.4] },
          parameters: {
            warehouse: {
              category: 'robot-agv',
              code: 'AGV-CD',
              stationCode: 'ST-CD',
              mode: 'amr-nav',
              payloadKg: 100,
              cycleSec: 5,
              status: 'running',
              batteryPct: 95,
              maxSpeedMps: 2,
              workRadiusM: 10
            }
          },
          components: {}
        }
      ],
      simulation: {
        enabled: false,
        speed: 1,
        tickIntervalMs: 200,
        autoRecord: false,
        rules: [
          {
            ruleId,
            name: 'AGV路径',
            enabled: true,
            kind: 'agv-path',
            entityId: agvId,
            deviceId: 'DEV-AGV-CD',
            waypoints: [[0, 0.5, 0], [6, 0.5, 0], [6, 0.5, 6]],
            speedMps: 2,
            loop: true
          }
        ],
        faults: []
      }
    });

    const dashId = crypto.randomUUID();
    const staticSourceId = crypto.randomUUID();
    const optionsQueryId = crypto.randomUUID();
    const timelineWidgetId = crypto.randomUUID();
    const btnWidgetId = crypto.randomUUID();
    const dashboard = createMinimalValidDashboard({
      dashboardId: dashId,
      projectId,
      name: 'CD联动大屏',
      sources: [{ id: staticSourceId, name: '静态控制选项', kind: 'static' }],
      queries: [
        {
          id: optionsQueryId,
          name: '仿真控制选项',
          sourceId: staticSourceId,
          shape: 'rows',
          mode: 'static',
          staticValue: [
            { value: 'start', label: '启动' },
            { value: 'pause', label: '暂停' }
          ]
        }
      ],
      widgets: [
        {
          id: btnWidgetId,
          type: 'segmented-control',
          variant: 'default',
          componentVersion: 1,
          name: '仿真启停',
          layout: { x: 24, y: 24, width: 280, height: 64, zIndex: 1, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: { label: '仿真控制', value: 'pause', disabled: false },
          styleOverrides: {},
          bindings: { options: { queryId: optionsQueryId } }
        },
        {
          id: timelineWidgetId,
          type: 'patrol-timeline',
          variant: 'history',
          componentVersion: 1,
          name: '回溯时间条',
          layout: { x: 24, y: 880, width: 800, height: 120, zIndex: 2, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: { start: 1_700_000_000_000, end: 1_700_000_060_000, value: 1_700_000_000_000, playing: false },
          styleOverrides: {},
          bindings: {}
        }
      ],
      rules: [
        {
          id: crypto.randomUUID(),
          sourceWidgetId: btnWidgetId,
          enabled: true,
          event: 'change',
          actions: [{ type: 'controlSimulation', command: 'start' }]
        },
        {
          id: crypto.randomUUID(),
          sourceWidgetId: timelineWidgetId,
          enabled: true,
          event: 'change',
          actions: [{ type: 'seekTime', timeUtcMs: { source: 'event', path: 'value' } }]
        }
      ]
    });

    await seedProjectOnDisk(projectDir, { projectName: 'Pairwise-CD-项目', scenes: [{ name: 'CD联动区', scene }], dashboards: [dashboard] });
    const studio = await launchTwinStudio();
    try {
      await openProjectAndEnterEditor(studio, projectDir);
      await studio.page.getByRole('button', { name: '运行预览' }).click();
      const simBar = studio.page.locator('[aria-label="仿真控制条"]').first();
      await simBar.waitFor({ state: 'visible', timeout: 8_000 });
      await simBar.getByText('仿真空闲').waitFor({ state: 'visible', timeout: 6_000 });
      const preClickText = await simBar.innerText();
      assert.ok(!preClickText.includes('仿真运行中'), `Expected simulation idle before Dashboard start click, got: ${preClickText}`);

      // Open HUD overlay via Preview Segmented ('HUD') and trigger controlSimulation from Dashboard widget inside .dw-surface
      await openDashboardHud(studio.page);

      const hudWorkspace = studio.page.locator('.dw-hud-overlay, [data-testid="dashboard-hud-overlay"], .dw-workspace.is-hud, .dw-workspace.is-split').first();
      await hudWorkspace.waitFor({ state: 'visible', timeout: 6_000 });
      const preHudSimText = await simBar.innerText();
      assert.ok(!preHudSimText.includes('仿真运行中'), `Expected simulation still idle before clicking 启动, got: ${preHudSimText}`);

      await studio.page.locator('.dw-surface').getByRole('button', { name: '启动' }).first().click();
      await simBar.getByText('仿真运行中').waitFor({ state: 'visible', timeout: 6_000 });

      await studio.page.waitForTimeout(1500);
      await studio.page.waitForFunction(() => {
        const text = document.querySelector('[aria-label="仿真控制条"]')?.textContent ?? '';
        const match = text.match(/缓存\s*(\d+)\s*条/);
        return Boolean(match && Number(match[1]) >= 2);
      }, undefined, { timeout: 6_000 });

      await studio.page.getByRole('button', { name: '时光回溯' }).click();
      await studio.page.locator('[aria-label="历史时间轴"]').waitFor({ state: 'visible', timeout: 6_000 });
      const historySlider = studio.page.locator('input.history-track-slider').first();
      await studio.page.waitForFunction(() => {
        const el = document.querySelector('input.history-track-slider');
        const playState = document.querySelector('.history-play-state')?.textContent ?? '';
        return el instanceof HTMLInputElement && !el.disabled && Number(el.max) > Number(el.min) && !playState.includes('正在定位');
      }, undefined, { timeout: 10_000 });

      // Scrub the seeded `patrol-timeline` widget in `.dw-surface` to verify `seekTime` synchronization with History
      const patrolSlider = studio.page.locator('.dw-surface input[aria-label="巡检时间"]').first();
      await patrolSlider.waitFor({ state: 'visible', timeout: 6_000 });
      await studio.page.waitForFunction(() => {
        const el = document.querySelector('.dw-surface input[aria-label="巡检时间"]');
        return el instanceof HTMLInputElement && !el.disabled && Number(el.max) > Number(el.min);
      }, undefined, { timeout: 6_000 });

      const patrolBefore = await patrolSlider.evaluate((el) => {
        const input = /** @type {HTMLInputElement} */ (el);
        return { min: Number(input.min), max: Number(input.max), value: Number(input.value) };
      });
      const patrolOutputBefore = await studio.page.locator('.dw-surface .td-spatial-timeline output').first().innerText();
      const historyValBefore = await historySlider.evaluate((el) => Number(/** @type {HTMLInputElement} */ (el).value));

      const targetTime = patrolBefore.value >= patrolBefore.max ? patrolBefore.min : patrolBefore.max;
      await patrolSlider.fill(String(targetTime));
      await studio.page.waitForFunction((prevVal) => {
        const playState = document.querySelector('.history-play-state')?.textContent ?? '';
        const hSlider = document.querySelector('input.history-track-slider');
        return (
          Boolean(playState) &&
          !playState.includes('正在定位') &&
          hSlider instanceof HTMLInputElement &&
          Number(hSlider.value) !== prevVal
        );
      }, historyValBefore, { timeout: 8_000 });

      const historyValAfter = await historySlider.evaluate((el) => Number(/** @type {HTMLInputElement} */ (el).value));
      const patrolOutputAfter = await studio.page.locator('.dw-surface .td-spatial-timeline output').first().innerText();
      assert.notEqual(historyValAfter, historyValBefore, 'Expected patrol-timeline seekTime to update History timeline playhead');
      assert.notEqual(patrolOutputAfter, patrolOutputBefore, 'Expected patrol-timeline time readout to update after scrubbing');
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('T3-11 [C×E]: Transparent Dashboard HUD (droplet/airGlassCyan) (R3) + cyber-night + Fog + Bloom (R5)', { timeout: 90_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-11-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const scene = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [{
        entityId: crypto.randomUUID(),
        name: '夜视发光盒',
        kind: 'box',
        folderId: null,
        visible: true,
        locked: false,
        transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [2, 1, 2] },
        parameters: { color: '#22d3ee', roughness: 0.25, metalness: 0.6 },
        components: {}
      }],
      environment: {
        modelAssetId: null,
        modelTransform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
        modelVisible: true,
        modelOpacity: 1,
        modelVariant: null,
        background: { kind: 'color', visible: true, color: '#070b14' },
        illumination: { kind: 'off' },
        fog: { enabled: true, kind: 'exp2', color: '#09111f', near: 1, far: 120, density: 0.015 }
      },
      lighting: {
        ambientIntensity: 0.4,
        sceneLightsEnabled: true,
        shadows: true,
        exposure: 1.15,
        preset: 'cyber-night',
        toneMapping: 'agx',
        shadowQuality: 'high',
        defaultIbl: true,
        groundStyle: 'grid',
        bloom: { enabled: true, strength: 0.7, radius: 0.4, threshold: 0.75 },
        rules: [],
        overrides: [],
        bake: {}
      }
    });
    const dashboard = createMinimalValidDashboard({ projectId, themeId: 'droplet', name: 'CE夜视大屏' });

    await seedProjectOnDisk(projectDir, { projectName: 'Pairwise-CE-项目', scenes: [{ name: '夜视场景', scene }], dashboards: [dashboard] });
    const studio = await launchTwinStudio();
    try {
      await openProjectAndEnterEditor(studio, projectDir);
      await assertWebGL2Active(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');

      // Enter Preview mode where HUD Segmented control lives
      await studio.page.getByRole('button', { name: '运行预览' }).click();
      await openDashboardHud(studio.page);

      const surface = studio.page.locator('.dw-surface[data-dashboard-theme]').first();
      await surface.waitFor({ state: 'visible', timeout: 6_000 });
      assert.equal(await surface.getAttribute('data-dashboard-theme'), 'droplet');

      // Switch theme in Studio (`大屏编排`), save, and return to Preview HUD to verify `airGlassCyan` + WebGL2
      await studio.page.getByRole('button', { name: '大屏编排' }).first().click();
      const airGlassOption = studio.page.locator('.dw-theme [data-theme-option="airGlassCyan"]').first();
      const dirItem = studio.page.locator('.dw-directory-item').getByText('CE夜视大屏').first();
      await dirItem.waitFor({ state: 'visible', timeout: 8_000 });
      if (!(await airGlassOption.isVisible().catch(() => false))) {
        await dirItem.click();
      }
      await airGlassOption.waitFor({ state: 'visible', timeout: 6_000 });
      await airGlassOption.click();
      assert.equal(
        await studio.page.locator('.dw-surface[data-dashboard-theme]').first().getAttribute('data-dashboard-theme'),
        'airGlassCyan'
      );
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

      const hudOverlay = studio.page.locator('.dw-hud-overlay, [data-testid="dashboard-hud-overlay"]').first();
      await hudOverlay.waitFor({ state: 'visible', timeout: 6_000 });
      const hudSurface = hudOverlay.locator('.dw-surface[data-dashboard-theme]').first();
      await hudSurface.waitFor({ state: 'visible', timeout: 6_000 });
      assert.equal(await hudSurface.getAttribute('data-dashboard-theme'), 'airGlassCyan');
      await assertWebGL2Active(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('T3-12 [C×F]: Dashboard Authoring Parity (R3) + Preview (5227) & Desktop Load + dashboard-validator Static Gate (F)', { timeout: 120_000 }, async () => {
    const sourceId = crypto.randomUUID();
    const scalarQueryId = crypto.randomUUID();
    const projectDir = await createTempNtfsDir('twin-t3-12-');

    /** @type {Record<string, any> | undefined} */
    let titaniumDoc;

    // 1) Static-safe dashboard in azure and titaniumIceBlue passes platform/dashboard-validator
    for (const themeId of ['azure', 'titaniumIceBlue']) {
      const staticDoc = createMinimalValidDashboard({
        themeId,
        name: `CF静态大屏-${themeId}`,
        sources: [{ id: sourceId, name: 'Static', kind: 'static' }],
        queries: [{ id: scalarQueryId, name: 'Throughput', sourceId, shape: 'scalar', mode: 'static', staticValue: 88 }],
        widgets: [{
          id: crypto.randomUUID(),
          type: 'metric-card',
          variant: 'default',
          componentVersion: 1,
          name: '入库效率',
          layout: { x: 24, y: 24, width: 320, height: 180, zIndex: 1, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: { title: '入库效率', unit: '件/分', description: '', value: null, state: 'ready', error: '' },
          styleOverrides: {},
          bindings: { value: { queryId: scalarQueryId } }
        }]
      });
      const validRes = await runDashboardValidator(staticDoc);
      assert.equal(validRes.ok, true, `Expected static dashboard (${themeId}) to pass validator`);
      if (themeId === 'titaniumIceBlue') titaniumDoc = staticDoc;
    }

    // 2) Linked 3D widget scene-viewport/default is rejected by platform/dashboard-validator
    const linkedDoc = createMinimalValidDashboard({
      sources: [{ id: sourceId, name: 'Static', kind: 'static' }],
      queries: [{ id: scalarQueryId, name: 'SceneRef', sourceId, shape: 'sceneRef', mode: 'static', staticValue: {} }],
      widgets: [{
        id: crypto.randomUUID(),
        type: 'scene-viewport',
        variant: 'default',
        componentVersion: 1,
        name: '3D View',
        layout: { x: 0, y: 0, width: 800, height: 500, zIndex: 1, locked: false },
        visibility: { initialVisible: true, hiddenLayout: 'remove' },
        props: { title: '3D View' },
        styleOverrides: {},
        bindings: { scene: { queryId: scalarQueryId } }
      }]
    });
    assert.deepEqual(await runDashboardValidator(linkedDoc), { ok: false, code: 'UNSUPPORTED_DASHBOARD' });

    // 3) Preview server (5227) renders linked warehouse suite cleanly with WebGL2 + Desktop parity
    const server = await startPreviewServer();
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);
    /** @type {import('../types.d.ts').RuntimeErrorBag} */
    const errors = { pageErrors: [], consoleErrors: [], webglErrors: [], stderrLines: [] };
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let studio;
    try {
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        attachBrowserErrorMonitors(page, errors);

        await page.goto(`${server.url}/design/liquid-glass/components.html`, {
          waitUntil: 'domcontentloaded',
          timeout: 60_000
        });
        await page.getByRole('button', { name: '大屏编辑' }).waitFor({ state: 'visible', timeout: 45_000 });
        await page.getByRole('button', { name: '大屏编辑' }).click();
        await page.getByLabel('新建大屏名称').fill('Preview-CF-大屏');
        await page.getByRole('button', { name: '新建' }).click();
        await page.getByRole('button', { name: '+ 三维孪生联动组' }).click();
        await page.locator('.dw-surface [data-testid="twin-scene-canvas"] canvas').first().waitFor({ state: 'visible', timeout: 15_000 });
        await assertWebGL2Active(page, '.dw-surface [data-testid="twin-scene-canvas"] canvas');
        await assertCanvasRenderedNonBlank(page, '.dw-surface [data-testid="twin-scene-canvas"] canvas');
        await page.locator('.dw-theme [data-theme-option="titaniumIceBlue"]').click();
        assert.equal(
          await page.locator('.dw-surface').first().getAttribute('data-dashboard-theme'),
          'titaniumIceBlue'
        );
        await assertNoRuntimeErrors(errors, page);
      } finally {
        await browser.close();
        await server.close();
      }

      // 4) Desktop Load Parity for the validator-approved titaniumIceBlue dashboard
      assert.ok(titaniumDoc, 'titaniumIceBlue dashboard required for Desktop parity');
      const desktopProjectId = crypto.randomUUID();
      const desktopScene = createMinimalValidScene({ projectId: desktopProjectId });
      await seedProjectOnDisk(projectDir, {
        projectName: 'Pairwise-CF-Desktop',
        scenes: [{ name: '主场景', scene: desktopScene }],
        dashboards: [{ ...titaniumDoc, projectId: desktopProjectId }]
      });

      studio = await launchTwinStudio();
      await openProjectAndEnterEditor(studio, projectDir);
      await studio.page.getByRole('button', { name: '大屏组件' }).first().click();
      const editTab = studio.page.getByRole('radio', { name: '大屏编辑' }).first();
      if (await editTab.isVisible().catch(() => false)) {
        await editTab.click();
      } else if (await studio.page.getByText('大屏编辑').first().isVisible().catch(() => false)) {
        await studio.page.getByText('大屏编辑').first().click();
      }
      const dirItem = studio.page.locator('.dw-directory-item').getByText('CF静态大屏-titaniumIceBlue').first();
      await dirItem.waitFor({ state: 'visible', timeout: 8_000 });
      await dirItem.click();
      const desktopSurface = studio.page.locator('.dw-surface[data-dashboard-theme]').first();
      await desktopSurface.waitFor({ state: 'visible', timeout: 8_000 });
      assert.equal(await desktopSurface.getAttribute('data-dashboard-theme'), 'titaniumIceBlue');
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      if (studio) await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('T3-13 [D×E]: History Replay Across warehouse-indoor Visuals & Fog (R4 + R5)', { timeout: 90_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-13-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const conveyorId = crypto.randomUUID();
    const conveyorRuleId = crypto.randomUUID();
    const scene = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [{
        entityId: conveyorId,
        name: '主分拣输送带',
        kind: 'box',
        folderId: null,
        visible: true,
        locked: false,
        transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [4, 0.6, 1] },
        parameters: {
          warehouse: {
            category: 'conveyor-sorter',
            code: 'CONV-DE',
            speedMps: 1.5,
            direction: 'forward',
            widthMm: 800,
            loadPct: 60,
            status: 'running'
          }
        },
        components: {}
      }],
      environment: {
        modelAssetId: null,
        modelTransform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
        modelVisible: true,
        modelOpacity: 1,
        modelVariant: null,
        background: { kind: 'color', visible: true, color: '#1a2433' },
        illumination: { kind: 'off' },
        fog: { enabled: true, kind: 'linear', color: '#1a2433', near: 10, far: 120, density: 0.01 }
      },
      lighting: {
        ambientIntensity: 0.75,
        sceneLightsEnabled: true,
        shadows: true,
        exposure: 1,
        preset: 'warehouse-indoor',
        toneMapping: 'agx',
        shadowQuality: 'high',
        defaultIbl: true,
        groundStyle: 'concrete',
        bloom: { enabled: false, strength: 0.4, radius: 0.3, threshold: 0.8 },
        rules: [],
        overrides: [],
        bake: {}
      },
      simulation: {
        enabled: true,
        speed: 1,
        tickIntervalMs: 250,
        autoRecord: true,
        rules: [{
          ruleId: conveyorRuleId,
          name: '输送带仿真',
          enabled: true,
          kind: 'conveyor-flow',
          entityId: conveyorId,
          deviceId: 'DEV-CONV-DE',
          speedMps: 1.5,
          spawnIntervalMs: 500,
          maxItems: 10
        }],
        faults: [{
          faultId: crypto.randomUUID(),
          name: '分拣卡料告警',
          enabled: true,
          targetRuleId: conveyorRuleId,
          targetEntityId: conveyorId,
          faultType: 'jam',
          severity: 'error',
          code: 'E-CONV-DE-JAM',
          message: '分拣输送带卡料'
        }]
      }
    });

    await seedProjectOnDisk(projectDir, { projectName: 'Pairwise-DE-项目', scenes: [{ name: '室内分拣库', scene }] });
    const studio = await launchTwinStudio();
    try {
      await openProjectAndEnterEditor(studio, projectDir);
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');

      await studio.page.getByRole('button', { name: '运行预览' }).click();
      await ensureSimulationRunning(studio.page);
      await clickSimulationFaultMenuItem(studio.page, /注入故障.*E-CONV-DE-JAM|E-CONV-DE-JAM/i);
      await studio.page.waitForTimeout(1500);

      await studio.page.getByRole('button', { name: '时光回溯' }).click();
      await studio.page.locator('[aria-label="历史时间轴"]').waitFor({ state: 'visible', timeout: 6_000 });

      // Jump to alarm marker while preserving warehouse-indoor lighting/fog
      const nextEventBtn = studio.page.getByRole('button', { name: '下一事件' });
      if (await nextEventBtn.isEnabled()) await nextEventBtn.click();
      await assertWebGL2Active(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });

  it('T3-14 [D×F]: Desktop Simulation History Export (R4) + Standalone Viewer Offline History ZIP Replay (F)', { timeout: 150_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-14-');
    const exportDir = await createTempNtfsDir('twin-t3-14-export-');
    const zipPath = path.join(exportDir, 'shift-history.zip');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const agvId = crypto.randomUUID();
    const conveyorId = crypto.randomUUID();
    const agvRuleId = crypto.randomUUID();
    const conveyorRuleId = crypto.randomUUID();
    const jamFaultId = crypto.randomUUID();
    const bindingId = crypto.randomUUID();

    const scene = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [
        {
          entityId: agvId,
          name: 'AGV-DF',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 0.6, 1.4] },
          parameters: {
            warehouse: {
              category: 'robot-agv',
              code: 'AGV-DF',
              stationCode: 'ST-DF',
              mode: 'amr-nav',
              payloadKg: 100,
              cycleSec: 5,
              status: 'running',
              batteryPct: 92,
              maxSpeedMps: 2.5,
              workRadiusM: 12
            }
          },
          components: {}
        },
        {
          entityId: conveyorId,
          name: '分拣输送带-DF',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [4, 0.4, 0], rotationQuaternion: [0, 0, 0, 1], scale: [4, 0.6, 1] },
          parameters: {
            warehouse: {
              category: 'conveyor-sorter',
              code: 'CONV-DF',
              speedMps: 1.5,
              direction: 'forward',
              widthMm: 800,
              loadPct: 50,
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
            bindingId,
            deviceId: 'DEV-AGV-DF',
            entityId: agvId,
            topic: 'v1/devices/DEV-AGV-DF/telemetry',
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
      },
      simulation: {
        enabled: true,
        speed: 1,
        tickIntervalMs: 200,
        autoRecord: true,
        rules: [
          {
            ruleId: agvRuleId,
            name: 'AGV-DF巡航',
            enabled: true,
            kind: 'agv-path',
            entityId: agvId,
            deviceId: 'DEV-AGV-DF',
            waypoints: [[0, 0.5, 0], [5, 0.5, 0], [5, 0.5, 5]],
            speedMps: 2.5,
            loop: true
          },
          {
            ruleId: conveyorRuleId,
            name: '分拣输送流转',
            enabled: true,
            kind: 'conveyor-flow',
            entityId: conveyorId,
            deviceId: 'DEV-CONV-DF',
            speedMps: 1.5,
            spawnIntervalMs: 400,
            maxItems: 8
          }
        ],
        faults: [
          {
            faultId: jamFaultId,
            name: '输送卡料告警',
            enabled: true,
            targetRuleId: conveyorRuleId,
            targetEntityId: conveyorId,
            faultType: 'jam',
            severity: 'error',
            code: 'E-JAM',
            message: '输送卡料'
          }
        ]
      }
    });

    await seedProjectOnDisk(projectDir, { projectName: 'Pairwise-DF-项目', scenes: [{ name: 'DF回放场景', scene }] });

    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let studio;
    /** @type {import('../types.d.ts').ServerHandle | undefined} */
    let server;
    /** @type {import('../types.d.ts').PwBrowser | undefined} */
    let browser;
    try {
      // 1) Launch real Desktop, run simulation, record to SQLite, trigger E-JAM fault, export History ZIP & Viewer
      studio = await launchTwinStudio();
      await openProjectAndEnterEditor(studio, projectDir);

      await studio.page.getByRole('button', { name: '运行预览' }).click();
      await ensureSimulationRunning(studio.page);
      await ensureSqliteRecordingActive(studio.page);
      await studio.page.waitForTimeout(1200);

      await clickSimulationFaultMenuItem(studio.page, /注入故障.*E-JAM|E-JAM|输送卡料/i);
      await studio.page.waitForTimeout(1200);

      await studio.page.getByRole('button', { name: '退出预览' }).click();
      await studio.page.getByRole('button', { name: '返回场景列表' }).click();

      // Export Offline History ZIP from Desktop HistoryArchivePage
      await studio.page.getByRole('button', { name: '历史归档' }).click();
      await studio.page.getByRole('button', { name: '导出 / 清理' }).first().waitFor({ state: 'visible', timeout: 8_000 });
      await studio.page.getByRole('button', { name: '导出 / 清理' }).first().click();
      await studio.stubSaveDialog(zipPath);
      await studio.page.getByRole('button', { name: '导出离线包' }).click();
      await studio.page.getByText(/历史包已导出/).waitFor({ state: 'visible', timeout: 25_000 });

      // Return to project workspace, re-enter scene, and export Standalone Viewer from Desktop
      await studio.page.locator('.history-archive-heading').getByRole('button', { name: '返回' }).first().click();
      const enterBtn = studio.page.getByRole('button', { name: '进入场景' }).first();
      await enterBtn.waitFor({ state: 'visible', timeout: 8_000 });
      await enterBtn.click();
      await waitForEditorReady(studio.page, 20_000);

      await studio.stubOpenDialog([exportDir]);
      await studio.page.getByRole('button', { name: '导出' }).click();
      await studio.page.getByRole('radio', { name: '文件夹' }).check();
      await studio.page.getByRole('button', { name: '选择位置并导出' }).click();
      await studio.page.getByText(/Viewer 已导出/).waitFor({ state: 'visible', timeout: 10_000 });
      await assertNoRuntimeErrors(studio.errors, studio.page);

      const viewerRoot = path.join(exportDir, `viewer-${projectId}`);
      server = await startStaticServer(viewerRoot);
      const pw = await loadPlaywright();
      browser = await launchBrowser(pw);
      /** @type {import('../types.d.ts').RuntimeErrorBag} */
      const viewerErrors = { pageErrors: [], consoleErrors: [], webglErrors: [], stderrLines: [] };
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      attachBrowserErrorMonitors(page, viewerErrors);

      await page.goto(`${server.url}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('#loading')?.hasAttribute('hidden') === true, undefined, { timeout: 20_000 });
      await assertWebGL2Active(page, '#viewport canvas');

      await page.locator('#history-file').setInputFiles(zipPath);
      await page.waitForFunction(() => document.querySelector('#playback')?.hasAttribute('hidden') === false, undefined, { timeout: 15_000 });

      await page.locator('#history-source-filter').selectOption('simulation');
      assert.equal(await page.locator('#history-source-filter').inputValue(), 'simulation');

      // Step via #next-event and verify #detail-time, #device-list, and #event-list (including E-JAM / simulation device)
      const initialDetailTime = (await page.locator('#detail-time').innerText()).trim();
      await page.locator('#next-event').click();
      await page.waitForFunction(
        (prev) => (document.querySelector('#detail-time')?.textContent ?? '').trim() !== prev,
        initialDetailTime,
        { timeout: 8_000 }
      );
      let eventListText = await page.locator('#event-list').innerText();
      const nextEventPageBtn = page.locator('#event-next-page');
      const MAX_PAGES = 50;
      let pageGuard = 0;
      for (; pageGuard < MAX_PAGES && !/E-JAM|输送卡料|告警事件/.test(eventListText) && (await nextEventPageBtn.isEnabled()); pageGuard += 1) {
        await nextEventPageBtn.click();
        eventListText = await page.locator('#event-list').innerText();
      }
      assert.ok(pageGuard < MAX_PAGES, `Pagination exceeded MAX_PAGES (${MAX_PAGES}) without finding E-JAM alarm`);
      assert.match(eventListText, /E-JAM|输送卡料|告警事件/, 'Expected alarm event E-JAM in Viewer #event-list');
      const deviceListText = await page.locator('#device-list').innerText();
      assert.match(deviceListText, /DEV-AGV-DF|DEV-CONV-DF/, 'Expected simulation device updates in Viewer #device-list');
      assert.match(deviceListText, /模拟/, 'Expected simulation provenance label in Viewer #device-list');
      await assertCanvasRenderedNonBlank(page, '#viewport canvas');

      await page.locator('#return-current').click();
      await page.waitForFunction(() => document.querySelector('#playback')?.hasAttribute('hidden') === true, undefined, { timeout: 10_000 });
      await assertNoRuntimeErrors(viewerErrors, page);
    } finally {
      if (browser) await browser.close();
      if (server) await server.close();
      if (studio) await studio.close();
      await removeTempDir(exportDir);
      await removeTempDir(projectDir);
    }
  });

  it('T3-15 [E×F]: R5 Visual Settings (agx, concrete, fog, bloom) (R5) + Viewer Visual Parity & bakeSourceFingerprint (F)', { timeout: 120_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t3-15-');
    const exportDir = await createTempNtfsDir('twin-t3-15-export-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const scene = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [{
        entityId: crypto.randomUUID(),
        name: '测试立柱',
        kind: 'box',
        folderId: null,
        visible: true,
        locked: false,
        transform: { position: [0, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 2, 1] },
        parameters: { color: '#94a3b8', roughness: 0.4, metalness: 0.7 },
        components: {}
      }],
      environment: {
        modelAssetId: null,
        modelTransform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
        modelVisible: true,
        modelOpacity: 1,
        modelVariant: null,
        background: { kind: 'color', visible: true, color: '#263b4b' },
        illumination: { kind: 'off' },
        fog: { enabled: true, kind: 'linear', color: '#263b4b', near: 5, far: 90, density: 0.01 }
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
        bloom: { enabled: true, strength: 0.5, radius: 0.3, threshold: 0.85 },
        rules: [],
        overrides: [],
        bake: {}
      }
    });

    await seedProjectOnDisk(projectDir, { projectName: 'Pairwise-EF-项目', scenes: [{ name: 'EF视觉场景', scene }] });
    const studio = await launchTwinStudio();
    /** @type {import('../types.d.ts').ServerHandle | undefined} */
    let server;
    /** @type {import('../types.d.ts').PwBrowser | undefined} */
    let browser;
    try {
      await openProjectAndEnterEditor(studio, projectDir);
      await assertWebGL2Active(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');

      // Export Viewer
      await studio.stubOpenDialog([exportDir]);
      await studio.page.getByRole('button', { name: '导出' }).click();
      await studio.page.getByRole('radio', { name: '文件夹' }).check();
      await studio.page.getByRole('button', { name: '选择位置并导出' }).click();
      await studio.page.getByText(/Viewer 已导出/).waitFor({ state: 'visible', timeout: 10_000 });

      const viewerRoot = path.join(exportDir, `viewer-${projectId}`);
      const exportedRaw = await fsPromises.readFile(path.join(viewerRoot, 'scenes', `${sceneId}.json`), 'utf8');
      const exported = JSON.parse(exportedRaw);
      assert.equal(exported.lighting.toneMapping, 'agx');
      assert.equal(exported.lighting.groundStyle, 'concrete');
      assert.equal(exported.environment.fog.enabled, true);

      server = await startStaticServer(viewerRoot);
      const pw = await loadPlaywright();
      browser = await launchBrowser(pw);
      /** @type {import('../types.d.ts').RuntimeErrorBag} */
      const viewerErrors = { pageErrors: [], consoleErrors: [], webglErrors: [], stderrLines: [] };
      const vPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      attachBrowserErrorMonitors(vPage, viewerErrors);
      await vPage.goto(`${server.url}/index.html`, { waitUntil: 'domcontentloaded' });
      await vPage.waitForFunction(() => document.querySelector('#loading')?.hasAttribute('hidden') === true, undefined, { timeout: 20_000 });
      await assertWebGL2Active(vPage, '#viewport canvas');
      await assertCanvasRenderedNonBlank(vPage, '#viewport canvas');
      assert.equal(await vPage.locator('#scene-notice').isVisible(), false, 'No unexpected bake stale warning in Viewer');
      await assertNoRuntimeErrors(viewerErrors, vPage);

      // Verify scene-validator remains backward-compatible with R5 lighting/fog fields
      const valRes = await runSceneValidator(exported);
      assert.equal(valRes.ok, true, `Expected R5 SceneDocument to pass scene-validator: ${JSON.stringify(valRes)}`);
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      if (browser) await browser.close();
      if (server) await server.close();
      await studio.close();
      await removeTempDir(exportDir);
      await removeTempDir(projectDir);
    }
  });
});
