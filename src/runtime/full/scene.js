import { createCustomAdapter, isCustomScene } from './custom-adapter.js';

// Resolve the adapter lazily: DOM and custom scenes can be available long before
// Cocos loads. Once the Director is attached it owns the frame and scene hooks.
export function createScene({ dom, clock, metrics, emit, send, later }) {
  let adapter = dom,
    source = null,
    kind = 'dom';
  let pendingTree = false,
    stopObserving;

  function ready() {
    send('ready', {
      adapter: kind,
      capabilities: {
        tree: true,
        pick: true,
        transform: true,
        pause: true,
        worldCamera: kind === 'cocos',
        visibility: typeof adapter.setVisible === 'function',
        events: true,
        metrics: true,
      },
    });
  }

  function publishTree() {
    pendingTree = false;
    send('tree', { nodes: adapter.nodes(), canvasLayers: adapter === dom && !!window.reviewSandLayers });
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
      engine.attach(
        (calls) => metrics.directorFrame(calls, engine),
        emit,
        (state) => send('worldView', state),
      ) !== false
    ) {
      candidate = engine;
      name = 'cocos';
      metrics.useDirector();
    } else {
      candidate = isCustomScene(provided) ? provided : null;
      name = candidate ? 'custom' : 'dom';
    }
    if (candidate === source && name === kind) return false;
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
    },
  };
}
