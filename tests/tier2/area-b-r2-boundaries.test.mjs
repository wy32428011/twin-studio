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
  createValidGlbBuffer,
  removeTempDir
} from '../helpers/fixtures.mjs';
import { runSceneValidator } from '../helpers/validators.mjs';

/**
 * Create a valid GLB 2.0 binary with two `KHR_materials_variants` variants ("DefaultRed", "AltBlue").
 * @returns {Buffer}
 */
function createVariantGlbBuffer() {
  const gltf = {
    asset: { version: '2.0', generator: 'twin-studio-e2e-variants' },
    extensionsUsed: ['KHR_materials_variants'],
    extensions: {
      KHR_materials_variants: {
        variants: [{ name: 'DefaultRed' }, { name: 'AltBlue' }]
      }
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    materials: [
      {
        name: 'MatRed',
        pbrMetallicRoughness: { baseColorFactor: [0.9, 0.15, 0.15, 1], metallicFactor: 0.1, roughnessFactor: 0.7 }
      },
      {
        name: 'MatBlue',
        pbrMetallicRoughness: { baseColorFactor: [0.15, 0.35, 0.95, 1], metallicFactor: 0.1, roughnessFactor: 0.7 }
      }
    ],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0 },
            material: 0,
            extensions: {
              KHR_materials_variants: {
                mappings: [
                  { material: 0, variants: [0] },
                  { material: 1, variants: [1] }
                ]
              }
            }
          }
        ]
      }
    ],
    buffers: [{ byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    accessors: [
      {
        bufferView: 0,
        byteOffset: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [1, 1, 0]
      }
    ]
  };

  const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]);
  const binChunk = Buffer.alloc(36);
  const floats = [0, 0, 0, 2, 0, 0, 0, 2, 0];
  for (let i = 0; i < floats.length; i += 1) {
    binChunk.writeFloatLE(floats[i], i * 4);
  }
  const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = Buffer.alloc(totalLength);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLength, 8);
  out.writeUInt32LE(jsonChunk.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonChunk.copy(out, 20);
  const binOffset = 20 + jsonChunk.length;
  out.writeUInt32LE(binChunk.length, binOffset);
  out.writeUInt32LE(0x004e4942, binOffset + 4);
  binChunk.copy(out, binOffset + 8);
  return out;
}

/**
 * Write a complete valid project with optional GLB asset and scene.
 * @param {string} rootDir
 * @param {{
 *   projectId?: string;
 *   projectName?: string;
 *   sceneId?: string;
 *   scene: Record<string, any>;
 *   glbAsset?: { assetId: string; name: string; buffer: Buffer };
 *   extraFiles?: Record<string, string | Buffer>;
 * }} opts
 */
async function writeDiskProject(rootDir, opts) {
  const projectId = opts.projectId ?? opts.scene.projectId ?? crypto.randomUUID();
  const sceneId = opts.sceneId ?? opts.scene.sceneId ?? crypto.randomUUID();
  const normalizedScene = { ...opts.scene, projectId, sceneId };

  const assets = [];
  if (opts.glbAsset) {
    const relEntry = `assets/packages/${opts.glbAsset.assetId}/model.glb`;
    const absEntry = path.join(rootDir, relEntry);
    await fsPromises.mkdir(path.dirname(absEntry), { recursive: true });
    await fsPromises.writeFile(absEntry, opts.glbAsset.buffer);
    assets.push({
      assetId: opts.glbAsset.assetId,
      name: opts.glbAsset.name,
      kind: 'model',
      entry: relEntry,
      files: [
        {
          path: relEntry,
          sha256: crypto.createHash('sha256').update(opts.glbAsset.buffer).digest('hex'),
          size: opts.glbAsset.buffer.byteLength
        }
      ],
      createdAt: '2026-12-03T00:00:00.000Z',
      sourceUnit: 'm',
      metadata: {}
    });
  }

  await fsPromises.mkdir(path.join(rootDir, 'assets'), { recursive: true });
  await fsPromises.writeFile(
    path.join(rootDir, 'assets', 'manifest.json'),
    JSON.stringify(
      {
        format: 'twin-studio/assets',
        schemaVersion: 1,
        projectId,
        revision: 0,
        assets
      },
      null,
      2
    ),
    'utf8'
  );

  const relScene = `scenes/${sceneId}/scene.json`;
  await fsPromises.mkdir(path.join(rootDir, 'scenes', sceneId), { recursive: true });
  await fsPromises.writeFile(
    path.join(rootDir, relScene),
    JSON.stringify(normalizedScene, null, 2),
    'utf8'
  );

  await fsPromises.writeFile(
    path.join(rootDir, 'project.json'),
    JSON.stringify(
      {
        format: 'twin-studio/project',
        schemaVersion: 1,
        projectId,
        name: opts.projectName ?? 'Area B Project',
        revision: 0,
        defaultSceneId: sceneId,
        assetManifest: 'assets/manifest.json',
        scenes: [{ sceneId, name: 'Test Scene', path: relScene, order: 0 }]
      },
      null,
      2
    ),
    'utf8'
  );

  if (opts.extraFiles) {
    for (const [rel, content] of Object.entries(opts.extraFiles)) {
      const target = path.join(rootDir, rel);
      await fsPromises.mkdir(path.dirname(target), { recursive: true });
      await fsPromises.writeFile(target, content);
    }
  }

  return { projectId, sceneId, scenePath: path.join(rootDir, relScene) };
}

/**
 * Open project and enter scene editor (handles both ProjectWorkspace and M5 auto-entry).
 * @param {import('../types.d.ts').TwinStudioHandle} handle
 * @param {string} projectDir
 * @param {{ expectReadOnly?: boolean; skipWebGLWait?: boolean }} [opts]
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
  if (!opts.skipWebGLWait) {
    await assertWebGL2Active(page, '[aria-label="三维场景视口"] canvas');
  }
}

/**
 * Select an entity by name in SceneTree.
 * @param {import('../types.d.ts').PwPage} page
 * @param {string} entityName
 */
async function selectEntityInTree(page, entityName) {
  const row = page.locator(`.tree-name:has-text("${entityName}")`).first();
  await row.waitFor({ state: 'visible', timeout: 10_000 });
  await row.click();
  await page.locator(`.inspector-object h3:has-text("${entityName}")`).waitFor({ state: 'visible', timeout: 10_000 });
}

describe('Area B Tier 2: R2 Warehouse Differentiated Inspector & Asset Boundaries', () => {
  it('B-T2-01: preserves full backward compatibility for legacy schemaVersion 1 scenes without parameters.warehouse', { timeout: 120_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-b-t2-01-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const projectId = crypto.randomUUID();
      const sceneId = crypto.randomUUID();
      const assetId = crypto.randomUUID();

      // Primitive-only legacy scene validated by platform/scene-validator
      const primitiveLegacyScene = createMinimalValidScene({
        projectId,
        sceneId,
        entities: [
          {
            entityId: crypto.randomUUID(),
            name: 'Legacy Box',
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
      const legacyVal = await runSceneValidator(primitiveLegacyScene);
      assert.equal(legacyVal.ok, true, `Expected scene-validator ok=true, got ${JSON.stringify(legacyVal)}`);

      // Desktop scene with both legacy box and legacy model (parameters: {})
      const desktopLegacyScene = createMinimalValidScene({
        projectId,
        sceneId,
        entities: [
          ...primitiveLegacyScene.entities,
          {
            entityId: crypto.randomUUID(),
            name: 'Legacy Model',
            kind: 'model',
            folderId: null,
            visible: true,
            locked: false,
            assetId,
            transform: { position: [2, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: {},
            components: {}
          }
        ]
      });

      await writeDiskProject(tmpDir, {
        projectId,
        sceneId,
        scene: desktopLegacyScene,
        glbAsset: { assetId, name: 'legacy-triangle.glb', buffer: createValidGlbBuffer() }
      });

      handle = await launchTwinStudio();
      const { page } = handle;
      await openProjectAndEnterEditor(handle, tmpDir);

      await selectEntityInTree(page, 'Legacy Model');
      assert.equal(await page.locator('#entity-name').inputValue(), 'Legacy Model');
      await assertCanvasRenderedNonBlank(page, '[aria-label="三维场景视口"] canvas');
      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(tmpDir);
    }
  });

  it('B-T2-02: rejects malformed or out-of-range WarehouseProfile values in schema validator, project open, and Warehouse Inspector UI', { timeout: 120_000 }, async () => {
    const dirBadScene = await createTempNtfsDir('twin-b-t2-02-bad-');
    const dirValid = await createTempNtfsDir('twin-b-t2-02-ui-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const boxBase = {
        entityId: crypto.randomUUID(),
        name: 'Rack Box',
        kind: 'box',
        folderId: null,
        visible: true,
        locked: false,
        transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
        components: {}
      };

      // 1. CLI Validator checks for negative rows, usedU > totalU, and unknown extra keys
      const negativeRowsScene = createMinimalValidScene({
        entities: [
          {
            ...boxBase,
            parameters: {
              warehouse: {
                category: 'rack-storage',
                code: 'R-1',
                rows: -1,
                bays: 4,
                levels: 3,
                maxLoadKg: 500,
                occupancyPct: 50,
                tempZone: 'ambient',
                status: 'active'
              }
            }
          }
        ]
      });
      assert.deepEqual(await runSceneValidator(negativeRowsScene), { ok: false, code: 'INVALID_SCENE' });

      const overCapacityRackScene = createMinimalValidScene({
        entities: [
          {
            ...boxBase,
            parameters: {
              warehouse: {
                category: 'facility-infra',
                subType: 'server-rack',
                usedU: 50,
                totalU: 42
              }
            }
          }
        ]
      });
      assert.deepEqual(await runSceneValidator(overCapacityRackScene), { ok: false, code: 'INVALID_SCENE' });

      const unknownFieldWarehouseScene = createMinimalValidScene({
        entities: [
          {
            ...boxBase,
            parameters: {
              warehouse: {
                category: 'cargo-unit',
                sku: 'SKU-1',
                cargoName: 'Box',
                weightKg: 10,
                quantity: 1,
                storageType: 'carton',
                flowStatus: 'stored',
                extraBadKey: true
              }
            }
          }
        ]
      });
      assert.deepEqual(await runSceneValidator(unknownFieldWarehouseScene), { ok: false, code: 'INVALID_SCENE' });

      // 2. Desktop rejects opening project with malformed warehouse profile
      await writeDiskProject(dirBadScene, { scene: negativeRowsScene });
      handle = await launchTwinStudio();
      const { page } = handle;

      await handle.stubOpenDialog([dirBadScene]);
      await page.getByRole('button', { name: '打开项目' }).first().click();
      await page.getByText(/格式|INVALID_SCENE|rows|无效/).first().waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal(await page.getByRole('heading', { name: '项目工作台' }).isVisible(), true);

      // 3. Target M5 Warehouse Inspector UI check: select server-rack model and verify warehouse fields exist & enforce bounds
      const assetId = crypto.randomUUID();
      const validRackScene = createMinimalValidScene({
        entities: [
          {
            entityId: crypto.randomUUID(),
            name: 'Server Rack DC-01',
            kind: 'model',
            folderId: null,
            visible: true,
            locked: false,
            assetId,
            transform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: {
              warehouse: {
                category: 'facility-infra',
                subType: 'server-rack',
                code: 'RACK-01',
                status: 'normal',
                rackCode: 'DC-A01',
                totalU: 42,
                usedU: 24,
                powerKw: 8.5,
                doorOpenDeg: 0
              }
            },
            components: {}
          }
        ]
      });
      const { scenePath: validScenePath } = await writeDiskProject(dirValid, {
        scene: validRackScene,
        glbAsset: { assetId, name: 'server-rack.glb', buffer: createValidGlbBuffer() }
      });

      await openProjectAndEnterEditor(handle, dirValid);
      await selectEntityInTree(page, 'Server Rack DC-01');

      const inspector = page.locator('.inspector-panel');
      const warehouseSection = inspector.locator(
        '[data-testid="warehouse-inspector"], .warehouse-inspector, :text("仓储属性"), :text("园区与机房设施"), [aria-label="已用机位"], [aria-label="开门角度"]'
      );
      assert.ok(
        (await warehouseSection.count()) > 0,
        'M5 Warehouse Inspector section must render category-specific controls for facility-infra/server-rack'
      );

      // Post-M5 UI boundary check: invalid usedU > totalU (50 > 42) or negative powerKw (-5) must be blocked/clamped without corrupting scene.json
      let exercised = 0;
      const usedUInput = inspector.getByLabel(/已用机位|已占用U位/).first();
      if ((await usedUInput.count()) > 0 && (await usedUInput.isVisible())) {
        await usedUInput.fill('50');
        await page.keyboard.press('Enter');
        await usedUInput.evaluate((el) => /** @type {HTMLElement} */ (el).blur());
        exercised += 1;
      }
      const powerKwInput = inspector.getByLabel(/功耗|额定功率/).first();
      if ((await powerKwInput.count()) > 0 && (await powerKwInput.isVisible())) {
        await powerKwInput.fill('-5');
        await page.keyboard.press('Enter');
        await powerKwInput.evaluate((el) => /** @type {HTMLElement} */ (el).blur());
        exercised += 1;
      }
      const doorOpenInput = inspector.getByLabel(/开门角度/).first();
      if (exercised < 2 && (await doorOpenInput.count()) > 0 && (await doorOpenInput.isVisible())) {
        await doorOpenInput.fill('-10');
        await page.keyboard.press('Enter');
        await doorOpenInput.evaluate((el) => /** @type {HTMLElement} */ (el).blur());
        exercised += 1;
      }
      assert.ok(
        exercised >= 2,
        'M5 Warehouse Inspector must expose interactive numeric inputs for invalid-bounds testing (usedU/powerKw)'
      );

      const saveBtn = page.locator('.scene-toolbar-actions').getByRole('button', { name: /保\s*存/ });
      if (await saveBtn.isEnabled()) {
        await saveBtn.click();
        await page.waitForFunction(
          () => (document.querySelector('.statusbar')?.textContent ?? '').includes('编辑模式'),
          undefined,
          { timeout: 15_000 }
        );
      }

      const savedRackScene = JSON.parse(await fsPromises.readFile(validScenePath, 'utf8'));
      const savedRackProfile = savedRackScene.entities[0]?.parameters?.warehouse;
      assert.ok(savedRackProfile && savedRackProfile.usedU <= savedRackProfile.totalU, 'scene.json must never persist usedU > totalU');
      assert.ok(savedRackProfile.powerKw >= 0, 'scene.json must never persist negative powerKw');
      assert.ok(
        savedRackProfile.doorOpenDeg === undefined || (savedRackProfile.doorOpenDeg >= 0 && savedRackProfile.doorOpenDeg <= 180),
        'scene.json must never persist out-of-range doorOpenDeg'
      );
      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(dirBadScene);
      await removeTempDir(dirValid);
    }
  });

  it('B-T2-03: keeps entity.components empty on save and rejects non-empty components without silent stripping', { timeout: 120_000 }, async () => {
    const dirWritable = await createTempNtfsDir('twin-b-t2-03-clean-');
    const dirBadComp = await createTempNtfsDir('twin-b-t2-03-bad-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const pid = crypto.randomUUID();
      const sid = crypto.randomUUID();
      const { scenePath } = await writeDiskProject(dirWritable, {
        projectId: pid,
        sceneId: sid,
        scene: createMinimalValidScene({ projectId: pid, sceneId: sid })
      });

      // Negative validator check
      const badCompScene = createMinimalValidScene({
        entities: [
          {
            entityId: crypto.randomUUID(),
            name: 'Unknown Comp Box',
            kind: 'box',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: {},
            components: { customPlugin: { enabled: true } }
          }
        ]
      });
      assert.deepEqual(await runSceneValidator(badCompScene), { ok: false, code: 'UNSUPPORTED_SCENE' });

      const badDisk = await writeDiskProject(dirBadComp, { scene: badCompScene });
      const badInitialBytes = await fsPromises.readFile(badDisk.scenePath, 'utf8');

      handle = await launchTwinStudio();
      const { page } = handle;

      // 1. Place box, save, verify components === {}
      await openProjectAndEnterEditor(handle, dirWritable);
      await page.locator('[aria-label="模型变换工具"]').getByRole('button', { name: /创\s*建/ }).click();
      await page.getByRole('menuitem', { name: /立方体/ }).click();
      await page.locator('.scene-toolbar-actions').getByRole('button', { name: /保\s*存/ }).click();
      await page.waitForFunction(
        () => (document.querySelector('.statusbar')?.textContent ?? '').includes('编辑模式'),
        undefined,
        { timeout: 15_000 }
      );

      const savedScene = JSON.parse(await fsPromises.readFile(scenePath, 'utf8'));
      assert.ok(savedScene.entities.length >= 1);
      for (const entity of savedScene.entities) {
        assert.deepEqual(entity.components, {}, `Expected entity ${entity.name} components to remain empty`);
      }
      await assertNoRuntimeErrors(handle.errors, page);

      // Return to ProjectHome
      await page.locator('[aria-label="返回场景列表"]').click();
      await page.getByRole('button', { name: '返回项目工作台' }).waitFor({ state: 'visible', timeout: 15_000 });
      await page.getByRole('button', { name: '返回项目工作台' }).click();
      await page.getByRole('button', { name: '打开项目' }).first().waitFor({ state: 'visible', timeout: 15_000 });

      // 2. Open project with non-empty entity.components -> runtime reports unsupported without stripping disk file
      const preBadConsoleCount = handle.errors.consoleErrors.length;
      await openProjectAndEnterEditor(handle, dirBadComp, { skipWebGLWait: true });
      const errOverlay = page.locator('.viewport-loading-content, .viewport-error, .boot-error').first();
      await errOverlay.waitFor({ state: 'visible', timeout: 15_000 });
      await page.waitForFunction(
        () => /组件|不支持/.test(document.querySelector('.viewport-loading-content, .viewport-error, .boot-error')?.textContent ?? ''),
        undefined,
        { timeout: 15_000 }
      );
      const errText = await errOverlay.innerText();
      assert.match(errText, /组件|不支持|场景/);
      assert.equal(await fsPromises.readFile(badDisk.scenePath, 'utf8'), badInitialBytes);
      const badCompUnexpectedConsole = handle.errors.consoleErrors
        .slice(preBadConsoleCount)
        .filter((msg) => !/组件|UNSUPPORTED_SCENE|components/i.test(msg));
      assert.deepEqual(handle.errors.pageErrors, []);
      assert.deepEqual(badCompUnexpectedConsole, []);
    } finally {
      await handle?.close();
      await removeTempDir(dirWritable);
      await removeTempDir(dirBadComp);
    }
  });

  it('B-T2-04: disables Inspector inputs & transform tools for locked entities and locks entire Inspector in read-only projects', { timeout: 120_000 }, async () => {
    const dirLockedEntity = await createTempNtfsDir('twin-b-t2-04-entity-');
    const dirReadOnly = await createTempNtfsDir('twin-b-t2-04-ro-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      await writeDiskProject(dirLockedEntity, {
        scene: createMinimalValidScene({
          entities: [
            {
              entityId: crypto.randomUUID(),
              name: 'Locked Crate',
              kind: 'box',
              folderId: null,
              visible: true,
              locked: true,
              transform: { position: [1, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
              parameters: {},
              components: {}
            }
          ]
        })
      });

      const roDisk = await writeDiskProject(dirReadOnly, {
        scene: createMinimalValidScene({
          entities: [
            {
              entityId: crypto.randomUUID(),
              name: 'ReadOnly Crate',
              kind: 'box',
              folderId: null,
              visible: true,
              locked: false,
              transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
              parameters: {},
              components: {}
            }
          ]
        }),
        extraFiles: {
          '.twin/project.lock': JSON.stringify({
            format: 'twin-studio/lock',
            token: crypto.randomUUID(),
            pid: 999999,
            startedAt: '2026-12-03T00:00:00.000Z'
          })
        }
      });
      const roInitialScene = await fsPromises.readFile(roDisk.scenePath, 'utf8');

      handle = await launchTwinStudio();
      const { page } = handle;

      // 1. Locked entity in writable project
      await openProjectAndEnterEditor(handle, dirLockedEntity);
      await selectEntityInTree(page, 'Locked Crate');

      const inspector = page.locator('.inspector-panel');
      assert.equal(await inspector.locator('#entity-name').isDisabled(), true);
      const axisInputs = inspector.locator('.axis-row input');
      const axisCount = await axisInputs.count();
      assert.ok(axisCount >= 9);
      for (let i = 0; i < axisCount; i += 1) {
        assert.equal(await axisInputs.nth(i).isDisabled(), true, `Axis input ${i} must be disabled when entity is locked`);
      }
      assert.equal(await inspector.getByLabel('宽度').isDisabled(), true);

      const toolbar = page.locator('[aria-label="模型变换工具"]');
      for (const toolPattern of [/^移\s*动$/, /^旋\s*转$/, /^缩\s*放$/]) {
        assert.equal(
          await toolbar.getByRole('button', { name: toolPattern }).isDisabled(),
          true,
          `Transform tool ${toolPattern} must be disabled when selected entity is locked`
        );
      }

      // Return to ProjectHome
      await page.locator('[aria-label="返回场景列表"]').click();
      await page.getByRole('button', { name: '返回项目工作台' }).waitFor({ state: 'visible', timeout: 15_000 });
      await page.getByRole('button', { name: '返回项目工作台' }).click();
      await page.getByRole('button', { name: '打开项目' }).first().waitFor({ state: 'visible', timeout: 15_000 });

      // 2. Read-only project (with .twin/project.lock)
      await openProjectAndEnterEditor(handle, dirReadOnly, { expectReadOnly: true });
      await selectEntityInTree(page, 'ReadOnly Crate');
      assert.match(await page.locator('.statusbar').innerText(), /只读项目/);
      assert.equal(await page.locator('.scene-toolbar-actions').getByRole('button', { name: /保\s*存/ }).isDisabled(), true);
      assert.equal(await inspector.locator('#entity-name').isDisabled(), true);

      const switches = inspector.locator('.inspector-switches [role="switch"]');
      assert.equal(await switches.count(), 2);
      for (let i = 0; i < 2; i += 1) {
        assert.equal(await switches.nth(i).isDisabled(), true, `Inspector switch ${i} must be disabled in read-only project`);
      }

      await assertNoRuntimeErrors(handle.errors, page);
      assert.equal(await fsPromises.readFile(roDisk.scenePath, 'utf8'), roInitialScene);
    } finally {
      await handle?.close();
      await removeTempDir(dirLockedEntity);
      await removeTempDir(dirReadOnly);
    }
  });

  it('B-T2-05: isolates per-instance materialVariant & status styling without contaminating shared asset instances', { timeout: 120_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-b-t2-05-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const projectId = crypto.randomUUID();
      const sceneId = crypto.randomUUID();
      const assetId = crypto.randomUUID();
      const inst1Id = crypto.randomUUID();
      const inst2Id = crypto.randomUUID();

      const scene = createMinimalValidScene({
        projectId,
        sceneId,
        entities: [
          {
            entityId: inst1Id,
            name: 'Variant Tank 1',
            kind: 'model',
            folderId: null,
            visible: true,
            locked: false,
            assetId,
            transform: { position: [-2, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: {
              warehouse: {
                category: 'facility-infra',
                subType: 'tank',
                code: 'TANK-01',
                status: 'normal'
              }
            },
            components: {}
          },
          {
            entityId: inst2Id,
            name: 'Variant Tank 2',
            kind: 'model',
            folderId: null,
            visible: true,
            locked: false,
            assetId,
            transform: { position: [2, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: {
              warehouse: {
                category: 'facility-infra',
                subType: 'tank',
                code: 'TANK-02',
                status: 'normal'
              }
            },
            components: {}
          }
        ]
      });

      const { scenePath } = await writeDiskProject(tmpDir, {
        projectId,
        sceneId,
        scene,
        glbAsset: { assetId, name: 'variant-tank.glb', buffer: createVariantGlbBuffer() }
      });

      handle = await launchTwinStudio();
      const { page } = handle;
      await openProjectAndEnterEditor(handle, tmpDir);
      await selectEntityInTree(page, 'Variant Tank 1');

      // Target M5 Inspector UI: materialVariant selector on model instances
      const variantSelect = page.locator('.inspector-panel [aria-label="材质变体"], .inspector-panel [aria-label="模型材质变体"]');
      assert.ok(
        (await variantSelect.count()) > 0,
        'M5 Inspector must expose per-instance 材质变体 selector for GLB models with KHR_materials_variants'
      );

      await variantSelect.first().click();
      await page.locator('[role="option"]:visible:has-text("AltBlue"), [title="AltBlue"]:visible').first().click();
      await page.locator('.scene-toolbar-actions').getByRole('button', { name: /保\s*存/ }).click();
      await page.waitForFunction(
        () => (document.querySelector('.statusbar')?.textContent ?? '').includes('编辑模式'),
        undefined,
        { timeout: 15_000 }
      );

      const savedScene = JSON.parse(await fsPromises.readFile(scenePath, 'utf8'));
      const saved1 = savedScene.entities.find((/** @type {any} */ e) => e.entityId === inst1Id);
      const saved2 = savedScene.entities.find((/** @type {any} */ e) => e.entityId === inst2Id);
      assert.equal(saved1.parameters.materialVariant, 'AltBlue');
      assert.equal(saved2.parameters.materialVariant ?? null, null);

      await assertCanvasRenderedNonBlank(page, '[aria-label="三维场景视口"] canvas');

      // Deleting Variant Tank 1 must preserve Variant Tank 2 intact in scene.json and non-blank canvas render
      await selectEntityInTree(page, 'Variant Tank 1');
      const deleteBtn = page.locator('[aria-label="模型变换工具"]').getByRole('button', { name: /删\s*除/ });
      if ((await deleteBtn.count()) > 0 && (await deleteBtn.isVisible())) {
        await deleteBtn.click();
      } else {
        await page.keyboard.press('Delete');
      }
      const deleteConfirmDialog = page.locator('[role="dialog"]:visible:has-text("删除选中的")').first();
      await deleteConfirmDialog.waitFor({ state: 'visible', timeout: 10_000 });
      await deleteConfirmDialog.getByRole('button', { name: /^删\s*除$/ }).click();
      await deleteConfirmDialog.waitFor({ state: 'hidden', timeout: 10_000 });
      await page.waitForFunction(
        () => !Array.from(document.querySelectorAll('.tree-name')).some((el) => el.textContent?.includes('Variant Tank 1')),
        undefined,
        { timeout: 10_000 }
      );
      await page.locator('.scene-toolbar-actions').getByRole('button', { name: /保\s*存/ }).click();
      await page.waitForFunction(
        () => (document.querySelector('.statusbar')?.textContent ?? '').includes('编辑模式'),
        undefined,
        { timeout: 15_000 }
      );

      const savedAfterDelete = JSON.parse(await fsPromises.readFile(scenePath, 'utf8'));
      assert.equal(savedAfterDelete.entities.length, 1);
      const remaining = savedAfterDelete.entities[0];
      assert.equal(remaining.entityId, inst2Id);
      assert.equal(remaining.parameters.materialVariant ?? null, null);
      assert.equal(remaining.parameters.warehouse?.status, 'normal');

      await assertCanvasRenderedNonBlank(page, '[aria-label="三维场景视口"] canvas');
      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(tmpDir);
    }
  });
});
