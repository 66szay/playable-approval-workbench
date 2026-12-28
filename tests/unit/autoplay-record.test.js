import assert from 'node:assert/strict';
import test from 'node:test';
import { createAutoplayRecorder } from '../../src/runtime/autoplay-record.js';

function setup(t) {
  const listeners = new Map();
  const messages = [];
  const canvas = { id: 'canvas', closest: () => null };
  const button = {
    id: 'collect',
    textContent: '收集',
    closest: (selector) => (selector.startsWith('button,') ? button : null),
  };
  let hit = canvas;
  globalThis.window = {
    innerWidth: 400,
    innerHeight: 800,
    addEventListener: (type, fn) => listeners.set(type, fn),
  };
  globalThis.document = {
    elementFromPoint: () => hit,
    getElementById: (id) => (id === button.id ? button : canvas),
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  let now = 1234;
  const clock = { gameTime: () => now };
  const recorder = createAutoplayRecorder({
    clock,
    send: (type, data) => messages.push({ type, ...data }),
  });
  function event(type, ms = 0, data = {}) {
    if (!clock.paused && !clock.referenceHeld) now += ms;
    listeners.get(type)?.({
      isTrusted: true,
      target: canvas,
      button: 0,
      pointerId: 1,
      clientX: 80,
      clientY: 600,
      type,
      ...data,
    });
  }
  return { recorder, messages, button, event, clock, setHit: (value) => (hit = value) };
}

test('records only explicit, trusted demonstrations on the playable clock', (t) => {
  const { recorder, messages, button, event, clock } = setup(t);
  event('pointerdown');
  event('pointerup', 100);
  recorder.start();
  event('keydown', 10, { code: 'KeyP' });
  event('pointerdown', 10, { isTrusted: false });
  clock.paused = true;
  event('pointerdown', 1000);
  clock.paused = false;
  clock.referenceHeld = true;
  event('keydown', 1000, { code: 'KeyA' });
  clock.referenceHeld = false;
  event('pointerdown', 100, { target: button, pointerType: 'touch' });
  event('touchstart');
  event('pointerup', 80, { target: button, clientX: 81, pointerType: 'touch' });
  event('touchend');
  event('mousedown');
  event('mouseup');
  event('click');
  event('keydown', 200, { code: 'ArrowRight' });
  event('keydown', 300, { code: 'ArrowRight', repeat: true });
  event('keyup', 250, { code: 'ArrowRight' });
  recorder.stop();
  recorder.stop();
  assert.deepEqual(messages, [
    { type: 'autoplayCount', count: 2 },
    { type: 'autoplayCount', count: 4 },
    {
      type: 'autoplayRecording',
      steps: [
        { action: 'wait', ms: 120 },
        { action: 'tap', target: '#collect', duration: 80 },
        { action: 'wait', ms: 200 },
        { action: 'key', code: 'ArrowRight', duration: 550 },
      ],
    },
  ]);
});

test('keeps canvas positions and single-touch drag endpoints, splitting long idle times', (t) => {
  const { recorder, messages, event } = setup(t);
  recorder.start();
  event('pointerdown');
  event('pointerup', 1750);
  event('pointerdown', 60400, { pointerType: 'touch' });
  event('pointerup', 600, { pointerType: 'touch', clientX: 300, clientY: 200 });
  recorder.stop();
  assert.deepEqual(messages.at(-1).steps, [
    { action: 'tap', target: [0.2, 0.75], duration: 1750 },
    { action: 'wait', ms: 60000 },
    { action: 'wait', ms: 400 },
    { action: 'drag', from: [0.2, 0.75], to: [0.75, 0.25], duration: 600, input: 'touch' },
  ]);
});

test('blocked and overlapping input discards the run without reading field contents or returning a prefix', (t) => {
  const { recorder, messages, event, setHit } = setup(t);
  const input = {
    closest: () => input,
    get value() {
      assert.fail('read text');
    },
  };
  const download = {
    textContent: '立即下载',
    closest: (selector) => (selector.startsWith('button,') ? download : null),
  };
  for (const unsupported of [
    () => event('keydown', 0, { target: input, code: 'KeyA' }),
    () => event('keydown', 0, { composedPath: () => [input], code: 'KeyD' }),
    () => event('beforeinput'),
    () => event('pointerdown', 0, { target: download }),
    () => event('keydown', 0, { ctrlKey: true, code: 'KeyA' }),
    () => event('keydown', 0, { code: 'F5' }),
    () => {
      event('pointerdown');
      event('pointerdown', 50, { pointerId: 2 });
    },
    () => {
      event('pointerdown');
      event('pointercancel');
    },
    () => {
      event('pointerdown');
      setHit(input);
      event('pointerup');
    },
  ]) {
    messages.length = 0;
    recorder.start();
    event('pointerdown');
    event('pointerup', 80);
    unsupported();
    recorder.stop();
    assert.equal(messages.length, 2);
    assert.equal(messages[1].type, 'autoplayRecording');
    assert.ok(messages[1].error);
    assert.ok(!messages[1].steps);
  }
});

test('cancellation is silent and empty, incomplete or over-limit demonstrations fail explicitly', (t) => {
  const { recorder, messages, event } = setup(t);
  recorder.start();
  event('pointerdown');
  recorder.cancel();
  event('pointerup', 80);
  recorder.stop();
  assert.deepEqual(messages, []);
  recorder.start();
  recorder.stop();
  assert.match(messages.at(-1).error, /未录到/);
  recorder.start();
  event('pointerdown');
  recorder.stop();
  assert.match(messages.at(-1).error, /未松开/);
  recorder.start();
  event('pointerdown');
  event('pointerup', 30001);
  assert.match(messages.at(-1).error, /30 秒/);
  recorder.start();
  event('pointerdown', 599999);
  event('pointerup', 2);
  assert.match(messages.at(-1).error, /10 分钟/);
  recorder.start();
  for (let i = 0; i < 301; i++) {
    event('pointerdown');
    event('pointerup', 80);
  }
  assert.match(messages.at(-1).error, /300 步/);
});
