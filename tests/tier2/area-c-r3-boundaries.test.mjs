import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import {
  assertCanvasRenderedNonBlank,
  assertNoFakeCampusDefaults,
  assertNoRuntimeErrors,
  assertWebGL2Active
} from '../helpers/assertions.mjs';
import { launchTwinStudio } from '../helpers/electron.mjs';
import {
  createMinimalValidDashboard,
  createMinimalValidScene,
  createTempNtfsDir,
  removeTempDir
} from '../helpers/fixtures.mjs';
import { launchBrowser, loadPlaywright } from '../helpers/playwright.mjs';
import { startPreviewServer } from '../helpers/servers.mjs';
import { runDashboardValidator } from '../helpers/validators.mjs';

const PREVIEW_STORAGE_KEY = 'twin-studio.dashboard-workspace-preview.v1';
const PREVIEW_PROJECT_ID = 'b01ed4f0-118d-4f00-b5f0-bac99385a07d';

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
        name: 'Area C Project',
        revision: 0,
        defaultSceneId: sceneId,
        assetManifest: 'assets/manifest.json',
        scenes: [{ sceneId, name: 'Real Scene', path: relScene, order: 0 }]
      },
      null,
      2
    ),
    'utf8'
  );
}

/**
 * Attach pageerror & console error collectors to a Playwright browser page.
 * @param {import('../types.d.ts').PwPage} page
 */
function trackPageErrors(page) {
  /** @type {string[]} */
  const pageErrors = [];
  /** @type {string[]} */
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err?.stack || String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  return { pageErrors, consoleErrors };
}

/**
 * Decode PNG RGBA pixels and compute the fraction of changed pixels between two same-sized screenshots.
 * @param {Buffer} pngA
 * @param {Buffer} pngB
 */
function pngDiffRatio(pngA, pngB) {
  /** @param {Buffer} png */
  const decodeRgba = (png) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let offset = 8;
    let width = 0;
    let height = 0;
    let colorType = 6;
    while (offset + 8 <= png.length) {
      const len = png.readUInt32BE(offset);
      const type = png.subarray(offset + 4, offset + 8).toString('ascii');
      if (type === 'IHDR') {
        width = png.readUInt32BE(offset + 8);
        height = png.readUInt32BE(offset + 12);
        colorType = png[offset + 17];
      } else if (type === 'IDAT') {
        chunks.push(png.subarray(offset + 8, offset + 8 + len));
      } else if (type === 'IEND') {
        break;
      }
      offset += 12 + len;
    }
    const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
    const raw = zlib.inflateSync(Buffer.concat(chunks));
    const stride = width * channels;
    const unpacked = Buffer.alloc(height * stride);
    for (let y = 0; y < height; y += 1) {
      const filter = raw[y * (stride + 1)];
      const src = y * (stride + 1) + 1;
      const dst = y * stride;
      for (let x = 0; x < stride; x += 1) {
        const val = raw[src + x];
        const left = x >= channels ? unpacked[dst + x - channels] : 0;
        const up = y > 0 ? unpacked[dst - stride + x] : 0;
        const upLeft = y > 0 && x >= channels ? unpacked[dst - stride + x - channels] : 0;
        let recon = val;
        if (filter === 1) recon = (val + left) & 0xff;
        else if (filter === 2) recon = (val + up) & 0xff;
        else if (filter === 3) recon = (val + ((left + up) >> 1)) & 0xff;
        else if (filter === 4) {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          recon = (val + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)) & 0xff;
        }
        unpacked[dst + x] = recon;
      }
    }
    return { unpacked, channels };
  };
  const a = decodeRgba(pngA);
  const b = decodeRgba(pngB);
  const len = Math.min(a.unpacked.length, b.unpacked.length);
  const step = a.channels;
  if (len === 0 || step === 0) return 0;
  let diff = 0;
  let total = 0;
  for (let i = 0; i + step <= len; i += step) {
    total += 1;
    if (
      Math.abs(a.unpacked[i] - b.unpacked[i]) > 6 ||
      (step >= 3 && Math.abs(a.unpacked[i + 1] - b.unpacked[i + 1]) > 6) ||
      (step >= 3 && Math.abs(a.unpacked[i + 2] - b.unpacked[i + 2]) > 6)
    ) {
      diff += 1;
    }
  }
  return diff / Math.max(1, total);
}

describe('Area C Tier 2: R3 Dashboard <-> 3D Twin Linkage & Data Honesty Boundaries', () => {
  it('C-T2-01: never injects fake campus demo defaults when linked to real Desktop scenes', { timeout: 120_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-c-t2-01-');
    /** @type {import('../types.d.ts').TwinStudioHandle | undefined} */
    let handle;
    try {
      const scene = createMinimalValidScene({
        entities: [
          {
            entityId: crypto.randomUUID(),
            name: '真实仓储托盘A',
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
      await writeDiskProject(tmpDir, scene);

      handle = await launchTwinStudio();
      const { page } = handle;

      await handle.stubOpenDialog([tmpDir]);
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

      // Open Desktop Dashboard workspace (resilient to baseline Modal or M5 non-blocking HUD/Split-Pane)
      await page.getByRole('button', { name: '大屏组件' }).click();
      const editRadio = page.getByText('大屏编辑', { exact: true }).first();
      await editRadio.waitFor({ state: 'visible', timeout: 10_000 });
      await editRadio.click();

      const newDashInput = page.locator('[aria-label="新建大屏名称"]');
      await newDashInput.waitFor({ state: 'visible', timeout: 10_000 });
      await newDashInput.fill('真实场景联动验证');
      await page.getByRole('button', { name: '新建', exact: true }).click();

      const insertSuiteBtn = page.getByRole('button', { name: '+ 三维孪生联动组' });
      await insertSuiteBtn.waitFor({ state: 'visible', timeout: 10_000 });
      await insertSuiteBtn.click();

      await page.getByRole('button', { name: '预览', exact: true }).click();
      await page.locator('[aria-label="大屏预览画布"]').waitFor({ state: 'visible', timeout: 10_000 });

      const workspaceText = await page.locator('.dw-workspace').innerText();
      assert.ok(workspaceText.trim().length > 0, 'Dashboard workspace must render non-empty content');
      assertNoFakeCampusDefaults(workspaceText);
      assert.match(workspaceText, /请选择设备/, 'Device property card must honestly prompt device selection on real scene');
      assert.match(workspaceText, /暂无数据/, 'Unbound alarm/chart widgets must honestly render empty state on real scene');
      assert.match(workspaceText, /真实仓储托盘A/, 'Real scene entity 真实仓储托盘A must appear in linked 3D widget');

      // Save dashboard and close modal/drawer cleanly so handle.close() does not trigger an unsaved-dashboard confirm race
      await page.getByRole('button', { name: '返回编辑' }).click();
      await page.getByRole('button', { name: '保存大屏' }).click();
      await page.locator('.dw-toolbar span:has-text("已保存")').waitFor({ state: 'visible', timeout: 10_000 });
      const dashDialog = page.getByRole('dialog', { name: '大屏组件与编辑' });
      if ((await dashDialog.count()) > 0 && (await dashDialog.isVisible())) {
        await dashDialog.getByRole('button', { name: /^(?:关闭|Close)$/ }).click();
        await dashDialog.waitFor({ state: 'hidden', timeout: 10_000 });
      } else {
        const dashToggleBtn = page.getByRole('button', { name: '大屏组件' }).first();
        if ((await dashToggleBtn.count()) > 0 && (await dashToggleBtn.isVisible())) {
          await dashToggleBtn.click();
        }
      }
      await page.locator('[aria-label="三维场景视口"]').waitFor({ state: 'visible', timeout: 10_000 });

      await assertNoRuntimeErrors(handle.errors, page);
    } finally {
      await handle?.close();
      await removeTempDir(tmpDir);
    }
  });

  it('C-T2-02: never fabricates 0 for null telemetry, disconnected sources, trend gaps, or stacked-area lower gaps', { timeout: 90_000 }, async () => {
    const server = await startPreviewServer();
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);

    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
      const { pageErrors, consoleErrors } = trackPageErrors(page);

      const srcStaticId = crypto.randomUUID();
      const srcMqttId = crypto.randomUUID();
      const qNullScalarId = crypto.randomUUID();
      const qTotalId = crypto.randomUUID();
      const qTrendGapId = crypto.randomUUID();
      const qStackedGapId = crypto.randomUUID();
      const qLiveMqttId = crypto.randomUUID();

      const doc = createMinimalValidDashboard({
        projectId: PREVIEW_PROJECT_ID,
        name: 'Null Honesty Dashboard',
        sources: [
          { id: srcStaticId, name: 'Static Nulls', kind: 'static' },
          { id: srcMqttId, name: 'Disconnected MQTT', kind: 'desktop-mqtt' }
        ],
        queries: [
          { id: qNullScalarId, name: 'NullScalar', sourceId: srcStaticId, shape: 'scalar', mode: 'static', staticValue: null },
          { id: qTotalId, name: 'Total100', sourceId: srcStaticId, shape: 'scalar', mode: 'static', staticValue: 100 },
          {
            id: qTrendGapId,
            name: 'TrendGap',
            sourceId: srcStaticId,
            shape: 'series',
            mode: 'static',
            staticValue: [
              { label: '09:00', value: 10 },
              { label: '10:00', value: null },
              { label: '11:00', value: 20 }
            ]
          },
          {
            id: qStackedGapId,
            name: 'StackedGap',
            sourceId: srcStaticId,
            shape: 'series',
            mode: 'static',
            staticValue: [
              {
                id: 's1',
                label: '下层负荷',
                data: [
                  { label: '09:00', value: 12 },
                  { label: '10:00', value: null },
                  { label: '11:00', value: 18 }
                ]
              },
              {
                id: 's2',
                label: '上层负荷',
                data: [
                  { label: '09:00', value: 10 },
                  { label: '10:00', value: 15 },
                  { label: '11:00', value: 20 }
                ]
              }
            ]
          },
          { id: qLiveMqttId, name: 'LiveMQTT', sourceId: srcMqttId, shape: 'scalar', mode: 'live', params: {} }
        ],
        widgets: [
          {
            id: crypto.randomUUID(),
            type: 'metric-card',
            variant: 'default',
            componentVersion: 1,
            name: 'Null Metric',
            layout: { x: 20, y: 20, width: 320, height: 180, zIndex: 1, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '空值指标', unit: 'kW', description: '', value: null, state: 'empty', error: '' },
            styleOverrides: {},
            bindings: { value: { queryId: qNullScalarId } }
          },
          {
            id: crypto.randomUUID(),
            type: 'progress-gauge',
            variant: 'default',
            componentVersion: 1,
            name: 'Null Progress',
            layout: { x: 360, y: 20, width: 320, height: 220, zIndex: 2, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '空值进度', unit: '%', description: '', value: null, total: 100, state: 'empty', error: '' },
            styleOverrides: {},
            bindings: { value: { queryId: qNullScalarId }, total: { queryId: qTotalId } }
          },
          {
            id: crypto.randomUUID(),
            type: 'trend-chart',
            variant: 'single',
            componentVersion: 1,
            name: 'Gap Trend',
            layout: { x: 20, y: 260, width: 580, height: 320, zIndex: 3, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '断线趋势图', unit: '℃', description: '', state: 'empty', error: '' },
            styleOverrides: {},
            bindings: { data: { queryId: qTrendGapId } }
          },
          {
            id: crypto.randomUUID(),
            type: 'multi-series-chart',
            variant: 'stacked-area',
            componentVersion: 1,
            name: 'Gap Stacked',
            layout: { x: 620, y: 260, width: 620, height: 320, zIndex: 4, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '断层堆叠面积图', unit: 't', description: '', state: 'empty', error: '' },
            styleOverrides: {},
            bindings: { series: { queryId: qStackedGapId } }
          },
          {
            id: crypto.randomUUID(),
            type: 'metric-card',
            variant: 'default',
            componentVersion: 1,
            name: 'Disconnected Metric',
            layout: { x: 700, y: 20, width: 340, height: 180, zIndex: 5, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '未连接实时源', unit: 'A', description: '', value: null, state: 'empty', error: '' },
            styleOverrides: {},
            bindings: { value: { queryId: qLiveMqttId } }
          }
        ]
      });

      await page.goto(`${server.url}/design/liquid-glass/components.html`, { waitUntil: 'domcontentloaded' });
      await page.evaluate(
        ({ k, payload }) => {
          window.localStorage.setItem(k, JSON.stringify([payload]));
        },
        { k: PREVIEW_STORAGE_KEY, payload: doc }
      );
      await page.reload({ waitUntil: 'domcontentloaded' });

      const dashEditBtn = page.getByRole('button', { name: '大屏编辑' });
      await dashEditBtn.waitFor({ state: 'visible', timeout: 45_000 });
      await dashEditBtn.click();
      await page.locator('.dw-directory-item:has-text("Null Honesty Dashboard")').click();
      await page.getByRole('button', { name: '预览', exact: true }).click();
      await page.locator('[aria-label="大屏预览画布"]').waitFor({ state: 'visible', timeout: 10_000 });

      // 1. Null MetricCard and ProgressGauge must render empty state ('暂无数据'), never '0'
      const metricWidget = page.locator('.dw-widget:has-text("空值指标")');
      await metricWidget.locator('[data-state="empty"]').waitFor({ state: 'visible', timeout: 5_000 });
      assert.equal(await metricWidget.locator('.td-metric-value').count(), 0);

      const progressWidget = page.locator('.dw-widget:has-text("空值进度")');
      await progressWidget.locator('[data-state="empty"]').waitFor({ state: 'visible', timeout: 5_000 });
      assert.equal(await progressWidget.locator('.td-gauge-value').count(), 0);

      // 2. TrendChart with null middle point must break SVG path into 2 M segments and show '缺失' in data table
      const trendWidget = page.locator('.dw-widget:has-text("断线趋势图")');
      const trendPathD = await trendWidget.locator('path.td-chart-line').getAttribute('d');
      assert.ok(trendPathD, 'TrendChart SVG path should exist');
      assert.equal((trendPathD.match(/M/g) ?? []).length, 2, `Expected 2 disconnected segments in trend path, got: ${trendPathD}`);
      await trendWidget.locator('summary:has-text("查看数据表")').click();
      assert.match(await trendWidget.locator('table').innerText(), /10:00\s+缺失/);

      // 3. StackedAreaChart stops stacking upper layer at lower null (0 polygons across 10:00, table shows '缺失')
      const stackedWidget = page.locator('.dw-widget:has-text("断层堆叠面积图")');
      assert.equal(await stackedWidget.locator('svg polygon').count(), 0, 'Polygons must not bridge across lower-layer null');
      await stackedWidget.locator('summary:has-text("查看数据表")').click();
      assert.match(await stackedWidget.locator('table').innerText(), /10:00\s+缺失/);

      // 4. Disconnected desktop-mqtt widget shows explicit issue banner (.dw-data-issue), never '0'
      const mqttIssue = page.locator('[aria-label="大屏预览画布"] .dw-data-issue:has-text("未提供数据适配器")').first();
      await mqttIssue.waitFor({ state: 'visible', timeout: 5_000 });
      assert.match(await mqttIssue.innerText(), /desktop-mqtt.*未提供数据适配器/);

      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);
    } finally {
      await browser.close();
      await server.close();
    }
  });

  it('C-T2-03: blocks unsafe field paths (__proto__, constructor.prototype, control chars, >32 depth) in validator and inspector UI', { timeout: 90_000 }, async () => {
    const sourceId = crypto.randomUUID();
    const queryId = crypto.randomUUID();
    const deep33 = Array.from({ length: 33 }, (_, i) => `k${i}`).join('.');
    const unsafePaths = ['__proto__.polluted', 'constructor.prototype', 'a\u0001b', deep33];

    // 1. CLI Validator gate
    for (const badPath of unsafePaths) {
      const badDoc = createMinimalValidDashboard({
        sources: [{ id: sourceId, name: 'Static', kind: 'static' }],
        queries: [
          {
            id: queryId,
            name: 'Unsafe Path Query',
            sourceId,
            shape: 'scalar',
            mode: 'static',
            staticValue: { a: 1 },
            fieldPath: badPath
          }
        ]
      });
      assert.deepEqual(
        await runDashboardValidator(badDoc),
        { ok: false, code: 'INVALID_DASHBOARD' },
        `dashboard-validator must reject unsafe path ${JSON.stringify(badPath)}`
      );
    }

    // 2. Preview 5227 Inspector UI gate
    const server = await startPreviewServer();
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const { pageErrors, consoleErrors } = trackPageErrors(page);

      const doc = createMinimalValidDashboard({
        projectId: PREVIEW_PROJECT_ID,
        name: 'Path Guard Dashboard',
        sources: [{ id: sourceId, name: 'Static', kind: 'static' }],
        queries: [
          {
            id: queryId,
            name: 'Q1',
            sourceId,
            shape: 'scalar',
            mode: 'static',
            staticValue: { a: 1 }
          }
        ],
        widgets: [
          {
            id: crypto.randomUUID(),
            type: 'metric-card',
            variant: 'default',
            componentVersion: 1,
            name: 'Metric 1',
            layout: { x: 20, y: 20, width: 320, height: 180, zIndex: 1, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { title: '指标', unit: '', description: '', value: null, state: 'empty', error: '' },
            styleOverrides: {},
            bindings: { value: { queryId } }
          }
        ]
      });

      await page.goto(`${server.url}/design/liquid-glass/components.html`, { waitUntil: 'domcontentloaded' });
      await page.evaluate(
        ({ k, payload }) => window.localStorage.setItem(k, JSON.stringify([payload])),
        { k: PREVIEW_STORAGE_KEY, payload: doc }
      );
      await page.reload({ waitUntil: 'domcontentloaded' });

      const dashEditBtn = page.getByRole('button', { name: '大屏编辑' });
      await dashEditBtn.waitFor({ state: 'visible', timeout: 45_000 });
      await dashEditBtn.click();
      await page.locator('.dw-directory-item:has-text("Path Guard Dashboard")').click();
      await page.locator('.dw-layer-main:has-text("Metric 1")').click();

      const fieldPathInput = page.getByLabel('字段路径（可选）').first();
      await fieldPathInput.waitFor({ state: 'visible', timeout: 5_000 });
      const saveBtn = page.getByRole('button', { name: '保存大屏' });

      for (const badPath of unsafePaths) {
        await fieldPathInput.fill(badPath);
        await fieldPathInput.evaluate((el) => /** @type {HTMLElement} */ (el).blur());
        await page.locator('[role="alert"]:has-text("字段路径无效或不安全")').first().waitFor({ state: 'visible', timeout: 5_000 });
        assert.equal(await saveBtn.isDisabled(), true, `保存大屏 must remain disabled for unsafe path ${JSON.stringify(badPath)}`);
      }

      const polluted = await page.evaluate(() => /** @type {Record<string, unknown>} */ ({}).polluted);
      assert.equal(polluted, undefined, 'Object.prototype must not be polluted');
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);
    } finally {
      await browser.close();
      await server.close();
    }
  });

  it('C-T2-04: prevents infinite mutual rule feedback loops and enforces <= 64 rule budget guard', { timeout: 90_000 }, async () => {
    const server = await startPreviewServer();
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);

    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const { pageErrors, consoleErrors } = trackPageErrors(page);

      const btnAId = crypto.randomUUID();
      const btnBId = crypto.randomUUID();
      const btnBurstId = crypto.randomUUID();

      const burstRules = Array.from({ length: 65 }, (_, idx) => ({
        id: crypto.randomUUID(),
        sourceWidgetId: btnBurstId,
        enabled: true,
        event: 'click',
        actions: [{ type: 'setVariable', name: 'loopFlag', value: { source: 'literal', value: idx + 1 } }]
      }));

      const doc = createMinimalValidDashboard({
        projectId: PREVIEW_PROJECT_ID,
        name: 'Loop & Budget Dashboard',
        variables: [{ name: 'loopFlag', label: '循环标记', valueType: 'number', defaultValue: 0 }],
        widgets: [
          {
            id: btnAId,
            type: 'dashboard-button',
            variant: 'default',
            componentVersion: 1,
            name: 'Button A',
            layout: { x: 20, y: 20, width: 180, height: 64, zIndex: 1, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { label: '触发按钮A', disabled: false },
            styleOverrides: {},
            bindings: {}
          },
          {
            id: btnBId,
            type: 'dashboard-button',
            variant: 'default',
            componentVersion: 1,
            name: 'Button B',
            layout: { x: 220, y: 20, width: 180, height: 64, zIndex: 2, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { label: '触发按钮B', disabled: false },
            styleOverrides: {},
            bindings: {}
          },
          {
            id: btnBurstId,
            type: 'dashboard-button',
            variant: 'default',
            componentVersion: 1,
            name: 'Burst Button',
            layout: { x: 420, y: 20, width: 200, height: 64, zIndex: 3, locked: false },
            visibility: { initialVisible: true, hiddenLayout: 'remove' },
            props: { label: '触发65规则', disabled: false },
            styleOverrides: {},
            bindings: {}
          }
        ],
        rules: [
          {
            id: crypto.randomUUID(),
            sourceWidgetId: btnAId,
            enabled: true,
            event: 'click',
            actions: [
              { type: 'setVariable', name: 'loopFlag', value: { source: 'literal', value: 1 } },
              { type: 'show', widgetId: btnBId },
              { type: 'toggle', widgetId: btnAId }
            ]
          },
          {
            id: crypto.randomUUID(),
            sourceWidgetId: btnBId,
            enabled: true,
            event: 'click',
            actions: [
              { type: 'setVariable', name: 'loopFlag', value: { source: 'literal', value: 2 } },
              { type: 'show', widgetId: btnAId },
              { type: 'toggle', widgetId: btnBId }
            ]
          },
          ...burstRules
        ]
      });

      await page.goto(`${server.url}/design/liquid-glass/components.html`, { waitUntil: 'domcontentloaded' });
      await page.evaluate(
        ({ k, payload }) => window.localStorage.setItem(k, JSON.stringify([payload])),
        { k: PREVIEW_STORAGE_KEY, payload: doc }
      );
      await page.reload({ waitUntil: 'domcontentloaded' });

      const dashEditBtn = page.getByRole('button', { name: '大屏编辑' });
      await dashEditBtn.waitFor({ state: 'visible', timeout: 45_000 });
      await dashEditBtn.click();
      await page.locator('.dw-directory-item:has-text("Loop & Budget Dashboard")').click();
      await page.getByRole('button', { name: '预览', exact: true }).click();
      await page.locator('[aria-label="大屏预览画布"]').waitFor({ state: 'visible', timeout: 10_000 });

      // 1. Mutually recursive buttons complete immediately without hang
      const t0 = Date.now();
      await page.getByRole('button', { name: '触发按钮A' }).click();
      await page.getByRole('button', { name: '触发按钮B' }).click();
      assert.ok(Date.now() - t0 < 2000, 'Mutual interaction rule clicks must settle in < 2000ms');

      // 2. Single event with 65 rules must be blocked by <= 64 rule transaction budget guard
      await page.getByRole('button', { name: '触发65规则' }).click();
      const notice = page.locator('.dw-notice');
      await notice.waitFor({ state: 'visible', timeout: 3_000 });
      assert.match(
        await notice.innerText(),
        /事务规则预算不足/,
        'Interaction runtime must enforce MAX_BUDGET = 64 per AGENTS.md §4.4'
      );

      // UI stays responsive
      await page.getByRole('button', { name: '返回编辑' }).click();
      await page.getByRole('button', { name: '预览', exact: true }).waitFor({ state: 'visible', timeout: 5_000 });
      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);
    } finally {
      await browser.close();
      await server.close();
    }
  });

  it('C-T2-05: verifies standalone TwinSceneCanvas WebGL2, region view snap-back, and patrol slider 0%->50%->100%->0%', { timeout: 90_000 }, async () => {
    const server = await startPreviewServer();
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);

    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const { pageErrors, consoleErrors } = trackPageErrors(page);

      await page.goto(`${server.url}/design/liquid-glass/components.html`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: '大屏编辑' }).click();

      await page.locator('[aria-label="新建大屏名称"]').fill('三维联动巡检测试');
      await page.getByRole('button', { name: '新建', exact: true }).click();
      await page.getByRole('button', { name: '+ 三维孪生联动组' }).click();
      await page.getByRole('button', { name: '预览', exact: true }).click();

      const previewCanvas = page.locator('[aria-label="大屏预览画布"]');
      await previewCanvas.waitFor({ state: 'visible', timeout: 10_000 });
      const canvasHost = previewCanvas.locator('[data-testid="twin-scene-canvas"]').first();
      await canvasHost.waitFor({ state: 'visible', timeout: 15_000 });
      await assertWebGL2Active(page, '[aria-label="大屏预览画布"] [data-testid="twin-scene-canvas"] canvas');
      await assertCanvasRenderedNonBlank(page, '[aria-label="大屏预览画布"] [data-testid="twin-scene-canvas"] canvas');

      // Region View switching & camera drag snap-back
      const regionGroup = canvasHost.locator('[role="group"][aria-label="三维区域视角切换"]');
      for (const regionName of ['一号泵房', '二号动力站', '冷却塔作业区', '全域鸟瞰']) {
        const chip = regionGroup.getByRole('button', { name: regionName, exact: true });
        await chip.click();
        assert.match((await chip.getAttribute('class')) ?? '', /is-active/);
        assert.match(
          await canvasHost.locator('[role="status"]').innerText(),
          new RegExp(`预设视角：${regionName}`)
        );
      }

      // Mouse drag on canvas then snap back to 一号泵房
      const box = await canvasHost.locator('canvas').boundingBox();
      assert.ok(box && box.width > 40 && box.height > 40);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 30, { steps: 6 });
      await page.mouse.up();
      await regionGroup.getByRole('button', { name: '一号泵房', exact: true }).click();
      assert.match(await canvasHost.locator('[role="status"]').innerText(), /预设视角：一号泵房/);

      // Patrol slider range check: 0 -> 5000 -> 10000 -> 5000 -> 0 must produce '0%', '50%', '100%', '50%', '0%'
      // and snap the 3D camera back to patrol start pose when returning to 0% (catches TwinSceneCanvas.tsx:659 patrolProgress > 0 bug)
      const timeline = previewCanvas.locator('[role="group"][aria-label="巡检时间控制"]').first();
      const slider = timeline.locator('input[type="range"][aria-label="巡检时间"]');
      const output = timeline.locator('output');
      const twinCanvas = canvasHost.locator('canvas').first();

      /** @type {Record<string, Buffer>} */
      const patrolShots = {};
      const sweepSteps = [
        { key: 'init0', val: '0', label: '0%' },
        { key: 'p50', val: '5000', label: '50%' },
        { key: 'p100', val: '10000', label: '100%' },
        { key: 'p50Return', val: '5000', label: '50%' },
        { key: 'p0Return', val: '0', label: '0%' }
      ];

      for (const step of sweepSteps) {
        await slider.evaluate((el, v) => {
          const input = /** @type {HTMLInputElement} */ (el);
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          setter?.call(input, v);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }, step.val);
        assert.equal(
          (await output.innerText()).trim(),
          step.label,
          `Patrol slider value ${step.val} must render ${step.label}`
        );
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))))
        );
        patrolShots[step.key] = await twinCanvas.screenshot({ type: 'png', animations: 'disabled' });
      }

      const diff50To100 = pngDiffRatio(patrolShots.p50, patrolShots.p100);
      const diff50To0Return = pngDiffRatio(patrolShots.p50Return, patrolShots.p0Return);
      assert.ok(diff50To100 > 0.05, `Expected visible camera change from 50% to 100%, got diff=${diff50To100.toFixed(4)}`);
      assert.ok(
        diff50To0Return > 0.05,
        `Returning patrol slider from 50% to 0% must snap camera back to 0% pose (TwinSceneCanvas.tsx:659), got diff=${diff50To0Return.toFixed(4)}`
      );

      assert.deepEqual(pageErrors, []);
      assert.deepEqual(consoleErrors, []);
    } finally {
      await browser.close();
      await server.close();
    }
  });
});
