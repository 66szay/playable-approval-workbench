import { element } from '../ui/dom.js';

// The host owns the preview. Keep it outside the scaled game and the recorded
// image so it cannot receive clicks or become part of a screenshot.
export function createPickPreview(container) {
  const layer = element('div', 'pick-preview'),
    box = element('div', 'pick-preview-box'),
    label = element('span', 'pick-preview-label');
  layer.hidden = true;
  layer.setAttribute('aria-hidden', 'true');
  layer.append(box, label);
  container.append(layer);

  let previous,
    pending,
    reading = false;
  function clear() {
    pending = null;
    previous = null;
    if (layer.hidden) return;
    layer.hidden = true;
    delete layer.dataset.nodeId;
  }
  function show(node, viewport) {
    pending = null;
    if (!node || node.visible === false || !viewport) return clear();
    const { width, height } = viewport;
    // A scene may expose a name without any projectable geometry. In that
    // case show just the name in the corner, without inventing a rectangle.
    const { x, y, w, h } = node.bounds || { x: 0, y: 0, w: width, h: height };
    if (![x, y, w, h, width, height].every(Number.isFinite) || width <= 0 || height <= 0)
      return clear();
    const left = Math.max(0, x / width),
      top = Math.max(0, y / height),
      right = Math.min(1, (x + w) / width),
      bottom = Math.min(1, (y + h) / height);
    if (right <= left || bottom <= top) return clear();

    // Keep the label still while the pointer travels within the same object.
    const key = [node.id, node.name, !!node.bounds, left, top, right, bottom];
    if (previous && key.every((value, i) => value === previous[i])) return;
    previous = key;
    layer.dataset.nodeId = node.id;
    layer.hidden = false;
    box.hidden = !node.bounds;
    box.style.left = left * 100 + '%';
    box.style.top = top * 100 + '%';
    box.style.width = (right - left) * 100 + '%';
    box.style.height = (bottom - top) * 100 + '%';
    label.textContent = node.name || '(未命名)';
    const screen = layer.getBoundingClientRect();
    const gap = 4,
      above = top * screen.height - label.offsetHeight - gap,
      below = bottom * screen.height + gap;
    const maxY = screen.height - label.offsetHeight;
    const anchor = above >= 0 ? above : below <= maxY ? below : top * screen.height + gap;
    label.style.left = Math.max(0, Math.min(left * screen.width, screen.width - label.offsetWidth)) + 'px';
    label.style.top = Math.max(0, Math.min(anchor, maxY)) + 'px';
  }

  // The editor camera and verified replays both pick across a frame boundary.
  // Limit them to one in-flight query, discarding superseded or cancelled hits.
  async function query(read) {
    pending = read;
    if (reading) return;
    reading = true;
    while (pending) {
      const current = pending;
      let result;
      try {
        result = await current();
      } catch {
        // Switching views can release a frame while a hit test is in progress.
      }
      if (pending === current) show(result?.node, result?.viewport);
    }
    reading = false;
  }
  window.addEventListener('blur', clear);
  container.addEventListener('pointerleave', clear);
  new ResizeObserver(clear).observe(container);
  return { show, clear, query };
}
