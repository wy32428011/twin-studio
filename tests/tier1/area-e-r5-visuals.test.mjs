import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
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
 * Seed a project with a metallic sphere and a box (illuminated only by default RoomEnvironment IBL when illumination='off').
 * @param {string} projectDir
 * @param {{ name?: string; scene?: Record<string, any> }} [opts]
 */
async function seedVisualsProject(projectDir, opts = {}) {
  const projectId = opts.scene?.projectId ?? crypto.randomUUID();
  const sceneId = opts.scene?.sceneId ?? crypto.randomUUID();
  const sphereId = crypto.randomUUID();
  const boxId = crypto.randomUUID();

  const scene = opts.scene
    ? { ...opts.scene, projectId, sceneId }
    : createMinimalValidScene({
        projectId,
        sceneId,
        entities: [
          {
            entityId: sphereId,
            name: 'Metallic Probe Sphere',
            kind: 'sphere',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [0, 1.2, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1.5, 1.5, 1.5] },
            parameters: { radius: 0.8, roughness: 0.15, metalness: 0.9, color: '#dce6f2' },
            components: {}
          },
          {
            entityId: boxId,
            name: 'Warehouse Floor Cube',
            kind: 'box',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [2.2, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: { width: 1, height: 1, depth: 1, roughness: 0.6, metalness: 0.2, color: '#9ab0c4' },
            components: {}
          }
        ]
      });

  const projectDoc = {
    format: 'twin-studio/project',
    schemaVersion: 1,
    projectId,
    name: opts.name ?? 'E2E Area E Visuals',
    revision: 0,
    defaultSceneId: sceneId,
    assetManifest: 'assets/manifest.json',
    scenes: [
      {
        sceneId,
        name: '视觉光照测试场景',
        path: `scenes/${sceneId}/scene.json`,
        order: 0
      }
    ]
  };

  /** @type {any[]} */
  const assets = [];
  await fsPromises.mkdir(path.join(projectDir, 'assets', 'packages'), { recursive: true });

  const bake = scene.lighting?.bake;
  if (bake && typeof bake === 'object' && typeof bake.assetId === 'string' && Array.isArray(bake.targets)) {
    const bakeDir = path.join(projectDir, 'assets', 'packages', bake.assetId);
    await fsPromises.mkdir(bakeDir, { recursive: true });
    /** @type {Array<{ path: string; sha256: string; size: number }>} */
    const bakeFiles = [];
    for (const target of bake.targets) {
      const uvBuf = Buffer.alloc(target.geometry.cornerCount * 8, 0);
      const rgbaBuf = Buffer.alloc(bake.resolution * bake.resolution * 16, 0);
      await fsPromises.writeFile(path.join(projectDir, target.uvFile), uvBuf);
      await fsPromises.writeFile(path.join(projectDir, target.lightMapFile), rgbaBuf);
      bakeFiles.push({
        path: target.uvFile,
        sha256: crypto.createHash('sha256').update(uvBuf).digest('hex'),
        size: uvBuf.byteLength
      });
      bakeFiles.push({
        path: target.lightMapFile,
        sha256: crypto.createHash('sha256').update(rgbaBuf).digest('hex'),
        size: rgbaBuf.byteLength
      });
    }
    assets.push({
      assetId: bake.assetId,
      name: 'PreSeededBake',
      kind: 'bake',
      entry: bakeFiles[0].path,
      files: bakeFiles,
      createdAt: '2026-12-03T00:00:00.000Z',
      sourceUnit: 'm',
      metadata: {}
    });
  }

  const manifestDoc = {
    format: 'twin-studio/assets',
    schemaVersion: 1,
    projectId,
    revision: 0,
    assets
  };

  await fsPromises.mkdir(path.join(projectDir, 'scenes', sceneId), { recursive: true });
  await fsPromises.writeFile(path.join(projectDir, 'project.json'), JSON.stringify(projectDoc, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'assets', 'manifest.json'), JSON.stringify(manifestDoc, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), JSON.stringify(scene, null, 2), 'utf8');

  return { projectId, sceneId, sphereId, boxId };
}

/**
 * Open a project and enter the 3D scene editor.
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
 * Open the Visuals / Scene Settings drawer or panel and switch to Lighting/Visuals tab.
 * @param {import('../types.d.ts').PwPage} page
 */
async function openVisualsLightingPanel(page) {
  const lightingTab = page.getByRole('tab', { name: /光照与视觉|光照与烘焙|光照/ }).first();
  const alreadyOpen =
    (await page.locator('[aria-label*="色调映射"]').first().isVisible().catch(() => false)) ||
    (await page.getByLabel(/环境光强度/).first().isVisible().catch(() => false)) ||
    (await page.locator('[aria-label*="视觉预设"], [aria-label*="光照预设"]').first().isVisible().catch(() => false)) ||
    (await lightingTab.isVisible().catch(() => false));

  if (!alreadyOpen) {
    const btn = page.locator('.scene-toolbar').getByRole('button', { name: /场景设置|视觉与环境|环境与光照/ }).first();
    await btn.waitFor({ state: 'visible', timeout: 6_000 });
    await btn.click();
  }
  if (await lightingTab.isVisible().catch(() => false)) {
    await lightingTab.click();
  }
}

/**
 * Save scene from toolbar.
 * @param {import('../types.d.ts').PwPage} page
 */
async function saveSceneFromToolbar(page) {
  await page.locator('.scene-toolbar button:has-text("保存")').click();
  await page.waitForFunction(
    () => document.querySelector('.statusbar')?.textContent?.includes('编辑模式'),
    undefined,
    { timeout: 8_000 }
  );
}

/**
 * Sample maximum RGB channel luminance from a PNG canvas screenshot to ensure metallic surfaces are lit, not pitch black.
 * @param {Buffer} png
 */
function maxCanvasLuminance(png) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  /** @type {Buffer[]} */
  const idat = [];
  while (offset + 8 <= png.length) {
    const len = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('ascii');
    const start = offset + 8;
    const end = start + len;
    if (type === 'IHDR') {
      width = png.readUInt32BE(start);
      height = png.readUInt32BE(start + 4);
      colorType = png[start + 9];
    } else if (type === 'IDAT') {
      idat.push(png.subarray(start, end));
    } else if (type === 'IEND') {
      break;
    }
    offset = end + 4;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  let maxVal = 0;
  for (let y = 0; y < height; y += 8) {
    const rowStart = y * (stride + 1) + 1;
    for (let x = 0; x < width; x += 8) {
      const idx = rowStart + x * channels;
      const lum = 0.2126 * raw[idx] + 0.7152 * raw[idx + 1] + 0.0722 * raw[idx + 2];
      if (lum > maxVal) maxVal = lum;
    }
  }
  return maxVal;
}

const PORTABLE_BLENDER_EXE = 'f:\\trhee-3d-editor\\.claude\\blender-4.5.15-extracted\\blender-4.5.15-windows-x64\\blender.exe';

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

describe('Area E Tier 1: R5 Lighting, IBL, Shadows, Fog, Ground, Tone Mapping, Bloom & Bake Isolation', () => {
  it('E-T1-01: Default RoomEnvironment IBL + PCFSoftShadowMap renders metallic primitive non-black out-of-the-box', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-e-t1-01-');
      await seedVisualsProject(projectDir);
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      await assertWebGL2Active(page, '.scene-canvas canvas');
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      const shot = await page.locator('.scene-canvas canvas').first().screenshot({ type: 'png', animations: 'disabled' });
      const maxLum = maxCanvasLuminance(shot);
      assert.ok(maxLum > 70, `Expected non-black metallic shading under default IBL, got maxLuminance=${maxLum.toFixed(1)}`);

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('E-T1-02: Switching all 7 visual presets live updates viewport and persists lighting.preset to scene.json', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-e-t1-02-');
      const { sceneId } = await seedVisualsProject(projectDir);
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);
      await openVisualsLightingPanel(page);

      const presetSelect = page.locator('[aria-label*="视觉预设"], [aria-label*="光照预设"]').first();
      await presetSelect.waitFor({ state: 'visible', timeout: 5_000 });

      const presetLabels = ['标准均衡', '柔和漫射', '高明通透', '展厅棚拍', '户外晴昼', '工业仓储室', '夜视数字孪生'];
      for (const label of presetLabels) {
        await pickSelectOption(page, presetSelect, new RegExp(label));
      }

      // Leave on 夜视数字孪生 (cyber-night)
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      const applyBtn = page.getByRole('button', { name: /应用/ }).first();
      if (await applyBtn.isVisible().catch(() => false)) {
        await applyBtn.click();
      }
      await saveSceneFromToolbar(page);

      const savedScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8')
      );
      assert.equal(savedScene.lighting.preset, 'cyber-night');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('E-T1-03: Tone mapping (aces/agx/neutral), shadow quality (low/medium/high) & fog (linear/exp2) persist across reload', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-e-t1-03-');
      const { sceneId } = await seedVisualsProject(projectDir);
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);
      await openVisualsLightingPanel(page);

      // Tone mapping -> AgX
      const tmSelect = page.locator('[aria-label*="色调映射"]').first();
      await pickSelectOption(page, tmSelect, /AgX/i);

      // Shadow quality -> 高 / high
      const sqSelect = page.locator('[aria-label*="阴影质量"]').first();
      await pickSelectOption(page, sqSelect, /高|high/i);

      // Enable fog (switching to env tab if needed)
      const fogSwitch = page.locator('[aria-label*="启用雾效"], [aria-label*="雾效开关"]').first();
      if (!(await fogSwitch.isVisible().catch(() => false))) {
        const envTab = page.getByRole('tab', { name: /环境/ }).first();
        if (await envTab.isVisible().catch(() => false)) await envTab.click();
      }
      await fogSwitch.waitFor({ state: 'visible', timeout: 5_000 });
      if ((await fogSwitch.getAttribute('aria-checked')) !== 'true') {
        await fogSwitch.click();
      }

      const applyBtn = page.getByRole('button', { name: /应用/ }).first();
      if (await applyBtn.isVisible().catch(() => false)) await applyBtn.click();

      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');
      await saveSceneFromToolbar(page);

      const savedScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8')
      );
      assert.equal(savedScene.lighting.toneMapping, 'agx');
      assert.equal(savedScene.lighting.shadowQuality, 'high');
      assert.equal(savedScene.environment.fog?.enabled, true);

      // Reopen project roundtrip
      await page.getByRole('button', { name: '返回场景列表' }).click();
      await page.getByRole('button', { name: /返回项目工作台/ }).click();
      await openProjectAndEnterEditor(studio, projectDir);
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('E-T1-04: Ground style switching (none/grid/matte-shadow/concrete) & UnrealBloomPass render cleanly and persist', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-e-t1-04-');
      const { sceneId } = await seedVisualsProject(projectDir);
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);
      await openVisualsLightingPanel(page);

      const groundSelect = page.locator('[aria-label*="地面样式"]').first();
      await groundSelect.waitFor({ state: 'visible', timeout: 5_000 });
      for (const label of ['无地面', '网格地面', '阴影地面', '混凝土地面']) {
        await pickSelectOption(page, groundSelect, new RegExp(label));
      }

      const bloomSwitch = page.locator('[aria-label*="泛光"], [aria-label*="Bloom"]').first();
      await bloomSwitch.waitFor({ state: 'visible', timeout: 5_000 });
      if ((await bloomSwitch.getAttribute('aria-checked')) !== 'true') {
        await bloomSwitch.click();
      }

      const applyBtn = page.getByRole('button', { name: /应用/ }).first();
      if (await applyBtn.isVisible().catch(() => false)) await applyBtn.click();

      await assertWebGL2Active(page, '.scene-canvas canvas');
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');
      await saveSceneFromToolbar(page);

      const savedScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8')
      );
      assert.equal(savedScene.lighting.groundStyle, 'concrete');
      assert.equal(savedScene.lighting.bloom?.enabled, true);

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('E-T1-05: Real Cycles bake isolation, bakeSourceFingerprint invariance on display-only edits & stale alert on ambientIntensity change', { timeout: 120_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      assert.ok(fs.existsSync(PORTABLE_BLENDER_EXE), `Portable Blender not found at ${PORTABLE_BLENDER_EXE}`);
      projectDir = await createTempNtfsDir('twin-e-t1-05-');
      const boxId = crypto.randomUUID();
      const lightId = crypto.randomUUID();

      // 1. Verify platform/scene-validator accepts a primitive-only scene carrying all R5 fields
      const r5PrimitiveScene = createMinimalValidScene({
        entities: [
          {
            entityId: boxId,
            name: 'R5 Validated Box',
            kind: 'box',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: { roughness: 0.5, metalness: 0.4, color: '#c4d2e0' },
            components: {}
          },
          {
            entityId: lightId,
            name: 'Key Sun Light',
            kind: 'directional-light',
            folderId: null,
            visible: true,
            locked: false,
            transform: {
              position: [4, 6, 4],
              rotationQuaternion: [-0.3535534, 0.3535534, 0.1464466, 0.8535534],
              scale: [1, 1, 1]
            },
            parameters: { color: '#ffffff', intensity: 2, castShadow: true },
            components: {}
          }
        ],
        environment: {
          modelAssetId: null,
          modelTransform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
          modelVisible: true,
          modelOpacity: 1,
          modelVariant: null,
          background: { kind: 'color', visible: true, color: '#101828' },
          illumination: { kind: 'off' },
          fog: { enabled: false, kind: 'exp2', color: '#101828', near: 5, far: 150, density: 0.015 }
        },
        lighting: {
          ambientIntensity: 0.6,
          sceneLightsEnabled: true,
          shadows: true,
          exposure: 1.05,
          preset: 'cyber-night',
          toneMapping: 'agx',
          shadowQuality: 'high',
          defaultIbl: true,
          groundStyle: 'concrete',
          bloom: { enabled: false, strength: 0.45, radius: 0.4, threshold: 0.85 },
          rules: [
            {
              ruleId: crypto.randomUUID(),
              name: 'Static All',
              enabled: true,
              field: 'all',
              value: '',
              category: 'static'
            }
          ],
          overrides: [],
          bake: {}
        }
      });

      const valRes = await runSceneValidator(r5PrimitiveScene);
      assert.equal(valRes.ok, true, `scene-validator rejected R5 fields: ${JSON.stringify(valRes)}`);

      // 2. Seed unbaked 1-box scene and execute genuine Cycles CPU bake via Bake UI
      const { sceneId } = await seedVisualsProject(projectDir, { scene: r5PrimitiveScene });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      // Open Bake UI (supports both dedicated Bake modal button and SceneSettingsModal Lighting tab)
      const directBakeBtn = page.locator('.scene-toolbar').getByRole('button', { name: /光照烘焙|Cycles 烘焙|烘焙/ }).first();
      if (await directBakeBtn.isVisible().catch(() => false)) {
        await directBakeBtn.click();
        const lightingTab = page.getByRole('tab', { name: /光照与烘焙/ }).first();
        const chooseBtn = page.getByRole('button', { name: '选择程序' }).first();
        await Promise.race([
          lightingTab.waitFor({ state: 'visible', timeout: 3_000 }).catch(() => {}),
          chooseBtn.waitFor({ state: 'visible', timeout: 3_000 }).catch(() => {})
        ]);
        if (await lightingTab.isVisible().catch(() => false)) {
          await lightingTab.click();
        }
      } else {
        await openVisualsLightingPanel(page);
      }

      await studio.stubOpenDialog([PORTABLE_BLENDER_EXE]);
      await studio.stubMessageBox(0);
      const chooseBlenderBtn = page.getByRole('button', { name: '选择程序' }).first();
      await chooseBlenderBtn.waitFor({ state: 'visible', timeout: 6_000 });
      await chooseBlenderBtn.click();
      await page.getByText(/上次检测：/).first().waitFor({ state: 'visible', timeout: 20_000 });

      await pickSelectOption(page, page.locator('[aria-label="烘焙预检贴图分辨率"]').first(), /^512\s*×\s*512$/);
      await pickSelectOption(page, page.locator('[aria-label="烘焙预检采样数"]').first(), /^32\s*次$/);
      await pickSelectOption(page, page.locator('[aria-label="烘焙计算设备"]').first(), /^CPU$/);

      const startBakeBtn = page.getByRole('button', { name: '生成烘焙候选' }).first();
      await startBakeBtn.waitFor({ state: 'visible', timeout: 5_000 });
      await startBakeBtn.click();

      const reviewDialog = page.locator('[role="dialog"]:visible:has-text("检查烘焙候选")').first();
      await reviewDialog.waitFor({ state: 'visible', timeout: 75_000 });
      await reviewDialog.getByRole('button', { name: '应用并保存' }).click();
      await reviewDialog.waitFor({ state: 'hidden', timeout: 15_000 });
      await page.waitForFunction(
        () => document.querySelector('.statusbar')?.textContent?.includes('编辑模式'),
        undefined,
        { timeout: 10_000 }
      );

      // Record authentic sourceHash & verify .uv / .rgba32f files on disk + absence of stale warning
      const bakedScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8')
      );
      assert.ok(
        typeof bakedScene.lighting.bake?.sourceHash === 'string' && /^[0-9a-f]{64}$/.test(bakedScene.lighting.bake.sourceHash),
        `Expected valid 64-hex bake.sourceHash after Cycles bake, got ${JSON.stringify(bakedScene.lighting.bake)}`
      );
      const bakedSourceHash = bakedScene.lighting.bake.sourceHash;
      assert.ok(Array.isArray(bakedScene.lighting.bake.targets) && bakedScene.lighting.bake.targets.length >= 1, 'Expected >= 1 bake target');
      for (const target of bakedScene.lighting.bake.targets) {
        assert.ok(fs.existsSync(path.join(projectDir, target.uvFile)), `Missing baked UV file ${target.uvFile}`);
        assert.ok(fs.existsSync(path.join(projectDir, target.lightMapFile)), `Missing baked lightMap file ${target.lightMapFile}`);
      }
      const initialBakeWarning = await page.locator('.viewport-bake-warning').innerText().catch(() => '');
      assert.equal(initialBakeWarning.includes('烘焙结果未应用'), false, `Unexpected stale bake warning right after applying bake: ${initialBakeWarning}`);

      // 3. Edit display-only R5 fields (NEVER switching preset, which mutates ambientIntensity) -> sourceHash invariant & zero stale warning
      await openVisualsLightingPanel(page);

      const tmSelect = page.locator('[aria-label*="色调映射"]').first();
      await pickSelectOption(page, tmSelect, /Neutral/i);

      const sqSelect = page.locator('[aria-label*="阴影质量"]').first();
      await pickSelectOption(page, sqSelect, /中|medium/i);

      const groundSelect = page.locator('[aria-label*="地面样式"]').first();
      await pickSelectOption(page, groundSelect, /网格地面/);

      const iblSwitch = page.locator('[aria-label*="默认 IBL"], [aria-label*="默认环境光"], [aria-label*="defaultIbl"]').first();
      if (await iblSwitch.isVisible().catch(() => false)) {
        await iblSwitch.click();
      }

      const bloomSwitch = page.locator('[aria-label*="泛光"], [aria-label*="Bloom"]').first();
      if (await bloomSwitch.isVisible().catch(() => false)) {
        if ((await bloomSwitch.getAttribute('aria-checked')) !== 'true') await bloomSwitch.click();
      }

      const fogSwitch = page.locator('[aria-label*="启用雾效"], [aria-label*="雾效开关"]').first();
      if (!(await fogSwitch.isVisible().catch(() => false))) {
        const envTab = page.getByRole('tab', { name: /环境/ }).first();
        if (await envTab.isVisible().catch(() => false)) await envTab.click();
      }
      if (await fogSwitch.isVisible().catch(() => false)) {
        if ((await fogSwitch.getAttribute('aria-checked')) !== 'true') await fogSwitch.click();
      }

      const applyBtn = page.getByRole('button', { name: /应用/ }).first();
      if (await applyBtn.isVisible().catch(() => false)) await applyBtn.click();

      await saveSceneFromToolbar(page);

      const sceneAfterDisplayEdit = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8')
      );
      assert.equal(sceneAfterDisplayEdit.lighting.toneMapping, 'neutral');
      assert.equal(sceneAfterDisplayEdit.lighting.shadowQuality, 'medium');
      assert.equal(sceneAfterDisplayEdit.lighting.groundStyle, 'grid');
      assert.equal(
        sceneAfterDisplayEdit.lighting.bake?.sourceHash,
        bakedSourceHash,
        'Display-only R5 field changes must preserve authentic bake.sourceHash'
      );
      const displayBakeWarning = await page.locator('.viewport-bake-warning').innerText().catch(() => '');
      assert.equal(
        displayBakeWarning.includes('烘焙结果未应用'),
        false,
        `Display-only R5 edits must NOT trigger stale bake warning, got: ${displayBakeWarning}`
      );

      // 4. Mutate bake-invalidating ambientIntensity (0.6 -> 0.9) -> stale warning ("烘焙结果未应用") MUST appear
      await openVisualsLightingPanel(page);
      const ambientInput = page.getByLabel(/环境光强度/).first();
      await ambientInput.waitFor({ state: 'visible', timeout: 5_000 });
      await ambientInput.fill('0.9');
      await page.keyboard.press('Enter');

      const applyAfterAmbient = page.getByRole('button', { name: /应用/ }).first();
      if (await applyAfterAmbient.isVisible().catch(() => false)) await applyAfterAmbient.click();

      await page.waitForFunction(
        () => {
          const vpWarn = document.querySelector('.viewport-bake-warning')?.textContent ?? '';
          const bodyText = document.body.innerText;
          return vpWarn.includes('烘焙结果未应用') || bodyText.includes('烘焙结果未应用');
        },
        undefined,
        { timeout: 6_000 }
      );

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });
});
