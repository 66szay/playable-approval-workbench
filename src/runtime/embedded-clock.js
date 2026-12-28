import { prologue } from '../source/prologue.js';
import { paintEmbeddedPage } from './embedded-paint.js';
import { validPictureSize } from './picture.js';

// Serialized with the painter into the child's own opaque origin. Only pause
// changes and still images travel over the port. Never replay game callbacks.
function embeddedPage(paint, token) {
  'use strict';
  document.currentScript?.remove();
  const { port1, port2 } = new MessageChannel();
  const request = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const now = performance.now.bind(performance);
  const frames = new Map();
  const animations = new Set();
  // Await the current hold state even if srcdoc was assigned before insertion.
  let heldAt = now(),
    offset = 0,
    serial = 0;
  // Pointer and keyboard events inside an opaque frame do not bubble to
  // the paused game's input guard. Keep the end card visible but inactive.
  function blockInput(event) {
    if (heldAt === null || !event.isTrusted) return;
    event.stopImmediatePropagation();
    if (event.cancelable) event.preventDefault();
  }
  for (const type of [
    'pointerdown',
    'pointerup',
    'mousedown',
    'mouseup',
    'click',
    'auxclick',
    'touchstart',
    'touchend',
    'keydown',
    'keyup',
    'submit',
  ])
    window.addEventListener(type, blockInput, { capture: true, passive: false });
  try {
    Object.defineProperty(performance, 'now', {
      configurable: true,
      value: () => (heldAt ?? now()) - offset,
    });
  } catch {}
  function schedule(id, frame) {
    frame.handle = request((stamp) => {
      if (heldAt !== null || !frames.delete(id)) return;
      frame.fn.call(window, Math.max(0, stamp - offset));
    });
  }
  window.requestAnimationFrame = (fn) => {
    if (typeof fn !== 'function') throw new TypeError('requestAnimationFrame expects a function');
    const id = ++serial;
    const frame = { fn };
    frames.set(id, frame);
    if (heldAt === null) schedule(id, frame);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    id = Number(id);
    const frame = frames.get(id);
    if (frame && frames.delete(id) && heldAt === null) cancel(frame.handle);
  };
  function pause(held) {
    if (held) {
      heldAt ??= now();
      for (const frame of frames.values()) if (frame.handle != null) cancel(frame.handle);
      for (const animation of document.getAnimations?.() || []) {
        if (animation.playState !== 'running') continue;
        animations.add(animation);
        animation.pause();
      }
    } else if (heldAt !== null) {
      offset += now() - heldAt;
      heldAt = null;
      for (const [id, frame] of frames) schedule(id, frame);
      for (const animation of animations) if (animation.playState === 'paused') animation.play();
      animations.clear();
    }
  }
  // A copied document or a frame moved out of the document tree might have
  // no matching receiver. Never leave such a game waiting indefinitely.
  const fallback = window.setTimeout(() => pause(false), 500);
  port1.onmessage = async ({ data }) => {
    if (typeof data === 'boolean') {
      window.clearTimeout(fallback);
      return pause(data);
    }
    const { id, width, height } = data;
    let image;
    try {
      image = await paint(width, height);
      port1.postMessage({ id, image }, image ? [image] : []);
    } catch {
      image?.close();
      port1.postMessage({ id, image: null });
    }
  };
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) port1.postMessage('closed');
  });
  parent.postMessage({ channel: 'review-embedded-page', token }, '*', [port2]);
}

function supported(frame) {
  return frame.getAttribute('sandbox')?.trim().toLowerCase() === 'allow-scripts';
}

// Keep the doctype and leading metadata (including CSP) ahead of our script.
// Skip unfamiliar layouts rather than running before a later policy.
function instrument(html, token) {
  const metadata = /\s*(?:<!--[\s\S]*?-->|<meta\b(?:[^<>"']|"[^"]*"|'[^']*')*>)/iy;
  let start = prologue.exec(html)[0].length;
  metadata.lastIndex = start;
  while (metadata.test(html)) start = metadata.lastIndex;
  let rest = html.slice(start);
  if (/<meta\b[^>]*content-security-policy/i.test(rest)) return;
  const code = '(' + embeddedPage.toString() + ')(' + paintEmbeddedPage.toString() + ',';
  const prefix = '<script data-review-embedded>' + code.replace(/<\/script/gi, '<\\/script');
  // A game can cache frame.srcdoc itself. Replace only our exact bootstrap.
  if (rest.startsWith(prefix)) {
    const end = /^\d+\);<\/script>/.exec(rest.slice(prefix.length));
    if (!end) return;
    rest = rest.slice(prefix.length + end[0].length);
  }
  return html.slice(0, start) + prefix + token + ');</script>' + rest;
}

export function installEmbeddedClock() {
  const proto = window.HTMLIFrameElement?.prototype;
  const original = proto && Object.getOwnPropertyDescriptor(proto, 'srcdoc');
  if (!original?.configurable || !original.set || !window.MessageChannel || !window.ImageBitmap)
    return { pause() {}, has: () => false, capture() {} };
  const later = window.setTimeout.bind(window);
  const clear = window.clearTimeout.bind(window);
  const pages = new WeakMap();
  const frames = () => document.querySelectorAll('iframe[sandbox][srcdoc]');
  let paused = false,
    generation = 0,
    request = 0;

  function disconnect(page) {
    page.port?.close();
    page.port = null;
    for (const finish of page.pending.values()) finish(null);
  }
  Object.defineProperty(proto, 'srcdoc', {
    ...original,
    set(value) {
      let html;
      if (
        typeof value === 'string' &&
        (window.cc?.director || window.CocosEngine) &&
        supported(this) &&
        /<canvas[\s>]/i.test(value)
      )
        html = instrument(value, ++generation);
      original.set.call(this, html ?? value);
      const previous = pages.get(this);
      if (previous) disconnect(previous);
      if (html) pages.set(this, { token: generation, pending: new Map() });
      else pages.delete(this);
    },
  });

  window.addEventListener(
    'message',
    (event) => {
      if (
        !event.isTrusted ||
        event.origin !== 'null' ||
        event.data?.channel !== 'review-embedded-page' ||
        event.ports.length !== 1
      )
        return;
      for (const frame of frames()) {
        const page = pages.get(frame);
        if (
          !page ||
          page.token !== event.data.token ||
          event.source !== frame.contentWindow ||
          !supported(frame)
        )
          continue;
        event.stopImmediatePropagation();
        disconnect(page);
        const port = (page.port = event.ports[0]);
        port.onmessage = ({ data }) => {
          if (data === 'closed' && page.port === port) return disconnect(page);
          const finish = page.pending.get(data?.id);
          const image = data?.image instanceof ImageBitmap ? data.image : null;
          if (finish) finish(image);
          else image?.close();
        };
        port.postMessage(paused);
        return;
      }
    },
    true,
  );

  function has(frame) {
    return !!pages.get(frame)?.port && frame.isConnected && supported(frame);
  }
  function pause(value) {
    if (paused === value) return;
    paused = value;
    if (!generation) return;
    for (const frame of frames()) if (has(frame)) pages.get(frame).port.postMessage(value);
  }
  function capture(frame, width, height) {
    if (!has(frame)) return;
    const page = pages.get(frame);
    if (!validPictureSize({ width, height }) || page.pending.size >= 4) return Promise.resolve(null);
    return new Promise((resolve) => {
      const id = ++request;
      const timer = later(() => finish(null), 500);
      function finish(image) {
        clear(timer);
        page.pending.delete(id);
        if (image && (!has(frame) || image.width !== width || image.height !== height)) {
          image.close();
          image = null;
        }
        resolve(image);
      }
      page.pending.set(id, finish);
      page.port.postMessage({ id, width, height });
    });
  }
  return { pause, has, capture };
}
