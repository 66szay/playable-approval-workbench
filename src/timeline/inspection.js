import { $, element } from '../ui/dom.js';
import { createPickPreview } from '../editor/pick-preview.js';
import { sanitizeFrameNode } from '../runtime/full/frame-index.js';
import { hitContainers, pickLayerIndex } from '../runtime/full/pick-layers.js';
import { timecode } from './history.js';
import { createHistoryTree } from './object-tree.js';
import { createHistoryTransforms } from './transform.js';
import { transformSpace } from '../editor/vectors.js';

export function pointInFrame(rect, viewport, clientX, clientY) {
  const x = ((clientX - rect.left) / rect.width) * viewport.width;
  const y = ((clientY - rect.top) / rect.height) * viewport.height;
  if (x >= 0 && y >= 0 && x < viewport.width && y < viewport.height) return { x, y };
}

export function hitsAt(index, { x, y }) {
  if (!index) return [];
  return index.nodes
    .filter(
      ({ bounds: b, visible }) =>
        visible !== false && b && x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h,
    )
    .reverse();
}

// The 2D index includes containers for the hierarchy and transparent effects
// for manual selection. Neither should displace the lowest painted target.
export function bottomHit(layers, index) {
  const parents = new Map(index.nodes.map((n) => [n.id, n.parentId]));
  const targets = layers.filter((n) => !n.passThrough).map((n) => n.id);
  const containers = hitContainers(targets, (id) => parents.get(id));
  const hit = layers.findLastIndex((node) => !node.passThrough && !containers.has(node.id));
  return Math.max(0, hit);
}

const decoded = new WeakMap();
function decode(block) {
  if (!block) return;
  if (decoded.has(block)) return decoded.get(block);
  try {
    const data = JSON.parse(block.text);
    if (Array.isArray(data.nodes)) {
      const nodes = data.nodes
        .slice(0, 192)
        .map((n) => sanitizeFrameNode(n))
        .filter(Boolean);
      if (nodes.length) {
        const result = { nodes, partial: !!data.partial };
        decoded.set(block, result);
        return result;
      }
    }
  } catch {
    // Unreadable metadata does not invalidate a recorded image.
  }
}

const rounded = (v) => String(Number(v.toFixed(3)));
const tuple = (items) => items.map(rounded).join('  ');

function renderNode(node) {
  $('history-values').hidden = !node;
  if (!node) return;
  $('history-name').textContent = node.name;
  $('history-path').textContent = node.path;
  $('history-components').replaceChildren(...node.components.map((c) => element('span', '', c)));
  const fields = $('history-fields');
  fields.replaceChildren();
  function field(label, value) {
    fields.append(element('dt', '', label), element('dd', '', String(value)));
  }
  field('对象 ID', node.id);
  const space = transformSpace(node);
  if (node.scripts?.length) field('脚本', node.scripts.join(' · '));
  if (node.bounds) {
    const { x, y, w, h } = node.bounds;
    field('左上角', tuple([x, y]) + ' px');
    field('宽 × 高', rounded(w) + ' × ' + rounded(h) + ' px');
  }
  for (const [key, label] of Object.entries({
    position: space === 'canvas-css' ? '画布偏移 px' : space === 'render' ? '渲染位置' : '局部位置',
    rotation: '旋转 °',
    scale: '缩放',
    worldPosition: '世界位置',
  }))
    if (node[key] && !(space === 'render' && key === 'worldPosition')) field(label, tuple(node[key]));
  if (node.instance)
    field('实例', node.instance.batch + ' 组 · ' + node.instance.index + '/' + node.instance.total);
  if (node.lens) field(node.lens.key, rounded(node.lens.value));
  field('可见性', node.visible ? '可见' : '隐藏');
  for (const [key, value] of Object.entries(node.reviewState || {})) field(key, value);
}

// Selection belongs exclusively to one recorded frame. Never issue a live
// inspect request, even if a node with the same ID exists in the current game.
export function createFrameInspector({
  inspectFrame,
  sync,
  save,
  beforeMove,
  view,
  propose,
  hierarchy,
  freeze,
  toast,
  chooseHand,
  recordEdit,
}) {
  const screen = $('timeline-screen'),
    image = $('timeline-image');
  const panel = $('history-inspection'),
    status = $('history-status');
  const overlay = element('div');
  overlay.id = 'history-highlights';
  screen.insertBefore(overlay, image.nextSibling);
  const preview = createPickPreview(screen);
  const edits = createHistoryTransforms({
    screen,
    recordEdit,
    toast,
    model: () => tree.model,
    renderTree: hierarchy.refreshHistoryEyes,
    view,
    sync,
    repaint() {
      preview.clear();
      hits = [];
      $('history-next').hidden = true;
      drawBoxes();
      if (waitingPick && !screen.hasAttribute('data-edit-pending')) {
        const event = waitingPick;
        waitingPick = null;
        pick(event);
      }
    },
  });
  let frame,
    waitingPick,
    ready = false,
    index,
    point,
    probe,
    operation,
    busy = false;
  let nodes = [],
    hits = [],
    layer = 0,
    layerSource,
    bottom = false,
    multi = false,
    lastMessage = '';
  const tree = createHistoryTree({
    hierarchy,
    freeze,
    toast,
    read: (action, ids) =>
      frame.stateOnly ? view.nodes(frame, action, ids) : probe?.active ? probe.nodes(action, ids) : [],
    selected(items) {
      if (nodes.length) beforeMove();
      abortPending();
      nodes = items.map(edits.selected);
      point = null;
      hits = [];
      tree.publish(nodes, true);
      render(nodes.length ? '已从历史层级选中' : '');
      sync();
    },
  });
  function abortPending() {
    if (!busy) return;
    abort();
  }
  const canQuery = () =>
    frame?.stateOnly ? view.canPick(frame) : !!(frame?.canRestore && frame.replay && !frame.invalidated);
  function abort() {
    operation?.abort();
    operation = probe = null;
    busy = false;
  }
  function hint() {
    if (!ready) return view.method === 'unavailable' ? '此时刻没有可读取的对象。' : '正在读取该时间点的对象…';
    if (frame.objectIndex) return '点击画面或左侧历史层级选择对象。按 Ctrl / ⌘ 多选，换帧会清空选区。';
    if (canQuery())
      return frame.stateOnly
        ? '点击画面或左侧历史层级选择对象，按 Ctrl / ⌘ 多选。'
        : '点击画面，按需重演这一帧并读取对象。现场进度不变。';
    return (frame.indexEvicted ? '本帧对象缓存已释放。' : '本帧没有可读取的对象。') + '仍可画圈或批注。';
  }
  function render(message = '') {
    preview.clear();
    lastMessage = message;
    panel.hidden = !frame;
    const node = nodes.at(-1);
    edits.display(ready ? frame : null, nodes);
    overlay.replaceChildren();
    screen.toggleAttribute('data-picking', !!(frame && ready && (frame.objectIndex || canQuery())));
    if (!frame) {
      renderNode(null);
      return;
    }
    $('history-stamp').textContent = timecode(frame.ms) + ' · #' + frame.serial + ' · 历史批注';
    const notice = $('history-compatibility');
    notice.hidden = !screen.dataset.partialCount;
    if (!notice.hidden)
      notice.textContent =
        '本帧有 ' + screen.dataset.partialCount + ' 个对象缺少可重绘的资源，仅可批注。可随时切回录制原画。';
    status.textContent = message || hint();
    $('history-abort').hidden = !busy;
    $('history-save').hidden = !node || busy;
    $('history-propose').hidden = !ready || busy || (!node && !frame.params?.length);
    $('history-next').hidden = busy || hits.length < 2;
    $('history-query').hidden = busy || !point || !canQuery() || node?.history.source !== 'recorded-bounds';
    renderNode(node);
    drawBoxes();
  }
  function drawBoxes() {
    overlay.replaceChildren();
    if (!frame) return;
    const { width, height } = frame.viewport;
    for (const selected of nodes) {
      if (view.edited && screen.dataset.partialCount && !edits.supported(selected.id)) continue;
      const item = edits.displayed(selected);
      const primary = selected === nodes.at(-1);
      const b = item.bounds;
      if (!b || item.visible === false) continue;
      const box = element('div', primary ? 'history-box primary-box' : 'history-box selection-peer');
      box.dataset.nodeId = item.id;
      box.dataset.kind = item.kind;
      Object.assign(box.style, {
        left: (100 * b.x) / width + '%',
        top: (100 * b.y) / height + '%',
        width: (100 * b.w) / width + '%',
        height: (100 * b.h) / height + '%',
      });
      if (primary) {
        const label = element('span', '', item.name);
        label.style.top = (b.y * screen.clientHeight) / height >= 19 ? '-18px' : '0';
        box.append(label);
      }
      overlay.append(box);
    }
  }

  function reset() {
    abort();
    nodes = [];
    hits = [];
    point = index = null;
    layer = 0;
  }
  let deferredTree = false;
  function display(next, enabled, moving = false) {
    if (next && frame === next && !enabled && view.method === 'unavailable') {
      tree.unavailable();
      waitingPick = null;
      status.textContent = hint();
    }
    if (frame === next && ready === enabled) {
      if (ready && deferredTree && !moving) {
        deferredTree = false;
        index = decode(frame.objectIndex);
        tree.load(index);
      }
      return;
    }
    const wasSelected = nodes.length || multi || busy;
    const moved = frame !== next;
    if (moved) waitingPick = null;
    reset();
    frame = next;
    ready = enabled;
    if (!frame) multi = bottom = false;
    if (moved || !enabled) tree.reset(next);
    // A 2D index populates the tree synchronously. Publish this frame's
    // capabilities before the first eye button is painted.
    edits.display(ready ? frame : null, nodes);
    deferredTree = !!(ready && moving && frame.stateOnly && tree.model?.nodeList.length);
    if (ready && !deferredTree) {
      index = decode(frame.objectIndex);
      tree.load(index);
    }
    render();
    if (wasSelected) sync();
    if (ready && waitingPick) {
      const event = waitingPick;
      waitingPick = null;
      pick(event);
    }
  }

  function choose(node, source, append = false, toggle = false) {
    if (!node) {
      if (!append) nodes = [];
      tree.publish(nodes, false);
      render('该位置没有识别到对象，可换个位置或用画笔标记。');
      sync();
      return;
    }
    const existing = nodes.find((n) => n.id === node.id);
    if (append && !existing && nodes.length >= 32) {
      render('最多同时记录 32 个对象，请先取消部分选中。');
      sync();
      return;
    }
    const others = append ? nodes.filter((n) => n.id !== node.id) : [];
    const selected = {
      ...edits.selected(node),
      history: {
        source,
        point: { ...point },
        recordedFrame: frame.serial,
        generation: frame.generation,
        partial: source === 'recorded-bounds' && !!index?.partial,
      },
    };
    nodes = existing && toggle ? others : [...others, selected];
    tree.publish(nodes, false);
    const method =
      source === 'recorded-bounds'
        ? '录制时的屏幕范围 · 近似命中' + (index.partial ? ' · 部分对象' : '')
        : source === 'recorded-projection'
          ? '历史相机投影 · 按录制范围近似命中'
          : source === 'state-hit'
            ? '历史状态重绘 · 按场景点选'
            : '已核对重演画面 · 按场景点选';
    const scope =
      node.kind === 'canvas-draw'
        ? ' · 绘制项'
        : node.kind === 'dom' && node.components.includes('canvas')
          ? ' · 仅画布'
          : '';
    render(
      !nodes.length
        ? ''
        : method + scope + (hits.length > 1 ? ' · 第 ' + (layer + 1) + '/' + hits.length + ' 层' : ''),
    );
    sync();
  }

  function hitSource(node) {
    if (screen.dataset.projected || (screen.dataset.partialCount && node && !edits.supported(node.id)))
      return 'recorded-projection';
    return 'state-hit';
  }
  function layerIndex(layers, cycle) {
    if (!cycle && !bottom) return 0;
    return pickLayerIndex(layers.map((n) => n.id), nodes.at(-1)?.id, cycle, bottom);
  }
  function readHits(result, cycle) {
    const layers = Array.isArray(result.hits)
      ? result.hits.slice(0, 32).map((n) => sanitizeFrameNode(n)).filter(Boolean)
      : [];
    const cursor = layerIndex(layers, cycle);
    return { layers, cursor, node: layers[cursor] || sanitizeFrameNode(result.node) };
  }
  async function query(append = false, toggle = false, cycle = false) {
    if (!canQuery() || !ready || busy || !point) return;
    const location = { ...point, all: bottom || cycle };
    function apply(result, source) {
      const picked = readHits(result, cycle);
      hits = picked.layers;
      layer = picked.cursor;
      layerSource = source || hitSource(picked.node);
      choose(picked.node, layerSource, append, toggle);
    }
    if (frame.stateOnly) {
      const current = frame;
      operation = new AbortController();
      const { signal } = operation;
      busy = true;
      try {
        const result = await view.pick(frame, location);
        if (signal.aborted || current !== frame) return;
        busy = false;
        apply(result);
      } catch (e) {
        if (signal.aborted) return;
        busy = false;
        render(e.message);
        sync();
      }
      return;
    }
    if (!probe?.active) {
      abort();
      operation = new AbortController();
    }
    const { signal } = operation;
    busy = true;
    render(probe ? '正在读取对象…' : '正在独立重演此帧，保留原现场…');
    sync();
    try {
      if (!probe) {
        const result = await inspectFrame(
          frame,
          ({ done, total }) => {
            if (!signal.aborted && total)
              status.textContent = '只读重演中 · ' + Math.floor((100 * done) / total) + '%';
          },
          signal,
        );
        if (signal.aborted) return;
        probe = result;
        if (!index) tree.load();
      }
      const result = await probe.pick(location);
      if (signal.aborted) return;
      busy = false;
      apply(result, 'replayed-hit');
    } catch (error) {
      if (signal.aborted) return;
      abort();
      render('读取失败，原现场未切换。' + error.message + (nodes.length ? ' 保留此前选区。' : ''));
      sync();
    }
  }
  function clear() {
    if (nodes.length) beforeMove();
    reset();
    tree.publish([], true);
    render();
    sync();
  }
  function targetAt(event) {
    if (!ready || busy || !frame || !$('brush-layer').hidden || screen.hasAttribute('data-edit-pending'))
      return;
    const location = pointInFrame(
      image.getBoundingClientRect(),
      frame.viewport,
      event.clientX,
      event.clientY,
    );
    if (!location) return;
    index ||= decode(frame.objectIndex);
    const layers = hitsAt(index && { nodes: index.nodes.map(edits.displayed) }, location);
    const cursor =
      bottom && !event.altKey && layers.length > 1
        ? bottomHit(layers, index)
        : layerIndex(layers, event.altKey);
    const candidate = layers[cursor];
    const replay =
      canQuery() &&
      (!index ||
        (!candidate && index.partial) ||
        (candidate?.kind === 'dom' && candidate.components.includes('canvas')));
    return { location, layers, cursor, replay };
  }

  function hover(event) {
    if (event.pointerType !== 'mouse' || event.buttons) return preview.clear();
    const target = targetAt(event);
    if (!target) return preview.clear();
    const { viewport } = frame;
    if (!target.replay) return preview.show(target.layers[target.cursor], viewport);
    // Never start a replay on hover. Reuse only a previously verified frame.
    if (!frame.stateOnly && !probe?.active) return preview.clear();
    const location = { ...target.location, all: bottom || event.altKey };
    preview.query(async () => {
      const result = await (frame.stateOnly ? view.pick(frame, location) : probe.pick(location));
      const node = location.all ? readHits(result, event.altKey).node : sanitizeFrameNode(result.node);
      return { node, viewport };
    });
  }
  image.addEventListener('pointermove', hover);
  image.addEventListener('pointerdown', freeze);
  for (const type of ['pointerdown', 'pointerleave', 'pointercancel'])
    image.addEventListener(type, preview.clear);

  function pick(event) {
    // A pointer press can freeze playback between a seek and its draw
    // acknowledgement. Resolve once, and only against the same frame.
    if (
      frame &&
      (!ready || screen.hasAttribute('data-edit-pending')) &&
      view.method !== 'unavailable' &&
      $('brush-layer').hidden
    ) {
      const { clientX, clientY, ctrlKey, metaKey, shiftKey, altKey } = event;
      waitingPick = { clientX, clientY, ctrlKey, metaKey, shiftKey, altKey };
      return;
    }
    const target = targetAt(event);
    if (!target) return;
    tree.cancelSelection();
    if (document.body.dataset.workspace !== 'review') document.querySelector('[data-work="review"]').click();
    if (nodes.length) beforeMove();
    const toggle = multi || event.ctrlKey || event.metaKey;
    const append = toggle || event.shiftKey;
    point = target.location;
    hits = target.layers;
    layer = target.cursor;
    layerSource = 'recorded-bounds';
    if (target.replay) return query(append, toggle, event.altKey);
    if (index) choose(index.nodes.find((n) => n.id === hits[layer]?.id), layerSource, append, toggle);
    else render();
  }
  $('history-next').onclick = () => {
    if (busy || !hits.length) return;
    beforeMove();
    layer = (layer + 1) % hits.length;
    const hit = hits[layer];
    if (layerSource === 'recorded-bounds') choose(index.nodes.find((n) => n.id === hit.id), layerSource);
    else choose(hit, layerSource === 'replayed-hit' ? layerSource : hitSource(hit));
  };
  $('history-query').onclick = () => {
    beforeMove();
    query();
  };
  $('history-abort').onclick = () => {
    abort();
    render('已取消读取，现场进度不变。');
    sync();
  };
  $('history-save').onclick = () => {
    if (nodes.length && !busy) save(nodes.at(-1));
  };
  $('history-propose').onclick = () => {
    if (ready && !busy) {
      freeze();
      propose(frame, nodes, edits.proposals);
    }
  };
  return {
    edits,
    selectTree(id, event) {
      if (!frame) return;
      waitingPick = null;
      abortPending();
      if (!$('brush-layer').hidden) chooseHand();
      return tree.select(id, event);
    },
    visibility(id) {
      if (!ready) return;
      if (!$('brush-layer').hidden) chooseHand();
      return tree.select(id, null, (node) => {
        if (node) edits.visibility(node);
      });
    },
    refresh() {
      freeze();
      if (ready) tree.load((index ||= decode(frame.objectIndex)));
    },
    display,
    pick,
    clear,
    get nodes() {
      return nodes;
    },
    get multi() {
      return multi;
    },
    get bottom() {
      return bottom;
    },
    toggleBottom() {
      preview.clear();
      bottom = !bottom;
    },
    get busy() {
      return busy;
    },
    toggleMulti() {
      multi = !multi;
      if (tree.model) tree.model.multiSelect = multi;
      sync();
    },
    invalidate() {
      if (!frame) return;
      abort();
      render(nodes.length ? lastMessage : '');
      sync();
    },
  };
}
