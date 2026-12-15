import { createCustomAdapter, isCustomScene } from './custom-adapter.js';
import { createHtmlCamera } from '../adapters/html-camera.js';
import { setCameraCapture } from '../capture.js';

// Resolve the adapter lazily: DOM and custom scenes can be available long before
// Cocos loads. Once the Director is attached it owns the frame and scene hooks.
export function createScene({ dom, clock, metrics, emit, send, later }) {
  let adapter = dom,
    source = null,
    kind = 'dom';
  let pendingTree = false,
    stopObserving;
  const publishWorld = (state) => send('worldView', state);
  const htmlCamera = createHtmlCamera(publishWorld);
  dom.useWorldObjects(() => clock.paused && htmlCamera.objects);
  let worldAvailable = false;
  setCameraCapture(() => kind !== 'cocos' && htmlCamera.capture(clock.paused));

  function ready() {
    send('ready', {
      adapter: kind,
      capabilities: {
        tree: true,
        pick: true,
        transform: true,
        pause: true,
        worldCamera: worldAvailable,
        visibility: typeof adapter.setVisible === 'function',
        events: true,
        metrics: true,
      },
    });
  }

  function publishTree() {
    pendingTree = false;
    send('tree', { nodes: adapter.nodes(), canvasLayers: adapter === dom && dom.canvasLayers });
  }

  function observeDom() {
    stopObserving?.();
    stopObserving = null;
    pendingTree = false;
    if (adapter !== dom) return;
    stopObserving = dom.observe(() => {
      if (pendingTree) return;
      pendingTree = true;
      later(() => {
        if (pendingTree && adapter === dom) publishTree();
      }, 250);
    });
  }

  function discover(onChange) {
    if (kind === 'cocos') return false;
    const engine = window.reviewCocos,
      provided = window.playableReviewScene;
    let candidate, name;
    if (
      engine?.ready() &&
      engine.attach((calls) => metrics.directorFrame(calls, engine), emit, publishWorld) !== false
    ) {
      candidate = engine;
      name = 'cocos';
      metrics.useDirector();
    } else {
      candidate = isCustomScene(provided) ? provided : null;
      name = candidate ? 'custom' : 'dom';
    }
    // A renderer may arrive later than the manifest or the DOM tree.
    const previousWorld = worldAvailable;
    worldAvailable = name === 'cocos' || htmlCamera.discover();
    if (candidate === source && name === kind) {
      if (previousWorld !== worldAvailable) ready();
      return false;
    }
    htmlCamera.close();
    if (clock.paused) adapter.pause?.(false);
    source = candidate;
    kind = name;
    adapter = kind === 'custom' ? createCustomAdapter(source) : source || dom;
    observeDom();
    if (clock.paused) adapter.pause?.(true);
    onChange();
    ready();
    return true;
  }

  function visibilityReader() {
    if (kind === 'cocos') return (id) => adapter.readVisibility(id);
    return adapter.visibilityReader();
  }

  return {
    get active() {
      return adapter;
    },
    get kind() {
      return kind;
    },
    get worldAvailable() {
      return worldAvailable;
    },
    get inspectOnRestore() {
      return adapter === dom && htmlCamera.inspectOnRestore;
    },
    worldCommand(p) {
      if (!clock.paused) throw Error('请先暂停试玩');
      if (kind === 'cocos') return adapter.worldCommand(p);
      return htmlCamera.command(p, adapter);
    },
    refreshCamera: () => htmlCamera.render(true),
    closeCamera() {
      if (kind === 'cocos') adapter.worldCommand({ action: 'close' });
      else htmlCamera.close();
    },
    pause(value) {
      if (adapter === dom && htmlCamera.objects) {
        pendingTree = true;
        if (!value) htmlCamera.objects.clear?.();
      }
      if (!value) {
        try {
          htmlCamera.close();
        } catch (error) {
          emit('error', '主视角重绘失败', String(error));
        }
      }
      adapter.pause?.(value);
    },
    discover,
    ready,
    observeDom,
    publishTree,
    visibilityReader,
    flushTree() {
      if (pendingTree) publishTree();
    },
    redraw() {
      if (adapter !== dom) adapter.redraw?.();
      htmlCamera.render(true);
    },
  };
}
