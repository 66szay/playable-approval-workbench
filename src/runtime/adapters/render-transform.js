// Raw draws have no game node or reliable TRS decomposition. Keep the original
// geometry intact. The edit space is the recorded draw's parent/view space,
// with rotation and scale relative to the original, around its captured pivot.
export function renderPose(center, edit = {}) {
  const { position = center, rotation = [0, 0, 0], scale = [1, 1, 1] } = edit;
  for (const v of [position, rotation, scale]) {
    if (!Array.isArray(v) || v.length !== 3 || ![v[0], v[1], v[2]].every(Number.isFinite))
      throw Error('无效的历史绘制变换');
  }
  if (edit.localVisible !== undefined && typeof edit.localVisible !== 'boolean')
    throw Error('无效的历史绘制显隐');
  return {
    position: position.slice(),
    rotation: rotation.slice(),
    scale: scale.slice(),
    localVisible: edit.localVisible !== false,
  };
}

export function renderDelta(center, pose) {
  return new DOMMatrix()
    .translate(...pose.position)
    .rotate(...pose.rotation)
    .scale(...pose.scale)
    .translate(...center.map((n) => -n));
}

export function renderDetails(pose, projection, rect) {
  const { position, rotation, scale } = pose;
  const info = { position, rotation, scale, worldPosition: position, rotationOrder: 'ZYX' };
  if (!pose.localVisible) return info;
  const [x, y, z] = position;
  const p = projection.transformPoint({ x, y, z });
  if (!(p.w > 1e-8) || Math.abs(p.z) > p.w) return info;
  const u = p.x / p.w,
    v = p.y / p.w;
  // Differentiate the perspective divide at the pivot, including the
  // depth-dependent displacement of an off-centre model.
  function direction(axis) {
    const q = projection.transformPoint(axis);
    return [((q.x - u * q.w) * rect.width) / (2 * p.w), ((v * q.w - q.y) * rect.height) / (2 * p.w)];
  }
  const axes = [
    { x: 1, w: 0 },
    { y: 1, w: 0 },
    { z: 1, w: 0 },
  ];
  const rotated = new DOMMatrix().rotate(...rotation);
  const moveAxes = axes.map(direction);
  const scaleAxes = axes.map((axis) => direction(rotated.transformPoint(axis)));
  const zRotation = new DOMMatrix().rotate(rotation[2]);
  info.gizmo = {
    origin: [rect.left + ((1 + u) * rect.width) / 2, rect.top + ((1 - v) * rect.height) / 2],
    moveAxes,
    scaleAxes,
    rotationRings: [
      [scaleAxes[1], scaleAxes[2]],
      [moveAxes[2], direction(zRotation.transformPoint(axes[0]))],
      [moveAxes[0], moveAxes[1]],
    ],
  };
  return info;
}
