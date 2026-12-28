import { setTimeout as delay } from 'node:timers/promises';

// Only the throwaway parent page has access to the local asset response.
// Run the same prepared document as the reference viewer, without any of
// the main workbench's bridge, session storage or recording hooks.
async function mount(size) {
  const response = await fetch('/asset', { credentials: 'omit', redirect: 'error' });
  const data = await response.arrayBuffer();
  if (!response.ok || data.byteLength !== size) throw Error('未能读取完整的参考作品');
  const doc = await window.referenceCover.html(data);
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('allow', 'autoplay');
  frame.referrerPolicy = 'no-referrer';
  frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0';
  document.body.replaceChildren(frame);
  frame.srcdoc = doc;
}

function surface() {
  if (!document.body || document.readyState === 'loading') return 'loading';
  const visible = (node) => {
    const rect = node.getBoundingClientRect();
    if (
      !rect.width ||
      !rect.height ||
      rect.right <= 0 ||
      rect.bottom <= 0 ||
      rect.left >= innerWidth ||
      rect.top >= innerHeight
    )
      return false;
    const style = getComputedStyle(node);
    return style.visibility !== 'hidden' && Number(style.opacity) > 0;
  };
  const loaders = document.querySelectorAll('#yc-package-loading,#loading,#splash,.loading-screen');
  if ([...loaders].some(visible)) return 'loading';
  const text = document.body.innerText.trim();
  if (text.length < 120 && /^(?:loading\b|unpacking\b|正在(?:加载|解压)|加载中|\d{1,3}\s*%$)/im.test(text))
    return 'loading';
  // A progress element can equally be a permanent health bar in an active HUD.
  const dynamic = document.querySelectorAll('canvas,progress,[role=progressbar]');
  return [...dynamic].some(visible) ? 'dynamic' : 'dom';
}

// Sample the browser's composited pixels, including WebGL frames that discard
// their drawing buffers. A centered splash logo or a narrow progress bar can
// have many colours while leaving almost the entire frame empty.
async function measure(jpeg) {
  const image = new Image();
  image.src = 'data:image/jpeg;base64,' + jpeg;
  await image.decode();
  const canvas = document.createElement('canvas');
  const w = (canvas.width = 45),
    h = (canvas.height = 80);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h).data;
  const histogram = new Uint16Array(4096);
  let dominant = 0,
    colors = 0,
    edges = 0,
    rows = 0;
  for (let y = 0; y < h; y++) {
    const start = edges;
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x);
      const r = pixels[i],
        g = pixels[i + 1],
        b = pixels[i + 2];
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      if (++histogram[key] === 1) colors++;
      dominant = Math.max(dominant, histogram[key]);
      const differs = (j) =>
        Math.max(Math.abs(r - pixels[j]), Math.abs(g - pixels[j + 1]), Math.abs(b - pixels[j + 2])) > 14;
      if ((x && differs(i - 4)) || (y && differs(i - 4 * w))) edges++;
    }
    if (edges - start >= 2) rows++;
  }
  return { colors, edges, rows, coverage: 1 - dominant / (w * h) };
}

export async function captureHtmlCover(page, bytes, signal) {
  const deadline = performance.now() + 20000;
  signal.throwIfAborted();
  await page.setViewportSize({ width: 288, height: 512 });
  await page.evaluate(mount, bytes.byteLength);
  let best,
    score = -1,
    since = 0;
  while (performance.now() + 500 < deadline) {
    await delay(best ? 320 : 420, undefined, { signal });
    const frame = page.frames()[1];
    if (!frame || frame.url() !== 'about:srcdoc') continue;
    const kind = await frame.evaluate(surface);
    if (kind === 'loading') continue;
    signal.throwIfAborted();
    const remaining = deadline - performance.now();
    if (remaining < 100) break;
    const jpeg = await page.screenshot({ type: 'jpeg', quality: 78, scale: 'css', timeout: remaining });
    signal.throwIfAborted();
    const { colors, edges, rows, coverage } = await page.evaluate(measure, jpeg.toString('base64'));
    if (!edges || colors < 2) continue;
    if (kind === 'dynamic' && (coverage < 0.09 || (rows < 10 && coverage < 0.24))) continue;
    const quality = edges + colors + coverage * 100;
    if (quality > score) {
      best = jpeg;
      score = quality;
    }
    // Let the first paint settle; use the more detailed frame during a fade.
    const now = performance.now();
    since ||= now;
    if (now - since >= (kind === 'dynamic' ? 850 : 300)) break;
  }
  signal.throwIfAborted();
  if (!best) throw Error('参考作品未能在时限内显示可用画面');
  return best;
}
