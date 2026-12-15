import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  assertCanvasRenderedNonBlank,
  assertNoRuntimeErrors,
  assertToolbarOutsideCanvas,
  assertViewportHeightRatio,
  assertWebGL2Active
} from '../helpers/assertions.mjs';
import { launchTwinStudio } from '../helpers/electron.mjs';
import {
  createMinimalValidScene,
  createTempNtfsDir,
  createValidGlbBuffer,
  removeTempDir
} from '../helpers/fixtures.mjs';

/**
 * Seed a valid empty Twin Studio project on NTFS disk so tests can open it cleanly via UI.
 * @param {string} projectDir
 * @param {{ name?: string; sceneName?: string; scene?: Record<string, any> }} [opts]
 */
async function seedProjectOnDisk(projectDir, opts = {}) {
  const projectId = crypto.randomUUID();
  const sceneId = opts.scene?.sceneId ?? crypto.randomUUID();
  const scene = opts.scene
    ? { ...opts.scene, projectId, sceneId }
    : createMinimalValidScene({ projectId, sceneId });

  const projectDoc = {
    format: 'twin-studio/project',
    schemaVersion: 1,
    projectId,
    name: opts.name ?? 'E2E Area A Project',
    revision: 0,
    defaultSceneId: sceneId,
    assetManifest: 'assets/manifest.json',
    scenes: [
      {
        sceneId,
        name: opts.sceneName ?? '主仓区场景',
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

  await fsPromises.mkdir(path.join(projectDir, 'assets', 'packages'), { recursive: true });
  await fsPromises.mkdir(path.join(projectDir, 'scenes', sceneId), { recursive: true });
  await fsPromises.writeFile(
    path.join(projectDir, 'project.json'),
    JSON.stringify(projectDoc, null, 2),
    'utf8'
  );
  await fsPromises.writeFile(
    path.join(projectDir, 'assets', 'manifest.json'),
    JSON.stringify(manifestDoc, null, 2),
    'utf8'
  );
  await fsPromises.writeFile(
    path.join(projectDir, 'scenes', sceneId, 'scene.json'),
    JSON.stringify(scene, null, 2),
    'utf8'
  );

  return { projectId, sceneId };
}

/**
 * Open an existing project via ProjectHome and enter the 3D scene editor
 * (handles both ProjectWorkspace landing and direct auto-entry).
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
    { timeout: 10_000 }
  );

  if (!(await viewport.isVisible()) && (await enterSceneBtn.isVisible())) {
    await enterSceneBtn.click();
  }

  await viewport.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(() => !document.querySelector('.viewport-loading'), undefined, { timeout: 10_000 });
  await assertWebGL2Active(page, '.scene-canvas canvas');
}

/**
 * Switch AssetPanel category tab, supporting both `role="tab"` (M5A) and legacy `role="button"`.
 * @param {import('../types.d.ts').PwPage} page
 * @param {string} name
 */
async function clickAssetCategoryTab(page, name) {
  const categories = page.locator('.asset-categories');
  await categories.waitFor({ state: 'visible', timeout: 8_000 });
  const tab = categories.getByRole('tab', { name }).first();
  const target = (await tab.isVisible().catch(() => false)) || (await tab.count()) > 0
    ? tab
    : categories.getByRole('button', { name }).first();
  await target.waitFor({ state: 'visible', timeout: 8_000 });
  await target.click();
}

/**
 * Perform a real HTML5 drag-and-drop with DataTransfer from a builtin card to the 3D viewport center.
 * @param {import('../types.d.ts').PwPage} page
 * @param {string} modelKey
 */
async function dragBuiltinToViewport(page, modelKey) {
  const card = page.locator(`[data-builtin-model="${modelKey}"]`).first();
  await card.waitFor({ state: 'visible', timeout: 8_000 });
  const viewport = page.locator('[aria-label="三维场景视口"]').first();
  const vpBox = await viewport.boundingBox();
  assert.ok(vpBox && vpBox.width > 0 && vpBox.height > 0, '3D viewport boundingBox unavailable');

  const clientX = Math.round(vpBox.x + vpBox.width / 2);
  const clientY = Math.round(vpBox.y + vpBox.height / 2);

  await page.evaluate(
    ({ key, x, y }) => {
      const source = document.querySelector(`[data-builtin-model="${key}"]`);
      const target = document.querySelector('[aria-label="三维场景视口"]');
      if (!source || !target) throw new Error(`Missing drag source or viewport target for ${key}`);
      const dt = new DataTransfer();
      source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      target.dispatchEvent(
        new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y })
      );
      target.dispatchEvent(
        new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y })
      );
      target.dispatchEvent(
        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y })
      );
      source.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    },
    { key: modelKey, x: clientX, y: clientY }
  );
}

/**
 * Assert the 3D canvas center is unobstructed by any blocking modal/drawer mask or dialog
 * using real `document.elementFromPoint(cx, cy)` pointer hit-testing.
 * @param {import('../types.d.ts').PwPage} page
 */
async function assertViewportCenterUnblocked(page) {
  const canvasBox = await page.locator('.scene-canvas canvas').first().boundingBox();
  assert.ok(canvasBox && canvasBox.width > 0 && canvasBox.height > 0, '3D canvas boundingBox unavailable');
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
    `Expected zero visible [role="dialog"] elements overlapping canvas center (${cx}, ${cy}), got ${probe.overlappingDialogCount}`
  );
  assert.equal(
    probe.hitCanvas,
    true,
    `Expected document.elementFromPoint(${cx}, ${cy}) to hit .scene-canvas canvas, got tag=${probe.hitTag}, role=${probe.hitRole}`
  );
}

describe('Area A Tier 1: R1 Streamlined Project-to-Scene Flow & Viewport-First Layout', () => {
  it('A-T1-01: Project creation auto-enters default warehouse scene editor without dead platform placeholder', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-a-t1-01-');
      studio = await launchTwinStudio();
      const { page, errors } = studio;

      // Verify dead "中台项目" placeholder is absent from home navigation
      const platformNavCount = await page.locator('.workspace-nav').getByRole('button', { name: /中台项目/ }).count();
      assert.equal(platformNavCount, 0, 'Dead "中台项目" placeholder button should be removed from home nav');

      await studio.stubOpenDialog([projectDir]);
      await page.getByRole('button', { name: '新建项目' }).first().click();
      await page.locator('#project-name').fill('R1 自动仓项目');
      await page.getByRole('button', { name: '选择位置并创建' }).click();

      // R1 expectation: creating a project auto-creates a default warehouse scene and enters editor directly
      const viewport = page.locator('[aria-label="三维场景视口"]');
      await viewport.waitFor({ state: 'visible', timeout: 8_000 });

      await assertWebGL2Active(page, '.scene-canvas canvas');
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      const projectJson = JSON.parse(await fsPromises.readFile(path.join(projectDir, 'project.json'), 'utf8'));
      assert.ok(Array.isArray(projectJson.scenes) && projectJson.scenes.length >= 1, 'Expected >= 1 default scene in project.json');
      assert.ok(typeof projectJson.defaultSceneId === 'string' && projectJson.defaultSceneId.length > 0, 'Expected defaultSceneId !== null');
      assert.ok(
        projectJson.scenes.some((/** @type {any} */ s) => s.sceneId === projectJson.defaultSceneId),
        'defaultSceneId must reference an existing scene in project.json'
      );

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('A-T1-02: Viewport-first layout (>=75% height), external transform toolbar, no CSS compass overlap & AssetPanel cleanup', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-a-t1-02-');
      await seedProjectOnDisk(projectDir, { name: 'Viewport Layout Project' });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      // Ensure AssetPanel starts collapsed or can be collapsed via toggle
      const collapseBtn = page.locator('.asset-panel button[aria-label*="收起"], .asset-panel button[aria-label*="折叠"], button[aria-label*="收起资源"], button[aria-label*="折叠资源"]').first();
      if ((await collapseBtn.count()) > 0 && (await collapseBtn.isVisible())) {
        const builtinVisible = await page.locator('[data-builtin-model]').first().isVisible().catch(() => false);
        if (builtinVisible) {
          await collapseBtn.click();
        }
      }

      await assertViewportHeightRatio(page, 0.75);
      await assertToolbarOutsideCanvas(page);
      await assertWebGL2Active(page, '.scene-canvas canvas');
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      // Overlapping CSS compass button must be absent
      assert.equal(await page.locator('button.viewport-compass').count(), 0, 'Overlapping CSS .viewport-compass button must be removed');

      // Expand AssetPanel if collapsed to inspect tabs and 9 builtin models
      const expandBtn = page.locator('.asset-panel button[aria-label*="展开"], button[aria-label*="展开资源"], button:has-text("资源库")').first();
      if (!(await page.locator('[data-builtin-model]').first().isVisible().catch(() => false)) && (await expandBtn.count()) > 0) {
        await expandBtn.click();
      }

      await page.locator('[data-builtin-model]').first().waitFor({ state: 'visible', timeout: 5_000 });
      const builtinCount = await page.locator('[data-builtin-model]').count();
      assert.equal(builtinCount, 9, `Expected 9 builtin models in AssetPanel, got ${builtinCount}`);

      const tabTexts = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.asset-categories button')).map((el) => (el.textContent ?? '').trim())
      );
      assert.equal(tabTexts.includes('图表'), false, 'Dead "图表" tab must be removed from AssetPanel');
      assert.equal(tabTexts.includes('特效'), false, 'Dead "特效" tab must be removed from AssetPanel');
      const poiCount = tabTexts.filter((t) => t === 'POI').length;
      assert.ok(poiCount <= 1, `Duplicate POI tab found (${poiCount})`);

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('A-T1-03: Builtin model HTML5 drag-drop onto 3D viewport, center placement & manifest package deduplication', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-a-t1-03-');
      const { sceneId } = await seedProjectOnDisk(projectDir, { name: 'Drag Drop Project' });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      // Expand AssetPanel if collapsed
      const expandBtn = page.locator('button[aria-label*="展开资源"], .asset-panel button[aria-label*="展开"]').first();
      if (!(await page.locator('[data-builtin-model="cargo-box"]').isVisible().catch(() => false)) && (await expandBtn.count()) > 0) {
        await expandBtn.click();
      }

      // 1. Real HTML5 drag-drop cargo-box onto [aria-label="三维场景视口"]
      await dragBuiltinToViewport(page, 'cargo-box');
      await page.locator('.hierarchy-panel').getByText(/仓储货箱/).first().waitFor({ state: 'visible', timeout: 8_000 });

      // 2. Place a 2nd cargo-box instance via "放到视口中心" to verify manifest deduplication
      const cargoCard = page.locator('[data-builtin-model="cargo-box"]').first();
      await cargoCard.getByRole('button', { name: '放到视口中心' }).click();
      await page.waitForFunction(
        () =>
          document.querySelectorAll('.hierarchy-panel [role="tree"] [role="treeitem"], .hierarchy-panel [role="tree"] [draggable="true"]')
            .length >= 2,
        undefined,
        { timeout: 8_000 }
      );

      // 3. Also drag belt-conveyor onto viewport
      await dragBuiltinToViewport(page, 'belt-conveyor');
      await page.locator('.hierarchy-panel').getByText(/直线输送带/).first().waitFor({ state: 'visible', timeout: 8_000 });

      // Save scene
      await page.locator('.scene-toolbar button:has-text("保存")').click();
      await page.waitForFunction(
        () => document.querySelector('.statusbar')?.textContent?.includes('编辑模式'),
        undefined,
        { timeout: 8_000 }
      );

      // Verify scene.json & assets/manifest.json deduplication on disk
      const sceneJson = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8')
      );
      const modelEntities = sceneJson.entities.filter((/** @type {any} */ e) => e.kind === 'model');
      assert.ok(modelEntities.length >= 3, `Expected >= 3 placed model entities, got ${modelEntities.length}`);

      const manifestJson = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'assets', 'manifest.json'), 'utf8')
      );
      const cargoAssets = manifestJson.assets.filter(
        (/** @type {any} */ a) => a.metadata?.builtinKey === 'cargo-box'
      );
      assert.equal(cargoAssets.length, 1, 'Expected 2nd cargo-box placement to deduplicate builtin package in assets/manifest.json');
      const conveyorAssets = manifestJson.assets.filter(
        (/** @type {any} */ a) => a.metadata?.builtinKey === 'belt-conveyor'
      );
      assert.equal(conveyorAssets.length, 1, 'Expected 1 belt-conveyor package in assets/manifest.json');

      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('A-T1-04: Non-blocking Visuals/Region drawer keeps viewport interactive while Bake stays in modal', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-a-t1-04-');
      const { sceneId } = await seedProjectOnDisk(projectDir, { name: 'Non-Blocking Visuals Project' });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      // Open Visuals / Scene Settings drawer
      const settingsBtn = page.locator('.scene-toolbar').getByRole('button', { name: /场景设置|视觉与环境|环境与光照/ }).first();
      await settingsBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await settingsBtn.click();

      // Must NOT block the 3D viewport center with a modal/drawer mask or overlay
      await page.waitForTimeout(300);
      await assertViewportCenterUnblocked(page);

      // Viewport remains visible & unblocked
      await assertWebGL2Active(page, '.scene-canvas canvas');
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      // Adjust background color via accessible color input or color control and verify live update
      const colorInput = page.locator('input[aria-label*="背景颜色"], input[type="color"], input[placeholder="#263b4b"]').first();
      if (await colorInput.isVisible().catch(() => false)) {
        await colorInput.fill('#1e3a5f');
        await page.keyboard.press('Enter');
        const currentVal = await colorInput.inputValue();
        assert.match(currentVal, /#1e3a5f/i, `Expected background color input to update to #1e3a5f, got ${currentVal}`);
      } else {
        const colorButton = page.locator('button[aria-label*="背景颜色"], [role="button"][aria-label*="背景颜色"]').first();
        await colorButton.waitFor({ state: 'visible', timeout: 5_000 });
        await colorButton.click();
        const popoverInput = page.locator('input[type="color"]:visible, input[aria-label*="颜色"]:visible, input[placeholder*="#"]:visible').first();
        await popoverInput.waitFor({ state: 'visible', timeout: 3_000 });
        await popoverInput.fill('#1e3a5f');
        await page.keyboard.press('Enter');
      }
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      // Switch to Region View tab in drawer and create a Region View
      const regionTab = page.getByRole('tab', { name: /区域视角/ }).first();
      await regionTab.waitFor({ state: 'visible', timeout: 5_000 });
      await regionTab.click();

      const regionInput = page.locator('.region-name-form input').first();
      await regionInput.waitFor({ state: 'visible', timeout: 5_000 });
      await regionInput.fill('主仓俯瞰视角');
      await page.getByRole('button', { name: '保存为区域视角' }).click();
      await page.locator('.region-choice').getByText('主仓俯瞰视角').waitFor({ state: 'visible', timeout: 5_000 });

      // Save scene and confirm region view persisted
      await page.locator('.scene-toolbar button:has-text("保存")').click();
      await page.waitForFunction(
        () => document.querySelector('.statusbar')?.textContent?.includes('编辑模式'),
        undefined,
        { timeout: 8_000 }
      );
      const savedScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8')
      );
      assert.ok(savedScene.regionViews.some((/** @type {any} */ v) => v.name === '主仓俯瞰视角'));

      // Verify Bake remains accessible in a modal
      const bakeBtn = page.getByRole('button', { name: /光照烘焙|打开烘焙|Cycles 烘焙|烘焙/ }).first();
      await bakeBtn.waitFor({ state: 'visible', timeout: 5_000 });
      await bakeBtn.click();
      await page.locator('[role="dialog"]:visible:has-text("烘焙")').first().waitFor({ state: 'visible', timeout: 5_000 });

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('A-T1-05: Streamlined batch model import (no N consecutive unit prompts), placement, save & reopen roundtrip', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {string | null} */
    let glbDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-a-t1-05-');
      glbDir = await createTempNtfsDir('twin-a-t1-05-glb-');
      const glb1 = path.join(glbDir, 'batch-rack-a.glb');
      const glb2 = path.join(glbDir, 'batch-rack-b.glb');
      const glb3 = path.join(glbDir, 'batch-rack-c.glb');
      const glbBuf = createValidGlbBuffer();
      await fsPromises.writeFile(glb1, glbBuf);
      await fsPromises.writeFile(glb2, glbBuf);
      await fsPromises.writeFile(glb3, glbBuf);

      const { sceneId } = await seedProjectOnDisk(projectDir, { name: 'Batch Import Project' });
      studio = await launchTwinStudio();
      const { app, page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      // Expand AssetPanel if collapsed and switch to 项目模型 tab
      const expandBtn = page.locator('button[aria-label*="展开资源"], .asset-panel button[aria-label*="展开"]').first();
      if (!(await page.locator('.asset-categories').isVisible().catch(() => false)) && (await expandBtn.count()) > 0) {
        await expandBtn.click();
      }
      await clickAssetCategoryTab(page, '项目模型');

      // Stub open dialog with 3 GLBs and count showMessageBox calls on main process
      await studio.stubOpenDialog([glb1, glb2, glb3]);
      await app.evaluate(({ dialog }) => {
        const g = /** @type {Record<string, any>} */ (globalThis);
        g.__e2eMessageBoxCount = 0;
        dialog.showMessageBox = async () => {
          g.__e2eMessageBoxCount += 1;
          return { response: 0, checkboxChecked: true };
        };
      });

      await page.getByRole('button', { name: '导入模型' }).click();
      await page.locator('.asset-card').getByText('batch-rack-a').waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('.asset-card').getByText('batch-rack-b').waitFor({ state: 'visible', timeout: 8_000 });
      await page.locator('.asset-card').getByText('batch-rack-c').waitFor({ state: 'visible', timeout: 8_000 });

      const messageBoxCount = await app.evaluate(() => /** @type {Record<string, any>} */ (globalThis).__e2eMessageBoxCount ?? 0);
      assert.ok(
        messageBoxCount <= 1,
        `Batch import of 3 files should prompt for unit at most once (apply-to-all/default), got ${messageBoxCount} prompts`
      );

      // Place one imported model and save
      const cardA = page.locator('.asset-card:has-text("batch-rack-a")').first();
      await cardA.getByRole('button', { name: '放到视口中心' }).click();
      await page.locator('.hierarchy-panel').getByText('batch-rack-a').first().waitFor({ state: 'visible', timeout: 8_000 });

      await page.locator('.scene-toolbar button:has-text("保存")').click();
      await page.waitForFunction(
        () => document.querySelector('.statusbar')?.textContent?.includes('编辑模式'),
        undefined,
        { timeout: 8_000 }
      );

      const manifestAfterSave = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'assets', 'manifest.json'), 'utf8')
      );
      assert.equal(manifestAfterSave.assets.length, 3, 'Expected 3 imported models in assets/manifest.json');
      const sceneAfterSave = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8')
      );
      assert.equal(sceneAfterSave.entities.length, 1, 'Expected 1 placed imported model entity in scene.json');

      // Close project & reopen roundtrip
      await page.getByRole('button', { name: '返回场景列表' }).click();
      await page.getByRole('button', { name: /返回项目工作台/ }).waitFor({ state: 'visible', timeout: 6_000 });
      await page.getByRole('button', { name: /返回项目工作台/ }).click();
      await page.getByRole('button', { name: '打开项目' }).first().waitFor({ state: 'visible', timeout: 6_000 });

      await openProjectAndEnterEditor(studio, projectDir);
      await page.locator('.hierarchy-panel').getByText('batch-rack-a').first().waitFor({ state: 'visible', timeout: 8_000 });
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      assert.ok(fs.existsSync(path.join(projectDir, 'scenes', sceneId, 'scene.json')));
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
      if (glbDir) await removeTempDir(glbDir);
    }
  });
});
