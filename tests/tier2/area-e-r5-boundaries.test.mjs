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
  createMinimalValidScene,
  createTempNtfsDir,
  removeTempDir
} from '../helpers/fixtures.mjs';
import { runSceneValidator } from '../helpers/validators.mjs';

/**
 * Write a complete valid project directory on disk.
 * @param {string} rootDir
 * @param {Record<string, any>} scene
 */
async function writeDiskProject(rootDir, scene) {
  const projectId = scene.projectId ?? crypto.randomUUID();
  const sceneId = scene.sceneId ?? crypto.randomUUID();
  const normalized = { ...scene, projectId, sceneId };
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
        name: 'Area E Visuals Project',
        revision: 0,
        defaultSceneId: sceneId,
        assetManifest: 'assets/manifest.json',
        scenes: [{ sceneId, name: 'Visuals Scene', path: relScene, order: 0 }]
      },
      null,
      2
    ),
    'utf8'
  );

  return { projectId, sceneId, scenePath: path.join(rootDir, relScene) };
}

/**
 * Open a project and enter scene editor (handles both ProjectWorkspace and M5 auto-entry).
 * @param {import('../types.d.ts').TwinStudioHandle} handle
 * @param {string} projectDir
 */
async function openProjectAndEnterEditor(handle, projectDir) {
  const { page } = handle;
  await handle.stubOpenDialog([projectDir]);
  await page.getByRole('button', { name: '打开项目' }).first().click();

  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === '进入场景') ||
      Boolean(document.querySelector('[aria-label="三维场景视口"]')),
    undefined,
    { timeout: 25_000 }
  );

  const enterBtn = page.getByRole('button', { name: '进入场景', exact: true }).first();
  if ((await enterBtn.count()) > 0 && (await enterBtn.isVisible())) {
    await enterBtn.click();
  }

  await page.locator('[aria-label="三维场景视口"]').waitFor({ state: 'visible', timeout: 25_000 });
  await assertWebGL2Active(page, '[aria-label="三维场景视口"] canvas');
}

describe('Area E Tier 2: R5 Lighting, Visual Aesthetics & WebGL Context Recovery Boundaries', () => {
  it('E-T2-01: loads legacy scenes omitting toneMapping, shadowQuality, defaultIbl, groundStyle, bloom, and fog cleanly', { timeout: 120_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-e-t2-01-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const legacyScene = createMinimalValidScene({
        entities: [
          {
            entityId: crypto.randomUUID(),
            name: 'Legacy Visual Box',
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
      const legacyRes = await runSceneValidator(legacyScene);
      assert.equal(legacyRes.ok, true, `Expected scene-validator ok=true, got ${JSON.stringify(legacyRes)}`);

      await writeDiskProject(tmpDir, legacyScene);
      handle = await launchTwinStudio();
      const { page } = handle;
      await openProjectAndEnterEditor(handle, tmpDir);

      await assertCanvasRenderedNonBlank(page, '[aria-label="三维场景视口"] canvas');
      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(tmpDir);
    }
  });

  it('E-T2-02: rejects invalid numeric/color/enum visual parameters in validator, project open, and Visuals Drawer UI', { timeout: 120_000 }, async () => {
    const dirBad = await createTempNtfsDir('twin-e-t2-02-bad-');
    const dirValid = await createTempNtfsDir('twin-e-t2-02-ui-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const base = createMinimalValidScene();
      const badPayloads = [
        { ...base, lighting: { ...base.lighting, exposure: -1 } },
        {
          ...base,
          environment: {
            ...base.environment,
            fog: { enabled: true, kind: 'linear', color: '#8899aa', near: -5, far: 100, density: 0.01 }
          }
        },
        {
          ...base,
          environment: {
            ...base.environment,
            fog: { enabled: true, kind: 'exp2', color: '#8899aa', near: 10, far: 100, density: -0.1 }
          }
        },
        {
          ...base,
          environment: {
            ...base.environment,
            fog: { enabled: true, kind: 'linear', color: '#GGGGGG', near: 10, far: 100, density: 0.01 }
          }
        },
        { ...base, lighting: { ...base.lighting, bloom: { enabled: true, strength: 0.5, radius: 0.4, threshold: -0.5 } } },
        { ...base, lighting: { ...base.lighting, toneMapping: 'invalid-mode' } }
      ];

      for (const payload of badPayloads) {
        assert.deepEqual(await runSceneValidator(payload), { ok: false, code: 'INVALID_SCENE' });
      }

      // Desktop rejects invalid visual parameters on disk
      await writeDiskProject(dirBad, badPayloads[0]);
      handle = await launchTwinStudio();
      const { page } = handle;
      await handle.stubOpenDialog([dirBad]);
      await page.getByRole('button', { name: '打开项目' }).first().click();
      await page.getByText(/损坏|格式|无效|INVALID_SCENE|曝光|scene\.json/).first().waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(await page.getByRole('heading', { name: '项目工作台' }).isVisible(), true);

      // Target M5 Visuals Drawer UI check: seed enabled fog/bloom so sub-controls render and verify invalid inputs are rejected
      const validUiScene = createMinimalValidScene({
        environment: {
          ...base.environment,
          fog: { enabled: true, kind: 'linear', color: '#1a2b3c', near: 5, far: 100, density: 0.02 }
        },
        lighting: {
          ...base.lighting,
          bloom: { enabled: true, strength: 0.5, radius: 0.4, threshold: 0.8 }
        }
      });
      const { scenePath: validScenePath } = await writeDiskProject(dirValid, validUiScene);
      await openProjectAndEnterEditor(handle, dirValid);

      const settingsBtn = page.getByRole('button', { name: /场景设置|视觉与光照|视觉与环境|环境与视觉/ }).first();
      await settingsBtn.click();

      const fogControl = page.locator(
        '[aria-label*="雾"], [aria-label*="泛光"], [aria-label*="Bloom"], :text("雾效"), :text("泛光")'
      );
      assert.ok(
        (await fogControl.count()) > 0,
        'M5 Visuals Drawer must expose fog and bloom controls in Scene Settings / Visuals panel'
      );

      // Ensure fog/bloom switches stay enabled if present in the drawer when M5B lands
      for (const switchSelector of [
        '[role="switch"][aria-label*="雾"]',
        '[role="switch"][aria-label*="泛光"], [role="switch"][aria-label*="Bloom"]'
      ]) {
        const sw = page.locator(switchSelector).first();
        if ((await sw.count()) > 0 && (await sw.isVisible())) {
          if ((await sw.getAttribute('aria-checked')) !== 'true') {
            await sw.click();
          }
        }
      }

      // Post-M5 UI boundary check: invalid #GGGGGG color and negative near/density/threshold must be rejected without corrupting scene.json
      let exercised = 0;
      const fogColorInput = page.locator('[aria-label*="雾"][aria-label*="颜色"], [aria-label*="雾颜色"]').first();
      if ((await fogColorInput.count()) > 0 && (await fogColorInput.isVisible())) {
        await fogColorInput.fill('#GGGGGG');
        await page.keyboard.press('Enter');
        await fogColorInput.evaluate((el) => /** @type {HTMLElement} */ (el).blur());
        exercised += 1;
      }
      for (const { selector, invalidValue } of [
        { selector: '[aria-label*="近距"]', invalidValue: '-1' },
        { selector: '[aria-label*="雾浓度"], [aria-label*="雾密度"]', invalidValue: '-0.1' },
        { selector: '[aria-label*="泛光阈值"], [aria-label*="阈值"]', invalidValue: '-0.5' }
      ]) {
        const numInput = page.locator(selector).first();
        if ((await numInput.count()) > 0 && (await numInput.isVisible())) {
          await numInput.fill(invalidValue);
          await page.keyboard.press('Enter');
          await numInput.evaluate((el) => /** @type {HTMLElement} */ (el).blur());
          exercised += 1;
        }
      }
      assert.ok(
        exercised >= 2,
        'M5 Visuals Drawer must expose interactive fog/bloom inputs for invalid-value testing'
      );

      const applyBtn = page.getByRole('button', { name: '应用环境与光照' }).first();
      if ((await applyBtn.count()) > 0 && (await applyBtn.isVisible()) && (await applyBtn.isEnabled())) {
        await applyBtn.click();
      }
      const saveBtn = page.locator('.scene-toolbar-actions').getByRole('button', { name: /保\s*存/ });
      if (await saveBtn.isEnabled()) {
        await saveBtn.click();
        await page.waitForFunction(
          () => (document.querySelector('.statusbar')?.textContent ?? '').includes('编辑模式'),
          undefined,
          { timeout: 15_000 }
        );
      }
      const savedDiskScene = JSON.parse(await fsPromises.readFile(validScenePath, 'utf8'));
      assert.ok(savedDiskScene.environment?.fog, 'scene.json must preserve environment.fog');
      assert.match(savedDiskScene.environment.fog.color, /^#[0-9a-f]{6}$/i);
      assert.ok(savedDiskScene.environment.fog.near >= 0);
      assert.ok(savedDiskScene.environment.fog.density >= 0);
      assert.ok(savedDiskScene.lighting?.bloom, 'scene.json must preserve lighting.bloom');
      assert.ok(savedDiskScene.lighting.bloom.threshold >= 0);
      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(dirBad);
      await removeTempDir(dirValid);
    }
  });

  it('E-T2-03: locks directional light rotation while linked to procedural sky sunLightEntityId and restores original rotation on unlink', { timeout: 120_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-e-t2-03-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const projectId = crypto.randomUUID();
      const sceneId = crypto.randomUUID();
      const lightId = crypto.randomUUID();
      // ~30 degrees around X axis: sin(15 deg) = 0.258819, cos(15 deg) = 0.965926
      const initialQuat = [0.258819, 0, 0, 0.965926];

      const scene = createMinimalValidScene({
        projectId,
        sceneId,
        entities: [
          {
            entityId: lightId,
            name: 'Main Sun Light',
            kind: 'directional-light',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [0, 10, 0], rotationQuaternion: initialQuat, scale: [1, 1, 1] },
            parameters: { color: '#ffffff', intensity: 2, castShadow: true },
            components: {}
          },
          {
            entityId: crypto.randomUUID(),
            name: 'Lit Box',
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

      const { scenePath } = await writeDiskProject(tmpDir, scene);
      handle = await launchTwinStudio();
      const { page } = handle;
      await openProjectAndEnterEditor(handle, tmpDir);

      // Select directional light and confirm rotation X is ~30 and enabled
      await page.locator('.tree-name:has-text("Main Sun Light")').first().click();
      const rotSection = page.locator('.inspector-row:has-text("旋转（度）")');
      const rotX = rotSection.getByLabel('X');
      await rotX.waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(await rotX.isDisabled(), false);
      assert.ok(Math.abs(Number(await rotX.inputValue()) - 30) < 0.5);

      // Open settings (resilient to baseline Modal or M5 non-blocking Visuals Drawer), switch sky to procedural, and link Main Sun Light
      const openSettingsBtn = page.getByRole('button', { name: /场景设置|视觉与光照|视觉与环境|环境与视觉/ }).first();
      await openSettingsBtn.click();
      const settingsPanel = page
        .locator('[role="dialog"], [aria-label*="视觉"], [aria-label*="场景设置"], .visuals-drawer')
        .first();
      await settingsPanel.waitFor({ state: 'visible', timeout: 10_000 });

      const skyTypeSelect = settingsPanel
        .locator('[aria-label="天空类型"], :has(> div > label[title="天空类型"]) [role="combobox"], label:has-text("天空类型") [role="combobox"]')
        .first();
      await skyTypeSelect.click();
      const skyOption = page.locator('[role="option"]:visible:has-text("程序化天空"), [title="程序化天空"]:visible').first();
      await skyOption.waitFor({ state: 'visible', timeout: 5_000 });
      await skyOption.click();

      const sunLightSelect = settingsPanel.locator('[aria-label="程序化天空关联方向光"]').first();
      await sunLightSelect.waitFor({ state: 'visible', timeout: 5_000 });
      await sunLightSelect.click();
      const lightOption = page.locator('[role="option"]:visible:has-text("Main Sun Light"), [title*="Main Sun Light"]:visible').first();
      await lightOption.waitFor({ state: 'visible', timeout: 5_000 });
      await lightOption.click();

      const applyBtn = settingsPanel.getByRole('button', { name: '应用环境与光照' });
      if ((await applyBtn.count()) > 0 && (await applyBtn.isVisible())) {
        await applyBtn.click();
        await settingsPanel.waitFor({ state: 'hidden', timeout: 10_000 });
      } else {
        const closeBtn = settingsPanel.getByRole('button', { name: /^(?:关闭|Close)$/ }).first();
        if ((await closeBtn.count()) > 0 && (await closeBtn.isVisible())) {
          await closeBtn.click();
          await settingsPanel.waitFor({ state: 'hidden', timeout: 10_000 });
        }
      }

      // Inspector rotation must now be disabled with sky-coupling hint
      assert.equal(await rotX.isDisabled(), true);
      await page.getByText('照射方向由程序化天空控制；解除关联后恢复原旋转。').waitFor({ state: 'visible', timeout: 5_000 });

      // Save and verify scene.json preserves sunLightEntityId and original rotationQuaternion
      await page.locator('.scene-toolbar-actions').getByRole('button', { name: /保\s*存/ }).click();
      await page.waitForFunction(
        () => (document.querySelector('.statusbar')?.textContent ?? '').includes('编辑模式'),
        undefined,
        { timeout: 15_000 }
      );

      const linkedJson = JSON.parse(await fsPromises.readFile(scenePath, 'utf8'));
      assert.equal(linkedJson.environment.background.kind, 'procedural');
      assert.equal(linkedJson.environment.background.sunLightEntityId, lightId);
      const savedLight = linkedJson.entities.find((/** @type {any} */ e) => e.entityId === lightId);
      assert.ok(Math.abs(savedLight.transform.rotationQuaternion[0] - initialQuat[0]) < 1e-4);

      // Unlink sunLightEntityId using accessible Clear button -> rotation becomes enabled again and shows ~30 deg
      if (!(await settingsPanel.isVisible())) {
        await openSettingsBtn.click();
        await settingsPanel.waitFor({ state: 'visible', timeout: 10_000 });
      }
      const clearLightBtn = settingsPanel
        .locator('section:has-text("天空背景"), :has([aria-label="程序化天空关联方向光"])')
        .getByRole('button', { name: /^(?:Clear|清除)$/ })
        .last();
      await clearLightBtn.waitFor({ state: 'visible', timeout: 5_000 });
      await clearLightBtn.click();
      if ((await applyBtn.count()) > 0 && (await applyBtn.isVisible())) {
        await applyBtn.click();
        await settingsPanel.waitFor({ state: 'hidden', timeout: 10_000 });
      } else {
        const closeBtn = settingsPanel.getByRole('button', { name: /^(?:关闭|Close)$/ }).first();
        if ((await closeBtn.count()) > 0 && (await closeBtn.isVisible())) {
          await closeBtn.click();
          await settingsPanel.waitFor({ state: 'hidden', timeout: 10_000 });
        }
      }

      assert.equal(await rotX.isDisabled(), false);
      assert.ok(Math.abs(Number(await rotX.inputValue()) - 30) < 0.5);
      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(tmpDir);
    }
  });

  it('E-T2-04: respects defaultIbl: false and explicit background/procedural environment illumination', { timeout: 120_000 }, async () => {
    const dirNoIbl = await createTempNtfsDir('twin-e-t2-04-noibl-');
    const dirBgIbl = await createTempNtfsDir('twin-e-t2-04-bgibl-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const noIblScene = createMinimalValidScene({
        environment: {
          modelAssetId: null,
          modelTransform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
          modelVisible: true,
          modelOpacity: 1,
          modelVariant: null,
          background: { kind: 'color', visible: true, color: '#101418' },
          illumination: { kind: 'off' }
        },
        lighting: {
          ambientIntensity: 0,
          shadows: false,
          exposure: 1,
          preset: 'default',
          defaultIbl: false,
          rules: [],
          overrides: [],
          bake: {}
        },
        entities: [
          {
            entityId: crypto.randomUUID(),
            name: 'Metal Box',
            kind: 'box',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1.5, 1.5, 1.5] },
            parameters: { metalness: 1, roughness: 0.2, color: '#ffffff' },
            components: {}
          }
        ]
      });

      const bgIblScene = createMinimalValidScene({
        environment: {
          modelAssetId: null,
          modelTransform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
          modelVisible: true,
          modelOpacity: 1,
          modelVariant: null,
          background: {
            kind: 'procedural',
            visible: true,
            turbidity: 2,
            rayleigh: 1,
            mieCoefficient: 0.005,
            mieDirectionalG: 0.8,
            sunElevationDegrees: 35,
            sunAzimuthDegrees: 180
          },
          illumination: { kind: 'background', intensity: 1, rotationYDegrees: 0 }
        },
        lighting: {
          ambientIntensity: 0.4,
          shadows: true,
          exposure: 1,
          preset: 'daylight',
          defaultIbl: true,
          rules: [],
          overrides: [],
          bake: {}
        },
        entities: [
          {
            entityId: crypto.randomUUID(),
            name: 'Sky Lit Box',
            kind: 'box',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1.5, 1.5, 1.5] },
            parameters: { metalness: 0.8, roughness: 0.2, color: '#ffffff' },
            components: {}
          }
        ]
      });

      assert.equal((await runSceneValidator(noIblScene)).ok, true);
      assert.equal((await runSceneValidator(bgIblScene)).ok, true);

      await writeDiskProject(dirNoIbl, noIblScene);
      const bgDisk = await writeDiskProject(dirBgIbl, bgIblScene);

      handle = await launchTwinStudio();
      const { page } = handle;

      // Case A: defaultIbl: false with illumination: off
      await openProjectAndEnterEditor(handle, dirNoIbl);
      await assertNoRuntimeErrors(handle.errors, page);

      // Return to ProjectHome
      await page.locator('[aria-label="返回场景列表"]').click();
      await page.getByRole('button', { name: '返回项目工作台' }).waitFor({ state: 'visible', timeout: 15_000 });
      await page.getByRole('button', { name: '返回项目工作台' }).click();
      await page.getByRole('button', { name: '打开项目' }).first().waitFor({ state: 'visible', timeout: 15_000 });

      // Case B: explicit procedural sky background illumination
      await openProjectAndEnterEditor(handle, dirBgIbl);
      await assertCanvasRenderedNonBlank(page, '[aria-label="三维场景视口"] canvas');
      await assertNoRuntimeErrors(handle.errors, page);

      const diskDoc = JSON.parse(await fsPromises.readFile(bgDisk.scenePath, 'utf8'));
      assert.equal(diskDoc.environment.illumination.kind, 'background');
    } finally {
      await handle?.close();
      await removeTempDir(dirNoIbl);
      await removeTempDir(dirBgIbl);
    }
  });

  it('E-T2-05: preserves R5 visual settings across simulated WebGL context loss and recovery', { timeout: 120_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-e-t2-05-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const r5Scene = createMinimalValidScene({
        environment: {
          modelAssetId: null,
          modelTransform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
          modelVisible: true,
          modelOpacity: 1,
          modelVariant: null,
          background: { kind: 'color', visible: true, color: '#1b2d3e' },
          illumination: { kind: 'off' },
          fog: { enabled: true, kind: 'linear', color: '#88aacc', near: 10, far: 120, density: 0.02 }
        },
        lighting: {
          ambientIntensity: 0.8,
          shadows: true,
          exposure: 1.1,
          preset: 'custom',
          toneMapping: 'agx',
          shadowQuality: 'high',
          defaultIbl: true,
          groundStyle: 'concrete',
          bloom: { enabled: true, strength: 0.8, radius: 0.4, threshold: 0.9 },
          rules: [],
          overrides: [],
          bake: {}
        },
        entities: [
          {
            entityId: crypto.randomUUID(),
            name: 'Visuals Recovery Box',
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

      const { scenePath } = await writeDiskProject(tmpDir, r5Scene);
      handle = await launchTwinStudio();
      const { page } = handle;
      await openProjectAndEnterEditor(handle, tmpDir);
      await assertCanvasRenderedNonBlank(page, '[aria-label="三维场景视口"] canvas');

      const preLossConsoleCount = handle.errors.consoleErrors.length;
      const preLossWebglCount = handle.errors.webglErrors.length;
      assert.deepEqual(
        handle.errors.consoleErrors.slice(0, preLossConsoleCount),
        [],
        'Zero console errors allowed before loseContext()'
      );
      assert.deepEqual(
        handle.errors.webglErrors.slice(0, preLossWebglCount),
        [],
        'Zero unexpected WebGL errors allowed before loseContext()'
      );

      // Trigger simulated WebGL context loss
      const lostTriggered = await page.evaluate(() => {
        const canvas = /** @type {HTMLCanvasElement | null} */ (
          document.querySelector('[aria-label="三维场景视口"] canvas') ?? document.querySelector('canvas')
        );
        const gl = canvas?.getContext('webgl2') || canvas?.getContext('webgl');
        const ext = gl?.getExtension('WEBGL_lose_context');
        /** @type {Record<string, any>} */ (globalThis).__e2eLoseCtxDesktop = ext;
        if (!ext) return false;
        ext.loseContext();
        return true;
      });
      assert.equal(lostTriggered, true, 'WEBGL_lose_context extension must be available');

      await page.getByText('图形上下文已丢失').waitFor({ state: 'visible', timeout: 10_000 });

      await page.evaluate(() => {
        /** @type {Record<string, any>} */ (globalThis).__e2eLoseCtxDesktop?.restoreContext();
      });
      await page.getByText('图形上下文已丢失').waitFor({ state: 'hidden', timeout: 15_000 });

      await assertWebGL2Active(page, '[aria-label="三维场景视口"] canvas');
      await assertCanvasRenderedNonBlank(page, '[aria-label="三维场景视口"] canvas');

      // Filter ONLY expected context-lost/restored logs during intentional loss window
      const unexpectedConsole = handle.errors.consoleErrors
        .slice(preLossConsoleCount)
        .filter((msg) => !/context[\s_-]*lost|context[\s_-]*restored|loseContext/i.test(msg));
      const unexpectedWebgl = handle.errors.webglErrors
        .slice(preLossWebglCount)
        .filter((msg) => !/context[\s_-]*lost|context[\s_-]*restored|loseContext/i.test(msg));
      assert.deepEqual(handle.errors.pageErrors, []);
      assert.deepEqual(unexpectedConsole, []);
      assert.deepEqual(unexpectedWebgl, []);

      // Make an edit and save -> verify all R5 visual fields survive intact
      await page.locator('[aria-label="模型变换工具"]').getByRole('button', { name: /创\s*建/ }).click();
      await page.getByRole('menuitem', { name: /球体/ }).click();
      await page.locator('.scene-toolbar-actions').getByRole('button', { name: /保\s*存/ }).click();
      await page.waitForFunction(
        () => (document.querySelector('.statusbar')?.textContent ?? '').includes('编辑模式'),
        undefined,
        { timeout: 15_000 }
      );

      const saved = JSON.parse(await fsPromises.readFile(scenePath, 'utf8'));
      assert.equal(saved.lighting.toneMapping, 'agx');
      assert.equal(saved.lighting.shadowQuality, 'high');
      assert.equal(saved.lighting.groundStyle, 'concrete');
      assert.equal(saved.lighting.bloom.enabled, true);
      assert.equal(saved.environment.fog.enabled, true);
      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(tmpDir);
    }
  });
});
