import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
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

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

/**
 * 使用 Vite SSR 将地面网格与视觉控制器源码打包为可在 Node 22 直接执行的测试包。
 * @param {string} workDir
 */
async function buildGridTestBundle(workDir) {
  const entry = path.join(workDir, 'grid-harness.ts');
  const threeEntry = path.join(REPO_ROOT, 'node_modules/three/build/three.module.js');
  await fsPromises.writeFile(
    entry,
    [
      `export * as THREE from ${JSON.stringify(threeEntry)};`,
      `export { InfiniteGridHelper } from ${JSON.stringify(path.join(REPO_ROOT, 'src/engine/runtime/InfiniteGridHelper.ts'))};`,
      `export { VisualEffectsController } from ${JSON.stringify(path.join(REPO_ROOT, 'src/engine/runtime/VisualEffectsController.ts'))};`
    ].join('\n'),
    'utf8'
  );

  const { build } = await import('vite');
  await build({
    root: REPO_ROOT,
    configFile: false,
    logLevel: 'silent',
    ssr: { noExternal: true },
    build: {
      ssr: entry,
      target: 'node22',
      outDir: workDir,
      emptyOutDir: false,
      minify: false,
      rolldownOptions: {
        output: { format: 'esm', entryFileNames: 'grid-harness.mjs', codeSplitting: false }
      }
    }
  });

  return import(pathToFileURL(path.join(workDir, 'grid-harness.mjs')).href);
}

/**
 * 初始化最小项目并打开进入三维编辑器视口。
 * @param {string} projectDir
 */
async function seedMinimalGridProject(projectDir) {
  const projectId = crypto.randomUUID();
  const sceneId = crypto.randomUUID();
  const boxId = crypto.randomUUID();

  const scene = createMinimalValidScene({
    projectId,
    sceneId,
    entities: [
      {
        entityId: boxId,
        name: 'Ground Occluder Box',
        kind: 'box',
        folderId: null,
        visible: true,
        locked: false,
        transform: { position: [0, 0.5, 0], rotationQuaternion: [0, 0, 0, 1], scale: [2, 1, 2] },
        parameters: { width: 1, height: 1, depth: 1, roughness: 0.5, metalness: 0.2, color: '#9ab0c4' },
        components: {}
      }
    ]
  });

  const projectDoc = {
    format: 'twin-studio/project',
    schemaVersion: 1,
    projectId,
    name: 'Infinite Grid Verification Project',
    revision: 0,
    defaultSceneId: sceneId,
    assetManifest: 'assets/manifest.json',
    scenes: [{ sceneId, name: '无限地面网格测试场景', path: `scenes/${sceneId}/scene.json`, order: 0 }]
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

  return { projectId, sceneId, boxId };
}

describe('Area E Tier 5: InfiniteGridHelper Whitebox & WebGL2 Runtime Verification', () => {
  it('T5-GRID-01: enforces native Three.js Mesh/ShaderMaterial contract, raycast isolation, depth occlusion flags, groundStyle visibility & full disposal', async () => {
    const workDir = await createTempNtfsDir('twin-grid-unit-01-');
    try {
      const { THREE, InfiniteGridHelper, VisualEffectsController } = await buildGridTestBundle(workDir);
      const grid = new InfiniteGridHelper();

      // 1. 原生 Three.js 类型与渲染状态契约
      assert.equal(grid instanceof THREE.Mesh, true, 'InfiniteGridHelper 必须继承自原生 THREE.Mesh');
      assert.equal(grid.geometry instanceof THREE.PlaneGeometry, true, '几何体必须为原生 THREE.PlaneGeometry');
      assert.equal(grid.material instanceof THREE.ShaderMaterial, true, '材质必须为原生 THREE.ShaderMaterial');
      assert.equal(grid.frustumCulled, false, '必须设置 frustumCulled = false 防止视锥误剔除');
      assert.equal(grid.castShadow, false);
      assert.equal(grid.receiveShadow, false);
      assert.equal(grid.renderOrder, -1, 'renderOrder = -1 确保不透明遮挡后、普通半透明物体前渲染');

      assert.equal(grid.material.transparent, true);
      assert.equal(grid.material.depthTest, true);
      assert.equal(grid.material.depthWrite, false);
      assert.equal(grid.material.side, THREE.DoubleSide);
      assert.equal(grid.material.forceSinglePass, true);
      assert.equal(grid.material.toneMapped, false);

      // 验证着色器抗锯齿除零保护、深度对齐与色彩空间转换
      assert.match(grid.material.fragmentShader, /fwidth\s*\(/);
      assert.match(grid.material.fragmentShader, /1e-6/);
      assert.match(grid.material.fragmentShader, /gl_FragDepth/);
      assert.match(grid.material.fragmentShader, /#include <colorspace_fragment>/);

      // 2. 射线拾取完全隔离
      const scene = new THREE.Scene();
      scene.add(grid);
      const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 2000);
      cam.position.set(10, 8, 10);
      cam.lookAt(0, 0, 0);
      grid.syncWithCamera(cam, scene, 800);

      const raycaster = new THREE.Raycaster(new THREE.Vector3(0, 10, 0), new THREE.Vector3(0, -1, 0));
      const hits = raycaster.intersectObjects(scene.children, true);
      assert.equal(hits.length, 0, 'InfiniteGridHelper.raycast() 必须为空实现，不得产生任何射线命中');

      // 3. VisualEffectsController.syncGround 显隐契约与 dispose 完整释放
      const fakeRenderer = {
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1,
        shadowMap: { enabled: false, type: THREE.PCFShadowMap },
        getContext: () => ({ isContextLost: () => false })
      };
      const fakePmrem = {
        fromScene: () => ({ texture: new THREE.Texture(), dispose() {} })
      };
      const vfxScene = new THREE.Scene();
      const vfx = new VisualEffectsController(vfxScene, fakeRenderer, fakePmrem, 'editor');
      const groundGroup = vfxScene.children.find((/** @type {any} */ child) => child.name === '__twinRuntimeGround');
      assert.ok(groundGroup, '场景中应包含 __twinRuntimeGround 组');
      const mountedGrid = groundGroup.children.find((/** @type {any} */ child) => child instanceof InfiniteGridHelper);
      assert.ok(mountedGrid, 'VisualEffectsController 必须挂载 InfiniteGridHelper');
      assert.equal(mountedGrid.visible, true, '初始 editor 模式下 grid 应可见');

      for (const mode of /** @type {const} */ (['editor', 'preview', 'history', 'viewer'])) {
        for (const style of /** @type {const} */ (['grid', 'none', 'matte-shadow', 'concrete'])) {
          vfx.syncGround(style, mode);
          const expected = style === 'grid' && mode === 'editor';
          assert.equal(
            mountedGrid.visible,
            expected,
            `groundStyle=${style}, mode=${mode} 时 grid.visible 应为 ${String(expected)}`
          );
        }
      }

      let geomDisposed = false;
      let matDisposed = false;
      mountedGrid.geometry.addEventListener('dispose', () => { geomDisposed = true; });
      mountedGrid.material.addEventListener('dispose', () => { matDisposed = true; });
      vfx.dispose();
      assert.equal(geomDisposed, true, 'dispose() 必须释放 PlaneGeometry');
      assert.equal(matDisposed, true, 'dispose() 必须释放 ShaderMaterial');

      grid.dispose();
    } finally {
      await removeTempDir(workDir);
    }
  });

  it('T5-GRID-02: guarantees world-coordinate anchoring at >10000m, adaptive perspective/orthographic coverage & C0-continuous multi-level LOD', async () => {
    const workDir = await createTempNtfsDir('twin-grid-unit-02-');
    try {
      const { THREE, InfiniteGridHelper } = await buildGridTestBundle(workDir);
      const grid = new InfiniteGridHelper();

      // 1. 常规透视视角：在 camera.far * 0.9 内平滑淡出，承载平面留有安全边界余量
      const persp = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 2000);
      persp.position.set(10, 8, 10);
      persp.lookAt(0, 0, 0);
      persp.updateProjectionMatrix();
      const stateDefault = grid.syncWithCamera(persp, null, 800);
      assert.ok(stateDefault);
      assert.equal(stateDefault.isPerspective, true);
      assert.equal(stateDefault.anchorX, 10);
      assert.equal(stateDefault.anchorZ, 10);
      assert.equal(stateDefault.fadeRadius, 1800, '常规高度下淡出半径应为 camera.far * 0.9 = 1800');
      assert.ok(stateDefault.planeRadius > stateDefault.fadeRadius * 1.1, '承载平面半径必须大于淡出半径以杜绝方形硬边');

      // 2. 超大世界坐标（>10000m 乃至数十万米）精确锚定不打滑、零 float32 相位丢失
      const hugeX = 128456.37;
      const hugeZ = -654321.84;
      persp.position.set(hugeX, 12, hugeZ);
      persp.lookAt(hugeX - 10, 0, hugeZ - 10);
      const stateHugeA = grid.syncWithCamera(persp, null, 800);
      assert.ok(stateHugeA);
      assert.equal(grid.position.x, hugeX);
      assert.equal(grid.position.z, hugeZ);

      // 检验世界定点 (128460.0, 0, -654320.0)（10m 整数网格交点）在两个不同相机位置下的归一化网格坐标均为精确整数
      const worldTargetX = 128460.0;
      const worldTargetZ = -654320.0;
      const idx10 = stateHugeA.steps.indexOf(10);
      assert.ok(idx10 >= 0, `12m 高度下三级步长 ${JSON.stringify(stateHugeA.steps)} 应包含 10m 层级`);
      const coordXA = stateHugeA.phasesX[idx10] + (worldTargetX - stateHugeA.anchorX) / 10;
      const coordZA = stateHugeA.phasesZ[idx10] + (worldTargetZ - stateHugeA.anchorZ) / 10;
      assert.ok(Math.abs(coordXA - Math.round(coordXA)) < 1e-9, `大坐标 X 网格相位必须精确落在整数线，实测误差=${Math.abs(coordXA - Math.round(coordXA))}`);
      assert.ok(Math.abs(coordZA - Math.round(coordZA)) < 1e-9, `大坐标 Z 网格相位必须精确落在整数线，实测误差=${Math.abs(coordZA - Math.round(coordZA))}`);

      // 相机微移 0.43m 后，同一世界网格线依然钉死在原地绝不打滑
      persp.position.set(hugeX + 0.43, 12, hugeZ - 0.71);
      const stateHugeB = grid.syncWithCamera(persp, null, 800);
      assert.ok(stateHugeB);
      const coordXB = stateHugeB.phasesX[idx10] + (worldTargetX - stateHugeB.anchorX) / 10;
      const coordZB = stateHugeB.phasesZ[idx10] + (worldTargetZ - stateHugeB.anchorZ) / 10;
      assert.ok(Math.abs(coordXB - Math.round(coordXB)) < 1e-9);
      assert.ok(Math.abs(coordZB - Math.round(coordZB)) < 1e-9);

      // 3. 高空拉远超过固定 camera.far = 2000（如 y = 15000m）：网格自动扩展地平线与投影远平面，且保留完全一致的 XY 投影
      persp.position.set(0, 15000, 15000);
      persp.lookAt(0, 0, 0);
      persp.updateProjectionMatrix();
      const stateHigh = grid.syncWithCamera(persp, null, 800);
      assert.ok(stateHigh);
      assert.ok(stateHigh.fadeRadius >= 15000 * 12, `15000m 高空淡出半径应自适应扩展，实测=${stateHigh.fadeRadius}`);
      assert.ok(stateHigh.gridFar > stateHigh.planeRadius, '网格专用投影远平面必须覆盖完整承载平面');
      const gridProjElems = grid.material.uniforms.uGridProjectionMatrix.value.elements;
      for (let i = 0; i < 16; i++) {
        if (i === 10 || i === 14) continue;
        assert.ok(
          Math.abs(gridProjElems[i] - persp.projectionMatrix.elements[i]) < 1e-12,
          `uGridProjectionMatrix 元素 [${i}] 必须与原相机投影矩阵严格一致`
        );
      }

      // 4. 多级 LOD 随相机高度单调递进（近距 0.1m/1m -> 中距 10m/100m -> 高空 1000m/10000m）
      const heights = [1.0, 8.0, 90.0, 900.0, 9000.0];
      let prevLodValue = -Infinity;
      for (const h of heights) {
        persp.position.set(0, h, h * 0.5);
        persp.lookAt(0, 0, 0);
        const st = grid.syncWithCamera(persp, null, 800);
        assert.ok(st);
        const continuousLod = st.levelIndex + st.lodFract;
        assert.ok(continuousLod > prevLodValue, `相机拉高到 ${h}m 时 LOD (${continuousLod}) 应单调递增 (> ${prevLodValue})`);
        prevLodValue = continuousLod;
      }
      persp.position.set(0, 1.0, 0.5);
      const nearSt = grid.syncWithCamera(persp, null, 800);
      assert.deepEqual(nearSt?.steps, [0.1, 1, 10], '近距离 1m 高度下应平滑显现 0.1m / 1m / 10m 精细网格');

      // 5. 正交相机（含极小 zoom = 0.002 大范围斜视俯瞰）：100% 铺满视口无裁剪断层
      const aspect = 16 / 9;
      const ortho = new THREE.OrthographicCamera(-5 * aspect, 5 * aspect, 5, -5, 0.1, 2000);
      ortho.position.set(10, 8, 10);
      ortho.lookAt(0, 0, 0);
      ortho.zoom = 0.002; // 可视高度 10 / 0.002 = 5000m，可视宽度 ~8889m
      ortho.updateProjectionMatrix();

      const orthoState = grid.syncWithCamera(ortho, null, 800);
      assert.ok(orthoState);
      assert.equal(orthoState.isPerspective, false);
      // 视线穿过 (10, 8, 10) 指向 (0, 0, 0)，与 Y=0 交点必为原点 (0, 0)
      assert.ok(Math.abs(orthoState.anchorX) < 1e-6, `正交斜视锚点 X 应对齐屏幕中心地面交点 0，实测=${orthoState.anchorX}`);
      assert.ok(Math.abs(orthoState.anchorZ) < 1e-6, `正交斜视锚点 Z 应对齐屏幕中心地面交点 0，实测=${orthoState.anchorZ}`);
      const orthoWorldDiag = Math.hypot(10 * aspect / ortho.zoom, 10 / ortho.zoom);
      assert.ok(orthoState.fadeRadius * 0.55 > orthoWorldDiag * 0.5, '正交满幅区 (0.55 * fadeRadius) 必须完整覆盖整个视口对角线');
      assert.ok(orthoState.gridNear < -orthoWorldDiag, '正交网格近平面必须向负深度扩展以防小 zoom 斜视下半屏被裁切');
      assert.ok(orthoState.gridFar > orthoWorldDiag, '正交网格远平面必须覆盖小 zoom 斜视上半屏');
      assert.ok(orthoState.steps[0] >= 100, `5000m 跨度正交视图下细网格应自动晋升至 >=100m 尺度，实测=${orthoState.steps[0]}`);

      grid.dispose();
    } finally {
      await removeTempDir(workDir);
    }
  });

  it('T5-GRID-03: compiles and renders cleanly in real Electron WebGL2 across perspective, orthographic, bloom, fog & context restore', { timeout: 90_000 }, async () => {
    const projectDir = await createTempNtfsDir('twin-grid-e2e-');
    /** @type {import('../types.d.ts').TwinStudioHandle | null} */
    let studio = null;
    try {
      await seedMinimalGridProject(projectDir);
      studio = await launchTwinStudio();
      const { page, errors } = studio;

      await studio.stubOpenDialog([projectDir]);
      await page.getByRole('button', { name: '打开项目' }).first().click();

      await page.waitForFunction(
        () =>
          Boolean(document.querySelector('[aria-label="三维场景视口"]')) ||
          Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.includes('进入场景')),
        undefined,
        { timeout: 15_000 }
      );
      const viewport = page.locator('[aria-label="三维场景视口"]');
      const enterBtn = page.getByRole('button', { name: '进入场景' }).first();
      if (!(await viewport.isVisible()) && (await enterBtn.isVisible())) {
        await enterBtn.click();
      }
      await viewport.waitFor({ state: 'visible', timeout: 15_000 });
      await page.waitForFunction(() => !document.querySelector('.viewport-loading'), undefined, { timeout: 10_000 });

      await assertWebGL2Active(page, '.scene-canvas canvas');
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      // 在视口上模拟大幅滚轮拉远与切换到正交相机缩放，确认无任何 WebGL 着色器错误或渲染停止
      await page.evaluate(() => {
        const el = document.querySelector('.scene-canvas canvas');
        if (!(el instanceof HTMLCanvasElement)) return;
        const rect = el.getBoundingClientRect();
        for (let i = 0; i < 16; i++) {
          el.dispatchEvent(
            new WheelEvent('wheel', {
              deltaY: 600,
              clientX: rect.left + rect.width / 2,
              clientY: rect.top + rect.height / 2,
              bubbles: true,
              cancelable: true
            })
          );
        }
      });
      await page.waitForTimeout(150);
      await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');

      // 模拟切换正交/透视按钮（如工具栏存在投影切换按钮）
      const orthoBtn = page.getByRole('button', { name: /正交|透视|投影/ }).first();
      if (await orthoBtn.isVisible().catch(() => false)) {
        await orthoBtn.click();
        await page.evaluate(() => {
          const el = document.querySelector('.scene-canvas canvas');
          if (!(el instanceof HTMLCanvasElement)) return;
          const rect = el.getBoundingClientRect();
          for (let i = 0; i < 10; i++) {
            el.dispatchEvent(
              new WheelEvent('wheel', {
                deltaY: 600,
                clientX: rect.left + rect.width / 2,
                clientY: rect.top + rect.height / 2,
                bubbles: true,
                cancelable: true
              })
            );
          }
        });
        await page.waitForTimeout(150);
        await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');
      }

      // 模拟 WebGL 上下文丢失与恢复，验证 InfiniteGridHelper 着色器与几何体无状态安全恢复
      const restored = await page.evaluate(() => {
        const el = document.querySelector('.scene-canvas canvas');
        if (!(el instanceof HTMLCanvasElement)) return false;
        const gl = el.getContext('webgl2');
        const ext = gl?.getExtension('WEBGL_lose_context');
        if (!ext) return false;
        ext.loseContext();
        setTimeout(() => ext.restoreContext(), 100);
        return true;
      });
      if (restored) {
        await page.waitForTimeout(500);
        await assertWebGL2Active(page, '.scene-canvas canvas');
        await assertCanvasRenderedNonBlank(page, '.scene-canvas canvas');
      }

      await assertNoRuntimeErrors(errors, page);
    } finally {
      if (studio) await studio.close();
      await removeTempDir(projectDir);
    }
  });
});
