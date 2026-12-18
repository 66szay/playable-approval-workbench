// Project only while capturing the source frame. A later hover needs neither
// the engine nor any surviving objects, matrices, material or GPU buffers.
const LIMIT = 128;
const STRIDE = 9; // centre + three projected half-axes + RGB555 and a blending flag
const UNIT = 4096;
const palette = [0x61a5a9, 0xeeb574, 0x8caa76, 0x749dc3, 0xc78775, 0xb8add4, 0xd4c399];

function color555(color, name) {
  let r = color?.r,
    g = color?.g,
    b = color?.b;
  if (Number.isFinite(color?.x)) {
    r = color.x;
    g = color.y;
    b = color.z;
  }
  if (!Number.isFinite(r + g + b)) {
    let hash = 0;
    for (let i = 0; i < Math.min(name?.length || 0, 32); ++i) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
    const rgb = palette[hash % palette.length];
    r = rgb >> 16;
    g = (rgb >> 8) & 255;
    b = rgb & 255;
  } else if (Math.max(r, g, b) <= 1) {
    r = Math.sqrt(Math.max(0, r)) * 255;
    g = Math.sqrt(Math.max(0, g)) * 255;
    b = Math.sqrt(Math.max(0, b)) * 255;
  }
  return ((r & 248) << 7) | ((g & 248) << 2) | ((b & 255) >> 3);
}

// Clip-space derivatives approximate perspective around the centre. Orient
// each basis vector towards the viewer so the three near faces can be drawn
// without retaining a matrix, a separate depth map or a reference to the mesh.
function project(rows, m, rect, x, y, z, hx, hy, hz, color, name, blended) {
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (!(w > 1e-6)) return;
  const depth = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w;
  if (!(depth >= -1 && depth <= 1)) return;
  const u = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
  const v = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
  const cx = rect[0] + ((1 + u) * rect[2]) / 2,
    cy = 1 - rect[1] - ((1 + v) * rect[3]) / 2;
  const axes = [cx, cy];
  let rx = 0,
    ry = 0;
  for (let i = 0; i <= 8; i += 4) {
    const half = i === 0 ? hx : i === 4 ? hy : hz;
    const size = (m[i + 2] - depth * m[i + 3] > 0 ? -half : half) / w;
    const dx = ((m[i] - u * m[i + 3]) * size * rect[2]) / 2;
    const dy = (-(m[i + 1] - v * m[i + 3]) * size * rect[3]) / 2;
    rx += Math.abs(dx);
    ry += Math.abs(dy);
    axes.push(dx, dy);
  }
  if (
    !(
      rx > 0.001 &&
      ry > 0.001 &&
      rx < 3 &&
      ry < 3 &&
      cx + rx > 0 &&
      cy + ry > 0 &&
      cx - rx < 1 &&
      cy - ry < 1
    )
  )
    return;
  const area = (Math.min(1, cx + rx) - Math.max(0, cx - rx)) * (Math.min(1, cy + ry) - Math.max(0, cy - ry));
  rows.push({ axes, depth, area, color: color555(color, name) | (blended ? 0x8000 : 0) });
}

const matrixKeys = Array.from({ length: 16 }, (_, i) => 'm' + String(i).padStart(2, '0'));
const full = [0, 0, 1, 1];

function cocosBoxes(state, rows) {
  const cameras = [];
  for (const row of state.rows) {
    if (!row.camera) continue;
    const camera = row.camera.deref();
    if (!camera || camera.targetTexture || camera.enabledInHierarchy === false) continue;
    const matrix = camera.camera?.matViewProj;
    if (!matrix) continue;
    const m = matrixKeys.map((k) => matrix[k]);
    if (m.every(Number.isFinite))
      cameras.push({
        m,
        rect: row.lens?.rect || full,
        layers: row.lens?.visibility,
        priority: camera.priority || 0,
      });
  }
  if (!cameras.length) return;
  cameras.sort((a, b) => b.priority - a.priority);
  for (const binding of state.models) {
    if (!binding.parts) continue;
    const model = binding.model.deref(),
      bounds = model?.worldBounds,
      node = model?.node;
    if (!node || !bounds?.center || !bounds.halfExtents) continue;
    const view = cameras.find((c) => c.layers == null || node.layer & c.layers);
    if (!view) continue;
    const p = bounds.center,
      h = bounds.halfExtents;
    const renderer = node._components?.find((item) => item._model === model);
    const tint = renderer?._materials?.[0]?._props?.[0]?.mainColor;
    const blended = model.subModels?.[0]?.passes?.[0]?.blendState?.targets?.[0]?.blend;
    project(rows, view.m, view.rect, p.x, p.y, p.z, h.x, h.y, h.z, tint, node.name, blended);
  }
}

function multiply(a, b, out) {
  for (let j = 0; j < 16; j += 4)
    for (let i = 0; i < 4; i++)
      out[j + i] = a[i] * b[j] + a[i + 4] * b[j + 1] + a[i + 8] * b[j + 2] + a[i + 12] * b[j + 3];
  return out;
}

function threeBoxes(state, rows, app) {
  const view = app?.camera?.matrixWorldInverse?.elements;
  if (!view || !app.scene) return;
  const vp = multiply(state.projection, view, new Float64Array(16));
  const m = new Float64Array(16),
    stack = [app.scene];
  let visited = 0;
  while (stack.length && ++visited <= 700) {
    const node = stack.pop();
    if (!node.visible) continue;
    for (const child of node.children) stack.push(child);
    if (!node.isMesh || node.material?.visible === false || node.material?.opacity === 0) continue;
    if (node.layers && app.camera.layers && !(node.layers.mask & app.camera.layers.mask)) continue;
    const box = node.geometry?.boundingBox,
      sphere = node.geometry?.boundingSphere;
    if (!box && !sphere) continue;
    multiply(vp, node.matrixWorld.elements, m);
    const tint = node.material?.color;
    const blended = node.material?.transparent && node.material.opacity < 1;
    if (box) {
      const { min: a, max: b } = box;
      project(
        rows,
        m,
        full,
        (a.x + b.x) / 2,
        (a.y + b.y) / 2,
        (a.z + b.z) / 2,
        (b.x - a.x) / 2,
        (b.y - a.y) / 2,
        (b.z - a.z) / 2,
        tint,
        node.name,
        blended,
      );
    } else {
      const { center: p, radius: r } = sphere;
      project(rows, m, full, p.x, p.y, p.z, r, r, r, tint, node.name, blended);
    }
  }
}

export function captureProjection(method, state, three) {
  try {
    const rows = [];
    if (method === 'cocos') cocosBoxes(state, rows);
    else if (method === 'three') threeBoxes(state, rows, three);
    if (!rows.length) return;
    if (rows.length > LIMIT) {
      rows.sort((a, b) => b.area - a.area);
      rows.length = LIMIT;
    }
    rows.sort((a, b) => b.depth - a.depth || b.area - a.area);
    const data = new Int16Array(rows.length * STRIDE);
    let offset = 0;
    for (const row of rows) {
      for (const value of row.axes) data[offset++] = Math.round(value * UNIT);
      data[offset++] = row.color;
    }
    return { data, bytes: 128 + data.byteLength };
  } catch {
    // Optional preview data must never invalidate the underlying state sample.
  }
}

export function previewProjection(projection, w, h) {
  const data = projection?.data;
  if (!data?.length || !(w > 0 && h > 0) || w * h > 4194304 || typeof OffscreenCanvas !== 'function') return;
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#253448';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(22,33,50,.36)';
  ctx.lineWidth = 0.6;
  const scale = [w / UNIT, h / UNIT],
    axes = new Float64Array(8);
  for (let k = 0; k < data.length; k += STRIDE) {
    for (let i = 0; i < 8; i++) axes[i] = data[k + i] * scale[i & 1];
    const color = data[k + 8];
    // A particle cloud's bounding volume should not obscure the objects inside.
    ctx.globalAlpha = color < 0 ? 0.12 : 1;
    for (let i = 0; i < 3; i++) {
      const a = 2 + 2 * i,
        b = 2 + 2 * ((i + 1) % 3),
        c = 2 + 2 * ((i + 2) % 3);
      const x = axes[0] + axes[a],
        y = axes[1] + axes[a + 1];
      const bx = axes[b],
        by = axes[b + 1],
        cx = axes[c],
        cy = axes[c + 1];
      if (Math.abs(bx * cy - by * cx) < 0.06) continue;
      const shade = i === 0 ? 0.77 : i === 1 ? 1 : 0.9;
      const r = Math.round(((((color >> 10) & 31) * 255) / 31) * shade);
      const g = Math.round(((((color >> 5) & 31) * 255) / 31) * shade);
      const blue = Math.round((((color & 31) * 255) / 31) * shade);
      ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + blue + ')';
      ctx.beginPath();
      ctx.moveTo(x - bx - cx, y - by - cy);
      ctx.lineTo(x + bx - cx, y + by - cy);
      ctx.lineTo(x + bx + cx, y + by + cy);
      ctx.lineTo(x - bx + cx, y - by + cy);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }
  return canvas.transferToImageBitmap();
}
