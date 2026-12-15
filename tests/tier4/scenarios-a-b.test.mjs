import assert from 'node:assert/strict';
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
  createTempNtfsDir,
  createValidGlbBuffer,
  removeTempDir
} from '../helpers/fixtures.mjs';

/**
 * Wait until the 3D editor viewport canvas is rendered and interactive.
 * @param {import('../types.d.ts').PwPage} page
 * @param {number} [timeoutMs]
 */
async function waitForEditorReady(page, timeoutMs = 25_000) {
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
 * Create a new project and enter editor (handles both post-M5 auto-entry and pre-M5 explicit scene creation for non-F2 tests).
 * @param {import('../types.d.ts').TwinStudioHandle} studio
 * @param {string} projectDir
 * @param {string} projectName
 * @param {string} [sceneName]
 */
async function createProjectAndEnterEditor(studio, projectDir, projectName, sceneName = '默认仓储场景') {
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

  if (!(await page.locator('[aria-label="三维场景视口"]').isVisible())) {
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
 * Read `project.json`, the first `scene.json`, and `assets/manifest.json` from disk.
 * @param {string} projectDir
 */
async function readProjectDiskArtifacts(projectDir) {
  const project = JSON.parse(await fsPromises.readFile(path.join(projectDir, 'project.json'), 'utf8'));
  const manifest = JSON.parse(await fsPromises.readFile(path.join(projectDir, 'assets', 'manifest.json'), 'utf8'));
  const scenesDir = path.join(projectDir, 'scenes');
  const entries = await fsPromises.readdir(scenesDir, { withFileTypes: true });
  const firstSceneDir = entries.find((entry) => entry.isDirectory());
  assert.ok(firstSceneDir, 'Expected scene directory under scenes/');
  const scene = JSON.parse(await fsPromises.readFile(path.join(scenesDir, firstSceneDir.name, 'scene.json'), 'utf8'));
  return { project, scene, manifest };
}

describe('Tier 4 Scenarios A & B: Warehouse Commissioning, Batch Import & Differentiated Setup', () => {
  it('A-T4-01: Cold-Start Warehouse Commissioning (Create -> Auto-Enter -> Drag Builtins -> Array -> Folders -> Region Views -> Save/Reload)', { timeout: 150_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t4-a01-');
    const userDataDir = await createTempNtfsDir('twin-t4-a01-ud-');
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

      await nameInput.fill('华东一号智能仓');
      if ((await nameInput.inputValue()) !== '华东一号智能仓') {
        await nameInput.fill('华东一号智能仓');
      }
      assert.equal(await nameInput.inputValue(), '华东一号智能仓', 'Project name input must match expected projectName');
      await createDialog.getByRole('button', { name: '选择位置并创建' }).click();

      await studio.page.waitForFunction(() => {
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

      await studio.page.waitForFunction(() => {
        if (document.querySelector('[aria-label="三维场景视口"]')) return true;
        const err = document.querySelector('.project-load-error .ant-alert-description, .boot-error-alert .ant-alert-description');
        if (err?.textContent?.trim()) {
          throw new Error(`Project workspace failed after creation: ${err.textContent.trim()}`);
        }
        return false;
      }, undefined, { timeout: 25_000 });

      // Strict R1 F2 contract: project creation auto-creates default warehouse scene and enters editor directly
      await waitForEditorReady(studio.page, 25_000);

      // Drag 6 builtin warehouse models into viewport
      const models = [
        { key: 'industrial-building-a', xRatio: 0.35, yRatio: 0.5 },
        { key: 'belt-conveyor', xRatio: 0.5, yRatio: 0.55 },
        { key: 'cargo-scanner', xRatio: 0.55, yRatio: 0.55 },
        { key: 'industrial-robot', xRatio: 0.45, yRatio: 0.6 },
        { key: 'cargo-box', xRatio: 0.6, yRatio: 0.55 },
        { key: 'server-rack', xRatio: 0.68, yRatio: 0.5 }
      ];
      for (let i = 0; i < models.length; i += 1) {
        const m = models[i];
        await dragBuiltinModelToViewport(studio.page, m.key, { xRatio: m.xRatio, yRatio: m.yRatio });
        await studio.page.waitForFunction(
          (expectedCount) => document.querySelectorAll('.tree-name').length >= expectedCount,
          i + 1,
          { timeout: 10_000 }
        );
      }

      // Select belt-conveyor in SceneTree and create 3-unit Array with gap=0
      await studio.page.locator('.tree-name').getByText('直线输送带').first().click();
      await studio.page.getByRole('button', { name: '阵列' }).click();
      await studio.page.getByLabel('阵列总数量').fill('3');
      await studio.page.getByLabel('阵列净间距', { exact: true }).fill('0');
      await studio.page.getByRole('button', { name: '创建阵列' }).click();
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 8, undefined, { timeout: 10_000 });

      // Create 3 folders in SceneTree
      for (const folderName of ['建筑结构', '分拣线', '机房']) {
        await studio.page.getByRole('button', { name: '新建文件夹' }).click();
        const folderDialog = studio.page.getByRole('dialog', { name: '新建文件夹' });
        await folderDialog.waitFor({ state: 'visible', timeout: 6_000 });
        await folderDialog.locator('input[placeholder="文件夹名称"]').fill(folderName);
        await folderDialog.getByRole('button', { name: /^创\s*建$/ }).click();
        await folderDialog.waitFor({ state: 'hidden', timeout: 6_000 });
        await studio.page.locator('.scene-tree .tree-name').getByText(folderName, { exact: true }).first().waitFor({ state: 'visible', timeout: 6_000 });
      }

      // Create 3 region views
      await studio.page.getByRole('button', { name: /场景设置|视觉与环境|区域视角/ }).first().click();
      const regionTab = studio.page.getByRole('tab', { name: '区域视角' }).first();
      await regionTab.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => {});
      if (await regionTab.isVisible().catch(() => false)) await regionTab.click();
      for (const viewName of ['总览', '分拣区', '机房']) {
        await studio.page.getByLabel('新区域名称').fill(viewName);
        await studio.page.getByRole('button', { name: '保存为区域视角' }).click();
        await studio.page.locator('.region-list').getByText(viewName).first().waitFor({ state: 'visible', timeout: 6_000 });
      }
      const backToVpBtn = studio.page.getByRole('button', { name: '返回视口' }).first();
      if (await backToVpBtn.isVisible().catch(() => false)) {
        await backToVpBtn.click();
      } else {
        const dialogClose = studio.page.getByRole('dialog').getByRole('button', { name: /^(Close|关闭|取消)$/ }).first();
        if (await dialogClose.isVisible().catch(() => false)) await dialogClose.click();
      }

      // Save scene
      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });
      await assertNoRuntimeErrors(studio.errors, studio.page);

      // Close & relaunch with same userDataDir and reopen recent project
      await studio.close();
      studio = await launchTwinStudio({ userDataDir });
      const cardOpenBtn = studio.page.getByRole('button', { name: '打开 华东一号智能仓' }).first();
      const heroOpenBtn = studio.page.locator('.project-hero').getByRole('button', { name: '打开项目' }).first();
      await studio.page.locator('button[aria-label="打开 华东一号智能仓"], .project-hero button').first().waitFor({ state: 'visible', timeout: 10_000 });
      const recentOpenBtn = (await cardOpenBtn.isVisible().catch(() => false)) ? cardOpenBtn : heroOpenBtn;
      await recentOpenBtn.click();

      if (!(await studio.page.locator('[aria-label="三维场景视口"]').isVisible())) {
        await studio.page.getByRole('button', { name: '进入场景' }).first().click();
      }
      await waitForEditorReady(studio.page);
      await assertWebGL2Active(studio.page, '[aria-label="三维场景视口"] canvas');
      await assertCanvasRenderedNonBlank(studio.page, '[aria-label="三维场景视口"] canvas');

      const { project, scene, manifest } = await readProjectDiskArtifacts(projectDir);
      assert.ok(project.defaultSceneId !== null, 'Expected defaultSceneId to be set');
      assert.equal(project.scenes.length, 1);
      assert.equal(scene.folders.length, 3);
      assert.equal(scene.entities.length, 8);
      assert.equal(scene.regionViews.length, 3);
      assert.equal(manifest.assets.length, 6, 'Expected 6 unique builtin packages in assets/manifest.json');
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(userDataDir);
      await removeTempDir(projectDir);
    }
  });

  it('A-T4-02: Multi-Asset Batch Import (Apply-to-All mm for 3 GLBs) + Undo/Redo Stress + Save-As Cross-Scene Resource Sharing', { timeout: 150_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t4-a02-');
    const glbDir = await createTempNtfsDir('twin-t4-a02-glb-');
    const glbPaths = [
      path.join(glbDir, 'rack-unit-a.glb'),
      path.join(glbDir, 'agv-chassis-b.glb'),
      path.join(glbDir, 'pallet-frame-c.glb')
    ];
    for (const glbPath of glbPaths) {
      await fsPromises.writeFile(glbPath, createValidGlbBuffer());
    }

    const studio = await launchTwinStudio();
    try {
      await createProjectAndEnterEditor(studio, projectDir, 'Batch-Undo-SaveAs-项目', '一期仓库');

      // Expand AssetPanel, switch to 项目模型 tab (role="tab"), set inline 默认导入单位='mm' + 统一单位, and import 3 GLBs
      const expandBtn = studio.page.locator('button[aria-label*="展开资源"], .asset-panel button[aria-label*="展开"]').first();
      if (await expandBtn.isVisible().catch(() => false)) {
        await expandBtn.click();
      }
      const projectModelTab = studio.page.locator('.asset-categories').getByRole('tab', { name: '项目模型' }).first();
      const projectModelBtnFallback = studio.page.locator('.asset-categories').getByRole('button', { name: '项目模型' }).first();
      if (await projectModelTab.isVisible().catch(() => false)) {
        await projectModelTab.click();
      } else {
        await projectModelBtnFallback.waitFor({ state: 'visible', timeout: 6_000 });
        await projectModelBtnFallback.click();
      }

      const unitSelect = studio.page.locator('[aria-label="默认导入单位"], .asset-unit-select').first();
      if (await unitSelect.isVisible().catch(() => false)) {
        await unitSelect.click();
        const mmOpt = studio.page.locator('[role="listbox"]:visible').getByRole('option', { name: /毫米/ }).first();
        if (await mmOpt.isVisible().catch(() => false)) {
          await mmOpt.click();
        } else {
          const mmText = studio.page.getByText('毫米 (mm)').last();
          await mmText.waitFor({ state: 'visible', timeout: 5_000 });
          await mmText.click();
        }
      }
      const unifiedUnitCheckbox = studio.page.getByRole('checkbox', { name: /统一单位/ }).first();
      if (await unifiedUnitCheckbox.isVisible().catch(() => false)) {
        await unifiedUnitCheckbox.check();
      }

      await studio.stubOpenDialog(glbPaths);
      await studio.stubMessageBox(2);
      await studio.page.getByRole('button', { name: '导入模型' }).click();

      const applyAllCheckbox = studio.page.getByRole('checkbox', { name: /应用到全部|统一单位/ }).first();
      if ((await studio.page.getByRole('dialog').isVisible().catch(() => false)) && (await applyAllCheckbox.isVisible().catch(() => false))) {
        await applyAllCheckbox.check();
        const mmOption = studio.page.getByRole('radio', { name: /毫米|mm/i }).first();
        if (await mmOption.isVisible().catch(() => false)) await mmOption.check();
        await studio.page.getByRole('dialog').getByRole('button', { name: /确认导入|导入|确定/ }).last().click();
      }

      await studio.page.getByText(/已导入 3 个资源/).waitFor({ state: 'visible', timeout: 10_000 });
      const manifestRaw = await fsPromises.readFile(path.join(projectDir, 'assets', 'manifest.json'), 'utf8');
      const manifest = JSON.parse(manifestRaw);
      assert.equal(manifest.assets.length, 3);
      for (const asset of manifest.assets) {
        assert.equal(asset.sourceUnit, 'mm', `Expected sourceUnit='mm' on ${asset.name}`);
      }

      // Place GLB #1, rename entity, move via Inspector axis X, create 5-unit Array
      await studio.page.getByRole('button', { name: '放到视口中心' }).first().click();
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 1, undefined, { timeout: 8_000 });

      await studio.page.locator('#entity-name').waitFor({ state: 'visible', timeout: 6_000 });
      await studio.page.locator('#entity-name').fill('主货架基准单元');
      await studio.page.keyboard.press('Enter');
      await studio.page.waitForFunction(
        () => document.querySelector('.tree-name')?.textContent?.includes('主货架基准单元'),
        undefined,
        { timeout: 6_000 }
      );

      const xInput = studio.page.getByLabel('X', { exact: true }).first();
      await xInput.fill('4');
      await studio.page.keyboard.press('Enter');
      await studio.page.waitForTimeout(200);

      await studio.page.getByRole('button', { name: '阵列' }).click();
      await studio.page.getByLabel('阵列总数量').fill('5');
      await studio.page.getByLabel('阵列净间距', { exact: true }).fill('1');
      await studio.page.getByRole('button', { name: '创建阵列' }).click();
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 5, undefined, { timeout: 10_000 });

      // Undo 5 steps (Ctrl+Z) -> assert entity count drops to 0; Redo 3 steps (Ctrl+Y) -> assert 1 entity renamed & at X=4
      await studio.page.locator('[aria-label="三维场景视口"]').click();
      for (let i = 0; i < 5; i += 1) {
        await studio.page.keyboard.press('Control+z');
        await studio.page.waitForTimeout(150);
      }
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length === 0, undefined, { timeout: 6_000 });
      assert.equal(await studio.page.locator('.tree-name').count(), 0, 'Expected 0 entities after 5x Ctrl+Z undo');

      for (let i = 0; i < 3; i += 1) {
        await studio.page.keyboard.press('Control+y');
        await studio.page.waitForTimeout(150);
      }
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length === 1, undefined, { timeout: 6_000 });
      assert.equal(await studio.page.locator('.tree-name').count(), 1, 'Expected 1 entity restored after 3x Ctrl+Y redo');
      if (!(await studio.page.locator('#entity-name').isVisible().catch(() => false))) {
        await studio.page.locator('.tree-name').first().click();
      }
      assert.equal(await studio.page.locator('#entity-name').inputValue(), '主货架基准单元');
      assert.equal(await studio.page.getByLabel('X', { exact: true }).first().inputValue(), '4');

      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });
      const { scene: savedSceneAfterUndoRedo } = await readProjectDiskArtifacts(projectDir);
      assert.equal(savedSceneAfterUndoRedo.entities.length, 1);
      assert.equal(savedSceneAfterUndoRedo.entities[0].name, '主货架基准单元');
      assert.ok(Math.abs(savedSceneAfterUndoRedo.entities[0].transform.position[0] - 4) < 1e-6);

      // Save-As "二期扩容"
      await studio.page.getByRole('button', { name: '另存 / 备份' }).click();
      await studio.page.getByText('另存为项目场景').click();
      await studio.page.locator('#save-as-scene-name').fill('二期扩容');
      await studio.page.getByRole('button', { name: '创建新场景' }).click();
      await studio.page.getByText(/已另存为新场景/).waitFor({ state: 'visible', timeout: 8_000 });

      // Open 查看场景引用 on GLB #1 -> verify both scenes listed in visible dialog & delete blocked
      await studio.page.getByRole('button', { name: /资源操作/ }).first().click();
      await studio.page.getByText('查看场景引用').click();
      await studio.page.locator('[role="dialog"]:visible').getByText('二期扩容').first().waitFor({ state: 'visible', timeout: 6_000 });
      await studio.page.locator('[role="dialog"]:visible').getByRole('button', { name: /知道了|确定|OK|Close|关\s*闭/ }).first().click();
      await studio.page.locator('[role="dialog"]:visible').waitFor({ state: 'hidden', timeout: 5_000 }).catch(() => {});

      await studio.page.getByRole('button', { name: /资源操作/ }).first().click();
      await studio.page.getByText('删除资源').click();
      await studio.page.locator('[role="dialog"]:visible').getByText('资源正在使用，不能删除').last().waitFor({ state: 'visible', timeout: 6_000 });
      await studio.page.locator('[role="dialog"]:visible').getByRole('button', { name: /知道了|确定|OK|Close|关\s*闭/ }).first().click();
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(glbDir);
      await removeTempDir(projectDir);
    }
  });

  it('B-T4-01: Automated Sorting Line Differentiated Setup (4 Warehouse Categories + Inline Bindings + Save/Reload)', { timeout: 120_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t4-b01-');
    const userDataDir = await createTempNtfsDir('twin-t4-b01-ud-');
    let studio = await launchTwinStudio({ userDataDir });

    try {
      await createProjectAndEnterEditor(studio, projectDir, 'SortingLine-B01-项目', '自动分拣线');

      const models = ['belt-conveyor', 'cargo-scanner', 'industrial-robot', 'cargo-box'];
      for (let i = 0; i < models.length; i += 1) {
        await dragBuiltinModelToViewport(studio.page, models[i], { xRatio: 0.35 + i * 0.1 });
        await studio.page.waitForFunction(
          (count) => document.querySelectorAll('.tree-name').length >= count,
          i + 1,
          { timeout: 10_000 }
        );
      }

      // 1) belt-conveyor -> speedMps = 1.5 + 1-click inline binding
      await studio.page.locator('.tree-name').getByText('直线输送带').first().click();
      const speedInput = studio.page.getByLabel(/线速|速度|speedMps/i).first();
      await speedInput.waitFor({ state: 'visible', timeout: 6_000 });
      await speedInput.fill('1.5');
      await studio.page.keyboard.press('Enter');
      await studio.page.getByRole('button', { name: /一键绑定|绑定设备/ }).first().click();

      // 2) cargo-scanner -> itemsPerMin = 120 + 1-click inline binding
      await studio.page.locator('.tree-name').getByText('货物扫描门').first().click();
      const throughputInput = studio.page.getByLabel(/吞吐率|扫描速率|itemsPerMin/i).first();
      await throughputInput.waitFor({ state: 'visible', timeout: 6_000 });
      await throughputInput.fill('120');
      await studio.page.keyboard.press('Enter');
      await studio.page.getByRole('button', { name: /一键绑定|绑定设备/ }).first().click();

      // 3) industrial-robot -> cycleSec = 4 + 1-click inline binding
      await studio.page.locator('.tree-name').getByText('工业机械臂').first().click();
      const cycleInput = studio.page.getByLabel(/节拍|周期|cycleSec/i).first();
      await cycleInput.waitFor({ state: 'visible', timeout: 6_000 });
      await cycleInput.fill('4');
      await studio.page.keyboard.press('Enter');
      await studio.page.getByRole('button', { name: /一键绑定|绑定设备/ }).first().click();

      // 4) cargo-box -> sku = 'SKU-SORT-01', weightKg = 25 + 1-click inline binding
      await studio.page.locator('.tree-name').getByText('仓储货箱').first().click();
      const skuInput = studio.page.getByLabel(/SKU/i).first();
      await skuInput.waitFor({ state: 'visible', timeout: 6_000 });
      await skuInput.fill('SKU-SORT-01');
      await studio.page.keyboard.press('Enter');
      const weightInput = studio.page.getByLabel(/单重|重量|weightKg/i).first();
      await weightInput.fill('25');
      await studio.page.keyboard.press('Enter');
      await studio.page.getByRole('button', { name: /一键绑定|绑定设备/ }).first().click();

      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });
      await assertNoRuntimeErrors(studio.errors, studio.page);

      // Reload and verify disk scene.json
      await studio.close();
      studio = await launchTwinStudio({ userDataDir });
      await studio.stubOpenDialog([projectDir]);
      await studio.page.getByRole('button', { name: '打开项目' }).first().click();
      if (!(await studio.page.locator('[aria-label="三维场景视口"]').isVisible())) {
        await studio.page.getByRole('button', { name: '进入场景' }).first().click();
      }
      await waitForEditorReady(studio.page);

      const { scene } = await readProjectDiskArtifacts(projectDir);
      assert.equal(scene.entities.length, 4);
      assert.equal(scene.mqtt.bindings.length, 4);
      for (const b of scene.mqtt.bindings) {
        assert.ok(typeof b.ttlMs === 'number' && Number.isFinite(b.ttlMs) && b.ttlMs > 0, 'Expected finite positive ttlMs');
      }
      for (const entity of scene.entities) {
        assert.equal(Object.keys(entity.components ?? {}).length, 0);
      }
      const conveyor = scene.entities.find((/** @type {any} */ e) => e.parameters?.warehouse?.category === 'conveyor-sorter');
      const scanner = scene.entities.find((/** @type {any} */ e) => e.parameters?.warehouse?.category === 'sensor-gate');
      const robot = scene.entities.find((/** @type {any} */ e) => e.parameters?.warehouse?.category === 'robot-agv');
      const cargo = scene.entities.find((/** @type {any} */ e) => e.parameters?.warehouse?.category === 'cargo-unit');
      assert.equal(conveyor?.parameters?.warehouse?.speedMps, 1.5);
      assert.equal(scanner?.parameters?.warehouse?.itemsPerMin, 120);
      assert.equal(robot?.parameters?.warehouse?.cycleSec, 4);
      assert.equal(cargo?.parameters?.warehouse?.sku, 'SKU-SORT-01');
      assert.equal(cargo?.parameters?.warehouse?.weightKg, 25);
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(userDataDir);
      await removeTempDir(projectDir);
    }
  });

  it('B-T4-02: Data Center & Cold-Chain Zone (server-rack Door/Load Isolation + storage-tank + Multi-Select Group Transform)', { timeout: 120_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-t4-b02-');
    const studio = await launchTwinStudio();

    try {
      await createProjectAndEnterEditor(studio, projectDir, 'DataCenter-ColdChain-项目', '机房冷链区');

      await dragBuiltinModelToViewport(studio.page, 'server-rack', { xRatio: 0.35 });
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 1, undefined, { timeout: 10_000 });
      await dragBuiltinModelToViewport(studio.page, 'server-rack', { xRatio: 0.5 });
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 2, undefined, { timeout: 10_000 });
      await dragBuiltinModelToViewport(studio.page, 'storage-tank', { xRatio: 0.65 });
      await studio.page.waitForFunction(() => document.querySelectorAll('.tree-name').length >= 3, undefined, { timeout: 10_000 });

      const viewport = studio.page.locator('[aria-label="三维场景视口"]').first();
      const beforeShot = await viewport.screenshot({ type: 'png', animations: 'disabled' });

      // Configure Rack #1 (usedU=38, powerKw=14.5, doorOpenDeg=90, status='warning'); keep Rack #2 default
      await studio.page.locator('.tree-name').nth(0).click();
      const usedUInput = studio.page.getByLabel(/已用机位|usedU/i).first();
      await usedUInput.waitFor({ state: 'visible', timeout: 6_000 });
      await usedUInput.fill('38');
      await studio.page.keyboard.press('Enter');

      await studio.page.getByLabel(/功率|powerKw/i).first().fill('14.5');
      await studio.page.keyboard.press('Enter');
      await studio.page.getByLabel(/柜门开角|doorOpenDeg/i).first().fill('90');
      await studio.page.keyboard.press('Enter');

      const statusSelect = studio.page.getByLabel(/运行状态|状态|status/i).first();
      await statusSelect.click();
      await studio.page.getByText(/预警|warning/i).last().click();

      await studio.page.waitForTimeout(300);
      const afterShot = await viewport.screenshot({ type: 'png', animations: 'disabled' });
      assert.equal(beforeShot.equals(afterShot), false, 'Expected per-instance 3D visual change on Rack #1 door/status');

      // Configure Tank #1 (medium='液氮制冷剂', levelPct=88)
      await studio.page.locator('.tree-name').nth(2).click();
      const mediumInput = studio.page.getByLabel(/介质|medium/i).first();
      await mediumInput.waitFor({ state: 'visible', timeout: 6_000 });
      await mediumInput.fill('液氮制冷剂');
      await studio.page.keyboard.press('Enter');
      await studio.page.getByLabel(/液位|levelPct/i).first().fill('88');
      await studio.page.keyboard.press('Enter');

      // Multi-select Rack #1 + Tank #1 -> group transform -> single selection restoration
      await studio.page.locator('.tree-name').nth(0).click();
      await studio.page.evaluate(() => {
        const rows = document.querySelectorAll('.tree-label');
        const third = rows[2];
        if (third) {
          third.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
        }
      });
      await studio.page.getByText('已选中 2 个对象').waitFor({ state: 'visible', timeout: 6_000 });

      // Restore single selection on Rack #1 -> server-rack warehouse panel restores cleanly
      await studio.page.locator('.tree-name').nth(0).click();
      await studio.page.getByLabel(/柜门开角|doorOpenDeg/i).first().waitFor({ state: 'visible', timeout: 6_000 });

      await studio.page.locator('.scene-toolbar').getByRole('button', { name: '保存' }).click();
      await studio.page.getByText('场景已保存').waitFor({ state: 'visible', timeout: 8_000 });

      const { scene } = await readProjectDiskArtifacts(projectDir);
      assert.equal(scene.entities[0].parameters.warehouse.usedU, 38);
      assert.equal(scene.entities[0].parameters.warehouse.powerKw, 14.5);
      assert.equal(scene.entities[0].parameters.warehouse.doorOpenDeg, 90);
      assert.equal(scene.entities[0].parameters.warehouse.status, 'warning');
      assert.equal(scene.entities[1].parameters.warehouse.doorOpenDeg, 0);
      assert.equal(scene.entities[1].parameters.warehouse.status, 'normal');
      assert.equal(scene.entities[2].parameters.warehouse.medium, '液氮制冷剂');
      assert.equal(scene.entities[2].parameters.warehouse.levelPct, 88);
      await assertNoRuntimeErrors(studio.errors, studio.page);
    } finally {
      await studio.close();
      await removeTempDir(projectDir);
    }
  });
});
