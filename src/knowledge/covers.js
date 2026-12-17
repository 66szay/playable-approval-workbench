import { showPreview, tag } from './preview.js';

// Decode at most one uncovered card at a time. A project imported from disk
// has no precomputed posters, and a page can have dozens of GL contexts.
export function coverQueue() {
  const cache = new WeakMap(),
    queue = [];
  let active = null,
    timer = 0,
    serial = 0;
  function reset() {
    serial++;
    clearTimeout(timer);
    queue.length = 0;
    active?.();
    active = null;
  }
  function visible(job) {
    if (!job.box.isConnected) return false;
    const r = job.box.getBoundingClientRect();
    return r.height > 0 && r.top < innerHeight + 180 && r.bottom >= -180;
  }
  function next() {
    if (active) return;
    let job;
    while (queue.length && !job) {
      const item = queue.shift();
      if (visible(item)) job = item;
      else item.box.dataset.queued = 'false';
    }
    if (!job) return;
    const { box, entry, lib, apply } = job,
      ticket = serial;
    const mount = tag('span', 'kb-render-cover');
    mount.setAttribute('aria-hidden', 'true');
    box.append(mount);
    let clean,
      closed = false;
    active = () => {
      if (closed) return;
      closed = true;
      clean?.();
      mount.remove();
      clearTimeout(timer);
    };
    function finish() {
      if (ticket !== serial || closed) return;
      active();
      active = null;
      timer = setTimeout(next, 50);
    }
    timer = setTimeout(finish, 6000);
    clean = showPreview(mount, lib, entry, {
      compact: true,
      still: true,
      onFail: finish,
      onReady(stage, engine) {
        if (ticket !== serial || closed) return;
        try {
          const canvas = stage.querySelector('canvas');
          if (!canvas || !canvas.width || !canvas.height) return;
          const image = document.createElement('canvas');
          image.width = 300;
          image.height = 200;
          const ctx = image.getContext('2d', { willReadFrequently: true });
          const scale = Math.min(image.width / canvas.width, image.height / canvas.height);
          const w = canvas.width * scale,
            h = canvas.height * scale;
          let best = 0,
            poster;
          for (const t of engine?.duration ? [0.49, 0.21, 0.72] : [0]) {
            engine?.draw(t * engine.duration);
            ctx.clearRect(0, 0, 300, 200);
            ctx.drawImage(canvas, (300 - w) / 2, (200 - h) / 2, w, h);
            const pixels = ctx.getImageData(0, 0, 300, 200).data;
            let alpha = 0;
            for (let i = 3; i < pixels.length; i += 8) alpha += pixels[i];
            if (alpha > best) {
              best = alpha;
              poster = image.toDataURL('image/webp', 0.82);
            }
          }
          if (poster && ticket === serial && box.isConnected) {
            cache.set(entry, poster);
            apply(poster);
          }
        } finally {
          finish();
        }
      },
    });
  }
  function add(box, entry, lib, apply) {
    if (cache.has(entry)) return apply(cache.get(entry));
    if (!['spine', 'clip', 'particle'].includes(entry.preview?.type) && entry.kind !== 'model') return;
    queue.push({ box, entry, lib, apply });
    if (!active) {
      clearTimeout(timer);
      timer = setTimeout(next, 110);
    }
  }
  return { add, reset };
}
