import { clip } from './protocol.js';

function safeDetail(value, depth = 0) {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value ?? null;
  if (typeof value !== 'object') return clip(value, 480);
  if (depth >= 3) return '[…]';
  if (value instanceof Error) return clip(value.message, 480);
  if (Array.isArray(value)) return value.slice(0, 10).map((item) => safeDetail(item, depth + 1));
  const result = Object.create(null);
  for (const key of Object.keys(value).slice(0, 10)) {
    try {
      result[clip(key, 80)] = safeDetail(value[key], depth + 1);
    } catch {}
  }
  return result;
}

export function installEventCapture({ realTime, send, metrics }) {
  // Bound both the wire rate and the size/depth of untrusted event payloads.
  let eventTokens = 24,
    refillAt = realTime();
  function emit(kind, name, detail) {
    const now = realTime();
    eventTokens = Math.min(24, eventTokens + (now - refillAt) / 75);
    refillAt = now;
    if (eventTokens < 1) return;
    eventTokens -= 1;
    try {
      send('event', {
        kind: clip(kind, 48),
        name: clip(name),
        detail: safeDetail(detail),
        elapsedMs: metrics.elapsed(),
        frame: metrics.frame,
      });
    } catch {}
  }
  window.playableReviewEvent = (name, detail) => emit('custom', name, detail);
  const dispatch = EventTarget.prototype.dispatchEvent;
  const noisyEvents = new Set([
    'tick',
    'frame',
    'render',
    'update',
    'animationframe',
    'timeupdate',
    'beforerender',
    'afterrender',
    'mousemove',
    'pointermove',
    'touchmove',
    'scroll',
    'resize',
  ]);
  EventTarget.prototype.dispatchEvent = function (event) {
    // dispatchEvent observes non-bubbling custom events on standalone
    // EventTargets as well as document/window events. Never consume the event.
    try {
      if (
        event instanceof CustomEvent &&
        this !== window.__THREE_DEVTOOLS__ &&
        !noisyEvents.has(event.type.toLowerCase())
      ) {
        emit('script', event.type, event.detail);
      }
    } catch {}
    return Reflect.apply(dispatch, this, arguments);
  };
  window.addEventListener(
    'error',
    (e) => {
      const resource = e.target?.localName;
      emit(
        'error',
        e.message || '资源加载失败',
        e.message ? { file: e.filename, line: e.lineno } : { element: resource },
      );
    },
    true,
  );
  window.addEventListener('unhandledrejection', (e) => emit('error', 'unhandledrejection', e.reason));
  return emit;
}
