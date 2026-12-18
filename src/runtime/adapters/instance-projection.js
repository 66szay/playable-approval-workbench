// Reconstruct a common space in units of half the preview height. Probe the
// actual vertex shader, so packed orthographic lenses and ordinary projection
// matrices follow the same path without depending on their uniform names.
import { viewMatrix } from './webgl-camera.js';

function toScreen(canvas, frame, viewport) {
  const rect = frame.layout || canvas.getBoundingClientRect();
  const height = rect.viewportHeight || innerHeight;
  const [x, y, w, h] = viewport;
  return new DOMMatrix()
    .translate(-(rect.viewportWidth || innerWidth) / height, 1)
    .scale(2 / height, -2 / height)
    .translate(rect.x, rect.y)
    .scale(
      rect.width / (rect.sourceWidth || canvas.width),
      rect.height / (rect.sourceHeight || canvas.height),
    )
    .multiply(frame.matrix)
    .translate(x + w / 2, frame.height - y - h / 2)
    .scale(w / 2, -h / 2);
}

function coords(matrix, data, i) {
  const p = matrix.transformPoint({ x: data[i], y: data[i + 1], z: data[i + 2], w: data[i + 3] });
  return [p.x, p.y, p.z, p.w];
}

export function recoverProjection(canvas, frame, batch, basis) {
  const screen = toScreen(canvas, frame, batch.viewport);
  const origin = coords(screen, basis, 0);
  const gradients = origin.map((value, k) => [4, 8, 12].map((i) => coords(screen, basis, i)[k] - value));
  const [, dy, dz, dw] = gradients;
  const norm = (v) => Math.hypot(...v);
  const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
  const scale = norm(dy);
  if (!(scale > 1e-9) || !Number.isFinite(scale)) return;
  if (norm(dw) < 1e-7) {
    if (norm(dz) < 1e-9 || Math.abs(origin[3]) < 1e-7) return;
    // Positive observer Z points toward the viewer, opposite clip depth.
    screen.m33 = -scale / norm(dz);
    return { screen };
  }
  // Perspective clip W measures distance. Remove the off-centre component
  // from the Y derivative, then recover homogeneous 1 from Z = a*W + b.
  const ww = dot(dw, dw);
  const a = dot(dz, dw) / ww,
    b = origin[2] - a * origin[3];
  const focal = norm(dy.map((v, k) => v - (dw[k] * dot(dy, dw)) / ww)) / Math.sqrt(ww);
  if (!(focal > 0.001 && focal < 500) || !(Math.abs(b) > 1e-8)) return;
  screen.m33 = 0;
  screen.m43 = -focal;
  screen.m34 = 1 / b;
  screen.m44 = -a / b;
  return { screen, focal };
}

export function modelBounds(projection, data, vertices) {
  const models = [];
  // One snapshot of each transformed mesh. The centre is still available
  // for “focus” when the entire instance is hidden behind another one.
  const m = projection.screen.toFloat64Array();
  for (let start = 0; start < data.length; start += vertices * 4) {
    const min = [Infinity, Infinity, Infinity],
      max = [-Infinity, -Infinity, -Infinity];
    for (let i = start; i < start + vertices * 4; i += 4) {
      const x = data[i],
        y = data[i + 1],
        z = data[i + 2],
        w = data[i + 3];
      const q = m[11] * z + m[15] * w;
      if (Math.abs(q) < 1e-8) continue;
      for (let j = 0; j < 3; j++) {
        const n = (m[j] * x + m[4 + j] * y + m[8 + j] * z + m[12 + j] * w) / q;
        if (!Number.isFinite(n)) continue;
        min[j] = Math.min(min[j], n);
        max[j] = Math.max(max[j], n);
      }
    }
    models.push({
      center: min.map((v, k) => (v + max[k]) / 2),
      radius: Math.hypot(...max.map((v, k) => v - min[k])) / 2,
    });
  }
  return models;
}

export function createLens(projection, centers) {
  const { focal } = projection;
  const depths = centers
    .map((p) => p[2])
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (!depths.length) throw Error('实例模型没有有效的深度');
  const mid = depths[depths.length >>> 1];
  const span = Math.max(2, depths.at(-1) - depths[0]);
  const initial = focal
    ? {
        eye: [0, 0, 0],
        target: [0, 0, Math.min(-0.01, mid)],
        fov: (Math.atan(1 / focal) * 360) / Math.PI,
      }
    : {
        eye: [0, 0, mid + span],
        target: [0, 0, mid],
        orthoHeight: 1,
      };
  return {
    initial,
    matrix(view = initial) {
      const aspect = innerWidth / innerHeight;
      let projection;
      if (focal) {
        const near = 0.0005,
          far = Math.max(100, span * 8, Math.abs(mid) * 8);
        const k = 1 / Math.tan((view.fov * Math.PI) / 360);
        projection = new DOMMatrix([
          k / aspect,
          0,
          0,
          0,
          0,
          k,
          0,
          0,
          0,
          0,
          (far + near) / (near - far),
          -1,
          0,
          0,
          (2 * far * near) / (near - far),
          0,
        ]);
      } else {
        const h = view.orthoHeight;
        projection = new DOMMatrix().scale(1 / (h * aspect), 1 / h, -1 / (span * 4)).translate(0, 0, span);
      }
      return projection.multiply(viewMatrix(view));
    },
  };
}
