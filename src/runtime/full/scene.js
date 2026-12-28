import { createCustomAdapter, isCustomScene } from './custom-adapter.js';
import { limitHits } from './history-query.js';
import { createHtmlCamera } from '../adapters/html-camera.js';
import { setCameraCapture } from '../capture.js';

// Resolve the adapter lazily: DOM and custom scenes can be available long before
// Cocos loads. Once the Director is attached it owns the frame and scene hooks.
export function createScene({ dom, clock, metrics, emit, send, later }) {
  let adapter = dom,
    source = null,
    kind = 'dom';
  let pendingTree = false,
    stopObserving,
    historyPicker;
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
    const nodes = kind === 'custom' ? adapter.treeNodes(clock.paused && !worldAvailable) : adapter.nodes();
    send('tree', { nodes, canvasLayers: adapter === dom && dom.canvasLayers });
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
    historyPicker = null;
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

  // One index for the displayed frame. No historical selection or hierarchy
  // is ever published through the live editor's tree / inspection protocol.
  function createHistoryPicker(method) {
    const objects = htmlCamera.objects;
    if (method === 'three' || method === 'webgl') {
      // A local 3D presentation does not restore the surrounding HTML page.
      return objects?.historyReader?.();
    }
    if (kind === 'cocos') {
      const pick = adapter.createHistoryPicker();
      return { pick, pickAll: pick.pickAll, nodes: pick.nodes, inspect: pick.inspect };
    }
    if (kind === 'custom') {
      // The live adapter refreshes the entire hierarchy on every inspection.
      // Here only the clicked object's own fields need to be read again.
      const nodes = new Map(
        source
          .nodes()
          .slice(0, 10000)
          .map((node) => [node.id, node]),
      );
      function inspect(id) {
        const node = nodes.has(id) ? source.inspect(id) : null;
        if (!node) return null;
        // Keep optional game fields as descriptors until the frame sanitizer
        // selects its allowlist. Spreading raw game objects would run getters.
        return Object.create(null, {
          ...Object.getOwnPropertyDescriptors(nodes.get(id) || {}),
          ...Object.getOwnPropertyDescriptors(node),
        });
      }
      return {
        nodes: () => Array.from(nodes.values()),
        inspect,
        pick: (x, y) => inspect(adapter.pick(x, y)),
        pickAll: (x, y) => limitHits(adapter.pickAll(x, y)).map(inspect).filter(Boolean),
      };
    }
    if (objects?.historyReader) return objects.historyReader();
    if (method === 'native') return null;
    // DOM indexing also populates the currently available Canvas / WebGL
    // objects. A WebGL 2 instance driver caches its depth-tested ID buffer.
    const list = dom.nodes().filter((node) => {
      const el = dom.elementFor(node.id);
      return (
        !el ||
        (!el.isContentEditable &&
          !el.closest('input, select, textarea, [role="textbox"], [contenteditable], iframe, object, embed'))
      );
    });
    const ids = new Set(list.map((node) => node.id));
    function inspect(id) {
      if (!ids.has(id)) return null;
      return htmlCamera.objects?.inspectHistory?.(id) ?? dom.inspect(id) ?? null;
    }
    return {
      nodes: () => list,
      inspect,
      pick(x, y) {
        const id = dom.pick(x, y);
        return dom.elementFor(id) === document.body ? null : inspect(id);
      },
      pickAll: (x, y) => limitHits(dom.pickAll(x, y).filter((id) => ids.has(id))).map(inspect).filter(Boolean),
    };
  }
  function historyReader(method) {
    if (!clock.paused) return null;
    return (historyPicker ||= createHistoryPicker(method));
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
    get three() {
      return htmlCamera.three;
    },
    get webglHistory() {
      return htmlCamera.webglHistory;
    },
    resetHistoryPicker() {
      historyPicker = null;
    },
    get inspectOnRestore() {
      return adapter === dom && htmlCamera.inspectOnRestore;
    },
    historyReader,
    pickHistory(x, y, method, all = false) {
      if (!clock.paused || !Number.isFinite(x) || !Number.isFinite(y)) return null;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
      const el = document.elementFromPoint(x, y);
      if (
        el?.isContentEditable ||
        el?.closest('input, select, textarea, [role="textbox"], [contenteditable]')
      )
        return null;
      const reader = historyReader(method);
      if (all && reader?.pickAll) return reader.pickAll(x, y);
      const hit = reader?.pick(x, y) ?? null;
      return all ? (hit ? [hit] : []) : hit;
    },
    worldCommand(p) {
      if (!clock.paused) throw Error('请先暂停试玩');
      if (kind === 'cocos') return adapter.worldCommand(p);
      return htmlCamera.command(p, adapter);
    },
    refreshCamera: () => htmlCamera.render(true),
    suspendCamera() {
      const resume = kind === 'cocos' ? adapter.suspendCamera() : htmlCamera.suspend();
      if (resume) return () => clock.paused && resume();
    },
    closeCamera() {
      if (kind === 'cocos') adapter.worldCommand({ action: 'close' });
      else htmlCamera.close();
    },
    pause(value) {
      historyPicker = null;
      if (kind === 'custom' && !worldAvailable) pendingTree = true;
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
