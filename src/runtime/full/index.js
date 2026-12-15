import { installPlayableClock } from '../clock.js';
import { createRecorder } from '../recorder.js';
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
  const startedAt = realTime();
  const clock = installPlayableClock({
    onPause(value) {
      if (value) recorder.pause();
      else recorder.resume();
      scene.pause(value);
    },
    onBegin: () => metrics.begin(),
    onEnd() {
      metrics.end();
      recorder.sample();
    },
  });

  const params = installReviewParams({}, () => send('paramsChanged', {}));
  const layout = window.__reviewDOMLayout;
  const dom = createDomAdapter(layout);
  // Capture shader operations before wrapping WebGL calls to count draws.
  const material = createMaterialHandler({ dom, clock, redraw: () => scene.redraw() });
  const metrics = createMetrics({ clock, send, startedAt });
  const recorder = createRecorder({ clock, send, read: metrics.read, repeat });
  const emit = installEventCapture({ realTime, send, metrics });
  const scene = createScene({ dom, clock, metrics, emit, send, later });
  const selection = createSelection({ scene, send, metrics, clock, layout });
  const inputs = installInputs({ clock, send, emit, choose: selection.choose });
  const discover = () => scene.discover(selection.reset);
  function edited(command) {
    return (payload) => {
      command(payload);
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
      transform: edited(selection.commands.transform),
      visibility: edited(selection.commands.visibility),
      cameraLens: edited(selection.commands.cameraLens),
      recording: recorder.set,
      releaseFrames: recorder.release,
      rewind(p) {
        const result = recorder.restore(p, scene.closeCamera);
        metrics.restore(result.metrics);
        selection.reset();
        discover();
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
          recorder.invalidate();
          scene.redraw();
        } else throw Error('未知参数操作');
        send('params', { requestId: p.requestId, value });
      },
      material(p) {
        const value = material(p);
        if (['set', 'reset', 'import'].includes(p.action)) recorder.invalidate();
        send('material', { requestId: p.requestId, value });
      },
      mode(p) {
        const { paused, picking } = inputs.setMode(p);
        scene.flushTree();
        send('mode', { paused, picking, frame: metrics.frame, elapsedMs: metrics.elapsed() });
        if (p.openWorld) selection.openWorld();
        metrics.publish();
      },
    },
    discover,
  );

  scene.ready();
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
    discover();
    if (clock.paused) clock.holdAnimations();
    else metrics.publish();
  }, 250);
}

start();
