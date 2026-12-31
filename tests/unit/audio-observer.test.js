import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { installAudioObserver } from '../../src/runtime/audio-observer.js';

function fixture(t) {
  class AudioNode extends EventTarget {
    constructor(context) {
      super();
      this.context = context;
    }
    connect(dest) {
      if (!(dest instanceof AudioNode)) throw new TypeError('invalid destination');
      return dest;
    }
    disconnect() {}
  }
  class AudioBufferSourceNode extends AudioNode {
    buffer = { duration: 1 };
    loop = false;
    playbackRate = { value: 1 };
    start() {
      if (this.started) throw Error('already started');
      this.started = true;
    }
    stop() {}
  }
  class BaseAudioContext extends EventTarget {
    state = 'running';
    currentTime = 0;
    destination = new AudioNode(this);
    decodeAudioData(bytes, success) {
      structuredClone(bytes, { transfer: [bytes] });
      const buffer = { duration: 0.069 };
      this.promise = Promise.resolve(buffer);
      if (success) success(buffer);
      return this.promise;
    }
    change(state) {
      this.state = state;
      this.dispatchEvent(new Event('statechange'));
    }
  }
  class AudioContext extends BaseAudioContext {}
  Object.assign(globalThis, {
    window: globalThis,
    AudioNode,
    AudioBufferSourceNode,
    BaseAudioContext,
    AudioContext,
  });
  t.after(() => {
    for (const key of ['window', 'AudioNode', 'AudioBufferSourceNode', 'BaseAudioContext', 'AudioContext'])
      delete globalThis[key];
  });
  const ctx = new AudioContext(),
    output = ctx.destination;
  const control = { held: false, time: 0 },
    rows = new Map();
  const hashes = Promise.withResolvers();
  const observer = installAudioObserver({
    now: () => control.time,
    paused: () => control.held,
    emit(row) {
      rows.set(row.id, row);
      if (row.hash && [...rows.values()].every((clip) => clip.hash)) hashes.resolve();
    },
  });
  function advance(ms, sample = true) {
    control.time += ms;
    if (ctx.state === 'running') ctx.currentTime += ms / 1000;
    if (sample) observer.sample();
  }
  function source(route = output) {
    const node = new AudioBufferSourceNode(ctx);
    if (route) assert.equal(node.connect(route), route);
    return node;
  }
  return {
    control,
    ctx,
    observer,
    output,
    source,
    advance,
    rows,
    hashes: hashes.promise,
    AudioNode,
    BaseAudioContext,
  };
}

test(
  'callback and promise decodes retain native return values and identify even completed shots',
  { timeout: 3000 },
  async (t) => {
    const { ctx, source, advance, rows, hashes, observer } = fixture(t);
    const data = new Uint8Array([17, 25, 100]);
    const hash = createHash('sha256').update(data).digest('hex');
    function play(buffer) {
      const node = source();
      node.buffer = buffer;
      assert.equal(node.start(), undefined);
      assert.throws(() => node.start(), /already started/);
    }
    const bytes = data.slice().buffer;
    assert.equal(ctx.decodeAudioData(bytes, play), ctx.promise);
    assert.equal(bytes.byteLength, 0);
    const promise = ctx.decodeAudioData(data.buffer);
    assert.equal(promise, ctx.promise);
    play(await promise);
    advance(120);
    observer.set(false);
    await hashes;
    assert.deepEqual(
      [...rows.values()].map((r) => [r.voice, r.hash, r.start, r.end]),
      [
        [1, hash, 0, 69],
        [2, hash, 0, 69],
      ],
    );
  },
);

test('scheduled starts, offsets and explicit durations survive a coarse sample interval', (t) => {
  const { ctx, source, advance, rows } = fixture(t);
  const node = source();
  node.playbackRate.value = 2;
  node.start(0.1, 0.5, 0.04);
  const cancelled = source();
  cancelled.start(0.2);
  cancelled.stop(0.15);
  const stop = source();
  stop.loop = true;
  stop.start(0.08);
  stop.stop(0.13);
  assert.equal(rows.size, 0);
  advance(200, false);
  node.dispatchEvent(new Event('ended'));
  stop.dispatchEvent(new Event('ended'));
  assert.equal(rows.size, 2);
  const clips = [...rows.values()];
  const shot = clips.find((row) => !row.loop),
    bgm = clips.find((row) => row.loop);
  assert.equal(shot.rate, 2);
  assert.equal(shot.offset, 0.5);
  assert.equal(shot.start, 100);
  assert.ok(Math.abs(shot.end - 120) < 0.001);
  assert.ok(Math.abs(bgm.start - 80) < 0.001);
  assert.ok(Math.abs(bgm.end - 130) < 0.001);
  assert.equal(ctx.currentTime, 0.2);
});

test('only output routes count, fades update one interval and muted sections retain their voice', (t) => {
  const { ctx, source, output, advance, rows, AudioNode, BaseAudioContext } = fixture(t);
  const offline = new BaseAudioContext();
  const offlineSource = new AudioBufferSourceNode(offline);
  offlineSource.connect(offline.destination);
  offlineSource.start();
  const master = new AudioNode(ctx),
    gain = new AudioNode(ctx);
  gain.gain = { value: 0.5 };
  master.gain = { value: 0.5 };
  gain.connect(master);
  const node = source(gain);
  node.loop = true;
  node.start();
  advance(50);
  assert.equal(rows.size, 0);
  assert.throws(() => node.connect(null), /invalid destination/);
  master.connect(output);
  assert.equal(rows.get(1).gain, 0.25);
  master.gain.value = 0.9;
  advance(30);
  assert.equal(rows.get(1).gain, 0.25);
  advance(70);
  assert.equal(rows.size, 1);
  assert.equal(rows.get(1).gain, 0.45);
  gain.gain.value = 0;
  advance(80);
  advance(20);
  node.connect(output);
  advance(60);
  node.disconnect();
  assert.deepEqual(
    [...rows.values()].map((r) => [r.start, r.end, r.muted]),
    [
      [50, 230, false],
      [230, 250, true],
      [250, 310, false],
    ],
  );
  assert.equal(new Set([...rows.values()].map((r) => r.voice)).size, 1);
});

test('workbench holds preserve the loop, game suspension and recording gaps split it, rewind discards old intervals', (t) => {
  const { ctx, source, control, advance, observer, rows } = fixture(t);
  const node = source();
  node.loop = true;
  node.start();
  advance(300);
  control.held = true;
  ctx.change('suspended');
  control.held = false;
  observer.sample();
  ctx.change('running');
  advance(400);
  ctx.change('suspended');
  advance(200);
  ctx.change('running');
  advance(100);
  observer.set(false);
  advance(400);
  observer.set(true);
  advance(80);
  assert.deepEqual(
    [...rows.values()].map((r) => [r.start, r.end]),
    [
      [0, 700],
      [900, 1000],
      [1400, null],
    ],
  );
  assert.ok(Math.abs(rows.get(3).offset - 0.2) < 0.001);
  control.time = 500;
  rows.clear();
  observer.reset();
  assert.equal(rows.size, 0);
  observer.sample();
  advance(100);
  node.stop();
  assert.deepEqual(
    [...rows.values()].map((r) => [r.start, r.end]),
    [[500, 600]],
  );
});
