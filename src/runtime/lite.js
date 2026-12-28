import './capture.js';
import { installPlayableClock } from './clock.js';
import { installAutoplay } from './autoplay-bridge.js';
import { installEmbeddedOverlays } from './embedded-overlays.js';
import { createRecorder } from './recorder.js';
import { createReplayRuntime } from './replay.js';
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
  const send = (type, payload = {}, transfer = []) =>
    parent.postMessage({ channel, session, type, payload }, '*', transfer);
  bindPauseKey(() => send('pauseShortcut'));
  const params = installReviewParams({}, () => {
    recorder.paramsChanged?.();
    send('paramsChanged');
  });
  const modelReader = createReviewModelReader();
  let heldDirector = null,
    resumeDirector = false;
  const repeat = window.setInterval.bind(window);
  const cancelRepeat = window.clearInterval.bind(window);
  const now = performance.now.bind(performance);
  const replay = createReplayRuntime(send, performance.now.bind(performance), session);
  let frame = 0;
  const clock = installPlayableClock({
    onSuspend: installEmbeddedOverlays(),
    simulation: replay.plan,
    calendar: replay.calendar,
    onTimer: replay.timer,
    onBegin: replay.beforeFrame,
    onEnd() {
      replay.afterFrame();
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
  const autoplay = installAutoplay({ clock, replay, send, repeat, cancelRepeat });
  replay.connect(clock);
  const started = replay.start;
  const scene = { kind: 'cocos', suspendCamera() {}, resetHistoryPicker() {} };
  const recorder = createRecorder({
    getScene: () => (window.cc?.director?.getScene?.() ? scene : null),
    now,
    params,
    clock,
    replay,
    send,
    repeat,
    read: () => ({ frame, elapsedMs: Math.max(0, Math.round(clock.gameTime() - started)) }),
  });
  window.reviewCocos = {
    ready: () => !!window.cc?.director?.getScene?.(),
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
        if (m.type === 'stateView') await recorder.command(p);
        else if (m.type === 'statePreview') await recorder.preview(p);
        else if (m.type === 'recording') recorder.set(p);
        else if (m.type === 'autoplay') autoplay.command(p);
        else if (m.type === 'referenceHold') clock.referenceHold(p);
        else if (m.type === 'replayPlan') recorder.replayPlan(p);
        else if (m.type === 'replayCommit') {
          replay.commit(p);
          send('ready', { replayed: true });
          send('mode', {
            paused: true,
            frame,
            elapsedMs: Math.max(0, Math.round(clock.gameTime() - started)),
          });
        } else if (m.type === 'releaseFrames') recorder.release(p);
        else if (m.type === 'rewind') {
          autoplay.reset();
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
            replay.edit('params', p);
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
  replay.startReplay({
    discover() {},
    rebuild: recorder.rebuild,
    render: recorder.render,
    pause(snapshot) {
      clock.setPaused(true);
      frame = snapshot.frame;
    },
    async apply(name, p) {
      if (name === 'params') await params.apply(p.values || {});
    },
  });
})();
