import { paintRecording, trackWebGL, visible } from './recording-surface.js';
import { paintEmbeddedPage } from './embedded-paint.js';

// This bundle runs before the reference's first script, only in a disposable
// sandbox. Hand off a private port before any game listeners are installed.
const { port1, port2 } = new MessageChannel();
parent.postMessage('workbench-reference-cover', '*', [port2]);
const send = port1.postMessage.bind(port1);
const delay = window.setTimeout.bind(window);
const gl = trackWebGL(() => true);

// Chromium can reduce animation in a transparent cross-origin frame to one
// draw per second. Use the visible host's real refresh ticks for this sandbox
// alone. Request one at a time so a busy loader never queues stale frames.
const callbacks = new Map();
let nextId = 0, requested = false;
window.requestAnimationFrame = (callback) => {
  if (!requested) send('raf');
  requested = true;
  callbacks.set(++nextId, callback);
  return nextId;
};
window.cancelAnimationFrame = (id) => callbacks.delete(id);
port1.onmessage = () => {
  requested = false;
  const time = performance.now();
  for (const id of [...callbacks.keys()]) {
    const callback = callbacks.get(id);
    callbacks.delete(id);
    if (callback) queueMicrotask(() => callback(time));
  }
};

// Keep playback and loading events working without producing audible output.
const media = HTMLMediaElement.prototype;
const muted = Object.getOwnPropertyDescriptor(media, 'muted');
if (muted?.configurable) {
  Object.defineProperty(media, 'muted', { ...muted, set() { muted.set.call(this, true); } });
}
for (const type of ['loadstart', 'play'])
  document.addEventListener(type, ({ target }) => {
    if (target instanceof HTMLMediaElement) target.muted = true;
  }, true);
if (window.AudioContext) {
  const destination = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'destination')?.get;
  const outputs = new WeakMap();
  if (destination) Object.defineProperty(AudioContext.prototype, 'destination', {
    get() {
      if (!outputs.has(this)) {
        const silent = this.createGain();
        silent.gain.value = 0;
        silent.connect(destination.call(this));
        outputs.set(this, silent);
      }
      return outputs.get(this);
    },
  });
}

function loading() {
  if (!document.body || document.readyState === 'loading') return true;
  const loaders = document.querySelectorAll('#yc-package-loading,#loading,#splash,.loading-screen');
  if ([...loaders].some(visible)) return true;
  const text = document.body.innerText.trim();
  return text.length < 120 && /^(?:loading\b|unpacking\b|正在(?:加载|解压)|加载中|\d{1,3}\s*%$)/im.test(text);
}

function canvas(width, height) {
  return Object.assign(document.createElement('canvas'), { width, height });
}
const sample = canvas(45, 80).getContext('2d', { willReadFrequently: true });
function measure(frame) {
  sample.drawImage(frame, 0, 0, 45, 80);
  const data = sample.getImageData(0, 0, 45, 80).data;
  const histogram = new Uint16Array(4096);
  let dominant = 0, edges = 0, colors = 0, previous;
  for (let i = 0; i < data.length; i += 4) {
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    if (++histogram[key] === 1) colors++;
    dominant = Math.max(dominant, histogram[key]);
    if (i && key !== previous) edges++;
    previous = key;
  }
  return { coverage: 1 - dominant / 3600, score: colors + edges };
}

async function picture() {
  const frame = canvas(288, 512);
  const ctx = frame.getContext('2d');
  try {
    await paintRecording(ctx, gl, innerWidth, innerHeight, {
      composite: true, attachment: true, overlays: [],
    });
  } catch {
    // Very large DOM games can exceed the recorder's SVG serialization limit.
    const fallback = paintEmbeddedPage(frame.width, frame.height);
    if (!fallback) return;
    ctx.drawImage(fallback, 0, 0);
    fallback.close();
  }
  const { coverage, score } = measure(frame);
  if (!coverage) return;
  // Some Cocos loaders hide GameCanvas while fading out their logo. A
  // transient DOM-only splash must not qualify as a complete static page.
  const dynamic = !!window.cc?.director || [...document.querySelectorAll('canvas,video,progress')].some(visible);
  return { frame, score, dynamic, coverage };
}

let best, settled = 0;
const started = performance.now();
async function tick() {
  const elapsed = performance.now() - started;
  try {
    if (!loading()) {
      const next = await picture();
      if (next) {
        const ready = !next.dynamic || next.coverage >= 0.09;
        if (ready) {
          if (!settled || next.score > best.score) best = next;
          settled++;
        } else if (!settled && !window.cc && (!best || next.score > best.score)) best = next;
        if (settled >= (next.dynamic ? 3 : 2)) {
          best.frame.toBlob(send, 'image/jpeg', 0.8);
          return;
        }
      }
    }
  } catch {
    // The canvas can be replaced while an asset loader is still running.
  }
  if (elapsed < 31500) delay(tick, 350);
  else if (best) best.frame.toBlob(send, 'image/jpeg', 0.8);
  else send(null);
}
delay(tick, 450);
