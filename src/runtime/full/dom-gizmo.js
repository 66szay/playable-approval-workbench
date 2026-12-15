export function domGizmo(el, rect, value) {
  if (!rect.width || !rect.height) return undefined;
  // CSS individual rotations and scales are applied before the authored transform.
  function individual(style) {
    let matrix = new DOMMatrix();
    if (style.rotate && style.rotate !== 'none') {
      const tokens = style.rotate.trim().split(/\s+/);
      const angle = tokens.pop();
      const axis =
        tokens.length === 3
          ? tokens.map(Number)
          : { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[tokens[0]] || [0, 0, 1];
      const factor = angle.endsWith('turn')
        ? 360
        : angle.endsWith('grad')
          ? 0.9
          : angle.endsWith('rad')
            ? 180 / Math.PI
            : 1;
      matrix = matrix.rotateAxisAngle(...axis, parseFloat(angle) * factor);
    }
    if (style.scale && style.scale !== 'none') {
      const [x, y = x, z = 1] = style.scale
        .split(/\s+/)
        .map((v) => parseFloat(v) * (v.endsWith('%') ? 0.01 : 1));
      matrix = matrix.scale(x, y, z);
    }
    const zoom = parseFloat(style.zoom);
    return zoom > 0 && zoom !== 1 ? matrix.scale(zoom, zoom, zoom) : matrix;
  }
  const style = getComputedStyle(el);
  let parent = individual(style);
  for (let p = el.parentElement; p; p = p.parentElement) {
    const s = getComputedStyle(p);
    let local = individual(s);
    if (s.transform !== 'none') local = local.multiply(new DOMMatrix(s.transform));
    parent = local.multiply(parent);
  }
  const axes = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const project = (m, a) => {
    const p = m.transformPoint(new DOMPoint(a[0], a[1], a[2], 0));
    return [p.x, p.y];
  };
  const rz = parent.rotate(0, 0, value.rotation[2]);
  const ry = rz.rotate(0, value.rotation[1], 0);
  const rx = ry.rotate(value.rotation[0], 0, 0);
  const [ox, oy, oz = 0] = style.transformOrigin.split(/\s+/).map(parseFloat);
  let origin = [rect.x + rect.width / 2, rect.y + rect.height / 2];
  if (Number.isFinite(el.offsetWidth) && Number.isFinite(ox) && Number.isFinite(oy)) {
    const current = style.transform === 'none' ? parent : parent.multiply(new DOMMatrix(style.transform));
    const shift = project(current, [ox - el.offsetWidth / 2, oy - el.offsetHeight / 2, oz]);
    origin = origin.map((v, i) => v + shift[i]);
  }
  return {
    origin,
    moveAxes: axes.map((a) => project(parent, a)),
    scaleAxes: axes.map((a) => project(rx, a)),
    rotationRings: [
      [project(ry, axes[1]), project(ry, axes[2])],
      [project(rz, axes[2]), project(rz, axes[0])],
      [project(parent, axes[0]), project(parent, axes[1])],
    ],
  };
}
