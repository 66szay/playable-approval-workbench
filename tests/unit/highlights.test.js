import test from 'node:test';
import assert from 'node:assert/strict';
import { createHighlights } from '../../src/runtime/recorder.js';

function frame(serial, elapsedMs, width = 360, height = 640) {
  return { serial, metrics: { elapsedMs }, viewport: { width, height } };
}

function image(value, tiles = 256) {
  return () => new Uint8ClampedArray(16 * 16 * 4).fill(value, 0, tiles * 4);
}

test('static scenes, tiny HUD changes and noise do not create time-based highlights', () => {
  const mark = createHighlights();
  assert.equal(mark(frame(1, 0), false, image(0)), null);
  assert.equal(mark(frame(2, 2200), false, image(255, 16)), null);
  assert.equal(mark(frame(3, 5600), false, image(10)), null);
  assert.equal(mark(frame(4, 8200), false, image(0)), null);
  assert.equal(mark(frame(5, 8400), false, image(200, 60)), 'change');
  assert.equal(mark(frame(6, 15000), false, image(200, 60)), null);
});

test('slow transitions accumulate while continuous motion and rapid cuts are rate-limited', () => {
  const mark = createHighlights();
  for (let i = 0; i < 5; i++) {
    assert.equal(mark(frame(i + 1, i * 180), false, image(i * 7)), null);
  }
  assert.equal(mark(frame(6, 900), false, image(35)), 'change');
  assert.equal(mark(frame(7, 1100), false, image(120)), null);
  assert.equal(mark(frame(8, 1600), false, image(210)), 'change');
  assert.equal(mark(frame(9, 1800), false, image(220)), null);
});

test('input and orientation markers bypass sampling limits, duplicate taps and old frames are ignored', () => {
  const mark = createHighlights();
  const sample = image(12);
  let reads = 0;
  assert.equal(mark(frame(1, 0), false, sample), null);
  assert.equal(mark(frame(2, 85), true, sample), 'input');
  assert.equal(
    mark(frame(3, 165), true, () => {
      reads++;
      return sample();
    }),
    null,
  );
  assert.equal(reads, 0);
  assert.equal(mark(frame(4, 185, 640, 360), false, sample), 'resize');
  assert.equal(mark(frame(5, 380, 642, 360), false, sample), null);
  assert.equal(mark(frame(7, 470, 640, 360), true, sample), 'input');
  assert.equal(mark(frame(6, 400), false, image(230)), null);
  assert.equal(mark(frame(8, 720, 640, 360), false, sample), null);
});

test('pause reanchors the scene and failed pixel reads still allow interaction markers', () => {
  const mark = createHighlights();
  mark(frame(1, 0), false, image(0));
  assert.equal(mark({ ...frame(2, 400), stop: true }, false, image(255)), null);
  assert.equal(mark(frame(3, 710), false, image(255)), null);
  assert.equal(
    mark(frame(4, 920), true, () => {
      throw Error('No readback');
    }),
    'input',
  );
});
