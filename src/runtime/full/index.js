import { installPlayableClock } from '../clock.js';
import { installAutoplay } from '../autoplay-bridge.js';
import { installEmbeddedOverlays } from '../embedded-overlays.js';
import { createRecorder } from '../recorder.js';
import { createReplayRuntime } from '../replay.js';
import { bindPauseKey } from '../pause-key.js';
import { installReviewParams } from '../../parameters/runtime.js';
import { createProtocol } from './protocol.js';
import { createMetrics } from './metrics.js';
import { installEventCapture } from './events.js';
import { installInputs } from './inputs.js';
import { createDomAdapter } from './dom-adapter.js';
import { createScene } from './scene.js';
import { createMaterialHandler } from './materials.js';
import { createSelection } from './selection.js';
import { captureFrameIndex, createIndexSampler, sanitizeFrameNode } from './frame-index.js';
import { historyHits, queryHistory } from './history-query.js';

function start() {
  const session = window.__reviewSession;
  delete window.__reviewSession;
  if (typeof session !== 'string' || parent === window) return;
  // The injected inline script contains the session literal. It has finished
  // loading the adapters, so the game does not need a copy in its DOM tree.
  document.currentScript?.remove();
  const { send, listen } = createProtocol(session);
  bindPauseKey(() => send('pauseShortcut', {}));

  // Capture native scheduling before freezing the game's clock. The session,
  // DOM updates and resize redraws stay responsive even while paused.
  const realTime = performance.now.bind(performance);
  const nextFrame = window.requestAnimationFrame.bind(window);
  const cancelFrame = window.cancelAnimationFrame.bind(window);
  const later = window.setTimeout.bind(window);
  const repeat = window.setInterval.bind(window);
  const cancelRepeat = window.clearInterval.bind(window);
  const replay = createReplayRuntime(send, realTime, session);
  const startedAt = replay.start;
  const clock = installPlayableClock({
    onSuspend: installEmbeddedOverlays(),
    simulation: replay.plan,
    calendar: replay.calendar,
    onTimer: replay.timer,
    onPause(value) {
      if (value) recorder.pause();
      else recorder.resume();
      scene.pause(value);
    },
    onBegin(stamp) {
      replay.beforeFrame(stamp);
      metrics.begin();
    },
    onEnd() {
      replay.afterFrame();
      metrics.end();
      recorder.sample();
    },
  });
  const autoplay = installAutoplay({ clock, replay, send, repeat, cancelRepeat });
  replay.connect(clock);

  const params = installReviewParams({}, () => {
    recorder.paramsChanged?.();
    send('paramsChanged', {});
  });
  const layout = window.__reviewDOMLayout;
  const dom = createDomAdapter(layout);
  // Capture shader operations before wrapping WebGL calls to count draws.
  const material = createMaterialHandler({ dom, clock, redraw: () => scene.redraw() });
  const metrics = createMetrics({ clock, send, startedAt });
  const recorder = createRecorder({
    clock,
    send,
    read: metrics.read,
    now: realTime,
    getScene: () => scene,
    params,
    repeat,
    replay,
    inspectFrame: createIndexSampler(realTime, (viewport) => {
      if (scene.kind === 'dom' && (window.playableReviewScene || window.cc?.director)) discover();
      return captureFrameIndex(scene, viewport);
    }),
  });
  const emit = installEventCapture({ realTime, send, metrics });
  const scene = createScene({ dom, clock, metrics, emit, send, later });
  const selection = createSelection({ scene, send, metrics, clock, layout });
  const inputs = installInputs({
    clock,
    send,
    emit,
    choose: selection.choose,
    hover: selection.hover,
    nextFrame,
    cancelFrame,
  });
  const discover = () => scene.discover(selection.reset);
  function edited(name) {
    return (payload) => {
      selection.commands[name](payload);
      replay.edit(name, payload);
      recorder.invalidate();
    };
  }

  let pendingResize = null;
  window.addEventListener('resize', () => {
    if (!clock.paused) return;
    if (pendingResize !== null) cancelFrame(pendingResize);
    // Resizing a WebGL drawing buffer clears it. Let the engine finish its
    // layout, then draw the paused scene without scheduling a simulation step.
    pendingResize = nextFrame(() => {
      pendingResize = nextFrame(() => {
        pendingResize = null;
        if (!clock.paused) return;
        scene.redraw();
        selection.refresh();
      });
    });
  });

  listen(
    {
      ...selection.commands,
      transform: edited('transform'),
      visibility: edited('visibility'),
      cameraLens: edited('cameraLens'),
      recording: recorder.set,
      autoplay: autoplay.command,
      referenceHold: clock.referenceHold,
      releaseFrames: recorder.release,
      replayPlan: recorder.replayPlan,
      stateView: recorder.command,
      statePreview: recorder.preview,
      historyPick(p) {
        if (!replay.canInspect(p)) throw Error('该历史画面尚未完成校验');
        if (p.action === 'tree' || p.action === 'inspect') {
          send('historyPick', {
            requestId: p.requestId,
            serial: p.serial,
            generation: p.generation,
            nodes: queryHistory(scene.historyReader(), p),
          });
          return;
        }
        if (
          (p.action != null && p.action !== 'pick') ||
          ![p.x, p.y].every(Number.isFinite) ||
          p.x < 0 ||
          p.x >= innerWidth ||
          p.y < 0 ||
          p.y >= innerHeight
        )
          throw Error('该历史画面尚未完成校验');
        const result = scene.pickHistory(p.x, p.y, undefined, p.all);
        send('historyPick', {
          requestId: p.requestId,
          serial: p.serial,
          generation: p.generation,
          ...(p.all ? historyHits(result || []) : { node: sanitizeFrameNode(result) }),
        });
      },
      replayCommit(p) {
        replay.commit(p);
        scene.ready();
        send('mode', { paused: true, picking: true, ...metrics.read() });
        metrics.publish();
        scene.publishTree();
        // Publish the observer after the host has accepted the paused game.
        if (scene.inspectOnRestore) selection.openWorld();
      },
      rewind(p) {
        autoplay.reset();
        const result = recorder.restore(p, scene.closeCamera);
        metrics.restore(result.metrics);
        selection.reset();
        discover();
        selection.pickBottom = false;
        const mode = inputs.setMode({ paused: true, picking: true });
        send('mode', { ...mode, ...result.metrics });
        metrics.publish();
        send('rewind', { requestId: p.requestId, ...result });
        scene.publishTree();
      },
      tree: scene.publishTree,
      async params(p) {
        let value;
        if (p.action === 'list') value = params.list();
        else if (p.action === 'apply') {
          value = await params.apply(p.values || {});
          replay.edit('params', p);
          recorder.invalidate();
          scene.redraw();
        } else throw Error('未知参数操作');
        send('params', { requestId: p.requestId, value });
      },
      material(p) {
        const value = material(p);
        if (['set', 'reset', 'import'].includes(p.action)) {
          replay.edit('material', p);
          recorder.invalidate();
        }
        send('material', { requestId: p.requestId, value });
      },
      mode(p) {
        const { paused, picking } = inputs.setMode(p);
        selection.pickBottom = paused && p.pickBottom;
        scene.flushTree();
        send('mode', { paused, picking, frame: metrics.frame, elapsedMs: metrics.elapsed() });
        if (p.openWorld) selection.openWorld();
        metrics.publish();
      },
    },
    discover,
  );

  scene.ready();
  replay.startReplay({
    discover,
    rebuild: recorder.rebuild,
    render: recorder.render,
    pause(snapshot) {
      inputs.setMode({ paused: true, picking: true });
      metrics.restore(snapshot);
    },
    async apply(name, p) {
      if (name === 'params') {
        await params.apply(p.values || {});
        scene.redraw();
      } else if (name === 'material') material(p);
      else if (['transform', 'visibility', 'cameraLens'].includes(name)) selection.commands[name](p);
    },
  });
  document.addEventListener(
    'DOMContentLoaded',
    () => {
      if (!discover()) {
        scene.observeDom();
        scene.ready();
      }
    },
    { once: true },
  );
  repeat(() => {
    if (clock.referenceHeld) return clock.holdAnimations();
    discover();
    if (clock.paused) clock.holdAnimations();
    else metrics.publish();
  }, 250);
}

start();
