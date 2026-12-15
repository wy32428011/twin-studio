import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  assertCanvasRenderedNonBlank,
  assertNoRuntimeErrors,
  assertToolbarOutsideCanvas,
  assertWebGL2Active
} from '../helpers/assertions.mjs';
import { launchTwinStudio } from '../helpers/electron.mjs';
import {
  createLegacySceneMissingTtl,
  createLegacySceneWithEmbeddedCreds,
  createMinimalValidScene,
  createTempNtfsDir,
  createValidGlbBuffer,
  removeTempDir
} from '../helpers/fixtures.mjs';

/**
 * Write a complete valid project directory on disk.
 * @param {string} rootDir
 * @param {{
 *   projectId?: string;
 *   projectName?: string;
 *   defaultSceneId?: string | null;
 *   scenes?: Array<{ sceneId?: string; name: string; scene: Record<string, any> }>;
 *   assets?: any[];
 *   extraFiles?: Record<string, string | Buffer>;
 * }} [opts]
 */
async function writeDiskProject(rootDir, opts = {}) {
  const projectId = opts.projectId ?? crypto.randomUUID();
  const scenesInput = opts.scenes ?? [
    {
      name: '默认场景',
      scene: createMinimalValidScene({ projectId })
    }
  ];

  await fsPromises.mkdir(path.join(rootDir, 'assets'), { recursive: true });
  await fsPromises.writeFile(
    path.join(rootDir, 'assets', 'manifest.json'),
    JSON.stringify(
      {
        format: 'twin-studio/assets',
        schemaVersion: 1,
        projectId,
        revision: 0,
        assets: opts.assets ?? []
      },
      null,
      2
    ),
    'utf8'
  );

  const manifestScenes = [];
  for (let i = 0; i < scenesInput.length; i += 1) {
    const item = scenesInput[i];
    const sceneId = item.sceneId ?? item.scene.sceneId ?? crypto.randomUUID();
    const normalized = { ...item.scene, projectId, sceneId };
    const relPath = `scenes/${sceneId}/scene.json`;
    await fsPromises.mkdir(path.join(rootDir, 'scenes', sceneId), { recursive: true });
    await fsPromises.writeFile(
      path.join(rootDir, relPath),
      JSON.stringify(normalized, null, 2),
      'utf8'
    );
    manifestScenes.push({
      sceneId,
      name: item.name,
      path: relPath,
      order: i
    });
  }

  const projectDoc = {
    format: 'twin-studio/project',
    schemaVersion: 1,
    projectId,
    name: opts.projectName ?? 'Area A E2E Project',
    revision: 0,
    defaultSceneId:
      opts.defaultSceneId !== undefined
        ? opts.defaultSceneId
        : (manifestScenes[0]?.sceneId ?? null),
    assetManifest: 'assets/manifest.json',
    scenes: manifestScenes
  };
  await fsPromises.writeFile(
    path.join(rootDir, 'project.json'),
    JSON.stringify(projectDoc, null, 2),
    'utf8'
  );

  if (opts.extraFiles) {
    for (const [rel, content] of Object.entries(opts.extraFiles)) {
      const target = path.join(rootDir, rel);
      await fsPromises.mkdir(path.dirname(target), { recursive: true });
      await fsPromises.writeFile(target, content);
    }
  }

  return { projectId, projectDoc, scenes: manifestScenes };
}

/**
 * Open a project via the UI and enter the scene editor (compatible with both ProjectWorkspace and M5 auto-entry).
 * @param {import('../types.d.ts').TwinStudioHandle} handle
 * @param {string} projectDir
 * @param {{ expectReadOnly?: boolean }} [opts]
 */
async function openProjectAndEnterEditor(handle, projectDir, opts = {}) {
  const { page } = handle;
  await handle.stubOpenDialog([projectDir]);
  if (opts.expectReadOnly) {
    await handle.stubMessageBox(0);
  }
  await page.getByRole('button', { name: '打开项目' }).first().click();

  await page.waitForFunction(
    () => {
      const hasEnter = Array.from(document.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === '进入场景'
      );
      const hasViewport = Boolean(document.querySelector('[aria-label="三维场景视口"]'));
      return hasEnter || hasViewport;
    },
    undefined,
    { timeout: 25_000 }
  );

  const enterBtn = page.getByRole('button', { name: '进入场景', exact: true }).first();
  if ((await enterBtn.count()) > 0 && (await enterBtn.isVisible())) {
    await enterBtn.click();
  }

  await page.locator('[aria-label="三维场景视口"]').waitFor({ state: 'visible', timeout: 25_000 });
  await assertWebGL2Active(page, '[aria-label="三维场景视口"] canvas');
  await page.waitForFunction(
    () => {
      const status = document.querySelector('.statusbar')?.textContent ?? '';
      return /编辑模式|只读项目/.test(status);
    },
    undefined,
    { timeout: 20_000 }
  );
}

describe('Area A Tier 2: R1 Project Structure, Workflow & UI Boundaries', () => {
  it('A-T2-01: rejects non-empty directory on project creation and removes dead 中台项目 placeholder', { timeout: 120_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-a-t2-01-');
    const keepFile = path.join(tmpDir, 'keep.txt');
    await fsPromises.writeFile(keepFile, 'do-not-overwrite', 'utf8');

    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      handle = await launchTwinStudio();
      const { page } = handle;

      await page.getByRole('button', { name: '新建项目' }).first().waitFor({ state: 'visible', timeout: 20_000 });
      await handle.stubOpenDialog([tmpDir]);
      await page.getByRole('button', { name: '新建项目' }).first().click();
      const createDialog = page.getByRole('dialog', { name: '新建项目' });
      await createDialog.waitFor({ state: 'visible', timeout: 10_000 });
      const nameInput = createDialog.locator('#project-name');
      await nameInput.waitFor({ state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(150);
      await nameInput.fill('非空目录测试');
      assert.equal(await nameInput.inputValue(), '非空目录测试');
      await createDialog.getByRole('button', { name: '选择位置并创建' }).click();

      const errToast = page.getByText(/请选择空目录/).first();
      await errToast.waitFor({ state: 'visible', timeout: 10_000 });

      const keepText = await fsPromises.readFile(keepFile, 'utf8');
      assert.equal(keepText, 'do-not-overwrite');
      let projectJsonExists = true;
      try {
        await fsPromises.access(path.join(tmpDir, 'project.json'));
      } catch {
        projectJsonExists = false;
      }
      assert.equal(projectJsonExists, false, 'project.json must not be created in a non-empty directory');

      const cancelBtn = page.getByRole('button', { name: /^取\s*消$/ }).first();
      if (await cancelBtn.isVisible()) {
        await cancelBtn.click();
      }

      // Target R1 contract: dead 中台项目 placeholder tab must not exist on ProjectHome
      assert.equal(
        await page.getByRole('button', { name: /中台项目/ }).count(),
        0,
        'Dead 中台项目 placeholder button must be removed from ProjectHome'
      );
      assert.equal(
        await page.getByText('数据中台尚未配置').count(),
        0,
        'Dead 中台项目 placeholder view must not be present'
      );
      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(tmpDir);
    }
  });

  it('A-T2-02: transform toolbar stays strictly outside 3D viewport, hides in preview/history, and has no overlapping CSS compass', { timeout: 120_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-a-t2-02-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      await writeDiskProject(tmpDir);
      handle = await launchTwinStudio();
      const { page } = handle;
      await openProjectAndEnterEditor(handle, tmpDir);

      // 1. In edit mode, toolbar must be visible and have 0 overlap with 3D viewport
      await assertToolbarOutsideCanvas(page);

      // 2. Switch to Preview mode -> transform toolbar must be hidden/absent
      await page.getByRole('button', { name: '运行预览' }).click();
      await page.getByRole('button', { name: '退出预览' }).waitFor({ state: 'visible', timeout: 15_000 });
      assert.equal(
        await page.locator('[aria-label="模型变换工具"]').count(),
        0,
        'ModelTransformTools must not render in preview mode'
      );

      // 3. Switch to History mode -> transform toolbar must remain absent
      await page.getByRole('button', { name: '时光回溯' }).click();
      const rangeModal = page.locator('.history-range-modal');
      await rangeModal.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
      if ((await rangeModal.count()) > 0 && (await rangeModal.isVisible())) {
        await rangeModal.getByRole('button', { name: /^取\s*消$/ }).click();
        await rangeModal.waitFor({ state: 'hidden', timeout: 10_000 });
      }
      await page.locator('.history-panel, .history-timeline').first().waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(
        await page.locator('[aria-label="模型变换工具"]').count(),
        0,
        'ModelTransformTools must not render in history mode'
      );

      // Return to editor
      await page.getByRole('button', { name: '返回实时' }).click();
      const confirmReturn = page.getByRole('dialog', { name: '返回实时预览？' });
      await confirmReturn.waitFor({ state: 'visible', timeout: 10_000 });
      await confirmReturn.getByRole('button', { name: '返回实时' }).click();
      await confirmReturn.waitFor({ state: 'hidden', timeout: 10_000 });
      await page.getByRole('button', { name: '退出预览' }).waitFor({ state: 'visible', timeout: 15_000 });
      await page.getByRole('button', { name: '退出预览' }).click();
      await page.locator('[aria-label="模型变换工具"]').waitFor({ state: 'visible', timeout: 15_000 });

      // 4. Target R1 contract: overlapping CSS .viewport-compass over Three.js ViewHelper must be removed
      assert.equal(
        await page.locator('.viewport-compass, [aria-label="方向罗盘"]').count(),
        0,
        'Overlapping CSS .viewport-compass must be removed from ViewportNavigation'
      );
      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(tmpDir);
    }
  });

  it('A-T2-03: enforces unsaved-changes confirmation guard and read-only recovery lock on pending .twin/transactions', { timeout: 120_000 }, async () => {
    const tmpDirWritable = await createTempNtfsDir('twin-a-t2-03-unsaved-');
    const tmpDirLocked = await createTempNtfsDir('twin-a-t2-03-locked-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const sceneAId = crypto.randomUUID();
      const sceneBId = crypto.randomUUID();
      const writable = await writeDiskProject(tmpDirWritable, {
        projectName: 'Unsaved Guard Project',
        defaultSceneId: sceneAId,
        scenes: [
          { sceneId: sceneAId, name: 'Scene A', scene: createMinimalValidScene({ sceneId: sceneAId }) },
          { sceneId: sceneBId, name: 'Scene B', scene: createMinimalValidScene({ sceneId: sceneBId }) }
        ]
      });

      const sceneAPath = path.join(tmpDirWritable, 'scenes', sceneAId, 'scene.json');
      const initialSceneABytes = await fsPromises.readFile(sceneAPath, 'utf8');

      handle = await launchTwinStudio();
      const { page } = handle;
      await openProjectAndEnterEditor(handle, tmpDirWritable);

      // Create a box to mark dirty
      await page.locator('[aria-label="模型变换工具"]').getByRole('button', { name: /创\s*建/ }).click();
      await page.getByRole('menuitem', { name: /立方体/ }).click();
      await page.waitForFunction(
        () => (document.querySelector('.statusbar')?.textContent ?? '').includes('场景有未保存修改'),
        undefined,
        { timeout: 10_000 }
      );

      // Try leaving scene -> confirm modal appears
      await page.locator('[aria-label="返回场景列表"]').click();
      const unsavedModal = page.getByRole('dialog', { name: '场景有未保存的修改' });
      await unsavedModal.waitFor({ state: 'visible', timeout: 10_000 });
      await unsavedModal.getByRole('button', { name: '保存并继续' }).waitFor({ state: 'visible' });
      await unsavedModal.getByRole('button', { name: '不保存' }).waitFor({ state: 'visible' });
      await unsavedModal.getByRole('button', { name: /^取\s*消$/ }).click();

      // Still in editor with dirty state and unchanged disk file
      await page.locator('[aria-label="三维场景视口"]').waitFor({ state: 'visible' });
      assert.equal(await fsPromises.readFile(sceneAPath, 'utf8'), initialSceneABytes);

      // Leave and choose 不保存
      await page.locator('[aria-label="返回场景列表"]').click();
      await unsavedModal.waitFor({ state: 'visible', timeout: 10_000 });
      await unsavedModal.getByRole('button', { name: '不保存' }).click();
      await page.getByRole('button', { name: '返回项目工作台' }).waitFor({ state: 'visible', timeout: 15_000 });
      assert.equal(await fsPromises.readFile(sceneAPath, 'utf8'), initialSceneABytes);

      // Return to ProjectHome
      await page.getByRole('button', { name: '返回项目工作台' }).click();
      await page.getByRole('button', { name: '打开项目' }).first().waitFor({ state: 'visible', timeout: 15_000 });
      assert.equal(writable.scenes.length, 2);

      // Part 2: Pending transaction recovery lock
      const txRelPath = '.twin/transactions/11111111-1111-4111-8111-111111111111.json';
      const txPayload = JSON.stringify({
        format: 'twin-studio/transaction',
        version: 1,
        operation: 'save-scene'
      });
      await writeDiskProject(tmpDirLocked, {
        projectName: 'Recovery Locked Project',
        extraFiles: { [txRelPath]: txPayload }
      });

      await handle.stubMessageBox(0); // 只读打开
      await handle.stubOpenDialog([tmpDirLocked]);
      await page.getByRole('button', { name: '打开项目' }).first().click();

      await page.getByText('项目存在未完成事务，当前为只读').first().waitFor({ state: 'visible', timeout: 15_000 });

      const newSceneBtn = page.getByRole('button', { name: '新建场景' });
      if ((await newSceneBtn.count()) > 0 && (await newSceneBtn.isVisible())) {
        assert.equal(await newSceneBtn.isDisabled(), true, '新建场景 must be disabled in recovery read-only mode');
        await page.getByRole('button', { name: '进入场景', exact: true }).first().click();
      }

      await page.locator('[aria-label="三维场景视口"]').waitFor({ state: 'visible', timeout: 25_000 });
      await page.getByText('项目存在未完成事务，当前为只读').first().waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(await page.locator('.scene-toolbar-actions').getByRole('button', { name: /保\s*存/ }).isDisabled(), true);
      assert.equal(await page.locator('[aria-label="模型变换工具"]').getByRole('button', { name: /创\s*建/ }).isDisabled(), true);

      await assertNoRuntimeErrors(handle.errors, page);
      await handle.close();
      handle = undefined;

      // Transaction log file must NOT be auto-deleted
      const txAfter = await fsPromises.readFile(path.join(tmpDirLocked, txRelPath), 'utf8');
      assert.equal(txAfter, txPayload);
    } finally {
      await handle?.close();
      await removeTempDir(tmpDirWritable);
      await removeTempDir(tmpDirLocked);
    }
  });

  it('A-T2-04: rejects legacy scenes with embedded MQTT credentials or missing binding ttlMs on project open and scene import', { timeout: 120_000 }, async () => {
    const dirCreds = await createTempNtfsDir('twin-a-t2-04-creds-');
    const dirNoTtl = await createTempNtfsDir('twin-a-t2-04-nottl-');
    const dirWritable = await createTempNtfsDir('twin-a-t2-04-import-');
    const dirFiles = await createTempNtfsDir('twin-a-t2-04-files-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const pid1 = crypto.randomUUID();
      await writeDiskProject(dirCreds, {
        projectId: pid1,
        projectName: 'Legacy Creds Project',
        scenes: [{ name: 'Creds Scene', scene: createLegacySceneWithEmbeddedCreds({ projectId: pid1 }) }]
      });

      const pid2 = crypto.randomUUID();
      await writeDiskProject(dirNoTtl, {
        projectId: pid2,
        projectName: 'Legacy Missing TTL Project',
        scenes: [{ name: 'No TTL Scene', scene: createLegacySceneMissingTtl({ projectId: pid2 }) }]
      });

      const pid3 = crypto.randomUUID();
      await writeDiskProject(dirWritable, {
        projectId: pid3,
        projectName: 'Import Target Project',
        defaultSceneId: null,
        scenes: []
      });

      const credsImportFile = path.join(dirFiles, 'legacy-creds.json');
      const noTtlImportFile = path.join(dirFiles, 'legacy-no-ttl.json');
      await fsPromises.writeFile(credsImportFile, JSON.stringify(createLegacySceneWithEmbeddedCreds()), 'utf8');
      await fsPromises.writeFile(noTtlImportFile, JSON.stringify(createLegacySceneMissingTtl()), 'utf8');

      handle = await launchTwinStudio();
      const { page } = handle;

      // 1. Open project with embedded MQTT credentials -> rejected
      await handle.stubOpenDialog([dirCreds]);
      await page.getByRole('button', { name: '打开项目' }).first().click();
      await page.getByText(/旧版 MQTT 账号|凭据|SCENE_CREDENTIAL_MIGRATION_REQUIRED/).first().waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(await page.getByRole('heading', { name: '项目工作台' }).isVisible(), true);

      // 2. Open project with missing ttlMs -> rejected
      await handle.stubOpenDialog([dirNoTtl]);
      await page.getByRole('button', { name: '打开项目' }).first().click();
      await page.getByText(/ttlMs|SCENE_MIGRATION_REQUIRED/).first().waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(await page.getByRole('heading', { name: '项目工作台' }).isVisible(), true);

      // 3. Open writable empty project -> import legacy scenes -> both rejected, project.json untouched
      await handle.stubOpenDialog([dirWritable]);
      await page.getByRole('button', { name: '打开项目' }).first().click();
      await page.getByRole('button', { name: '导入场景' }).first().waitFor({ state: 'visible', timeout: 15_000 });

      for (const [filePath, pattern] of [
        [credsImportFile, /旧版 MQTT 账号|凭据|SCENE_CREDENTIAL_MIGRATION_REQUIRED/],
        [noTtlImportFile, /ttlMs|SCENE_MIGRATION_REQUIRED/]
      ]) {
        await page.getByRole('button', { name: '导入场景' }).first().click();
        const modal = page.getByRole('dialog', { name: '导入场景' });
        await modal.waitFor({ state: 'visible', timeout: 10_000 });
        await handle.stubOpenDialog([String(filePath)]);
        await modal.getByRole('button', { name: '选择文件并导入' }).click();
        await page.getByText(pattern).first().waitFor({ state: 'visible', timeout: 10_000 });
        await modal.getByRole('button', { name: /^取\s*消$/ }).click();
        await modal.waitFor({ state: 'hidden', timeout: 10_000 });
      }

      const projectAfter = JSON.parse(await fsPromises.readFile(path.join(dirWritable, 'project.json'), 'utf8'));
      assert.equal(projectAfter.scenes.length, 0, 'Failed legacy imports must leave project.json scenes untouched');
      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(dirCreds);
      await removeTempDir(dirNoTtl);
      await removeTempDir(dirWritable);
      await removeTempDir(dirFiles);
    }
  });

  it('A-T2-05: enforces ARRAY_MAX_COUNT = 200, MAX_REGION_VIEWS = 256, and NFC/case-insensitive duplicate region names', { timeout: 120_000 }, async () => {
    const dirValid = await createTempNtfsDir('twin-a-t2-05-valid-');
    const dirOverLimit = await createTempNtfsDir('twin-a-t2-05-257-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const pid = crypto.randomUUID();
      const sid = crypto.randomUUID();
      const regionViews255 = Array.from({ length: 253 }, (_, idx) => ({
        id: crypto.randomUUID(),
        name: `R-${String(idx + 1).padStart(3, '0')}`,
        camera: {
          projection: 'perspective',
          position: [10 + idx * 0.1, 8, 10],
          target: [0, 0, 0],
          fov: 50,
          zoom: 1
        }
      }));
      regionViews255.push(
        {
          id: crypto.randomUUID(),
          name: 'A区总览',
          camera: { projection: 'perspective', position: [12, 8, 12], target: [0, 0, 0], fov: 50, zoom: 1 }
        },
        {
          id: crypto.randomUUID(),
          name: 'Café',
          camera: { projection: 'perspective', position: [14, 8, 14], target: [0, 0, 0], fov: 50, zoom: 1 }
        }
      );
      assert.equal(regionViews255.length, 255);

      const scene = createMinimalValidScene({
        projectId: pid,
        sceneId: sid,
        regionViews: regionViews255
      });
      await writeDiskProject(dirValid, {
        projectId: pid,
        projectName: 'Boundary 200/256 Project',
        defaultSceneId: sid,
        scenes: [{ sceneId: sid, name: 'Boundary Scene', scene }]
      });

      // Also create a 257-regionViews invalid project on disk
      const regionViews257 = [
        ...regionViews255,
        {
          id: crypto.randomUUID(),
          name: 'Zone 256',
          camera: { projection: 'perspective', position: [15, 8, 15], target: [0, 0, 0], fov: 50, zoom: 1 }
        },
        {
          id: crypto.randomUUID(),
          name: 'Zone 257',
          camera: { projection: 'perspective', position: [16, 8, 16], target: [0, 0, 0], fov: 50, zoom: 1 }
        }
      ];
      await writeDiskProject(dirOverLimit, {
        projectName: 'Over 256 RegionViews',
        scenes: [{ name: 'Bad 257', scene: createMinimalValidScene({ regionViews: regionViews257 }) }]
      });

      handle = await launchTwinStudio();
      const { page } = handle;

      // 1. Opening project with 257 regionViews must be rejected cleanly
      await handle.stubOpenDialog([dirOverLimit]);
      await page.getByRole('button', { name: '打开项目' }).first().click();
      await page.getByText(/区域视角|scene\.json|格式|256|INVALID_SCENE/).first().waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(await page.getByRole('heading', { name: '项目工作台' }).isVisible(), true);

      // 2. Open valid 255-region project and enter editor
      await openProjectAndEnterEditor(handle, dirValid);

      // 3. Array boundary: place 1 box, reject empty/out-of-range, clamp 201->200 and 1->2, allow 200
      await page.locator('[aria-label="模型变换工具"]').getByRole('button', { name: /创\s*建/ }).click();
      await page.getByRole('menuitem', { name: /立方体/ }).click();
      await page.locator('[aria-label="模型变换工具"]').getByRole('button', { name: /阵\s*列/ }).click();
      const arrayModal = page.getByRole('dialog', { name: '对象阵列 · 精确参数' });
      await arrayModal.waitFor({ state: 'visible', timeout: 10_000 });

      const countInput = arrayModal.locator('[aria-label="阵列总数量"]');
      // Empty count + Enter must trigger validation warning and keep modal open
      await countInput.fill('');
      await page.keyboard.press('Enter');
      await page.getByText(/数量须为 2 至 200/).first().waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(await arrayModal.isVisible(), true);

      // Out-of-range 201 clamps on blur to 200 (never allows 201)
      await countInput.fill('201');
      await countInput.evaluate((el) => /** @type {HTMLElement} */ (el).blur());
      assert.equal(await countInput.inputValue(), '200');

      // Below-min 1 clamps on blur to 2
      await countInput.fill('1');
      await countInput.evaluate((el) => /** @type {HTMLElement} */ (el).blur());
      assert.equal(await countInput.inputValue(), '2');

      // Exact max boundary 200 succeeds
      await countInput.fill('200');
      await arrayModal.getByRole('button', { name: '创建阵列' }).click();
      await arrayModal.waitFor({ state: 'hidden', timeout: 20_000 });

      // 4. Region views: NFC / case-insensitive duplicate & 256 limit (M5 non-blocking VisualsDrawer or modal fallback)
      const regionTrigger = page.getByRole('button', { name: /区域视角/ }).first();
      /** @type {import('../types.d.ts').PwLocator} */
      let regionPanel;
      if ((await regionTrigger.count()) > 0 && (await regionTrigger.isVisible())) {
        await regionTrigger.click();
        regionPanel = page.locator('.visuals-drawer, [aria-label="视觉与环境设置"], [role="dialog"]:has-text("区域视角"), .region-views').first();
        await regionPanel.waitFor({ state: 'visible', timeout: 10_000 });
      } else {
        const settingsBtn = page.getByRole('button', { name: /场景设置|视觉与光照|视觉与环境|环境与视觉/ }).first();
        await settingsBtn.click();
        regionPanel = page.locator('.visuals-drawer, [aria-label="视觉与环境设置"], [role="dialog"]:has-text("区域视角"), .region-views').first();
        await regionPanel.waitFor({ state: 'visible', timeout: 10_000 });
        const regionsTab = regionPanel.getByRole('tab', { name: '区域视角' }).first();
        if ((await regionsTab.count()) > 0 && (await regionsTab.isVisible())) {
          await regionsTab.click();
        }
      }

      const newRegionInput = regionPanel.getByLabel('新区域名称');
      const saveRegionBtn = regionPanel.getByRole('button', { name: '保存为区域视角' });

      // Case-insensitive + whitespace duplicate ("  a区总览  ")
      await newRegionInput.fill('  a区总览  ');
      await regionPanel.locator('.region-name-error').waitFor({ state: 'visible', timeout: 5_000 });
      assert.match(await regionPanel.locator('.region-name-error').innerText(), /该区域名称已存在/);
      assert.equal(await saveRegionBtn.isDisabled(), true);

      // NFD vs NFC duplicate ("Cafe\u0301" vs "Café")
      await newRegionInput.fill('Cafe\u0301');
      await regionPanel.locator('.region-name-error').waitFor({ state: 'visible', timeout: 5_000 });
      assert.match(await regionPanel.locator('.region-name-error').innerText(), /该区域名称已存在/);
      assert.equal(await saveRegionBtn.isDisabled(), true);

      // Add 256th region view ("Zone 256")
      await newRegionInput.fill('Zone 256');
      assert.equal(await saveRegionBtn.isDisabled(), false);
      await saveRegionBtn.click();

      await regionPanel.locator('.region-count').waitFor({ state: 'visible', timeout: 10_000 });
      await page.waitForFunction(
        () => (document.querySelector('.region-count')?.textContent ?? '').includes('256 / 256'),
        undefined,
        { timeout: 10_000 }
      );
      assert.equal(await newRegionInput.isDisabled(), true, 'New region input must be disabled at 256 / 256');

      const returnViewportBtn = regionPanel.getByRole('button', { name: '返回视口' });
      const closeBtn = regionPanel.getByRole('button', { name: /^(?:关闭|Close)$/ });
      if ((await returnViewportBtn.count()) > 0 && (await returnViewportBtn.isVisible())) {
        await returnViewportBtn.click();
        await regionPanel.waitFor({ state: 'hidden', timeout: 10_000 });
      } else if ((await closeBtn.count()) > 0 && (await closeBtn.isVisible())) {
        await closeBtn.click();
        await regionPanel.waitFor({ state: 'hidden', timeout: 10_000 });
      }

      // Save scene and verify disk counts (200 entities, 256 regionViews)
      await page.locator('.scene-toolbar-actions').getByRole('button', { name: /保\s*存/ }).click();
      await page.waitForFunction(
        () => (document.querySelector('.statusbar')?.textContent ?? '').includes('编辑模式'),
        undefined,
        { timeout: 15_000 }
      );

      const savedScene = JSON.parse(
        await fsPromises.readFile(path.join(dirValid, 'scenes', sid, 'scene.json'), 'utf8')
      );
      assert.equal(savedScene.entities.length, 200);
      assert.equal(savedScene.regionViews.length, 256);
      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(dirValid);
      await removeTempDir(dirOverLimit);
    }
  });
});
