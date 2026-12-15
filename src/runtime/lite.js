import './capture.js';
import { installPlayableClock } from './clock.js';
import { createRecorder } from './recorder.js';
import { bindPauseKey } from './pause-key.js';
import { createReviewModelReader } from './models.js';
import { installReviewParams } from '../parameters/runtime.js';
// On-demand pause and redraw, without collecting a scene tree or frame statistics.
(() => {
  'use strict';
  const session = window.__reviewSession;
  delete window.__reviewSession;
  if (typeof session !== 'string' || parent === window) return;
  document.currentScript?.remove();
  const channel = 'playable-review-v1';
  const send = (type, payload = {}) => parent.postMessage({ channel, session, type, payload }, '*');
  bindPauseKey(() => send('pauseShortcut'));
  const params = installReviewParams({}, () => send('paramsChanged'));
  const modelReader = createReviewModelReader();
  let heldDirector = null,
    resumeDirector = false;
  const repeat = window.setInterval.bind(window);
  let frame = 0;
  const clock = installPlayableClock({
    onEnd() {
      frame++;
      recorder.sample();
    },
    onPause(stopped) {
      if (!stopped) recorder.resume();
      if (stopped) {
        recorder.pause();
        const director = window.cc?.director;
        if (
          !director?.getScene?.() ||
          !director.tick ||
          !director.pause ||
          !director.resume ||
          !director.isPaused
        )
          return;
        heldDirector = director;
        resumeDirector = !director.isPaused();
        if (resumeDirector) director.pause();
      } else if (heldDirector) {
        if (resumeDirector) heldDirector.resume();
        heldDirector = null;
      }
    },
  });
  const started = clock.gameTime();
  const recorder = createRecorder({
    clock,
    send,
    repeat,
    read: () => ({ frame, elapsedMs: Math.max(0, Math.round(clock.gameTime() - started)) }),
  });
  window.reviewCocos = {
    ready: () => !!heldDirector,
    redraw() {
      if (heldDirector?.isPaused()) heldDirector.tick(0);
    },
  };
  window.addEventListener(
    'message',
    async (event) => {
      const m = event.data;
      if (!event.isTrusted || event.source !== parent || m?.channel !== channel || m.session !== session)
        return;
      event.stopImmediatePropagation();
      const p = m.payload || {};
      try {
        if (m.type === 'recording') recorder.set(p);
        else if (m.type === 'releaseFrames') recorder.release(p);
        else if (m.type === 'rewind') {
          const result = recorder.restore(p);
          frame = result.metrics.frame;
          send('mode', { paused: true, ...result.metrics });
          send('rewind', { requestId: p.requestId, ...result });
        } else if (m.type === 'mode') {
          clock.setPaused(!!p.paused);
          send('mode', {
            paused: clock.paused,
            elapsedMs: Math.max(0, Math.round(clock.gameTime() - started)),
          });
        } else if (m.type === 'material' && ['sceneModels', 'previewModels'].includes(p.action)) {
          send('material', { requestId: p.requestId, value: modelReader(p) });
        } else if (m.type === 'params') {
          let value;
          if (p.action === 'list') value = params.list();
          else if (p.action === 'apply') {
            value = await params.apply(p.values || {});
            recorder.invalidate();
          } else throw Error('未知参数操作');
          send('params', { requestId: p.requestId, value });
        }
      } catch (error) {
        send('error', { requestId: p.requestId, message: error.message });
      }
    },
    true,
  );
  document.addEventListener('DOMContentLoaded', () => send('ready'), { once: true });
})();
