// These small masks and camera bases outlive individual sprites, pooled nodes
// and camera changes. The projection index does not own textures or meshes.
const masks = new WeakMap();
const side = 16;
export function spriteMask(ui) {
  const frame = ui?.spriteFrame;
  if (!frame || ui.type !== 0 || frame.rotated || typeof OffscreenCanvas !== 'function') return;
  if (masks.has(frame)) return masks.get(frame);
  try {
    const original = frame._original;
    const source = (original?._texture || frame.texture)?.image?.data;
    const rect = frame.rect;
    if (!source || !rect) return;
    const ctx = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true });
    ctx.drawImage(
      source,
      original?._x ?? rect.x,
      original?._y ?? rect.y,
      rect.width,
      rect.height,
      0,
      0,
      side,
      side,
    );
    const pixels = ctx.getImageData(0, 0, side, side).data;
    const mask = new Uint16Array(side);
    for (let y = 0; y < side; ++y)
      for (let x = 0; x < side; ++x) if (pixels[(y * side + x) * 4 + 3] >= 12) mask[y] |= 1 << x;
    masks.set(frame, mask);
    return mask;
  } catch {
    masks.set(frame, null);
  }
}

export function containsPixel(mask, u, v) {
  return !mask || !!(mask[Math.floor(v * side)] & (1 << Math.floor(u * side)));
}

// Both ends of a screen ray are affine on their respective planes. Sampling
// the basis once avoids consulting a camera that may have since been moved.
export function captureRays(camera, { rect, rotated }) {
  const { Vec3 } = window.cc;
  function endpoints(x, y) {
    const u = (x - rect.left) / rect.width,
      v = (y - rect.top) / rect.height;
    const sx = (rotated ? v : u) * camera.camera.width;
    const sy = (rotated ? u : 1 - v) * camera.camera.height;
    const origin = camera.screenPointToRay(sx, sy).o;
    const end = camera.screenToWorld(new Vec3(sx, sy, 1));
    return [origin.x, origin.y, origin.z, end.x, end.y, end.z];
  }
  const base = endpoints(0, 0);
  const dx = endpoints(innerWidth, 0).map((v, i) => (v - base[i]) / innerWidth);
  const dy = endpoints(0, innerHeight).map((v, i) => (v - base[i]) / innerHeight);
  return { base, dx, dy };
}

function rayAt({ base, dx, dy }, x, y) {
  const { Vec3, geometry } = window.cc;
  const value = (i) => base[i] + dx[i] * x + dy[i] * y;
  return geometry.Ray.fromPoints(
    geometry.Ray.create(),
    new Vec3(value(0), value(1), value(2)),
    new Vec3(value(3), value(4), value(5)),
  );
}

const geometry = new WeakMap();
export function meshPose(node, model, ref) {
  const { Mat4 } = window.cc;
  if (!model || model.type !== 0 || !model.subModels?.length || !Mat4?.clone) return;
  const previous = geometry.get(model);
  const parts = model.subModels;
  if (
    previous &&
    Mat4.strictEquals?.(previous.matrix, node.worldMatrix) &&
    parts.length === previous.parts.length &&
    parts.every((p, i) => p.subMesh === previous.parts[i]?.deref())
  )
    return previous;
  const sample = { matrix: Mat4.clone(node.worldMatrix), parts: parts.map((p) => ref(p.subMesh)) };
  geometry.set(model, sample);
  return sample;
}

function hitDistance(ray, pose) {
  const { Mat4, geometry } = window.cc;
  const subModels = pose.parts.map((part) => ({ subMesh: part?.deref() }));
  if (subModels.some((part) => !part.subMesh?.geometricInfo?.indices?.length)) return;
  return geometry.intersect.rayModel(
    ray,
    {
      node: { getWorldMatrix: (out) => Mat4.copy(out, pose.matrix) },
      subModels,
    },
    { mode: geometry.ERaycastMode?.CLOSEST ?? 1, distance: Infinity, doubleSided: true },
  );
}

export function projectedHits(hits, x, y) {
  const matches = [];
  let ray, basis;
  for (const hit of hits) {
    const { bounds: b, mask } = hit;
    if (x < b.x || y < b.y || x >= b.x + b.w || y >= b.y + b.h) continue;
    const u = (x - b.x) / b.w,
      v = (y - b.y) / b.h;
    if (!containsPixel(mask, u, v)) continue;
    let distance;
    if (hit.pose && hit.rays) {
      try {
        if (basis !== hit.rays) {
          ray = rayAt(hit.rays, x, y);
          basis = hit.rays;
        }
        distance = hitDistance(ray, hit.pose);
        if (distance === 0) continue;
      } catch {
        /* A released mesh may no longer have CPU geometry. */
      }
    }
    matches.push({ ...hit, distance, area: b.w * b.h, offset: (u - 0.5) ** 2 + (v - 0.5) ** 2 });
  }
  return matches.sort((a, b) => {
    if (a.layer !== b.layer) return a.layer - b.layer;
    if (a.ui || b.ui) return a.ui && b.ui ? b.i - a.i : a.ui ? -1 : 1;
    if (a.distance || b.distance) return (a.distance || Infinity) - (b.distance || Infinity);
    return a.area - b.area || a.offset - b.offset;
  });
}
