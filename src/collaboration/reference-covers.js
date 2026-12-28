import { el } from './elements.js';

// A visible card only receives a compressed cover. Keep neither the original
// nor a live HTML player, decoder or WebGL viewer in the grid.
export function createCovers(list, thumbnail, lifetime) {
  const visible = new Set(),
    pending = new Map(),
    urls = new Map(),
    failed = new Set();
  let timer,
    paused = false;
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting && target.isConnected) visible.add(target);
        else {
          visible.delete(target);
          // Release decoded bitmaps outside the viewport. Recently seen cards
          // retain only a small compressed blob for fast scroll-back.
          if (target.dataset.ready) {
            target.querySelector('img')?.remove();
            delete target.dataset.ready;
          }
        }
      }
      schedule();
    },
    { root: list },
  );
  function schedule() {
    clearTimeout(timer);
    if (!paused && !document.hidden && !lifetime.aborted) timer = setTimeout(pump, 110);
  }
  function pump() {
    if (paused || document.hidden || lifetime.aborted) return;
    for (const [target, controller] of pending) if (!visible.has(target)) controller.abort();
    // Avoid queueing all of a slow game's siblings behind its first launch.
    const queue = [...visible].sort((a, b) => Number(!!a.dataset.game) - Number(!!b.dataset.game));
    for (const target of queue) {
      const id = target.dataset.file;
      if (!target.isConnected || target.dataset.ready || pending.has(target) || failed.has(id)) continue;
      const url = urls.get(id);
      if (url) show(target, url);
      else if (pending.size < 4) fetchCover(target, id);
    }
  }
  function show(target, url) {
    const img = el('img');
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    img.src = url;
    target.dataset.ready = 'true';
    target.append(img);
  }
  async function fetchCover(target, id) {
    const controller = new AbortController();
    pending.set(target, controller);
    target.dataset.loading = '';
    try {
      const blob = await thumbnail(id, controller.signal);
      if (controller.signal.aborted || lifetime.aborted || !target.isConnected) return;
      if (!/^image\/(jpeg|webp)$/.test(blob.type) || !blob.size || blob.size > 262144)
        throw Error('缩略图不可用');
      const url = URL.createObjectURL(blob);
      urls.set(id, url);
      show(target, url);
      if (urls.size > 48) {
        const oldest = urls.keys().next().value;
        URL.revokeObjectURL(urls.get(oldest));
        urls.delete(oldest);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        failed.add(id);
        target.title = '未能生成封面，仍可点击预览';
      }
    } finally {
      delete target.dataset.loading;
      pending.delete(target);
      schedule();
    }
  }
  function cancel() {
    clearTimeout(timer);
    for (const controller of pending.values()) controller.abort();
  }
  function reset() {
    cancel();
    observer.disconnect();
    visible.clear();
  }
  lifetime.addEventListener(
    'abort',
    () => {
      reset();
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
      list.replaceChildren();
    },
    { once: true },
  );
  document.addEventListener('visibilitychange', () => (document.hidden ? cancel() : schedule()), {
    signal: lifetime,
  });
  return {
    reset,
    watch(target, id, kind) {
      target.dataset.file = id;
      if (kind === 'html') target.dataset.game = '1';
      observer.observe(target);
    },
    pause() {
      paused = true;
      cancel();
    },
    resume() {
      paused = false;
      schedule();
    },
  };
}
