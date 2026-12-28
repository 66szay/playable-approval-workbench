import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { installEmbeddedClock } from '../../src/runtime/embedded-clock.js';

const csp = `<meta http-equiv="Content-Security-Policy" content="script-src 'unsafe-inline'">`;
const html = '<!doctype html><html><head>\n' + csp + '</head><body><canvas></canvas></body></html>';

function setup(t) {
  const elements = [];
  class Frame {
    contentWindow = {};
    isConnected = true;
    sandbox = 'allow-scripts';
    getAttribute(name) {
      if (name === 'sandbox') return this.sandbox;
    }
    set srcdoc(text) {
      this.markup = text;
    }
    get srcdoc() {
      return this.markup;
    }
  }
  class Bitmap {
    constructor(width, height) {
      Object.assign(this, { width, height });
    }
    close() {
      this.closed = true;
    }
  }
  const timers = new Set();
  let receive;
  globalThis.ImageBitmap = Bitmap;
  globalThis.document = { querySelectorAll: () => elements.filter((f) => f.isConnected) };
  globalThis.window = {
    HTMLIFrameElement: Frame,
    ImageBitmap: Bitmap,
    MessageChannel,
    cc: { director: {} },
    setTimeout: (fn) => {
      timers.add(fn);
      return fn;
    },
    clearTimeout: (fn) => timers.delete(fn),
    addEventListener: (name, fn) => {
      if (name === 'message') receive = fn;
    },
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.ImageBitmap;
  });
  const clock = installEmbeddedClock();
  const frame = new Frame();
  elements.push(frame);
  function load() {
    const frames = new Set();
    const commands = [];
    let now = 10,
      fallback,
      hello;
    const child = {
      document: {},
      addEventListener() {},
      setTimeout: (fn) => (fallback = fn),
      clearTimeout: () => (fallback = null),
      performance: { now: () => now },
      requestAnimationFrame: (fn) => {
        frames.add(fn);
        return fn;
      },
      cancelAnimationFrame: (fn) => frames.delete(fn),
      MessageChannel: class {
        port1 = {};
        port2 = {
          postMessage: (data) => {
            commands.push(data);
            if (typeof data === 'boolean') this.port1.onmessage({ data });
          },
          close() {},
        };
      },
      parent: {
        postMessage: (data, _, ports) => {
          hello = {
            data,
            ports,
            source: frame.contentWindow,
            isTrusted: true,
            origin: 'null',
            stopImmediatePropagation() {},
          };
        },
      },
    };
    const script = frame.srcdoc.match(/<script data-review-embedded>([\s\S]*?)<\/script>/)[1];
    // Execute just the workbench's serialized function in a separate realm.
    runInNewContext('globalThis.window = globalThis; ' + script, child);
    return {
      child,
      commands,
      expire: () => fallback?.(),
      hello: (changes) => receive({ ...hello, ...changes }),
      respond: (data) => hello.ports[0].onmessage({ data }),
      tick(ms) {
        now += ms;
        for (const fn of [...frames]) if (frames.delete(fn)) fn(now);
      },
    };
  }
  return { frame, timers, clock, load, Bitmap };
}

test('only Cocos sandbox canvas srcdoc setters qualify, and leading CSP stays in effect', (t) => {
  const { frame, clock } = setup(t);
  for (const policy of [null, '', 'allow-same-origin', 'allow-scripts allow-same-origin']) {
    frame.sandbox = policy;
    frame.srcdoc = html;
    assert.equal(frame.srcdoc, html);
    assert.equal(clock.capture(frame, 1, 1), undefined);
  }
  frame.sandbox = 'allow-scripts';
  window.cc = null;
  frame.srcdoc = html;
  assert.equal(frame.srcdoc, html);
  window.CocosEngine = '3.8';
  for (const text of ['<p>text only</p>', '<script></script>' + csp + '<canvas></canvas>']) {
    frame.srcdoc = text;
    assert.equal(frame.srcdoc, text);
  }
  frame.srcdoc = html;
  assert.ok(frame.srcdoc.indexOf('<script data-review-embedded>') > frame.srcdoc.indexOf(csp));
  assert.equal(frame.sandbox, 'allow-scripts');
  assert.equal(clock.has(frame), false);
});

test('a late ready event inherits the pause, and resume preserves elapsed time and cancellation', (t) => {
  const { frame, clock, load } = setup(t);
  clock.pause(true);
  frame.srcdoc = html;
  const { child, hello, commands, tick, expire } = load();
  hello({ isTrusted: false });
  hello({ source: {} });
  hello({ origin: 'https://other.invalid' });
  assert.deepEqual(commands, []);
  hello();
  assert.deepEqual(commands, [true]);
  assert.ok(clock.has(frame));
  const calls = [];
  child.requestAnimationFrame((time) => calls.push(time));
  expire();
  tick(2000);
  assert.deepEqual(calls, []);
  assert.equal(child.performance.now(), 10);
  clock.pause(false);
  tick(16);
  assert.deepEqual(calls, [26]);
  const id = child.requestAnimationFrame(() => calls.push('cancelled'));
  child.requestAnimationFrame((time) => calls.push(time));
  clock.pause(true);
  child.cancelAnimationFrame(id);
  child.requestAnimationFrame((time) => calls.push(time));
  tick(3000);
  assert.deepEqual(calls, [26]);
  assert.equal(child.performance.now(), 26);
  clock.pause(false);
  tick(16);
  assert.deepEqual(calls, [26, 42, 42]);
  assert.equal(child.performance.now(), 42);
});

test('a page without a matching receiver recovers its animation automatically', (t) => {
  const { frame, load } = setup(t);
  frame.srcdoc = html;
  const { child, tick, expire } = load();
  const calls = [];
  child.requestAnimationFrame((time) => calls.push(time));
  tick(500);
  expire();
  tick(16);
  assert.deepEqual(calls, [26]);
});

test('captures have independent deadlines, close stale images and reject old srcdoc ports', async (t) => {
  const { frame, timers, clock, load, Bitmap } = setup(t);
  frame.srcdoc = html;
  const first = load();
  frame.srcdoc = frame.srcdoc;
  assert.equal(frame.srcdoc.split('<script data-review-embedded>').length, 2);
  first.hello();
  assert.deepEqual(first.commands, []);
  const current = load();
  current.hello();
  clock.pause(true);
  window.setTimeout = window.clearTimeout = assert.fail;
  const lost = clock.capture(frame, 10, 30);
  const valid = clock.capture(frame, 20, 30);
  const [, , a, b] = current.commands;
  const bitmap = new Bitmap(20, 30);
  current.respond({ id: b.id, image: bitmap });
  assert.equal(await valid, bitmap);
  assert.equal(timers.size, 1);
  [...timers][0]();
  assert.equal(await lost, null);
  const late = new Bitmap(10, 30);
  current.respond({ id: a.id, image: late });
  assert.ok(late.closed);
  const wrongSize = clock.capture(frame, 10, 20);
  const wrong = new Bitmap(40, 10);
  current.respond({ id: current.commands.at(-1).id, image: wrong });
  assert.equal(await wrongSize, null);
  assert.ok(wrong.closed);
  const pending = clock.capture(frame, 10, 10);
  frame.srcdoc = '<p>replacement</p>';
  assert.equal(await pending, null);
  assert.equal(clock.has(frame), false);
  assert.equal(timers.size, 0);
});
