import { attachment, pictureSize, validAttachment } from '../runtime/picture.js';

const accent = '#007e8b';
const ink = '#10242b';
const limit = 1600000;
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

function regions(cards) {
  const result = new Map();
  for (const card of cards) {
    for (const [index, target] of (card.targets || []).entries()) {
      const n = card.numbers?.[index];
      if (!Number.isSafeInteger(n) || n < 1 || result.has(n)) continue;
      const { x, y, w, h } = target?.box || {};
      if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
      const left = Math.max(0, x),
        top = Math.max(0, y);
      const right = Math.min(1, x + w),
        bottom = Math.min(1, y + h);
      if (left < right && top < bottom) result.set(n, { n, left, top, right, bottom });
    }
  }
  return [...result.values()];
}

// Keep a visible opening in the outline even for a sub-pixel target at an edge.
function span(start, end, size, edge) {
  const width = clamp((end - start) * size, 3 * edge, size - 2 * edge);
  const left = clamp(((start + end) * size - width) / 2, edge, size - width - edge);
  return [left, left + width];
}

function distance(x, y, b) {
  return Math.hypot(x - clamp(x, b.left, b.right), y - clamp(y, b.top, b.bottom));
}

// Sample a small luminance grid once. A high contrast patch often contains
// text or icons that should remain visible next to the selection.
function contrastAt(source, gap) {
  const scan = document.createElement('canvas');
  const scale = Math.min(1, 384 / Math.max(source.width, source.height));
  scan.width = Math.ceil(source.width * scale);
  scan.height = Math.ceil(source.height * scale);
  const ctx = scan.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, scan.width, scan.height);
  const { data } = ctx.getImageData(0, 0, scan.width, scan.height);
  return (x, y) => {
    let min = 255,
      max = 0;
    for (let row = -2; row <= 2; row++) {
      const line = Math.floor((y + (row * gap) / 3) * scale) * scan.width;
      for (let col = -2; col <= 2; col++) {
        const i = 4 * (line + Math.floor((x + (col * gap) / 3) * scale));
        const value = (3 * data[i] + 6 * data[i + 1] + data[i + 2]) / 10;
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }
    return Math.max(0, max - min - 12);
  };
}

function placeBadges(boxes, canvas, gap) {
  const { width, height } = canvas;
  const contrast = contrastAt(canvas, gap);
  const badges = [];
  for (const box of boxes) {
    let best;
    function tryPoint(x, y) {
      if (best?.cost <= gap + 1e-6) return;
      x = clamp(x, gap, width - gap);
      y = clamp(y, gap, height - gap);
      if (badges.some((b) => Math.hypot(x - b.x, y - b.y) < 2 * gap)) return;
      // Prefer a short leader and keep the number outside all marked objects.
      let cost = distance(x, y, box);
      for (const b of boxes) cost += Math.max(0, gap - distance(x, y, b)) * (b === box ? 6 : 2);
      if (best && cost >= best.cost) return;
      cost += (contrast(x, y) * gap) / 120;
      if (!best || cost < best.cost) best = { x, y, box, cost };
    }
    const { left, top, right, bottom } = box;
    for (const y of [top + (bottom - top) * 0.4, top, bottom]) {
      tryPoint(left - gap, y);
      tryPoint(right + gap, y);
    }
    for (const x of [left, right, (left + right) / 2]) {
      tryPoint(x, top - gap);
      tryPoint(x, bottom + gap);
    }
    // Coincident objects can exhaust all four sides and corners.
    if (!best) {
      for (let y = gap; y <= height - gap; y += 2 * gap)
        for (let x = gap; x <= width - gap; x += 2 * gap) tryPoint(x, y);
    }
    if (!best) throw Error('截图过小，无法清晰标出全部对象');
    badges.push(best);
  }
  return badges;
}

function draw(ctx, marks) {
  const { width, height } = ctx.canvas;
  const r = clamp(Math.round(Math.min(width, height) / 30), 11, 42);
  const rim = Math.max(1, Math.round(r / 11));
  const line = Math.max(2, Math.round(r / 5));
  const edge = Math.ceil(line / 2) + 2 * rim;
  const boxes = marks.map((mark) => {
    const [left, right] = span(mark.left, mark.right, width, edge);
    const [top, bottom] = span(mark.top, mark.bottom, height, edge);
    return { n: mark.n, left, right, top, bottom };
  });
  const badges = placeBadges(boxes, ctx.canvas, r + edge + 3 * rim);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const { x, y, box } of badges) {
    ctx.moveTo(x, y);
    ctx.lineTo(clamp(x, box.left, box.right), clamp(y, box.top, box.bottom));
  }
  for (const b of boxes) ctx.rect(b.left, b.top, b.right - b.left, b.bottom - b.top);
  for (const [color, thickness] of [
    [ink, line + 4 * rim],
    ['white', line + 2 * rim],
    [accent, line],
  ]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = thickness;
    ctx.stroke();
  }
  ctx.textAlign = 'center';
  ctx.font = 'bold ' + Math.round(1.22 * r) + 'px Arial, sans-serif';
  for (const { x, y, box } of badges) {
    for (const [color, radius] of [
      [ink, r + 2 * rim],
      ['white', r + rim],
      [accent, r],
    ]) {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    const label = String(box.n);
    const metrics = ctx.measureText(label);
    ctx.fillStyle = 'white';
    ctx.fillText(
      label,
      x,
      y + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2,
      1.55 * r,
    );
  }
}

// Always decode first, including unmarked screenshots. Never replace the
// original evidence or attach an arbitrary URL supplied by a playable.
export async function markReviewImage(image, cards) {
  if (typeof image !== 'string' || !/^data:image\/(?:jpeg|png|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(image))
    throw Error('批注截图格式无效');
  const original = new Image();
  original.src = image;
  try {
    await original.decode();
  } catch {
    throw Error('无法读取批注截图');
  }
  const marks = regions(cards);
  if (!marks.length && image.length <= limit) return { image, boxed: [] };
  const w = original.naturalWidth,
    h = original.naturalHeight;
  const canvas = document.createElement('canvas');
  const scale = marks.length ? Math.max(1, 256 / Math.min(w, h)) : 1;
  Object.assign(canvas, pictureSize(w, h, scale));
  if (marks.length && Math.min(canvas.width, canvas.height) < 40) throw Error('截图过窄，无法标注对象');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('无法创建批注画布');
  ctx.drawImage(original, 0, 0, canvas.width, canvas.height);
  if (marks.length) draw(ctx, marks);
  const boxed = marks.map((mark) => mark.n);
  if (image.startsWith('data:image/png;')) {
    const png = canvas.toDataURL('image/png');
    if (png.startsWith('data:image/png;') && png.length <= limit) return { image: png, boxed };
  }
  const jpeg = attachment(canvas).image;
  if (!validAttachment(jpeg)) throw Error('无法生成批注截图');
  return { image: jpeg, boxed };
}
