import { validAttachment } from '../runtime/picture.js';
import { locate, thumbnailLimit } from './model.js';

// A few JPEG artifacts or a faint loading logo on black are not a game frame.
// Check each colour separately to keep dark scenes and equal-luminance artwork.
export function hasPicture(pixels) {
  const count = pixels.length / 4;
  let visible = 0;
  for (let i = 0; i < pixels.length; i += 4)
    if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) >= 48) visible++;
  if (!count || visible < count * 0.02) return false;
  for (let channel = 0; channel < 3; channel++) {
    let sum = 0,
      squares = 0;
    for (let i = channel; i < pixels.length; i += 4) {
      sum += pixels[i];
      squares += pixels[i] * pixels[i];
    }
    if (squares / count - (sum / count) ** 2 >= 36) return true;
  }
  return false;
}

export function thumbnail(source, original = '') {
  const width = source.naturalWidth ?? source.width;
  const height = source.naturalHeight ?? source.height;
  if (!width || !height) return '';
  const ratio = Math.min(1, 192 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * ratio));
  canvas.height = Math.max(1, Math.round(height * ratio));
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  if (!hasPicture(ctx.getImageData(0, 0, canvas.width, canvas.height).data)) return '';
  if (original) return original;
  for (const quality of [0.8, 0.55, 0.35]) {
    const data = canvas.toDataURL('image/jpeg', quality);
    if (data.length <= thumbnailLimit && validAttachment(data)) return data;
  }
  return '';
}

export async function checkedThumbnail(data) {
  if (!data) return '';
  try {
    const image = new Image();
    image.src = data;
    await image.decode();
    return thumbnail(image, data);
  } catch {
    return '';
  }
}

async function fromCover(blob) {
  if (!blob || blob.size > 262144 || !/^image\/(jpeg|webp)$/.test(blob.type)) return '';
  const bitmap = await createImageBitmap(blob);
  try {
    return thumbnail(bitmap);
  } finally {
    bitmap.close();
  }
}

// Only an explicitly opened original can write a thumbnail to the manifest.
// Isolated covers for other visible cards stay in the local service's cache.
export function versionCovers(c) {
  const visible = new Set(),
    pending = new Map(),
    cache = new Map();
  let ref, timer;
  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const image = target.querySelector('img');
      if (isIntersecting && target.isConnected) visible.add(image);
      else visible.delete(image);
    }
    schedule();
  });
  function show(image, data) {
    if (!data) return;
    image.src = data;
    image.hidden = false;
    image.parentElement.title = image.alt;
  }
  function cached(image) {
    const hash = image.dataset.pjHash;
    const hit = cache.get(hash);
    if (!hit || hit.saved !== ref.doc.thumbnails?.[hash]) return false;
    show(image, hit.data);
    return true;
  }
  function saved(hash, data) {
    if (!ref) return;
    pending.get(hash)?.abort();
    pending.delete(hash);
    cache.set(hash, { saved: data, data });
    for (const image of document.querySelectorAll('#pj-page img[data-pj-hash="' + hash + '"]'))
      show(image, data);
  }
  async function load(hash, signal) {
    const stored = ref.doc.thumbnails?.[hash];
    let data = await checkedThumbnail(stored);
    try {
      if (!data && !signal.aborted) {
        // The live player is already capturing its own original. A draft,
        // however, must never supply the picture for its saved version.
        const playing = c.bound && locate(ref.doc, c.bound).item.sha256 === hash;
        if (!playing || ref.doc.drafts.some((d) => d.packageId === c.bound))
          data = await fromCover(await c.host.versionCover(ref, hash, signal));
      }
    } catch {
      // Offline, older service, unreadable package or cancelled request.
    }
    if (signal.aborted) return;
    pending.delete(hash);
    cache.set(hash, { saved: stored, data });
    if (cache.size > 64) cache.delete(cache.keys().next().value);
    for (const image of visible) if (image.dataset.pjHash === hash) show(image, data);
    schedule();
  }
  function schedule() {
    clearTimeout(timer);
    if (ref) timer = setTimeout(pump, 100);
  }
  function pump() {
    const wanted = new Set();
    for (const image of visible) {
      if (document.hidden || !image.isConnected || !image.hidden || cached(image)) continue;
      wanted.add(image.dataset.pjHash);
    }
    for (const [hash, controller] of pending) {
      if (wanted.has(hash)) continue;
      controller.abort();
      pending.delete(hash);
    }
    for (const hash of wanted) {
      if (pending.size >= 4) break;
      if (pending.has(hash)) continue;
      const controller = new AbortController();
      pending.set(hash, controller);
      load(hash, controller.signal);
    }
  }
  function mount() {
    observer.disconnect();
    visible.clear();
    const page = document.getElementById('pj-page');
    const next = page.querySelector('.pj-version') ? c.ref : null;
    if (next !== ref) {
      clearTimeout(timer);
      for (const controller of pending.values()) controller.abort();
      pending.clear();
      cache.clear();
      ref = next;
    }
    for (const image of page.querySelectorAll('img[data-pj-hash]')) {
      cached(image);
      if (image.hidden) observer.observe(image.parentElement);
    }
    if (pending.size) schedule();
  }
  document.addEventListener('visibilitychange', schedule);
  return {
    mount,
    saved,
    connected() {
      for (const [hash, hit] of cache) if (!hit.data) cache.delete(hash);
      schedule();
    },
  };
}
