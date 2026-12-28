// Run in a real canvas. No workbench build, collaboration service or model is needed.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright-core';

const browser = await chromium.launch(
  process.env.WORKBENCH_FILE_TEST_BROWSER
    ? { executablePath: process.env.WORKBENCH_FILE_TEST_BROWSER }
    : { channel: 'chrome' },
);
try {
  const page = await browser.newPage({ offline: true });
  const bundle = buildSync({
    entryPoints: ['src/collaboration/marked-image.js'],
    bundle: true,
    format: 'iife',
    globalName: 'review',
    write: false,
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const result = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    ctx.fillRect(0, 0, 320, 360);
    ctx.fillStyle = 'white';
    ctx.fillRect(320, 0, 320, 360);
    for (let x = 28; x < 60; x += 4) ctx.fillRect(x, 0, 2, 360);
    const image = canvas.toDataURL();
    const labelCalls = [];
    const prototype = CanvasRenderingContext2D.prototype;
    const fillText = prototype.fillText;
    prototype.fillText = function (...args) {
      labelCalls.push(args);
      return fillText.apply(this, args);
    };
    const general = { targets: [], numbers: [1] };
    const obj = (x, y, w, h) => ({ box: { x, y, w, h } });
    const edge = obj(0.998, 0.997, 0.1, 0.03);
    const cards = [
      general,
      { numbers: [2, 3, 4], targets: [obj(0.1, 0.2, 0.25, 0.5), { box: null }, obj(0.6, 0.2, 0.25, 0.5)] },
      { numbers: [5, 6, 7, 8, 9, 10], targets: Array(6).fill(edge) },
      { numbers: [2, 12, 13], targets: [edge, obj(1, 0, 1, 1), obj(0, NaN, 0, 1)] },
    ];
    const first = JSON.stringify(cards);
    const { image: marked, boxed } = await review.markReviewImage(image, cards);
    prototype.fillText = fillText;
    const decoded = new Image();
    decoded.src = marked;
    await decoded.decode();
    ctx.drawImage(decoded, 0, 0);
    const pixel = (x, y) => [...ctx.getImageData(x, y, 1, 1).data];
    const pixels = [pixel(64, 160), pixel(384, 160), pixel(150, 160), pixel(450, 160)];
    const errors = [];
    for (const bad of ['https://example.invalid/bad.png', 'data:image/jpeg;base64,YQ==']) {
      try {
        await review.markReviewImage(bad, [general]);
      } catch (err) {
        errors.push(err.message);
      }
    }
    const untouched = await review.markReviewImage(image, [general]);
    for (const format of ['jpeg', 'webp']) {
      const output = await review.markReviewImage(canvas.toDataURL('image/' + format), cards);
      decoded.src = output.image;
      await decoded.decode();
    }
    canvas.width = 1440;
    canvas.height = 1080;
    const noise = ctx.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < noise.data.length; i++)
      noise.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
    ctx.putImageData(noise, 0, 0);
    const big = await review.markReviewImage(canvas.toDataURL(), cards);
    decoded.src = big.image;
    await decoded.decode();
    return {
      labelCalls, pixels, errors, marked, boxed, size: big.image.length,
      untouched: untouched.image === image && !untouched.boxed.length && JSON.stringify(cards) === first,
    };
  });
  assert.deepEqual(result.boxed, [2, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(result.labelCalls.map(([n]) => Number(n)), result.boxed);
  // Clear right side beside the striped background, left side when both are clear.
  assert(result.labelCalls[0][1] > 224 && result.labelCalls[1][1] < 384);
  assert(result.labelCalls.slice(0, 2).every(([, , y]) => y > 140 && y < 160));
  for (const [i, [, x, y]] of result.labelCalls.entries()) {
    assert(x > 12 && x < 628 && y > 12 && y < 360);
    for (const [, prevX, prevY] of result.labelCalls.slice(0, i))
      assert(Math.hypot(x - prevX, y - prevY) > 28);
  }
  assert.deepEqual(result.pixels, [[0, 126, 139, 255], [0, 126, 139, 255], [0, 0, 0, 255], [255, 255, 255, 255]]);
  assert(result.untouched && result.errors.length === 2);
  assert(result.size > 0 && result.size <= 1600000);
  if (process.argv[2]) writeFileSync(process.argv[2], Buffer.from(result.marked.split(',')[1], 'base64'));
  console.log('Passed numbered boxes, clipping, overlap, invalid images, PNG/JPEG/WebP and compression');
} finally {
  await browser.close();
}
