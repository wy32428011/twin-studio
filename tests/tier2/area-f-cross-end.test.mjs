import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  createHistoryBundleEntries,
  createHistoryZip,
  createLegacySceneMissingTtl,
  createLegacySceneWithEmbeddedCreds,
  createMinimalValidDashboard,
  createMinimalValidScene,
  createTempNtfsDir,
  createViewerExportDir,
  removeTempDir
} from '../helpers/fixtures.mjs';
import { launchBrowser, loadPlaywright } from '../helpers/playwright.mjs';
import { startStaticServer } from '../helpers/servers.mjs';
import {
  runDashboardValidator,
  runPlatformWebChecks,
  runSceneValidator
} from '../helpers/validators.mjs';

describe('Area F Tier 2: Cross-End Boundary, Security & Compatibility Gates', () => {
  it('F-T2-01: platform/scene-validator rejects precision loss, embedded creds, missing ttlMs, unknown fields, and unsupported kinds/assets', async () => {
    const validScene = createMinimalValidScene();

    // (a) IEEE-754 precision loss (> Number.MAX_SAFE_INTEGER)
    const precisionLossJson = JSON.stringify({ ...validScene, revision: 0 }).replace(
      '"revision":0',
      '"revision":9007199254740993'
    );
    const resPrecision = await runSceneValidator(precisionLossJson);
    assert.deepEqual(resPrecision, { ok: false, code: 'INVALID_SCENE' });

    // (b) Embedded MQTT credentials
    const resCreds = await runSceneValidator(createLegacySceneWithEmbeddedCreds());
    assert.deepEqual(resCreds, { ok: false, code: 'INVALID_SCENE' });

    // (c) Missing explicit ttlMs on mqtt.bindings[]
    const resMissingTtl = await runSceneValidator(createLegacySceneMissingTtl());
    assert.deepEqual(resMissingTtl, { ok: false, code: 'INVALID_SCENE' });

    // (d) Unknown root field (strict + preservesInput)
    const resUnknown = await runSceneValidator({ ...validScene, unknownExtra: true });
    assert.deepEqual(resUnknown, { ok: false, code: 'INVALID_SCENE' });

    // (e) Unsupported entity kind ('model') and assetId reference
    const unsupportedModelScene = createMinimalValidScene({
      entities: [
        {
          entityId: crypto.randomUUID(),
          name: 'Unsupported Model',
          kind: 'model',
          folderId: null,
          visible: true,
          locked: false,
          assetId: crypto.randomUUID(),
          transform: {
            position: [0, 0, 0],
            rotationQuaternion: [0, 0, 0, 1],
            scale: [1, 1, 1]
          },
          parameters: {},
          components: {}
        }
      ]
    });
    const resUnsupported = await runSceneValidator(unsupportedModelScene);
    assert.deepEqual(resUnsupported, { ok: false, code: 'UNSUPPORTED_SCENE' });
  });

  it('F-T2-02: platform/dashboard-validator rejects unsafe 3D/control widgets, live queries, invalid themeId, and prototype pollution paths', async () => {
    const sourceId = crypto.randomUUID();
    const sceneQueryId = crypto.randomUUID();
    const scalarQueryId = crypto.randomUUID();

    // (a) Unsafe 3D scene-viewport/default widget
    const sceneWidgetDoc = createMinimalValidDashboard({
      sources: [{ id: sourceId, name: 'Static', kind: 'static' }],
      queries: [{ id: sceneQueryId, name: 'SceneRef', sourceId, shape: 'sceneRef', mode: 'static', staticValue: {} }],
      widgets: [
        {
          id: crypto.randomUUID(),
          type: 'scene-viewport',
          variant: 'default',
          componentVersion: 1,
          name: 'Viewport Widget',
          layout: { x: 0, y: 0, width: 640, height: 360, zIndex: 1, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: { title: '3D' },
          styleOverrides: {},
          bindings: { scene: { queryId: sceneQueryId } }
        }
      ]
    });
    assert.deepEqual(await runDashboardValidator(sceneWidgetDoc), {
      ok: false,
      code: 'UNSUPPORTED_DASHBOARD'
    });

    // (b) Unsafe control widget device-switch/default
    const controlWidgetDoc = createMinimalValidDashboard({
      sources: [{ id: sourceId, name: 'Static', kind: 'static' }],
      queries: [{ id: scalarQueryId, name: 'Switch', sourceId, shape: 'scalar', mode: 'static', staticValue: false }],
      widgets: [
        {
          id: crypto.randomUUID(),
          type: 'device-switch',
          variant: 'default',
          componentVersion: 1,
          name: 'Device Switch',
          layout: { x: 0, y: 0, width: 240, height: 120, zIndex: 1, locked: false },
          visibility: { initialVisible: true, hiddenLayout: 'remove' },
          props: { label: 'Switch', value: false, confirm: true, disabled: true },
          styleOverrides: {},
          bindings: { value: { queryId: scalarQueryId } }
        }
      ]
    });
    assert.deepEqual(await runDashboardValidator(controlWidgetDoc), {
      ok: false,
      code: 'UNSUPPORTED_DASHBOARD'
    });

    // (c) Live desktop-mqtt source/query
    const liveQueryDoc = createMinimalValidDashboard({
      sources: [{ id: sourceId, name: 'Desktop MQTT', kind: 'desktop-mqtt' }],
      queries: [{ id: scalarQueryId, name: 'Live Scalar', sourceId, shape: 'scalar', mode: 'live' }]
    });
    assert.deepEqual(await runDashboardValidator(liveQueryDoc), {
      ok: false,
      code: 'UNSUPPORTED_DASHBOARD'
    });

    // (d) Invalid themeId
    const badThemeDoc = createMinimalValidDashboard({ themeId: 'invalid-theme-id' });
    assert.deepEqual(await runDashboardValidator(badThemeDoc), {
      ok: false,
      code: 'INVALID_DASHBOARD'
    });

    // (e) Prototype pollution fieldPath
    const protoPathDoc = createMinimalValidDashboard({
      sources: [{ id: sourceId, name: 'Static', kind: 'static' }],
      queries: [
        {
          id: scalarQueryId,
          name: 'Unsafe Path',
          sourceId,
          shape: 'scalar',
          mode: 'static',
          staticValue: { a: 1 },
          fieldPath: 'constructor.prototype'
        }
      ]
    });
    assert.deepEqual(await runDashboardValidator(protoPathDoc), {
      ok: false,
      code: 'INVALID_DASHBOARD'
    });
  });

  it('F-T2-03: Standalone Viewer rejects traversal, executable, symlink, future runtime, and credential-leaking history ZIPs', { timeout: 90_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-viewer-t2-zip-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const scene = createMinimalValidScene({ projectId, sceneId });

    await createViewerExportDir(tmpDir, {
      projectId,
      projectName: 'ZIP Security Viewer',
      entrySceneId: sceneId,
      scenes: [{ name: 'Security Scene', scene }]
    });

    const server = await startStaticServer(tmpDir);
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);
    /** @type {string[]} */
    const pageErrors = [];

    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      page.on('pageerror', (err) => pageErrors.push(err?.stack || String(err)));

      await page.goto(`${server.url}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => {
        const choose = document.querySelector('#choose-history');
        const loading = document.querySelector('#loading');
        return Boolean(
          choose instanceof HTMLButtonElement &&
            !choose.disabled &&
            loading?.hasAttribute('hidden')
        );
      }, undefined, { timeout: 20_000 });

      const startUtcMs = 1_700_000_000_000;
      const endUtcMsExclusive = startUtcMs + 60_000;

      const cases = [
        {
          name: 'traversal.zip',
          buffer: createHistoryZip({ '../evil.json': '{}' })
        },
        {
          name: 'executable.zip',
          buffer: createHistoryZip({ 'payload.js': 'console.log(1);' })
        },
        {
          name: 'symlink.zip',
          buffer: createHistoryZip(
            createHistoryBundleEntries({ projectId, sceneId, scene, startUtcMs, endUtcMsExclusive }),
            { symlinkEntryNames: ['events.json'] }
          )
        },
        {
          name: 'future-runtime.zip',
          buffer: createHistoryZip(
            createHistoryBundleEntries({
              projectId,
              sceneId,
              scene,
              startUtcMs,
              endUtcMsExclusive,
              minViewerRuntime: 999
            })
          )
        },
        {
          name: 'leaked-password.zip',
          buffer: createHistoryZip(
            createHistoryBundleEntries({
              projectId,
              sceneId,
              scene,
              startUtcMs,
              endUtcMsExclusive,
              events: [
                {
                  eventId: 'evt-1',
                  projectId,
                  sceneId,
                  sceneVersionId: null,
                  sourceId: 'src-1',
                  sourceKind: 'device',
                  deviceId: 'dev-1',
                  eventTimeUtcMs: startUtcMs + 1000,
                  receivedTimeUtcMs: startUtcMs + 1000,
                  kind: 'state',
                  payload: { value: { password: 'plaintext-password' } },
                  quality: 'recorded'
                }
              ]
            })
          )
        }
      ];

      for (const item of cases) {
        await page.locator('#history-file').setInputFiles({
          name: item.name,
          mimeType: 'application/zip',
          buffer: item.buffer
        });

        await page.waitForFunction(() => {
          const msg = document.querySelector('#message');
          const choose = document.querySelector('#choose-history');
          return Boolean(
            msg &&
              !msg.hasAttribute('hidden') &&
              msg.classList.contains('error') &&
              (msg.textContent ?? '').trim().length > 0 &&
              choose instanceof HTMLButtonElement &&
              !choose.disabled
          );
        }, undefined, { timeout: 10_000 });

        assert.equal(
          await page.evaluate(() => document.querySelector('#playback')?.hasAttribute('hidden')),
          true,
          `History playback should stay hidden after rejecting ${item.name}`
        );
      }

      assert.deepEqual(pageErrors, [], `Unexpected uncaught page errors: ${pageErrors.join(' | ')}`);
    } finally {
      await browser.close();
      await server.close();
      await removeTempDir(tmpDir);
    }
  });

  it('F-T2-04: Standalone Viewer rejects ws:// with credentials and never persists credentials in storage', { timeout: 90_000 }, async () => {
    const tmpDir = await createTempNtfsDir('twin-viewer-t2-live-');
    const projectId = crypto.randomUUID();
    const sceneId = crypto.randomUUID();
    const entityId = crypto.randomUUID();

    const scene = createMinimalValidScene({
      projectId,
      sceneId,
      entities: [
        {
          entityId,
          name: 'Bound Box',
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
      mqtt: {
        enabled: false,
        url: '',
        username: '',
        credentialRef: null,
        subscriptions: [],
        bindings: [
          {
            bindingId: crypto.randomUUID(),
            deviceId: 'device-01',
            entityId,
            topic: 'v1/devices/device-01/telemetry',
            deviceIdPath: 'deviceId',
            statePath: 'state',
            positionPath: '',
            rotationPath: '',
            coordinateSpace: 'scene-meters',
            ttlMs: 5000,
            timestampPath: 'ts',
            timestampFormat: 'unix-ms',
            eventIdPath: 'eventId',
            sequencePath: 'seq'
          }
        ],
        simulator: {
          enabled: false,
          deviceId: '',
          topic: '',
          intervalMs: 1000
        }
      }
    });

    await createViewerExportDir(tmpDir, {
      projectId,
      projectName: 'Live Security Viewer',
      entrySceneId: sceneId,
      scenes: [{ name: 'Live Bound Scene', scene }]
    });

    const server = await startStaticServer(tmpDir);
    const pw = await loadPlaywright();
    const browser = await launchBrowser(pw);
    /** @type {string[]} */
    const pageErrors = [];

    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      page.on('pageerror', (err) => pageErrors.push(err?.stack || String(err)));

      await page.goto(`${server.url}/index.html`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => {
        const btn = document.querySelector('#open-live');
        return Boolean(btn instanceof HTMLButtonElement && !btn.disabled);
      }, undefined, { timeout: 20_000 });

      await page.locator('#open-live').click();
      await page.locator('#live-dialog').waitFor({ state: 'visible', timeout: 5_000 });

      await page.locator('#live-url').fill('ws://broker.example:8083/mqtt');
      await page.locator('#live-username').fill('operator');
      await page.locator('#live-password').fill('top-secret-password');
      await page.locator('#live-connect').click();

      const liveError = page.locator('#live-error');
      await liveError.waitFor({ state: 'visible', timeout: 5_000 });
      assert.equal((await liveError.innerText()).trim(), '使用用户名或密码时必须使用 wss 加密连接。');

      await page.locator('#live-close').click();
      assert.equal(await page.locator('#live-dialog').isVisible(), false);

      const storageState = await page.evaluate(() => ({
        localLength: window.localStorage.length,
        sessionLength: window.sessionStorage.length,
        passwordValue: /** @type {HTMLInputElement} */ (document.querySelector('#live-password')).value
      }));
      assert.equal(storageState.localLength, 0);
      assert.equal(storageState.sessionLength, 0);
      assert.equal(storageState.passwordValue, '');
      assert.deepEqual(pageErrors, [], `Unexpected uncaught page errors: ${pageErrors.join(' | ')}`);
    } finally {
      await browser.close();
      await server.close();
      await removeTempDir(tmpDir);
    }
  });

  it('F-T2-05: platform/web Vitest suite (40 tests) passes cleanly', { timeout: 90_000 }, async () => {
    const result = await runPlatformWebChecks({ includeBuild: false });
    assert.match(result.stdout, /40 passed/, `Expected 40 Vitest tests to pass, got:\n${result.stdout}`);
  });
});
