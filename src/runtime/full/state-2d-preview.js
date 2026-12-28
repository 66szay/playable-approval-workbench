import { encodeRecording, pictureSize } from '../picture.js';

// A board can use the same inline texture on hundreds of elements, including
// pseudo-elements. Give each distinct, already validated bitmap one CSS
// variable in this detached SVG only. The original recorded styles stay intact.
function snapshotBody(state, images, build, preview) {
  const backgrounds = new Map();
  function reference(value) {
    let name = backgrounds.get(value);
    if (!name) {
      name = '--review-bg-' + backgrounds.size;
      backgrounds.set(value, name);
    }
    return 'var(' + name + ')';
  }
  // Only substitute already validated bitmap tokens. A gradient, including
  // the commas within rgba() and between color stops, stays intact.
  const body = build(state.body, images, preview, undefined, (value) =>
    value.replace(/url\("data:image\/[^"]+"\)/gi, reference),
  );
  for (const [value, name] of backgrounds) body.style.setProperty(name, value);
  return body;
}

// Preserve stacking contexts for attachments and detailed mixed-canvas
// thumbnails. Convert only detached copies, never live game canvases.
function stackedBody(state, images, build) {
  const body = snapshotBody(state, images, build, false);
  for (const canvas of body.querySelectorAll('canvas')) {
    const img = document.createElement('img');
    img.width = canvas.width;
    img.height = canvas.height;
    img.style.cssText = canvas.style.cssText;
    img.src = canvas.toDataURL('image/png');
    if (!img.src.startsWith('data:image/png;base64,')) throw Error('历史画布不可读');
    canvas.replaceWith(img);
  }
  const markup = new XMLSerializer().serializeToString(body);
  if (markup.length > 24 * 1024 * 1024) throw Error('历史画面过大');
  return markup;
}

export async function attachment2D(state, images, build) {
  const markup = stackedBody(state, images, build);
  const canvas = document.createElement('canvas');
  Object.assign(canvas, pictureSize(state.width, state.height, Math.max(1, window.devicePixelRatio || 1)));
  const { width, height } = canvas;
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height +
    '" viewBox="0 0 ' + state.width + ' ' + state.height + '" preserveAspectRatio="none">' +
    '<foreignObject width="100%" height="100%">' + markup + '</foreignObject></svg>';
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await image.decode();
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'Canvas';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = state.background;
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  return { ...(await encodeRecording(canvas)), surface: 'state-2d' };
}

// Redraw only a selected recording point. Compact cards never serialize
// canvases or read back pixels while the game is running.
export async function preview2D(state, width, height, images, paint, build, compact = false) {
  if (
    !state?.width ||
    !state.height ||
    ![width, height].every((v) => Number.isInteger(v) && v > 0 && v <= 512)
  )
    return null;
  try {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    const scale = Math.min(width / state.width, height / state.height);
    const dx = (width - state.width * scale) / 2,
      dy = (height - state.height * scale) / 2;
    const layers = [];
    let dom = false;
    function visit(row, opacity) {
      if (typeof row === 'string') {
        if (row.trim()) dom = true;
        return;
      }
      opacity *= Number(row.style.opacity ?? 1);
      if (!opacity || row.style.visibility === 'hidden') return;
      if (row.image || row.drawing || row.raster || row.source) {
        if (row.box?.w > 0 && row.box.h > 0) layers.push({ row, opacity });
        return;
      }
      if (row !== state.body || row.style.backgroundImage) dom = true;
      for (const child of row.children) visit(child, opacity);
    }
    visit(state.body, 1);
    ctx.fillStyle = 'Canvas';
    ctx.fillRect(dx, dy, state.width * scale, state.height * scale);
    for (const color of [state.background, state.body.style.backgroundColor]) {
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(dx, dy, state.width * scale, state.height * scale);
    }
    // A backdrop on a pseudo-element otherwise covers the already drawn
    // portrait canvases when the DOM pass lands on top of the bitmap pass.
    const stacked = dom && !compact && layers.some(({ row }) => row.raster);
    if (!stacked)
      layers.sort((a, b) => (Number(a.row.style.zIndex) || 0) - (Number(b.row.style.zIndex) || 0));
    for (const { row, opacity } of stacked ? [] : layers) {
      const { x, y, w, h } = row.box;
      const dest = [dx + x * scale, dy + y * scale, w * scale, h * scale];
      const pw = Math.max(1, Math.min(width, Math.round(w * scale)));
      const ph = Math.max(1, Math.min(height, Math.round(h * scale)));
      ctx.globalAlpha = opacity;
      if (row.style.backgroundColor) {
        ctx.fillStyle = row.style.backgroundColor;
        ctx.fillRect(...dest);
      }
      if (row.image || row.raster || row.source)
        ctx.drawImage(row.source || row.raster || images.load(row.image), ...dest);
      else {
        const surface = new OffscreenCanvas(pw, ph);
        paint(surface, row.drawing, images, pw, ph);
        ctx.drawImage(surface, ...dest);
      }
    }
    // During play, a new timeline card must not serialize the whole DOM and
    // decode a large SVG in the middle of the user's gesture. Use the recorded
    // image layers as a miniature. Hover and pause still request the full view.
    if (dom && (!compact || !layers.length)) {
      // Reuse the same inert node builder as the full-size view. Only
      // allowlisted presentation data enters this self-contained SVG.
      const markup = stacked
        ? stackedBody(state, images, build)
        : new XMLSerializer().serializeToString(snapshotBody(state, images, build, true));
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="' +
        width +
        '" height="' +
        height +
        '" viewBox="0 0 ' +
        state.width +
        ' ' +
        state.height +
        '"><foreignObject width="100%" height="100%">' +
        markup +
        '</foreignObject></svg>';
      const image = new Image();
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      await image.decode();
      ctx.globalAlpha = 1;
      ctx.drawImage(image, 0, 0, width, height);
    }
    return canvas.transferToImageBitmap();
  } catch {
    // A released image or an unsupported browser surface is not a valid
    // preview. The host can still display the marker's timestamp and label.
    return null;
  }
}
