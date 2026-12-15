import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import { createRequire } from 'node:module';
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
  createLegacySceneMissingTtl,
  createLegacySceneWithEmbeddedCreds,
  createMinimalValidDashboard,
  createMinimalValidScene,
  createTempNtfsDir,
  createValidGlbBuffer,
  createViewerExportDir,
  getExpectedViewerRuntimeVersion,
  removeTempDir
} from '../helpers/fixtures.mjs';
import { launchBrowser, loadPlaywright } from '../helpers/playwright.mjs';
import { startStaticServer } from '../helpers/servers.mjs';
import { runDashboardValidator, runSceneValidator } from '../helpers/validators.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const require = createRequire(import.meta.url);

/**
 * Seed a minimal project with custom entities, assets, and optional dashboards.
 * @param {string} projectDir
 * @param {{
 *   name?: string;
 *   entities?: any[];
 *   folders?: any[];
 *   assets?: any[];
 *   simulation?: any;
 *   lighting?: Record<string, any>;
 *   regionViews?: any[];
 *   dashboards?: Record<string, any>[];
 * }} [opts]
 */
async function seedWhiteboxProject(projectDir, opts = {}) {
  const projectId = crypto.randomUUID();
  const sceneId = crypto.randomUUID();
  const scene = createMinimalValidScene({
    projectId,
    sceneId,
    entities: opts.entities ?? [],
    folders: opts.folders ?? [],
    regionViews: opts.regionViews ?? [],
    ...(opts.lighting ? { lighting: opts.lighting } : {}),
    ...(opts.simulation ? { simulation: opts.simulation } : {})
  });

  const projectDoc = {
    format: 'twin-studio/project',
    schemaVersion: 1,
    projectId,
    name: opts.name ?? 'Tier5 Whitebox Project',
    revision: 0,
    defaultSceneId: sceneId,
    assetManifest: 'assets/manifest.json',
    scenes: [{ sceneId, name: '白盒边界场景', path: `scenes/${sceneId}/scene.json`, order: 0 }]
  };

  const manifestDoc = {
    format: 'twin-studio/assets',
    schemaVersion: 1,
    projectId,
    revision: 0,
    assets: opts.assets ?? []
  };

  await fsPromises.mkdir(path.join(projectDir, 'assets', 'packages'), { recursive: true });
  await fsPromises.mkdir(path.join(projectDir, 'scenes', sceneId), { recursive: true });
  await fsPromises.writeFile(path.join(projectDir, 'project.json'), JSON.stringify(projectDoc, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'assets', 'manifest.json'), JSON.stringify(manifestDoc, null, 2), 'utf8');
  await fsPromises.writeFile(path.join(projectDir, 'scenes', sceneId, 'scene.json'), JSON.stringify(scene, null, 2), 'utf8');

  if (opts.dashboards?.length) {
    await fsPromises.mkdir(path.join(projectDir, 'dashboards'), { recursive: true });
    await fsPromises.writeFile(
      path.join(projectDir, 'dashboards', 'index.json'),
      JSON.stringify(
        {
          format: 'twin-studio/dashboards',
          schemaVersion: 1,
          projectId,
          dashboards: opts.dashboards.map((d) => d.dashboardId)
        },
        null,
        2
      ),
      'utf8'
    );
    for (const d of opts.dashboards) {
      await fsPromises.writeFile(
        path.join(projectDir, 'dashboards', `${d.dashboardId}.json`),
        JSON.stringify({ ...d, projectId }, null, 2),
        'utf8'
      );
    }
  }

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
    { timeout: 15_000 }
  );

  if (!(await viewport.isVisible()) && (await enterSceneBtn.isVisible())) {
    await enterSceneBtn.click();
  }
  await viewport.waitFor({ state: 'visible', timeout: 15_000 });
  await page.waitForFunction(() => !document.querySelector('.viewport-loading'), undefined, { timeout: 15_000 });
  await assertWebGL2Active(page, '.scene-canvas canvas');
}

/**
 * Select an option from an Ant Design Select using aria-controls/listbox fallback.
 * @param {import('../types.d.ts').PwPage} page
 * @param {import('../types.d.ts').PwLocator} trigger
 * @param {string | RegExp} optionPattern
 */
async function pickSelectOption(page, trigger, optionPattern) {
  await trigger.waitFor({ state: 'visible', timeout: 5_000 });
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
      const opt = controlled.getByText(optionPattern).first();
      await opt.waitFor({ state: 'visible', timeout: 5_000 });
      await opt.click();
      return;
    }
  }
  const listboxOpt = page.locator('[role="listbox"]:visible').getByText(optionPattern).first();
  await listboxOpt.waitFor({ state: 'visible', timeout: 5_000 });
  await listboxOpt.click();
}

/**
 * Open Visuals drawer and apply + save a lighting preset.
 * @param {import('../types.d.ts').PwPage} page
 * @param {RegExp} presetLabelRegex
 */
async function openVisualsAndSavePreset(page, presetLabelRegex) {
  const lightingTab = page.getByRole('tab', { name: /光照与视觉|光照与烘焙|光照/ }).first();
  if (!(await lightingTab.isVisible().catch(() => false))) {
    await page.locator('.scene-toolbar').getByRole('button', { name: /场景设置|视觉与环境|环境与光照/ }).first().click();
  }
  if (await lightingTab.isVisible().catch(() => false)) {
    await lightingTab.click();
  }
  const presetTrigger = page.locator('[aria-label*="视觉预设"], [aria-label*="光照预设"]').first();
  await pickSelectOption(page, presetTrigger, presetLabelRegex);
  await page.locator('.scene-toolbar button:has-text("保存")').click();
  await page.waitForFunction(
    () => Boolean(Array.from(document.querySelectorAll('.scene-toolbar button')).find((b) => b.textContent?.includes('保存'))?.hasAttribute('disabled')),
    undefined,
    { timeout: 6_000 }
  );
}

describe('Tier 5 White-Box Boundaries (R1–R5, Security & Cross-End)', () => {
  it('T5-07 [R1]: 100-step undo eviction boundary + deleting simulation-linked entity & undo restoration', { timeout: 120_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-t5-07-');
      const boxId = crypto.randomUUID();
      const simEntityId = crypto.randomUUID();
      const ruleId = crypto.randomUUID();

      const seeded = await seedWhiteboxProject(projectDir, {
        entities: [
          {
            entityId: boxId,
            name: 'StepBox-0',
            kind: 'box',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: { width: 1, height: 1, depth: 1, color: '#8aa4c0' },
            components: {}
          },
          {
            entityId: simEntityId,
            name: 'SimLinkedAGV',
            kind: 'box',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [3, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: {
              warehouse: {
                category: 'robot-agv',
                code: 'AGV-99',
                stationCode: 'ST-99',
                mode: 'agv-track',
                payloadKg: 100,
                cycleSec: 5,
                status: 'idle'
              }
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
              ruleId,
              name: 'LinkedRule',
              enabled: true,
              kind: 'agv-path',
              entityId: simEntityId,
              deviceId: 'sim-agv-99',
              waypoints: [[3, 0.5, 0], [6, 0.5, 0]],
              speedMps: 1.5,
              loop: true
            }
          ],
          faults: []
        }
      });

      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      // (1) Select StepBox-0 and perform 105 distinct name mutations -> undo stack caps at 100
      await page.locator('.tree-name:has-text("StepBox-0")').click();
      const nameInput = page.locator('#entity-name');
      await nameInput.waitFor({ state: 'visible', timeout: 6_000 });

      for (let i = 1; i <= 105; i += 1) {
        const nextName = `StepBox-${i}`;
        await nameInput.fill(nextName);
        await page.keyboard.press('Enter');
        await page.waitForFunction(
          (expected) => document.querySelector('.tree-name')?.textContent?.includes(expected),
          nextName,
          { timeout: 5_000 }
        );
      }

      const undoBtn = page.locator('.model-transform-tools').getByRole('button', { name: '撤销' }).first();
      let undoCount = 0;
      while (!(await undoBtn.isDisabled()) && undoCount < 110) {
        await undoBtn.click();
        undoCount += 1;
      }
      assert.equal(undoCount, 100, `Expected undo stack to evict oldest 5 of 105 edits and cap at 100, got ${undoCount}`);
      const nameAfter100Undos = await page.locator('.tree-name').first().innerText();
      assert.ok(
        nameAfter100Undos.includes('StepBox-5'),
        `Expected entity name after 100 undos from StepBox-105 to be StepBox-5, got "${nameAfter100Undos}"`
      );

      // Redo back to StepBox-105 cleanly
      const redoBtn = page.locator('.model-transform-tools').getByRole('button', { name: '重做' }).first();
      let redoCount = 0;
      while (!(await redoBtn.isDisabled()) && redoCount < 110) {
        await redoBtn.click();
        redoCount += 1;
      }
      assert.equal(redoCount, 100, `Expected 100 redo steps back to StepBox-105, got ${redoCount}`);

      // (2) Delete SimLinkedAGV -> orphaned simulation rule is removed -> Undo restores BOTH entity AND rule
      await page.locator('.tree-name:has-text("SimLinkedAGV")').click();
      await page.keyboard.press('Delete');
      const deleteConfirmDialog = page.locator('[role="dialog"]:visible:has-text("删除选中的")').first();
      await deleteConfirmDialog.waitFor({ state: 'visible', timeout: 5_000 });
      await deleteConfirmDialog.getByRole('button', { name: /^删\s*除$/ }).click();
      await deleteConfirmDialog.waitFor({ state: 'hidden', timeout: 5_000 });
      await page.waitForFunction(
        () => !Array.from(document.querySelectorAll('.tree-name')).some((el) => el.textContent?.includes('SimLinkedAGV')),
        undefined,
        { timeout: 6_000 }
      );

      // Save while deleted -> simulation.rules should be cleaned up
      await page.locator('.scene-toolbar button:has-text("保存")').click();
      await page.waitForFunction(
        () => Boolean(Array.from(document.querySelectorAll('.scene-toolbar button')).find((b) => b.textContent?.includes('保存'))?.hasAttribute('disabled')),
        undefined,
        { timeout: 6_000 }
      );
      const deletedScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', seeded.sceneId, 'scene.json'), 'utf8')
      );
      assert.equal(deletedScene.simulation.rules.length, 0, 'Deleting SimLinkedAGV should clean orphaned simulation rule');

      // Undo -> save -> BOTH SimLinkedAGV and LinkedRule must be restored cleanly
      await undoBtn.click();
      await page.waitForFunction(
        () => Array.from(document.querySelectorAll('.tree-name')).some((el) => el.textContent?.includes('SimLinkedAGV')),
        undefined,
        { timeout: 6_000 }
      );
      await page.locator('.scene-toolbar button:has-text("保存")').click();
      await page.waitForFunction(
        () => Boolean(Array.from(document.querySelectorAll('.scene-toolbar button')).find((b) => b.textContent?.includes('保存'))?.hasAttribute('disabled')),
        undefined,
        { timeout: 6_000 }
      );
      const restoredScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', seeded.sceneId, 'scene.json'), 'utf8')
      );
      assert.equal(restoredScene.simulation.rules.length, 1, 'Undo after entity delete must restore orphaned simulation rule');
      assert.equal(restoredScene.simulation.rules[0].entityId, simEntityId);

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('T5-08 [R1]: AssetStreamRegistry releases twin-asset:// file handles cleanly on project switch & blocks in-use asset removal', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectA = null;
    /** @type {string | null} */
    let projectB = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectA = await createTempNtfsDir('twin-t5-08-a-');
      projectB = await createTempNtfsDir('twin-t5-08-b-');

      const glbBuf = createValidGlbBuffer();
      const assetId = crypto.randomUUID();
      const relPath = `assets/packages/${assetId}/unit.glb`;
      const sha256 = crypto.createHash('sha256').update(glbBuf).digest('hex');
      await fsPromises.mkdir(path.join(projectA, 'assets', 'packages', assetId), { recursive: true });
      await fsPromises.writeFile(path.join(projectA, relPath), glbBuf);

      const seededA = await seedWhiteboxProject(projectA, {
        name: 'Project-A-Stream',
        assets: [
          {
            assetId,
            name: 'StreamUnit',
            kind: 'model',
            entry: relPath,
            files: [{ path: relPath, sha256, size: glbBuf.byteLength }],
            createdAt: '2026-12-03T00:00:00.000Z',
            sourceUnit: 'm',
            metadata: {}
          }
        ],
        entities: [
          {
            entityId: crypto.randomUUID(),
            name: 'PlacedGlb',
            kind: 'model',
            folderId: null,
            visible: true,
            locked: false,
            assetId,
            transform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: {},
            components: {}
          }
        ]
      });
      await seedWhiteboxProject(projectB, { name: 'Project-B-Clean' });

      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectA);

      // Attempt removing referenced asset via IPC must fail cleanly (ASSET_BUSY / ASSET_IN_USE)
      const removeRes = await page.evaluate(
        async ({ projectId, aid }) => /** @type {any} */ (window).twinStudio.assets.remove(projectId, aid),
        { projectId: seededA.projectId, aid: assetId }
      );
      assert.equal(removeRes.ok, false, 'Removing an in-use / streaming model asset must be rejected');

      // Switch to Project B -> AssetStreamRegistry drains streams and lock file is released
      await page.getByRole('button', { name: '返回场景列表' }).first().click();
      await page.getByRole('button', { name: /返回项目工作台/ }).first().waitFor({ state: 'visible', timeout: 6_000 });
      await page.getByRole('button', { name: /返回项目工作台/ }).first().click();
      await page.getByRole('button', { name: '打开项目' }).first().waitFor({ state: 'visible', timeout: 6_000 });
      await openProjectAndEnterEditor(studio, projectB);

      // Immediately deleting Project A on Windows NTFS proves zero leaked open file handles
      await removeTempDir(projectA);
      projectA = null;

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectA) await removeTempDir(projectA);
      if (projectB) await removeTempDir(projectB);
    }
  });

  it('T5-09 [R2]: All 6 Warehouse categories & 4 facility-infra subTypes validate, render Inspector, and isolate siblings', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-t5-09-');
      const rackAId = crypto.randomUUID();
      const rackBId = crypto.randomUUID();

      const entities = [
        {
          entityId: crypto.randomUUID(),
          name: 'WhRack',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [-6, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 2, 1] },
          parameters: {
            warehouse: {
              category: 'rack-storage',
              code: 'RACK-S01',
              rows: 2,
              bays: 6,
              levels: 4,
              maxLoadKg: 1200,
              occupancyPct: 58,
              tempZone: 'ambient',
              status: 'active'
            }
          },
          components: {}
        },
        {
          entityId: crypto.randomUUID(),
          name: 'WhConv',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [-4, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [2, 0.5, 1] },
          parameters: {
            warehouse: {
              category: 'conveyor-sorter',
              code: 'CONV-01',
              speedMps: 1.5,
              direction: 'forward',
              widthMm: 800,
              loadPct: 45,
              status: 'running'
            }
          },
          components: {}
        },
        {
          entityId: crypto.randomUUID(),
          name: 'WhAgv',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [-2, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
          parameters: {
            warehouse: {
              category: 'robot-agv',
              code: 'ARM-01',
              stationCode: 'ST-01',
              mode: 'agv-track',
              payloadKg: 50,
              cycleSec: 6,
              status: 'running'
            }
          },
          components: {}
        },
        {
          entityId: crypto.randomUUID(),
          name: 'WhGate',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [0, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 2, 0.4] },
          parameters: {
            warehouse: {
              category: 'sensor-gate',
              code: 'GATE-01',
              gateType: 'barcode',
              direction: 'inbound',
              itemsPerMin: 60,
              alarmThreshold: 90,
              status: 'online'
            }
          },
          components: {}
        },
        {
          entityId: crypto.randomUUID(),
          name: 'WhCargo',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [2, 0.4, 0], rotationQuaternion: [0, 0, 0, 1], scale: [0.8, 0.8, 0.8] },
          parameters: {
            warehouse: {
              category: 'cargo-unit',
              sku: 'SKU-01',
              cargoName: '标准货箱',
              weightKg: 25,
              quantity: 2,
              storageType: 'carton',
              flowStatus: 'stored'
            }
          },
          components: {}
        },
        {
          entityId: crypto.randomUUID(),
          name: 'InfraBuilding',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [4, 1.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [2, 3, 2] },
          parameters: {
            warehouse: {
              category: 'facility-infra',
              subType: 'building',
              code: 'BLDG-01',
              status: 'normal',
              area: 4800,
              fireRating: 'class-b',
              targetTemp: 22
            }
          },
          components: {}
        },
        {
          entityId: crypto.randomUUID(),
          name: 'InfraTank',
          kind: 'cylinder',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [6, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 2, 1] },
          parameters: {
            warehouse: {
              category: 'facility-infra',
              subType: 'tank',
              code: 'TANK-01',
              status: 'normal',
              medium: '冷却水',
              capacityM3: 50,
              levelPct: 65,
              pressureLimit: 0.8
            }
          },
          components: {}
        },
        {
          entityId: crypto.randomUUID(),
          name: 'InfraChimney',
          kind: 'cylinder',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [8, 2, 0], rotationQuaternion: [0, 0, 0, 1], scale: [0.6, 4, 0.6] },
          parameters: {
            warehouse: {
              category: 'facility-infra',
              subType: 'chimney',
              code: 'STACK-01',
              status: 'normal',
              medium: '排风',
              emissionType: 'HVAC',
              stackHeightM: 28,
              temperatureC: 45
            }
          },
          components: {}
        },
        {
          entityId: rackAId,
          name: 'InfraRackA',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [10, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [0.8, 2, 1] },
          parameters: {
            warehouse: {
              category: 'facility-infra',
              subType: 'server-rack',
              code: 'RACK-A',
              status: 'normal',
              rackCode: 'DC-A',
              totalU: 42,
              usedU: 20,
              powerKw: 8,
              doorOpenDeg: 0
            }
          },
          components: {}
        },
        {
          entityId: rackBId,
          name: 'InfraRackB',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: { position: [12, 1, 0], rotationQuaternion: [0, 0, 0, 1], scale: [0.8, 2, 1] },
          parameters: {
            warehouse: {
              category: 'facility-infra',
              subType: 'server-rack',
              code: 'RACK-B',
              status: 'normal',
              rackCode: 'DC-B',
              totalU: 42,
              usedU: 20,
              powerKw: 8,
              doorOpenDeg: 0
            }
          },
          components: {}
        }
      ];

      const seeded = await seedWhiteboxProject(projectDir, { entities });
      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      // Verify exclusive fields appear for each of the 6 categories and 4 subTypes
      const checks = [
        ['WhRack', '排数'],
        ['WhConv', '输送速度 (m/s)'],
        ['WhAgv', '额定负载 (kg)'],
        ['WhGate', '门禁类型'],
        ['WhCargo', 'SKU'],
        ['InfraBuilding', '建筑面积 (㎡)'],
        ['InfraTank', '容积 (m³)'],
        ['InfraChimney', '烟囱高度 (m)'],
        ['InfraRackA', '已用机位']
      ];
      for (const [entityName, expectedFieldLabel] of checks) {
        await page.locator(`.tree-name:has-text("${entityName}")`).click();
        await page.locator('.warehouse-inspector').getByText(expectedFieldLabel, { exact: false }).first().waitFor({ state: 'visible', timeout: 5_000 });
      }

      // Attempt invalid usedU > totalU (50 > 42) on InfraRackA -> must be rejected/clamped without writing 50
      const usedInput = page.locator('input[aria-label="已用机位"]').first();
      await usedInput.fill('50');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(200);
      assert.ok(Number(await usedInput.inputValue()) <= 42, 'usedU must not persist above totalU (42)');

      // Update doorOpenDeg on InfraRackA & verify InfraRackB remains isolated at 0 after save
      const doorInput = page.locator('input[aria-label*="doorOpenDeg"], input[aria-label*="柜门开合角"]').first();
      await doorInput.fill('90');
      await page.keyboard.press('Enter');
      await page.locator('.scene-toolbar button:has-text("保存")').click();
      await page.waitForFunction(
        () => Boolean(Array.from(document.querySelectorAll('.scene-toolbar button')).find((b) => b.textContent?.includes('保存'))?.hasAttribute('disabled')),
        undefined,
        { timeout: 6_000 }
      );

      const savedScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', seeded.sceneId, 'scene.json'), 'utf8')
      );
      const savedRackA = savedScene.entities.find((/** @type {any} */ e) => e.entityId === rackAId);
      const savedRackB = savedScene.entities.find((/** @type {any} */ e) => e.entityId === rackBId);
      assert.equal(savedRackA.parameters.warehouse.doorOpenDeg, 90);
      assert.equal(savedRackB.parameters.warehouse.doorOpenDeg, 0);

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  // Note: Mutual cyclic rule termination & <= 64 rule budget is covered in C-T2-04 (area-c-r3-boundaries.test.mjs).
  it('T5-10 [R3]: StackedAreaChart null-gap honesty and all 7 3D actions execute cleanly', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-t5-10-');
      const boxId = crypto.randomUUID();
      const folderId = crypto.randomUUID();
      const regionId = crypto.randomUUID();
      const patrolId = crypto.randomUUID();

      const sourceId = crypto.randomUUID();
      const stackedQueryId = crypto.randomUUID();
      const stackedWidgetId = crypto.randomUUID();
      const actionBtnId = crypto.randomUUID();

      const dash = createMinimalValidDashboard({
        name: 'T5-10 Dashboard',
        sources: [{ id: sourceId, name: 'StaticSource', kind: 'static' }],
        queries: [
          {
            id: stackedQueryId,
            name: 'StackedNullGap',
            sourceId,
            shape: 'series',
            mode: 'static',
            staticValue: [
              { id: 's1', label: '通道A', data: [{ label: '10:00', value: 10 }, { label: '10:05', value: null }, { label: '10:10', value: 20 }] },
              { id: 's2', label: '通道B', data: [{ label: '10:00', value: 5 }, { label: '10:05', value: 15 }, { label: '10:10', value: 10 }] }
            ]
          }
        ],
        widgets: [
          {
            id: stackedWidgetId,
            type: 'multi-series-chart',
            variant: 'stacked-area',
            componentVersion: 1,
            name: '堆叠空缺验证图',
            layout: { x: 20, y: 20, width: 480, height: 420, zIndex: 1, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '堆叠空缺验证图' },
            styleOverrides: {},
            bindings: { series: { queryId: stackedQueryId } }
          },
          {
            id: actionBtnId,
            type: 'dashboard-button',
            variant: 'default',
            componentVersion: 1,
            name: '执行全量3D联动',
            layout: { x: 520, y: 20, width: 220, height: 60, zIndex: 2, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { label: '执行全量3D联动', disabled: false },
            styleOverrides: {},
            bindings: {}
          }
        ],
        rules: [
          {
            id: crypto.randomUUID(),
            sourceWidgetId: actionBtnId,
            enabled: true,
            event: 'click',
            actions: [
              { type: 'focusEntity', entityId: boxId },
              { type: 'switchRegionView', regionId },
              { type: 'setLayerVisibility', folderId, visible: false },
              { type: 'controlPatrol', command: 'seek', progress: 0.5 },
              { type: 'highlightEntity', entityId: boxId, level: 'warning' },
              { type: 'seekTime', timeUtcMs: Date.now() },
              { type: 'controlSimulation', command: 'start' }
            ]
          }
        ]
      });

      await seedWhiteboxProject(projectDir, {
        folders: [{ folderId, name: '图层A', parentFolderId: null, visible: true, locked: false }],
        entities: [
          {
            entityId: boxId,
            name: 'TargetBox',
            kind: 'box',
            folderId,
            visible: true,
            locked: false,
            transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: {},
            components: {}
          },
          {
            entityId: patrolId,
            name: 'PatrolPath',
            kind: 'patrol-route',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [1, 1, 1] },
            parameters: {
              loop: true,
              waypoints: [
                { waypointId: crypto.randomUUID(), position: [5, 4, 5], target: [0, 0, 0], durationSeconds: 2 },
                { waypointId: crypto.randomUUID(), position: [-5, 4, 5], target: [0, 0, 0], durationSeconds: 2 }
              ]
            },
            components: {}
          }
        ],
        regionViews: [
          {
            id: regionId,
            name: '全景区',
            camera: { projection: 'perspective', position: [6, 5, 6], target: [0, 0, 0], fov: 50, zoom: 1 }
          }
        ],
        dashboards: [dash]
      });

      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);
      await page.locator('.scene-toolbar').getByRole('button', { name: '运行预览' }).click();
      await page.locator('.scene-toolbar').getByRole('button', { name: '退出预览' }).waitFor({ state: 'visible', timeout: 8_000 });
      const modeGroup = page.locator('[aria-label="大屏联动模式"]').first();
      await modeGroup.waitFor({ state: 'visible', timeout: 8_000 });
      await modeGroup.getByText('HUD', { exact: true }).click();
      await page.locator('.td-surface').first().waitFor({ state: 'visible', timeout: 8_000 });

      // Verify StackedAreaChart disconnects across null gap, stops stacking upper series (4 markers, 0 polygons), and shows '缺失' in DataTable
      const chartCard = page.locator('.td-surface').getByText('堆叠空缺验证图').first();
      await chartCard.waitFor({ state: 'visible', timeout: 6_000 });
      const svgStats = await page.locator('.td-surface svg.td-ext-svg').first().evaluate((svg) => ({
        polygons: svg.querySelectorAll('polygon').length,
        points: svg.querySelectorAll('circle.td-ext-point').length
      }));
      assert.equal(svgStats.polygons, 0, `Expected 0 stacked polygons across null midpoint, got ${svgStats.polygons}`);
      assert.equal(svgStats.points, 4, `Expected upper series to stop accumulating at null gap (4 markers total), got ${svgStats.points}`);
      await page.locator('.td-surface details.td-ext-table summary').first().evaluate((el) => /** @type {HTMLElement} */ (el).click());
      await page.locator('.td-surface details.td-ext-table table').first().waitFor({ state: 'visible', timeout: 5_000 });
      const tableText = await page.locator('.td-surface details.td-ext-table').first().innerText();
      assert.match(tableText, /缺失/, 'StackedAreaChart DataTable with null must display 缺失');

      // Execute all 7 3D actions cleanly without runtime errors
      await page.getByRole('button', { name: '执行全量3D联动' }).click();
      await page.waitForTimeout(300);
      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
    }
  });

  it('T5-11 [R4 & Security]: Validator lossless gates & Viewer ZIP compression bomb / future-runtime / received-only guard', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let viewerDir = null;
    /** @type {import('../types.d.ts').ServerHandle | null} */
    let server = null;
    /** @type {import('../types.d.ts').PwBrowser | null} */
    let browser = null;
    try {
      // (1) platform/scene-validator & platform/dashboard-validator adversarial checks
      const precisionBad = await runSceneValidator(
        JSON.stringify(createMinimalValidScene()).replace('"revision":0', '"revision":9007199254740993')
      );
      assert.deepEqual(precisionBad, { ok: false, code: 'INVALID_SCENE' });

      const credRes = await runSceneValidator(createLegacySceneWithEmbeddedCreds());
      assert.deepEqual(credRes, { ok: false, code: 'INVALID_SCENE' });

      const ttlRes = await runSceneValidator(createLegacySceneMissingTtl());
      assert.deepEqual(ttlRes, { ok: false, code: 'INVALID_SCENE' });

      const staticSrcId = crypto.randomUUID();
      const staticRefDash = createMinimalValidDashboard({
        sources: [{ id: staticSrcId, name: 'BadStatic', kind: 'static', referenceId: 'leak-id' }]
      });
      assert.deepEqual(await runDashboardValidator(staticRefDash), { ok: false, code: 'UNSUPPORTED_DASHBOARD' });

      const simBtnId = crypto.randomUUID();
      const simRuleDash = createMinimalValidDashboard({
        widgets: [
          {
            id: simBtnId,
            type: 'dashboard-button',
            variant: 'default',
            componentVersion: 1,
            name: 'SimBtn',
            layout: { x: 0, y: 0, width: 120, height: 40, zIndex: 1, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { label: 'Start', disabled: false },
            styleOverrides: {},
            bindings: {}
          }
        ],
        rules: [
          {
            id: crypto.randomUUID(),
            sourceWidgetId: simBtnId,
            enabled: true,
            event: 'click',
            actions: [{ type: 'controlSimulation', command: 'start' }]
          }
        ]
      });
      assert.deepEqual(await runDashboardValidator(simRuleDash), { ok: false, code: 'UNSUPPORTED_DASHBOARD' });

      // (2) Standalone Viewer ZIP security checks: future minViewerRuntime & compressed >100:1 bomb
      viewerDir = await createTempNtfsDir('twin-t5-11-viewer-');
      const projectId = crypto.randomUUID();
      const sceneId = crypto.randomUUID();
      await createViewerExportDir(viewerDir, {
        projectId,
        scenes: [{ name: 'SecurityScene', scene: createMinimalValidScene({ projectId, sceneId }) }]
      });

      const runtimeVer = Number(await getExpectedViewerRuntimeVersion());
      const futureZip = createHistoryZip(
        createHistoryBundleEntries({
          projectId,
          sceneId,
          minViewerRuntime: runtimeVer + 1
        })
      );

      const futureZipPath = path.join(viewerDir, 'future-runtime.zip');
      await fsPromises.writeFile(futureZipPath, futureZip);

      // Build an actual >100:1 deflate ZIP bomb (1 MiB compressible payload)
      const bombEntries = createHistoryBundleEntries({
        projectId,
        sceneId,
        checkpoints: ['0'.repeat(1024 * 1024)]
      });
      const bombZip = createHistoryZip(bombEntries, { level: 9 });
      assert.ok(
        Buffer.byteLength(bombEntries['checkpoints.json'], 'utf8') / bombZip.byteLength > 100,
        'Expected generated ZIP bomb compression ratio to exceed 100:1'
      );
      const bombZipPath = path.join(viewerDir, 'bomb-ratio.zip');
      await fsPromises.writeFile(bombZipPath, bombZip);

      server = await startStaticServer(viewerDir);
      const pw = await loadPlaywright();
      browser = await launchBrowser(pw, { headless: true });
      const page = await browser.newPage();
      /** @type {string[]} */
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));

      await page.goto(server.url, { waitUntil: 'domcontentloaded' });
      await assertWebGL2Active(page, 'canvas');

      await page.locator('#history-file').setInputFiles(futureZipPath);
      await page.locator('#message.error').waitFor({ state: 'visible', timeout: 6_000 });
      const errText = await page.locator('#message').innerText();
      assert.match(errText, /版本|升级|Viewer|兼容/, `Expected future minViewerRuntime rejection, got: ${errText}`);

      // Wait until Viewer finishes previous load error handling, then upload >100:1 ZIP bomb
      await page.locator('#choose-history:not([disabled])').waitFor({ state: 'visible', timeout: 6_000 });
      await page.locator('#history-file').setInputFiles(bombZipPath);
      await page.locator('#message.error').waitFor({ state: 'visible', timeout: 6_000 });
      const bombErrText = await page.locator('#message').innerText();
      assert.match(bombErrText, /文件过大|压缩比例过高/, `Expected >100:1 ZIP bomb rejection, got: ${bombErrText}`);
      assert.equal(pageErrors.length, 0, `Unexpected Viewer pageerrors: ${pageErrors.join('; ')}`);
    } finally {
      if (browser) await browser.close();
      if (server) await server.close();
      if (viewerDir) await removeTempDir(viewerDir);
    }
  });

  it('T5-12 [R5 & Viewer Parity]: bakeSourceFingerprint invariance across all R5 visual tweaks & WebGL context recovery parity', { timeout: 60_000 }, async () => {
    /** @type {string | null} */
    let projectDir = null;
    /** @type {string | null} */
    let workDir = null;
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      projectDir = await createTempNtfsDir('twin-t5-12-');
      workDir = await createTempNtfsDir('twin-t5-12-fp-');
      const seeded = await seedWhiteboxProject(projectDir, {
        entities: [
          {
            entityId: crypto.randomUUID(),
            name: 'BakedFloor',
            kind: 'box',
            folderId: null,
            visible: true,
            locked: false,
            transform: { position: [0, 0, 0], rotationQuaternion: [0, 0, 0, 1], scale: [20, 0.2, 20] },
            parameters: { width: 1, height: 1, depth: 1, color: '#99aab5' },
            components: {}
          }
        ],
        lighting: {
          ambientIntensity: 0.8,
          sceneLightsEnabled: true,
          shadows: true,
          exposure: 1,
          preset: 'default',
          toneMapping: 'aces',
          shadowQuality: 'high',
          defaultIbl: true,
          groundStyle: 'grid',
          bloom: { enabled: false, strength: 0.35, radius: 0.4, threshold: 0.9 },
          rules: [],
          overrides: [],
          bake: {}
        }
      });

      const sceneBefore = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', seeded.sceneId, 'scene.json'), 'utf8')
      );

      studio = await launchTwinStudio();
      const { page, errors } = studio;
      await openProjectAndEnterEditor(studio, projectDir);

      // (1) Toggle display-only R5 controls (toneMapping -> AgX, groundStyle -> concrete, bloom -> ON) and save
      const lightingTab = page.getByRole('tab', { name: /光照与视觉|光照与烘焙|光照/ }).first();
      if (!(await lightingTab.isVisible().catch(() => false))) {
        await page.locator('.scene-toolbar').getByRole('button', { name: /场景设置|视觉与环境|环境与光照/ }).first().click();
      }
      if (await lightingTab.isVisible().catch(() => false)) {
        await lightingTab.click();
      }
      await pickSelectOption(page, page.locator('[aria-label*="色调映射"]').first(), /AgX/i);
      await pickSelectOption(page, page.locator('[aria-label*="地面样式"]').first(), /混凝土地面/);
      const bloomSwitch = page.locator('[aria-label*="泛光"], [aria-label*="Bloom"]').first();
      await bloomSwitch.waitFor({ state: 'visible', timeout: 5_000 });
      if ((await bloomSwitch.getAttribute('aria-checked')) !== 'true') {
        await bloomSwitch.click();
      }
      await page.locator('.scene-toolbar button:has-text("保存")').click();
      await page.waitForFunction(
        () => Boolean(Array.from(document.querySelectorAll('.scene-toolbar button')).find((b) => b.textContent?.includes('保存'))?.hasAttribute('disabled')),
        undefined,
        { timeout: 6_000 }
      );

      const savedDisplayOnly = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', seeded.sceneId, 'scene.json'), 'utf8')
      );
      assert.equal(savedDisplayOnly.lighting.toneMapping, 'agx');
      assert.equal(savedDisplayOnly.lighting.groundStyle, 'concrete');
      assert.equal(savedDisplayOnly.lighting.bloom?.enabled, true);

      // Verify bakeSourceFingerprint in src/shared/bake.ts is strictly invariant to display-only R5 visual tweaks
      const fpEntry = path.join(workDir, 'fp.ts');
      const fpOut = path.join(workDir, 'fp.cjs');
      await fsPromises.writeFile(
        fpEntry,
        `import { bakeSourceFingerprint } from ${JSON.stringify(path.join(REPO_ROOT, 'src/shared/bake.ts'))}; export { bakeSourceFingerprint };`,
        'utf8'
      );
      const { build } = await import('vite');
      await build({
        configFile: false,
        logLevel: 'silent',
        ssr: { noExternal: true },
        build: {
          ssr: fpEntry,
          target: 'node22',
          outDir: workDir,
          emptyOutDir: false,
          minify: false,
          rollupOptions: {
            output: { format: 'cjs', entryFileNames: 'fp.cjs', inlineDynamicImports: true }
          }
        }
      });
      const { bakeSourceFingerprint } = require(fpOut);
      assert.equal(
        bakeSourceFingerprint(sceneBefore, []),
        bakeSourceFingerprint(savedDisplayOnly, []),
        'Display-only R5 toneMapping/groundStyle/bloom tweaks must NOT alter bakeSourceFingerprint'
      );

      // (2) Also apply cyber-night visual preset and verify persistence + WebGL context recovery
      await openVisualsAndSavePreset(page, /夜视数字孪生|cyber-night/i);
      const savedPresetScene = JSON.parse(
        await fsPromises.readFile(path.join(projectDir, 'scenes', seeded.sceneId, 'scene.json'), 'utf8')
      );
      assert.equal(savedPresetScene.lighting.preset, 'cyber-night');
      assert.equal(savedPresetScene.lighting.bloom?.enabled, true);

      // Simulate WebGL context loss & restore -> visual settings preserved, canvas renders cleanly
      const ctxAction = await page.evaluate(() => {
        const canvas = document.querySelector('.scene-canvas canvas');
        if (!(canvas instanceof HTMLCanvasElement)) return { supported: false };
        const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
        const ext = gl?.getExtension('WEBGL_lose_context');
        if (!ext) return { supported: false };
        ext.loseContext();
        setTimeout(() => ext.restoreContext(), 120);
        return { supported: true };
      });
      if (ctxAction.supported) {
        await page.waitForTimeout(500);
        await assertWebGL2Active(page, '.scene-canvas canvas');
        await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');
      }

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      if (projectDir) await removeTempDir(projectDir);
      if (workDir) await removeTempDir(workDir);
    }
  });
});
