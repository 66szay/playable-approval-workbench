import { $ } from '../ui/dom.js';

// One in-flight display request. While dragging the thumb, replace the pending
// destination instead of making the game render all intermediate positions.
export function createStateView({ request, post, inspectFrame, changed }) {
  const screen = $('timeline-screen'),
    image = $('timeline-image');
  let active,
    drawing = false,
    queued,
    probe,
    timer,
    revision = 0,
    ready,
    controller;
  function layout() {
    if (!ready) return;
    const target = $(probe ? 'replay-candidate' : 'game-frame');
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
  function cancel() {
    clearTimeout(timer);
    controller?.abort();
    controller = probe = null;
    queued = null;
    ready = null;
    delete screen.dataset.rendered;
    delete screen.dataset.method;
    delete document.body.dataset.stateView;
    delete image.dataset.ready;
    revision++;
  }
  function leave() {
    if (!active) return;
    cancel();
    active = null;
    post('stateView', { action: 'leave' });
  }
  function complete(frame, method) {
    if (frame !== active) return;
    ready = frame;
    document.body.dataset.stateView = probe ? 'remote' : 'local';
    screen.dataset.method = method;
    screen.dataset.rendered = String(frame.serial);
    image.dataset.ready = 'true';
    screen.removeAttribute('data-wait');
    layout();
    changed();
  }
  function error(msg) {
    delete document.body.dataset.stateView;
    screen.dataset.wait = msg;
    screen.dataset.method = 'unavailable';
    changed();
  }
  function replay(frame, token) {
    delete document.body.dataset.stateView;
    if (!frame.trace || !frame.canRestore) {
      error(frame.unavailable || '此时间点缺少可重绘的状态，请选择相邻标记');
      return;
    }
    screen.dataset.wait = '正在重演该时间点…';
    // Never spin up a separate game for every pointermove.
    timer = setTimeout(async () => {
      if (token !== revision) return;
      controller = new AbortController();
      try {
        const result = await inspectFrame(
          frame,
          ({ done, total }) => {
            if (token === revision && total)
              screen.dataset.wait = '重演中 · ' + Math.floor((done * 100) / total) + '%';
          },
          controller.signal,
        );
        if (token !== revision) return;
        probe = result;
        complete(frame, 'replay');
      } catch (e) {
        if (token === revision) error('该时间点无法重建 · ' + e.message);
      }
    }, 75);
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
      if (result.method) complete(frame, result.method);
      else replay(frame, token);
    } catch (e) {
      if (token === revision) error('历史状态读取失败 · ' + e.message);
    } finally {
      drawing = false;
      if (queued) draw();
    }
  }
  function show(frame) {
    if (!frame?.stateOnly) return leave();
    if (active === frame) return;
    const smooth = !!ready && !probe && frame.localState;
    cancel();
    active = frame;
    if (smooth) document.body.dataset.stateView = 'local';
    screen.dataset.wait = smooth ? '' : '正在重绘…';
    queued = frame;
    draw();
  }
  function canPick(frame) {
    return ready === frame && screen.dataset.method !== '2d';
  }
  async function pick(frame, point) {
    if (!canPick(frame)) throw Error('请等待当前状态重绘');
    const token = revision;
    const result = probe
      ? await probe.pick(point)
      : (await request('stateView', { action: 'pick', serial: frame.serial, ...point })).node;
    if (token !== revision) throw Error('已切换时间点');
    return result;
  }
  async function nodes(frame, action, ids) {
    if (!canPick(frame)) return [];
    const token = revision;
    const list = probe
      ? await probe.nodes(action, ids)
      : (await request('stateView', { action, ids, serial: frame.serial })).nodes;
    if (token !== revision || ready !== frame) return [];
    return Array.isArray(list) ? list : [];
  }
  return {
    show,
    leave,
    pick,
    nodes,
    canPick,
    ready: (frame) => frame === ready,
    get method() {
      return screen.dataset.method;
    },
  };
}
