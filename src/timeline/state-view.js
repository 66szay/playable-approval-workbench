import { $ } from '../ui/dom.js';

// The state viewer has no way to run the game's input trace. Only the
// explicit restore action in panel.js may instantiate a replacement game.
export function createStateView({ request, post, changed, missed }) {
  const screen = $('timeline-screen'),
    image = $('timeline-image');
  let active,
    ready,
    drawing = false,
    queued,
    revision = 0;
  // Hot inspection data is local to this pause. Never share mutable engine
  // objects, IDs or results with a replacement game after restoring.
  const details = new Map();
  let cachedRows = 0;
  function layout() {
    if (!active) return;
    const target = $('game-frame');
    if (!target) return;
    const preview = $('viewport-preview');
    preview.style.setProperty('--history-width', screen.style.width);
    preview.style.setProperty('--history-height', screen.style.height);
    preview.style.setProperty(
      '--history-scale-x',
      String(parseFloat(screen.style.width) / Math.max(1, target.clientWidth)),
    );
    preview.style.setProperty(
      '--history-scale-y',
      String(parseFloat(screen.style.height) / Math.max(1, target.clientHeight)),
    );
  }
  new ResizeObserver(layout).observe(screen);
  function reset() {
    revision++;
    queued = ready = null;
    delete screen.dataset.rendered;
    delete screen.dataset.method;
    delete screen.dataset.wait;
    delete image.dataset.ready;
  }
  function leave() {
    if (!active) return;
    reset();
    active = null;
    details.clear();
    cachedRows = 0;
    delete document.body.dataset.stateView;
    post('stateView', { action: 'leave' });
  }
  function unavailable(reason) {
    screen.dataset.method = 'unavailable';
    screen.dataset.wait = reason || '此时刻没有缓存画面';
    delete document.body.dataset.stateView;
    changed();
  }
  async function draw() {
    if (drawing || !queued) return;
    drawing = true;
    const frame = queued,
      token = revision;
    queued = null;
    try {
      const result = await request('stateView', { action: 'show', serial: frame.serial });
      if (token !== revision || result.serial !== frame.serial) return;
      if (!result.method) {
        if (!missed(frame)) unavailable('状态已失效，无法在本地重绘');
        return;
      }
      ready = frame;
      screen.dataset.method = result.method;
      screen.dataset.rendered = String(frame.serial);
      image.dataset.ready = 'true';
      changed();
    } catch (e) {
      if (token === revision) unavailable('历史状态读取失败 · ' + e.message);
    } finally {
      drawing = false;
      if (queued) draw();
    }
  }
  function show(frame, usable) {
    if (!frame?.stateOnly) return leave();
    if (active === frame) return;
    const previous = active;
    reset();
    active = frame;
    if (!usable) {
      if (previous) post('stateView', { action: 'leave' });
      return unavailable(frame.canRestore ? '此点仅有操作轨迹，可手动回溯' : frame.unavailable);
    }
    // Leave the last presentation visible through a burst of inputs. Its
    // hit regions and details are invalidated immediately, before the next draw.
    document.body.dataset.stateView = 'local';
    if (
      !previous ||
      previous.viewport.width !== frame.viewport.width ||
      previous.viewport.height !== frame.viewport.height
    )
      layout();
    queued = frame;
    draw();
  }
  function canPick(frame) {
    return ready === frame && screen.dataset.method !== '2d';
  }
  async function query(frame, data) {
    if (!canPick(frame)) throw Error('请等待当前状态重绘');
    const token = revision;
    const result = await request('stateView', { ...data, serial: frame.serial });
    if (token !== revision || ready !== frame || result.serial !== frame.serial) throw Error('已切换时间点');
    return result;
  }
  async function nodes(frame, action, ids) {
    if (!canPick(frame)) return [];
    const key = JSON.stringify([frame.serial, action, ids]);
    if (details.has(key)) return details.get(key);
    const { nodes } = await query(frame, { action, ids });
    if (!Array.isArray(nodes)) return [];
    if (nodes.length && nodes.length <= 4000 && !details.has(key)) {
      while (details.size >= 24 || cachedRows + nodes.length > 4000) {
        const oldest = details.keys().next().value;
        cachedRows -= details.get(oldest).length;
        details.delete(oldest);
      }
      details.set(key, nodes);
      cachedRows += nodes.length;
    }
    return nodes;
  }
  return {
    show,
    leave,
    canPick,
    nodes,
    pick: async (frame, point) => (await query(frame, { action: 'pick', ...point })).node,
    ready: (frame) => frame === ready,
    get method() {
      return screen.dataset.method;
    },
  };
}
