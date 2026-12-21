import test from 'node:test';
import assert from 'node:assert/strict';
import { presetSize } from '../../src/ui/viewport.js';
import { pictureSize, validPicture, validPictureSize } from '../../src/runtime/picture.js';

test('portrait and landscape presets fit and have whole physical edges at common display scales', () => {
  for (const dpr of [1, 1.1, 1.125, 1.25, 1.5, 1.75, 2, 2.25, 2.5]) {
    for (const portrait of [true, false]) {
      const { width, height } = presetSize(789, 561, portrait, dpr);
      assert.ok(width <= 789 && height <= 561);
      assert.ok(Math.abs(width * dpr - Math.round(width * dpr)) < 0.001);
      assert.ok(Math.abs(height * dpr - Math.round(height * dpr)) < 0.001);
      assert.ok(Math.abs(width / height - (portrait ? 9 / 16 : 16 / 9)) < 0.025);
    }
  }
  assert.deepEqual(presetSize(789, 561, true, 1.25), { width: 316, height: 560 });
});

test('recordings retain common native buffers and limit extreme allocations', () => {
  assert.deepEqual(pictureSize(559, 893), { width: 559, height: 893 });
  assert.deepEqual(pictureSize(360, 680, 2), { width: 720, height: 1360 });
  assert.deepEqual(pictureSize(390, 844, 3), { width: 1170, height: 2532 });
  for (const [w, h] of [
    [1, 8192],
    [8192, 1],
    [8192, 8192],
    [3000, 5000],
    [5000, 3000],
  ]) {
    const size = pictureSize(w, h, 2);
    assert.ok(validPictureSize(size));
    assert.ok(Math.abs(size.width / w - size.height / h) <= 1 / Math.min(w, h));
  }
});

test('the host accepts native PNGs above the old JPEG limit and rejects invalid frame metadata', () => {
  const blob = new Blob([new Uint8Array(800000)], { type: 'image/png' });
  const shot = { width: 559, height: 893, blob };
  assert.ok(validPicture(shot));
  assert.ok(!validPicture({ ...shot, width: 0 }));
  assert.ok(!validPicture({ ...shot, width: 1 }));
  assert.ok(!validPicture({ ...shot, width: 4097 }));
  assert.ok(!validPicture({ ...shot, width: 2049, height: 2049 }));
  assert.ok(!validPicture({ ...shot, blob: new Blob(['x'], { type: 'text/html' }) }));
});
