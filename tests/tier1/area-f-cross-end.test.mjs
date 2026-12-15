import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertCanvasRenderedNonBlank,
  assertNoRuntimeErrors,
  assertWebGL2Active
} from '../helpers/assertions.mjs';
import {
  createMinimalValidDashboard,
  createMinimalValidScene,
  createTempNtfsDir,
  createViewerExportDir,
  DASHBOARD_THEME_IDS,
  getExpectedViewerRuntimeVersion,
  removeTempDir
} from '../helpers/fixtures.mjs';
import { launchBrowser, loadPlaywright } from '../helpers/playwright.mjs';
import { startPreviewServer, startStaticServer } from '../helpers/servers.mjs';
import {
  buildPlatformValidators,
  runDashboardValidator,
  runGoBackendChecks,
  runPlatformWebChecks,
  runRootTypecheck,
  runSceneValidator
} from '../helpers/validators.mjs';

const TESTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_DIR = path.resolve(TESTS_DIR, '..');

describe('Area F Tier 1: Cross-End Contracts, Preview, Viewer & Platform Gates', () => {
  it('F-T1-01: Full build, typecheck, validator bundle, platform/web, and Go backend gates pass', { timeout: 240_000 }, async () => {
    await runRootTypecheck();
    await buildPlatformValidators();
    await runPlatformWebChecks({ includeBuild: true });
    await runGoBackendChecks({ includeBuild: true });

    const requiredArtifacts = [
      'out/main/index.js',
      'out/main/history-worker.js',
      'out/main/dxf-validator.js',
      'out/preload/index.js',
      'out/renderer/index.html',
      'out/viewer/index.html',
      'platform/scene-validator/dist/validator.cjs',
      'platform/dashboard-validator/dist/validator.cjs',
      'platform/web/dist/index.html'
    ];
    for (const rel of requiredArtifacts) {
      assert.ok(
        fs.existsSync(path.join(ROOT_DIR, rel)),
        `Expected built artifact to exist: ${rel}`
      );
    }

    const expectedRuntimeVersion = getExpectedViewerRuntimeVersion();
    for (const htmlRel of ['src/viewer/index.html', 'out/viewer/index.html']) {
      const html = fs.readFileSync(path.join(ROOT_DIR, htmlRel), 'utf8');
      const metaTagMatch = /<meta\b[^>]*\bname=["']twin-viewer-runtime["'][^>]*>/i.exec(html);
      assert.ok(metaTagMatch, `Expected twin-viewer-runtime meta tag in ${htmlRel}`);
      const contentMatch = /\bcontent=["']([^"']+)["']/i.exec(metaTagMatch[0]);
      assert.equal(
        contentMatch?.[1],
        expectedRuntimeVersion,
        `Expected ${htmlRel} twin-viewer-runtime to match VIEWER_RUNTIME_VERSION (${expectedRuntimeVersion})`
      );
    }
  });

  it('F-T1-02: platform/scene-validator accepts minimal valid SceneDocument with box primitive and regionViews', async () => {
    const regionId = '11111111-1111-4111-8111-111111111111';
    const boxId = '22222222-2222-4222-8222-222222222222';
    const scene = createMinimalValidScene({
      entities: [
        {
          entityId: boxId,
          name: 'Validation Box',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: {
            position: [0, 0.5, 0],
            rotationQuaternion: [0, 0, 0, 1],
            scale: [1, 1, 1]
          },
          parameters: {},
          components: {}
        }
      ],
      regionViews: [
        {
          id: regionId,
          name: 'Entrance View',
          camera: {
            projection: 'perspective',
            position: [12, 8, 12],
            target: [0, 0, 0],
            fov: 50,
            zoom: 1
          }
        }
      ]
    });

    const res = await runSceneValidator(scene);
    assert.equal(res.ok, true, `Expected scene-validator ok=true, got ${JSON.stringify(res)}`);
    assert.ok(res.document);
    assert.equal(res.document.sceneId, scene.sceneId);
    assert.equal(/** @type {any[]} */ (res.document.entities).length, 1);
    assert.equal(/** @type {any[]} */ (res.document.regionViews).length, 1);
  });

  it('F-T1-03: platform/dashboard-validator accepts valid static DashboardDocument across all 9 themes', async () => {
    const sourceId = '11111111-1111-4111-8111-111111111111';
    const scalarQueryId = '22222222-2222-4222-8222-222222222221';
    const seriesQueryId = '22222222-2222-4222-8222-222222222222';
    const rowsQueryId = '22222222-2222-4222-8222-222222222223';

    for (const themeId of DASHBOARD_THEME_IDS) {
      const doc = createMinimalValidDashboard({
        themeId,
        name: `Static ${themeId}`,
        sources: [{ id: sourceId, name: 'Static Source', kind: 'static' }],
        queries: [
          {
            id: scalarQueryId,
            name: 'KPI Value',
            sourceId,
            shape: 'scalar',
            mode: 'static',
            staticValue: 42
          },
          {
            id: seriesQueryId,
            name: 'Trend Series',
            sourceId,
            shape: 'series',
            mode: 'static',
            staticValue: [{ label: 'T1', value: 10 }]
          },
          {
            id: rowsQueryId,
            name: 'Alarm Rows',
            sourceId,
            shape: 'rows',
            mode: 'static',
            staticValue: [{ id: 'a1', title: 'Normal', time: '12:00', status: 'info' }]
          }
        ],
        widgets: [
          {
            id: '33333333-3333-4333-8333-333333333331',
            type: 'metric-card',
            variant: 'default',
            componentVersion: 1,
            name: 'Metric Card',
            layout: { x: 24, y: 24, width: 320, height: 180, zIndex: 1, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '在线设备', unit: '台', description: '', value: null, state: 'ready', error: '' },
            styleOverrides: {},
            bindings: { value: { queryId: scalarQueryId } }
          },
          {
            id: '33333333-3333-4333-8333-333333333332',
            type: 'trend-chart',
            variant: 'single',
            componentVersion: 1,
            name: 'Trend Chart',
            layout: { x: 368, y: 24, width: 640, height: 320, zIndex: 2, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '吞吐趋势', unit: '件/分', description: '', state: 'ready', error: '' },
            styleOverrides: {},
            bindings: { data: { queryId: seriesQueryId } }
          },
          {
            id: '33333333-3333-4333-8333-333333333333',
            type: 'alarm-list',
            variant: 'default',
            componentVersion: 1,
            name: 'Alarm List',
            layout: { x: 24, y: 240, width: 320, height: 320, zIndex: 3, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '告警列表', state: 'ready', error: '' },
            styleOverrides: {},
            bindings: { items: { queryId: rowsQueryId } }
          }
        ]
      });

      const res = await runDashboardValidator(doc);
      assert.equal(res.ok, true, `Expected dashboard-validator ok=true for ${themeId}: ${JSON.stringify(res)}`);
      assert.equal(/** @type {any} */ (res.document).appearance.themeId, themeId);
    }
  });

  it('F-T1-04: Dashboard preview server (5227 config) serves library (63 components, 9 themes) and studio authoring', { timeout: 90_000 }, async () => {
    const server = await startPreviewServer();
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);
    /** @type {import('../types.d.ts').RuntimeErrorBag} */
    const errors = { pageErrors: [], consoleErrors: [], webglErrors: [], stderrLines: [] };

    try {
      const rootRes = await fetch(`${server.url}/`, { redirect: 'manual' });
      assert.equal(rootRes.status, 302);
      assert.equal(rootRes.headers.get('location'), '/design/liquid-glass/components.html');

      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.on('pageerror', (err) => errors.pageErrors.push(err?.stack || String(err)));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.consoleErrors.push(msg.text());
      });

      await page.goto(`${server.url}/design/liquid-glass/components.html`, { waitUntil: 'domcontentloaded' });

      const countLoc = page.locator('.td-catalog-count');
      await countLoc.waitFor({ state: 'visible', timeout: 15_000 });
      assert.equal((await countLoc.innerText()).trim(), '显示 63 个组件');

      const searchInput = page.getByPlaceholder('输入名称或编号');
      await searchInput.fill('告警');
      const filteredText = (await countLoc.innerText()).trim();
      assert.notEqual(filteredText, '显示 63 个组件');
      assert.match(filteredText, /^显示 [1-9]\d* 个组件$/);
      await searchInput.fill('');
      assert.equal((await countLoc.innerText()).trim(), '显示 63 个组件');

      for (const themeId of DASHBOARD_THEME_IDS) {
        await page.locator(`[data-theme-option="${themeId}"]`).click();
        const activeTheme = await page.locator('.td-surface').first().getAttribute('data-dashboard-theme');
        assert.equal(activeTheme, themeId);
      }

      // Switch to Studio authoring view
      await page.getByRole('button', { name: '大屏编辑' }).click();
      await page.getByLabel('新建大屏名称').fill('E2E跨端大屏');
      await page.getByRole('button', { name: '新建' }).click();

      const firstCatalogBtn = page.locator('.dw-catalog-item').first();
      await firstCatalogBtn.waitFor({ state: 'visible', timeout: 10_000 });
      await firstCatalogBtn.click();

      assert.ok((await page.locator('.dw-layer-item').count()) >= 1, 'Expected widget added to studio layers');

      // Switch theme inside workspace
      await page.locator('.dw-theme [data-theme-option="obsidian"]').click();
      assert.equal(
        await page.locator('.dw-surface').first().getAttribute('data-dashboard-theme'),
        'obsidian'
      );

      // Author an interaction rule in Inspector
      const inspector = page.locator('aside[aria-label="组件属性检查器"]');
      await inspector.waitFor({ state: 'visible', timeout: 10_000 });
      await inspector.getByRole('button', { name: '新建规则' }).click();
      await inspector.getByRole('button', { name: '应用规则' }).click();
      await inspector.getByText(/规则 1/).waitFor({ state: 'visible', timeout: 5_000 });

      await assertNoRuntimeErrors(errors, page);
    } finally {
      await browser.close();
      await server.close();
    }
  });

  it('F-T1-05: Standalone Viewer renders WebGL2, switches scenes/views/themes, and toggles patrol', { timeout: 90_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-viewer-t1-');
    const projectId = '11111111-1111-4111-8111-111111111111';
    const scene1Id = '22222222-2222-4222-8222-222222222201';
    const scene2Id = '22222222-2222-4222-8222-222222222202';
    const regionId = '33333333-3333-4333-8333-333333333301';

    const scene1 = createMinimalValidScene({
      projectId,
      sceneId: scene1Id,
      entities: [
        {
          entityId: '44444444-4444-4444-8444-444444444401',
          name: 'Hero Box',
          kind: 'box',
          folderId: null,
          visible: true,
          locked: false,
          transform: {
            position: [0, 0.5, 0],
            rotationQuaternion: [0, 0, 0, 1],
            scale: [2, 2, 2]
          },
          parameters: {},
          components: {}
        },
        {
          entityId: '44444444-4444-4444-8444-444444444402',
          name: 'Aisle Patrol',
          kind: 'patrol-route',
          folderId: null,
          visible: true,
          locked: false,
          transform: {
            position: [0, 0, 0],
            rotationQuaternion: [0, 0, 0, 1],
            scale: [1, 1, 1]
          },
          parameters: {
            loop: true,
            waypoints: [
              {
                waypointId: '55555555-5555-4555-8555-555555555501',
                position: [10, 6, 10],
                target: [0, 0, 0],
                durationSeconds: 2
              },
              {
                waypointId: '55555555-5555-4555-8555-555555555502',
                position: [-10, 6, 10],
                target: [0, 0, 0],
                durationSeconds: 2
              }
            ]
          },
          components: {}
        }
      ],
      regionViews: [
        {
          id: regionId,
          name: 'A区全景',
          camera: {
            projection: 'perspective',
            position: [8, 5, 8],
            target: [0, 0, 0],
            fov: 50,
            zoom: 1
          }
        }
      ]
    });

    const scene2 = createMinimalValidScene({
      projectId,
      sceneId: scene2Id,
      entities: [
        {
          entityId: '44444444-4444-4444-8444-444444444403',
          name: 'Yard Sphere',
          kind: 'sphere',
          folderId: null,
          visible: true,
          locked: false,
          transform: {
            position: [0, 1, 0],
            rotationQuaternion: [0, 0, 0, 1],
            scale: [2, 2, 2]
          },
          parameters: {},
          components: {}
        }
      ]
    });

    await createViewerExportDir(tmpDir, {
      projectId,
      projectName: 'Cross-End Viewer Project',
      entrySceneId: scene1Id,
      scenes: [
        { name: '主仓区场景', scene: scene1 },
        { name: '外场堆场场景', scene: scene2 }
      ]
    });

    const server = await startStaticServer(tmpDir);
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);
    /** @type {import('../types.d.ts').RuntimeErrorBag} */
    const errors = { pageErrors: [], consoleErrors: [], webglErrors: [], stderrLines: [] };

    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      page.on('pageerror', (err) => errors.pageErrors.push(err?.stack || String(err)));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.consoleErrors.push(msg.text());
        if (/(?:webgl|shader|glsl|context\s*lost)/i.test(msg.text()) && msg.type() === 'error') {
          errors.webglErrors.push(msg.text());
        }
      });

      await page.goto(`${server.url}/index.html`, { waitUntil: 'domcontentloaded' });

      const runtimeVersion = await page.locator('meta[name="twin-viewer-runtime"]').getAttribute('content');
      assert.equal(runtimeVersion, getExpectedViewerRuntimeVersion());

      await page.waitForFunction(() => {
        const loading = document.querySelector('#loading');
        const select = document.querySelector('#scene-select');
        return Boolean(
          loading &&
            loading.hasAttribute('hidden') &&
            select instanceof HTMLSelectElement &&
            !select.disabled
        );
      }, undefined, { timeout: 20_000 });

      await assertWebGL2Active(page, '#viewport canvas');
      await assertCanvasRenderedNonBlank(page, '#viewport canvas');

      // Standard view & Region view switching
      await page.locator('#standard-view').selectOption('top');
      assert.equal(await page.locator('#standard-view').inputValue(), 'top');
      await page.locator('#region-select').selectOption(regionId);
      assert.equal(await page.locator('#region-select').inputValue(), regionId);

      // Theme toggle (light <-> dark)
      await page.locator('#theme-toggle').click();
      assert.equal(
        await page.evaluate(() => document.documentElement.dataset.theme),
        'dark'
      );
      await page.locator('#theme-toggle').click();
      assert.equal(
        await page.evaluate(() => document.documentElement.dataset.theme),
        'light'
      );

      // Patrol toggle
      const patrolToggle = page.locator('#patrol-toggle');
      await patrolToggle.waitFor({ state: 'visible', timeout: 10_000 });
      assert.equal((await patrolToggle.innerText()).trim(), '开始巡检');
      await patrolToggle.click();
      assert.equal((await patrolToggle.innerText()).trim(), '停止巡检');
      await patrolToggle.click();
      assert.equal((await patrolToggle.innerText()).trim(), '开始巡检');

      // Scene switch
      await page.locator('#scene-select').selectOption(scene2Id);
      await page.waitForFunction(
        (expected) => document.querySelector('#detail-scene')?.textContent === expected &&
          document.querySelector('#loading')?.hasAttribute('hidden') === true,
        '外场堆场场景',
        { timeout: 20_000 }
      );
      await assertCanvasRenderedNonBlank(page, '#viewport canvas');

      await assertNoRuntimeErrors(errors, page);
    } finally {
      await browser.close();
      await server.close();
      await removeTempDir(tmpDir);
    }
  });
});
