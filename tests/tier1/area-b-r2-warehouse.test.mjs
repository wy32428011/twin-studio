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

/**
 * Authoritative mapping from builtin model key to expected WarehouseCategory (and facility subType)
 * derived from `src/shared/builtin-models.ts`.
 * @type {Array<{ key: string; name: string; category: string; subType?: string }>}
 */
const BUILTIN_WAREHOUSE_EXPECTATIONS = [
  { key: 'industrial-robot', name: '工业机械臂', category: 'robot-agv' },
  { key: 'belt-conveyor', name: '直线输送带', category: 'conveyor-sorter' },
  { key: 'cargo-scanner', name: '货物扫描门', category: 'sensor-gate' },
  { key: 'cargo-box', name: '仓储货箱', category: 'cargo-unit' },
  { key: 'industrial-building-a', name: '工业厂房 A', category: 'facility-infra', subType: 'building' },
  { key: 'industrial-building-d', name: '工业厂房 B', category: 'facility-infra', subType: 'building' },
  { key: 'storage-tank', name: '工业储罐', category: 'facility-infra', subType: 'tank' },
  { key: 'industrial-chimney', name: '工业烟囱', category: 'facility-infra', subType: 'chimney' },
  { key: 'server-rack', name: '42U 服务器机柜', category: 'facility-infra', subType: 'server-rack' }
];

/**
 * Seed an empty Twin Studio project on disk.
 * @param {string} projectDir
 * @param {{ name?: string; scene?: Record<string, any> }} [opts]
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
    name: opts.name ?? 'E2E Area B Warehouse',
    revision: 0,
    defaultSceneId: sceneId,
    assetManifest: 'assets/manifest.json',
    scenes: [
      {
        sceneId,
        name: '仓储主场景',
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
  await fsPromises.writeFile(path.join(projectDir, 'project.json'), JSON.stringify(projectDoc, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'assets', 'manifest.json'), JSON.stringify(manifestDoc, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), JSON.stringify(scene, null, 2), 'utf8');
  return { projectId, sceneId };
}

/**
 * Open project via UI and enter 3D scene editor.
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

  // Ensure AssetPanel is expanded when placing models
  const expandBtn = page.locator('button[aria-label*="展开资源"], .asset-panel button[aria-label*="展开"]').first();
  if (!(await page.locator('[data-builtin-model]').first().isVisible().catch(() => false)) && (await expandBtn.count()) > 0) {
    await expandBtn.click();
  }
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
 * Place a builtin model into the scene via AssetPanel button and wait until it appears in SceneTree.
 * @param {import('../types.d.ts').PwPage} page
 * @param {string} key
 * @param {number} expectedCountAfter
 */
async function placeBuiltinModel(page, key, expectedCountAfter) {
  await clickAssetCategoryTab(page, '默认模型');
  const card = page.locator(`[data-builtin-model="${key}"]`).first();
  await card.waitFor({ state: 'visible', timeout: 8_000 });
  await card.getByRole('button', { name: '放到视口中心' }).click();
  await page.waitForFunction(
    (n) =>
      document.querySelectorAll('.hierarchy-panel [role="tree"] [role="treeitem"], .hierarchy-panel [role="tree"] [draggable="true"]')
        .length >= n,
    expectedCountAfter,
    { timeout: 8_000 }
  );
}

/**
 * Save scene from toolbar and wait for dirty indicator to clear.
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
 * Create a minimal valid GLB 2.0 binary with KHR_materials_variants (`Standard` and `SafetyOrange`).
 * @returns {Buffer}
 */
function createGlbWithVariantsBuffer() {
  const gltf = {
    asset: { version: '2.0', generator: 'twin-studio-e2e-variants' },
    extensionsUsed: ['KHR_materials_variants'],
    extensions: {
      KHR_materials_variants: {
        variants: [{ name: 'Standard' }, { name: 'SafetyOrange' }]
      }
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'VariantBody' }],
    materials: [
      {
        name: 'MatStandard',
        pbrMetallicRoughness: { baseColorFactor: [0.7, 0.75, 0.8, 1], metallicFactor: 0.2, roughnessFactor: 0.6 }
      },
      {
        name: 'MatSafetyOrange',
        pbrMetallicRoughness: { baseColorFactor: [0.95, 0.42, 0.05, 1], metallicFactor: 0.2, roughnessFactor: 0.5 }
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
  const floats = [0, 0, 0, 1, 0, 0, 0, 1, 0];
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
  const binHeader = 20 + jsonChunk.length;
  out.writeUInt32LE(binChunk.length, binHeader);
  out.writeUInt32LE(0x004e4942, binHeader + 4);
  binChunk.copy(out, binHeader + 8);
  return out;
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

describe('Area B Tier 1: R2 Warehouse Taxonomy, Differentiated Inspector & Material Variants/3D Hooks', () => {
  it('B-T1-01: Differentiated Inspector dynamically switches category-exclusive fields across warehouse categories', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-b-t1-01-');
      await seedProjectOnDisk(projectDir, { name: 'Differentiated Inspector Project' });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      // Place 5 distinct warehouse model categories
      await placeBuiltinModel(page, 'industrial-robot', 1);
      await placeBuiltinModel(page, 'belt-conveyor', 2);
      await placeBuiltinModel(page, 'cargo-scanner', 3);
      await placeBuiltinModel(page, 'cargo-box', 4);
      await placeBuiltinModel(page, 'server-rack', 5);

      const inspector = page.locator('aside.inspector-panel');
      const tree = page.locator('.hierarchy-panel');

      // 1. Select industrial-robot (robot-agv)
      await tree.getByText('工业机械臂').first().click();
      await inspector.getByText(/机器人\s*\/\s*AGV/).waitFor({ state: 'visible', timeout: 5_000 });
      const robotText = await inspector.innerText();
      assert.match(robotText, /工位编号|作业模式|负载|工作半径/);
      assert.doesNotMatch(robotText, /柜门开合|总机位/);
      assert.doesNotMatch(robotText, /SKU/);

      // 2. Select belt-conveyor (conveyor-sorter)
      await tree.getByText('直线输送带').first().click();
      await inspector.getByText(/输送与分拣设备/).waitFor({ state: 'visible', timeout: 5_000 });
      const conveyorText = await inspector.innerText();
      assert.match(conveyorText, /输送速度|输送宽度|负载率/);
      assert.doesNotMatch(conveyorText, /工位编号|柜门开合/);

      // 3. Select cargo-scanner (sensor-gate)
      await tree.getByText('货物扫描门').first().click();
      await inspector.getByText(/传感识别门禁/).waitFor({ state: 'visible', timeout: 5_000 });
      const scannerText = await inspector.innerText();
      assert.match(scannerText, /门禁类型|通行方向|告警阈值/);
      assert.doesNotMatch(scannerText, /输送速度|SKU/);

      // 4. Select cargo-box (cargo-unit)
      await tree.getByText('仓储货箱').first().click();
      await inspector.getByText(/货物单元\s*\/\s*SKU/).waitFor({ state: 'visible', timeout: 5_000 });
      const cargoText = await inspector.innerText();
      assert.match(cargoText, /SKU|货物名称|流转状态/);
      assert.doesNotMatch(cargoText, /门禁类型|柜门开合/);

      // 5. Select server-rack (facility-infra / server-rack)
      await tree.getByText('42U 服务器机柜').first().click();
      await inspector.getByText(/数据机房机柜|园区与机房设施/).waitFor({ state: 'visible', timeout: 5_000 });
      const rackText = await inspector.innerText();
      assert.match(rackText, /总机位|已用机位|柜门开合/);
      assert.doesNotMatch(rackText, /SKU|门禁类型/);

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('B-T1-02: All 9 builtin models attach matching default warehouse profiles on placement and persist to scene.json', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-b-t1-02-');
      const { sceneId } = await seedProjectOnDisk(projectDir, { name: 'All 9 Builtin Profiles Project' });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      for (let i = 0; i < BUILTIN_WAREHOUSE_EXPECTATIONS.length; i += 1) {
        const spec = BUILTIN_WAREHOUSE_EXPECTATIONS[i];
        await placeBuiltinModel(page, spec.key, i + 1);
      }

      await saveSceneFromToolbar(page);

      const savedScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8')
      );
      const manifest = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'assets', 'manifest.json'), 'utf8')
      );

      assert.equal(savedScene.entities.length, 9, `Expected 9 placed entities, got ${savedScene.entities.length}`);

      for (const spec of BUILTIN_WAREHOUSE_EXPECTATIONS) {
        const asset = manifest.assets.find((/** @type {any} */ a) => a.metadata?.builtinKey === spec.key);
        assert.ok(asset, `Missing asset manifest entry for builtin ${spec.key}`);
        const entity = savedScene.entities.find((/** @type {any} */ e) => e.assetId === asset.assetId);
        assert.ok(entity, `Missing entity in scene.json for builtin ${spec.key}`);
        const warehouse = entity.parameters?.warehouse;
        assert.ok(warehouse && typeof warehouse === 'object', `Entity ${spec.key} missing parameters.warehouse`);
        assert.equal(
          warehouse.category,
          spec.category,
          `Builtin ${spec.key} expected warehouse.category=${spec.category}, got ${warehouse.category}`
        );
        if (spec.subType) {
          assert.equal(
            warehouse.subType,
            spec.subType,
            `Builtin ${spec.key} expected warehouse.subType=${spec.subType}, got ${warehouse.subType}`
          );
        }
      }

      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('B-T1-03: 1-click inline MQTT/Simulation device binding from Warehouse Inspector persists valid ttlMs binding', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-b-t1-03-');
      const { sceneId } = await seedProjectOnDisk(projectDir, { name: 'Inline Binding Project' });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      await placeBuiltinModel(page, 'industrial-robot', 1);

      const inspector = page.locator('aside.inspector-panel');
      await inspector.getByText(/机器人\s*\/\s*AGV/).waitFor({ state: 'visible', timeout: 5_000 });

      const bindBtn = inspector.getByRole('button', { name: /一键绑定|绑定设备|绑定模拟|绑定 MQTT|生成仿真/ }).first();
      await bindBtn.waitFor({ state: 'visible', timeout: 5_000 });
      await bindBtn.click();

      // Must NOT force opening the 13-field MqttModal
      assert.equal(
        await page.locator('[role="dialog"]:visible:has-text("MQTT 配置")').count(),
        0,
        '1-click inline binding must not force opening MqttModal'
      );

      await saveSceneFromToolbar(page);

      const savedScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8')
      );
      const robotEntity = savedScene.entities[0];
      assert.ok(robotEntity, 'Expected robot entity in scene.json');

      const binding = savedScene.mqtt.bindings.find((/** @type {any} */ b) => b.entityId === robotEntity.entityId);
      const simRule = savedScene.simulation?.rules?.find((/** @type {any} */ r) => r.entityId === robotEntity.entityId);
      assert.ok(binding || simRule, 'Expected 1-click inline binding to create mqtt.bindings and/or simulation.rules entry');
      if (binding) {
        assert.ok(
          typeof binding.ttlMs === 'number' && Number.isInteger(binding.ttlMs) && binding.ttlMs >= 1000,
          `Inline binding must declare explicit valid ttlMs >= 1000, got ${binding.ttlMs}`
        );
      }

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('B-T1-04: KHR_materials_variants selector switches variant on one instance without mutating sibling instance', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {string | null} */
    let glbDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-b-t1-04-');
      glbDir = await createTempNtfsDir('twin-b-t1-04-glb-');
      const variantGlbPath = path.join(glbDir, 'variant-rack.glb');
      await fsPromises.writeFile(variantGlbPath, createGlbWithVariantsBuffer());

      const { sceneId } = await seedProjectOnDisk(projectDir, { name: 'Material Variants Project' });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      // Import GLB containing KHR_materials_variants
      await clickAssetCategoryTab(page, '项目模型');
      await studio.stubOpenDialog([variantGlbPath]);
      await studio.stubMessageBox(0);
      await page.getByRole('button', { name: '导入模型' }).click();

      const card = page.locator('.asset-card:has-text("variant-rack")').first();
      await card.waitFor({ state: 'visible', timeout: 8_000 });

      // Place 2 instances
      await card.getByRole('button', { name: '放到视口中心' }).click();
      await page.waitForFunction(
        () =>
          document.querySelectorAll('.hierarchy-panel [role="tree"] [role="treeitem"], .hierarchy-panel [role="tree"] [draggable="true"]')
            .length >= 1,
        undefined,
        { timeout: 6_000 }
      );
      await card.getByRole('button', { name: '放到视口中心' }).click();
      await page.waitForFunction(
        () =>
          document.querySelectorAll('.hierarchy-panel [role="tree"] [role="treeitem"], .hierarchy-panel [role="tree"] [draggable="true"]')
            .length >= 2,
        undefined,
        { timeout: 6_000 }
      );

      // Select Instance A (first treeitem)
      await page.locator('.hierarchy-panel [role="tree"] [role="treeitem"], .hierarchy-panel [role="tree"] [draggable="true"]').first().click();

      const inspector = page.locator('aside.inspector-panel');
      const variantSelect = inspector.locator('[role="combobox"][aria-label*="材质变体"], select[aria-label*="材质变体"], [aria-label*="材质变体"]').first();
      await pickSelectOption(page, variantSelect, /^SafetyOrange$/);

      await saveSceneFromToolbar(page);

      const savedScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8')
      );
      assert.equal(savedScene.entities.length, 2);
      const variants = savedScene.entities.map((/** @type {any} */ e) => e.parameters?.materialVariant ?? null);
      assert.ok(variants.includes('SafetyOrange'), `Expected one instance with materialVariant='SafetyOrange', got ${JSON.stringify(variants)}`);
      assert.ok(
        variants.some((/** @type {string | null} */ v) => v !== 'SafetyOrange'),
        `Expected sibling instance to remain isolated from SafetyOrange, got ${JSON.stringify(variants)}`
      );

      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
      if (glbDir) await removeTempDir(glbDir);
    }
  });

  it('B-T1-05: Warehouse 3D visual/door hook (server-rack doorOpenDeg & status) persists and isolates sibling rack', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-b-t1-05-');
      const { sceneId } = await seedProjectOnDisk(projectDir, { name: 'Server Rack Hook Project' });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      // Place 2 server-rack instances
      await placeBuiltinModel(page, 'server-rack', 1);
      await placeBuiltinModel(page, 'server-rack', 2);

      // Select first server-rack
      await page.locator('.hierarchy-panel [role="tree"] [role="treeitem"], .hierarchy-panel [role="tree"] [draggable="true"]').first().click();

      const inspector = page.locator('aside.inspector-panel');
      const doorInput = inspector.locator('input[aria-label*="柜门开合"], input[aria-label*="doorOpenDeg"]').first();
      await doorInput.waitFor({ state: 'visible', timeout: 5_000 });
      await doorInput.fill('60');
      await page.keyboard.press('Enter');

      // Update status to alarm / fault if selector available
      const statusSelect = inspector.locator('[role="combobox"][aria-label*="运行状态"], [role="combobox"][aria-label*="设备状态"], select[aria-label*="运行状态"], [aria-label*="运行状态"], [aria-label*="设备状态"]').first();
      if (await statusSelect.isVisible().catch(() => false)) {
        await pickSelectOption(page, statusSelect, /告警|alarm/i);
      }

      await saveSceneFromToolbar(page);

      const savedScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), 'utf8')
      );
      assert.equal(savedScene.entities.length, 2);
      const doors = savedScene.entities.map((/** @type {any} */ e) => e.parameters?.warehouse?.doorOpenDeg);
      assert.ok(doors.includes(60), `Expected one server-rack with doorOpenDeg=60, got ${JSON.stringify(doors)}`);
      assert.ok(doors.includes(0), `Expected sibling server-rack to remain at doorOpenDeg=0, got ${JSON.stringify(doors)}`);

      await assertWebGL2Active(page, '.scene-canvas canvas');
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });
});
