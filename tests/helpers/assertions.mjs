import assert from 'node:assert/strict';
import zlib from 'node:zlib';

const FAKE_CAMPUS_MARKERS = [
  'pump-1',
  '一号循环主泵',
  'fan-1',
  '二号变频排风机',
  'tower-1',
  '三号闭式冷却塔',
  '二号变频排风机轴承高温告警',
  '一号泵房',
  '二号动力站',
  '冷却塔作业区'
];

/**
 * Assert zero uncaught page errors, console errors, WebGL errors, and visible UI error overlays.
 * @param {import('../types.d.ts').RuntimeErrorBag} errors
 * @param {import('../types.d.ts').PwPage} [page]
 */
export async function assertNoRuntimeErrors(errors, page) {
  assert.deepEqual(errors.pageErrors, [], `Unexpected uncaught page errors: ${errors.pageErrors.join(' | ')}`);
  assert.deepEqual(
    errors.consoleErrors,
    [],
    `Unexpected console errors: ${errors.consoleErrors.join(' | ')}`
  );
  assert.deepEqual(
    errors.webglErrors,
    [],
    `Unexpected WebGL/shader errors: ${errors.webglErrors.join(' | ')}`
  );

  if (page && !page.isClosed()) {
    for (const selector of ['.boot-error', '.viewport-error', '#message.error']) {
      const loc = page.locator(selector);
      if ((await loc.count()) > 0 && (await loc.first().isVisible())) {
        const text = (await loc.first().innerText()).trim();
        assert.fail(`Unexpected visible error UI (${selector}): ${text}`);
      }
    }
  }
}

/**
 * Assert `<canvas>` exists, is visible, has non-zero bounding box, and holds an active WebGL2 context.
 * @param {import('../types.d.ts').PwPage} page
 * @param {string} [selector]
 */
export async function assertWebGL2Active(page, selector = 'canvas') {
  const canvas = page.locator(selector).first();
  await canvas.waitFor({ state: 'visible', timeout: 15_000 });
  const box = await canvas.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, `Canvas ${selector} has empty bounding box`);

  const status = await canvas.evaluate((el) => {
    if (!(el instanceof HTMLCanvasElement)) {
      return { ok: false, reason: 'Element is not an HTMLCanvasElement' };
    }
    const gl = el.getContext('webgl2');
    if (!gl) {
      return { ok: false, reason: 'canvas.getContext("webgl2") returned null' };
    }
    if (gl.isContextLost()) {
      return { ok: false, reason: 'WebGL2 context is lost' };
    }
    return {
      ok: true,
      width: el.width,
      height: el.height,
      renderer: String(gl.getParameter(gl.RENDERER) ?? '')
    };
  });

  assert.ok(status.ok, `WebGL2 check failed: ${status.reason ?? 'unknown'}`);
  assert.ok((status.width ?? 0) > 0 && (status.height ?? 0) > 0, 'Canvas drawing buffer is 0x0');

  const recovery = page.locator('#context-recovery');
  if ((await recovery.count()) > 0) {
    assert.equal(await recovery.isVisible(), false, 'Unexpected WebGL context recovery overlay visible');
  }
}

/**
 * @param {number} a
 * @param {number} b
 * @param {number} c
 */
function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decode PNG IHDR + IDAT chunks using node:zlib and return width, height, and RGBA/RGB pixel variance stats.
 * @param {Buffer} png
 */
function analyzePngPixels(png) {
  const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(png.subarray(0, 8).equals(PNG_SIG), 'Screenshot buffer is not a valid PNG');

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  /** @type {Buffer[]} */
  const idatChunks = [];

  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (type === 'IHDR') {
      width = png.readUInt32BE(dataStart);
      height = png.readUInt32BE(dataStart + 4);
      bitDepth = png[dataStart + 8];
      colorType = png[dataStart + 9];
    } else if (type === 'IDAT') {
      idatChunks.push(png.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4; // skip CRC
  }

  assert.ok(width > 0 && height > 0, 'Invalid PNG dimensions');
  assert.equal(bitDepth, 8, `Unsupported PNG bitDepth=${bitDepth}`);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  assert.ok(channels > 0, `Unsupported PNG colorType=${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const unpacked = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const srcStart = y * (stride + 1) + 1;
    const dstStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const val = raw[srcStart + x];
      const left = x >= channels ? unpacked[dstStart + x - channels] : 0;
      const up = y > 0 ? unpacked[dstStart - stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? unpacked[dstStart - stride + x - channels] : 0;
      let recon = val;
      if (filter === 1) recon = (val + left) & 0xff;
      else if (filter === 2) recon = (val + up) & 0xff;
      else if (filter === 3) recon = (val + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(left, up, upLeft)) & 0xff;
      unpacked[dstStart + x] = recon;
    }
  }

  const distinctColors = new Set();
  let nonZeroCount = 0;
  const stepY = Math.max(1, Math.floor(height / 48));
  const stepX = Math.max(1, Math.floor(width / 48));

  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const idx = (y * width + x) * channels;
      const r = unpacked[idx];
      const g = channels >= 3 ? unpacked[idx + 1] : r;
      const b = channels >= 3 ? unpacked[idx + 2] : r;
      const a = channels === 4 ? unpacked[idx + 3] : channels === 2 ? unpacked[idx + 1] : 255;
      if (r !== 0 || g !== 0 || b !== 0 || a !== 0) {
        nonZeroCount += 1;
      }
      distinctColors.add(`${r},${g},${b},${a}`);
      if (distinctColors.size > 16) break;
    }
    if (distinctColors.size > 16) break;
  }

  return { width, height, nonZeroCount, distinctCount: distinctColors.size };
}

/**
 * Verify WebGL/2D canvas is visible, non-zero, holds an active non-lost context (when WebGL),
 * and rendered non-blank, non-uniform pixels via Playwright locator screenshot.
 * Temporarily applies an opaque `#000000 !important` background to the `<canvas>` during capture
 * (and restores original inline `background`/`background-color` in `try/finally`) so a
 * transparent `(0,0,0,0)` canvas over a CSS gradient or non-uniform parent background cannot
 * false-pass.
 * @param {import('../types.d.ts').PwPage} page
 * @param {string} [selector]
 */
export async function assertCanvasRenderedNonBlank(page, selector = 'canvas') {
  const canvas = page.locator(selector).first();
  await canvas.waitFor({ state: 'visible', timeout: 15_000 });
  const box = await canvas.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, `Canvas ${selector} has empty bounding box`);

  const preflight = await canvas.evaluate((el) => {
    if (!(el instanceof HTMLCanvasElement)) {
      return { ok: false, reason: 'Element is not an HTMLCanvasElement' };
    }
    for (let cur = /** @type {HTMLElement | null} */ (el); cur; cur = cur.parentElement) {
      const style = window.getComputedStyle(cur);
      if (style.display === 'none') {
        return { ok: false, reason: `Canvas or ancestor <${cur.tagName.toLowerCase()}> has display: none` };
      }
      if (style.visibility === 'hidden' || style.visibility === 'collapse') {
        return { ok: false, reason: `Canvas or ancestor has visibility: ${style.visibility}` };
      }
      const opacity = Number.parseFloat(style.opacity || '1');
      if (!Number.isFinite(opacity) || opacity <= 0) {
        return { ok: false, reason: `Canvas or ancestor has non-positive opacity: ${style.opacity}` };
      }
    }
    const gl = el.getContext('webgl2') || el.getContext('webgl');
    if (gl) {
      if (gl.isContextLost()) {
        return { ok: false, reason: 'WebGL context is lost' };
      }
      if (gl.drawingBufferWidth <= 0 || gl.drawingBufferHeight <= 0) {
        return {
          ok: false,
          reason: `WebGL drawingBuffer is empty (${gl.drawingBufferWidth}x${gl.drawingBufferHeight})`
        };
      }
    }
    return { ok: true, reason: '' };
  });

  assert.ok(preflight.ok, `Canvas ${selector} preflight failed: ${preflight.reason}`);

  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)));
      })
  );

  const prevBg = await canvas.evaluate((el) => {
    if (!(el instanceof HTMLCanvasElement)) {
      throw new Error('Element is not an HTMLCanvasElement');
    }
    const prev = {
      backgroundValue: el.style.getPropertyValue('background'),
      backgroundPriority: el.style.getPropertyPriority('background'),
      backgroundColorValue: el.style.getPropertyValue('background-color'),
      backgroundColorPriority: el.style.getPropertyPriority('background-color')
    };
    el.style.setProperty('background', '#000000', 'important');
    return prev;
  });

  /** @type {Buffer} */
  let png;
  try {
    png = await canvas.screenshot({ type: 'png', animations: 'disabled' });
  } finally {
    await canvas
      .evaluate((el, prev) => {
        if (!(el instanceof HTMLCanvasElement)) return;
        el.style.removeProperty('background');
        if (prev.backgroundValue) {
          el.style.setProperty('background', prev.backgroundValue, prev.backgroundPriority);
        }
        if (prev.backgroundColorValue) {
          el.style.setProperty('background-color', prev.backgroundColorValue, prev.backgroundColorPriority);
        }
      }, prevBg)
      .catch(() => {});
  }

  const stats = analyzePngPixels(png);
  assert.ok(stats.nonZeroCount > 0, `Canvas ${selector} rendered all-zero pixels`);
  assert.ok(
    stats.distinctCount > 1,
    `Canvas ${selector} rendered a uniform single color (distinct=${stats.distinctCount})`
  );
}

/**
 * Assert 3D viewport occupies at least `minRatio` of `window.innerHeight`.
 * @param {import('../types.d.ts').PwPage} page
 * @param {number} [minRatio]
 */
export async function assertViewportHeightRatio(page, minRatio = 0.75) {
  const viewport = page.locator('[aria-label="三维场景视口"], .scene-canvas').first();
  await viewport.waitFor({ state: 'visible', timeout: 15_000 });
  const box = await viewport.boundingBox();
  const innerHeight = await page.evaluate(() => window.innerHeight);
  assert.ok(box && innerHeight > 0, 'Unable to measure viewport height ratio');
  const ratio = box.height / innerHeight;
  assert.ok(
    ratio >= minRatio,
    `Expected viewport height ratio >= ${minRatio}, got ${ratio.toFixed(3)} (${box.height}/${innerHeight})`
  );
}

/**
 * Assert transform toolbar `[aria-label="模型变换工具"]` does not overlap 3D viewport `[aria-label="三维场景视口"]`.
 * @param {import('../types.d.ts').PwPage} page
 */
export async function assertToolbarOutsideCanvas(page) {
  const toolbar = page.locator('[aria-label="模型变换工具"]').first();
  const viewport = page.locator('[aria-label="三维场景视口"], .scene-canvas').first();
  await toolbar.waitFor({ state: 'visible', timeout: 15_000 });
  await viewport.waitFor({ state: 'visible', timeout: 15_000 });

  const tb = await toolbar.boundingBox();
  const vp = await viewport.boundingBox();
  assert.ok(tb && vp, 'Failed to read toolbar or viewport boundingBox');

  const overlapX = Math.max(0, Math.min(tb.x + tb.width, vp.x + vp.width) - Math.max(tb.x, vp.x));
  const overlapY = Math.max(0, Math.min(tb.y + tb.height, vp.y + vp.height) - Math.max(tb.y, vp.y));
  assert.equal(
    overlapX * overlapY,
    0,
    `Transform toolbar overlaps 3D viewport: toolbar=${JSON.stringify(tb)}, viewport=${JSON.stringify(vp)}`
  );
}

/**
 * Assert payload does not contain hardcoded fake campus demo identifiers or labels.
 * @param {string | Record<string, unknown>} textOrJson
 */
export function assertNoFakeCampusDefaults(textOrJson) {
  const serialized = typeof textOrJson === 'string' ? textOrJson : JSON.stringify(textOrJson);
  for (const marker of FAKE_CAMPUS_MARKERS) {
    assert.equal(
      serialized.includes(marker),
      false,
      `Found prohibited fake campus default marker "${marker}" in payload`
    );
  }
}
