// Redraw only a selected recording point. No live layout reads, pixel
// readbacks, blob encodes, persistent URLs or new canvas hooks are needed.
export async function preview2D(state, width, height, images, paint, build) {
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
    layers.sort((a, b) => (Number(a.row.style.zIndex) || 0) - (Number(b.row.style.zIndex) || 0));
    for (const { row, opacity } of layers) {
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
    if (dom) {
      // Reuse the same inert node builder as the full-size view. Only
      // allowlisted presentation data enters this self-contained SVG.
      const body = build(state.body, images, true);
      const markup = new XMLSerializer().serializeToString(body);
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
