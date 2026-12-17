export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const value = (x) => (typeof x === 'number' ? x : (x?.value ?? 0));
export function sampleCurve(curve, time, fallback = 0) {
  const times = curve?._times || [],
    values = curve?._values || [];
  if (!times.length) return fallback;
  if (time <= times[0]) return value(values[0]);
  if (time >= times.at(-1)) return value(values.at(-1));
  let i = 0;
  while (i + 1 < times.length && times[i + 1] <= time) i++;
  const a = values[i],
    b = values[i + 1],
    duration = times[i + 1] - times[i],
    t = clamp((time - times[i]) / duration),
    av = value(a),
    bv = value(b);
  if (a?.interpolationMode === 1) return av;
  if (a?.interpolationMode === 2) {
    const t2 = t * t,
      t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * av +
      (t3 - 2 * t2 + t) * (a.rightTangent || 0) * duration +
      (-2 * t3 + 3 * t2) * bv +
      (t3 - t2) * (b.leftTangent || 0) * duration
    );
  }
  return av + (bv - av) * t;
}
export function sampleRange(range, time = 0, seed = 0.5, fallback = 0) {
  if (!range) return fallback;
  const mode = range.mode ?? range._mode ?? 0;
  if (mode === 0) return range.constant ?? fallback;
  if (mode === 3)
    return (range.constantMin ?? 0) + ((range.constantMax ?? 0) - (range.constantMin ?? 0)) * seed;
  const a = sampleCurve(range.spline || range.splineMin, time, 1),
    b = sampleCurve(range.splineMax, time, a);
  return (mode === 2 ? a + (b - a) * seed : a) * (range.multiplier ?? 1);
}
export function particleBirths(emitter, limit = 1800) {
  const births = [],
    duration = clamp(emitter.duration ?? 5, 0, 60),
    delay = sampleRange(emitter.startDelay),
    rate = sampleRange(emitter.rateOverTime, 0);
  if (rate > 0)
    for (let i = 0; i < duration * rate && births.length < limit; i++) births.push(delay + i / rate);
  for (const b of emitter.bursts || [])
    for (let n = 0; n < Math.min(limit, b._repeatCount ?? b.repeatCount ?? 1) && births.length < limit; n++) {
      const at = (b._time ?? b.time ?? 0) + n * (b.repeatInterval ?? 0);
      if (at >= duration) break;
      const count = Math.round(sampleRange(b.count, at / duration));
      for (let i = 0; i < count && births.length < limit; i++) births.push(delay + at);
    }
  return births.sort((a, b) => a - b);
}
export function seeded(index) {
  const x = Math.sin(index * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}
export function estimateExtent(payload) {
  let extent = payload.kind === 'clip' ? 140 : 0.005;
  if (payload.kind === 'clip') {
    for (const t of payload.tracks)
      if (t.property === 'position')
        for (const c of t.channels.slice(0, 2))
          for (const v of c._values || []) extent = Math.max(extent, Math.abs(v.value || 0) + 100);
  } else {
    for (const e of payload.emitters) {
      const max = (range) =>
        Math.max(
          ...[0, 0.25, 0.5, 0.75, 1].flatMap((t) =>
            [0, 1].map((seed) => Math.abs(sampleRange(range, t, seed))),
          ),
        );
      const shape = e._shapeModule?._enable ? e._shapeModule.radius || 0 : 0;
      const size = max(e.startSize || e.startSizeX);
      const travel = max(e.startSpeed) * max(e.startLifetime);
      const scale = Math.max(Math.abs(e.scale?.x || 1), Math.abs(e.scale?.y || 1));
      const length = (travel + size * 0.68 + shape) * scale;
      const offset = Math.max(Math.abs(e.position?.x || 0), Math.abs(e.position?.y || 0));
      extent = Math.max(extent, Math.min(Math.max(1, travel + size * 1.5) * scale, length) + offset);
      if (e.distancePreview) extent = Math.max(extent, 142);
    }
  }
  return Math.max(0.005, extent);
}
export function clipTime(time, duration, wrap = 0) {
  const ping = (wrap & 22) === 22,
    reverse = (wrap & 36) === 36;
  let t = clamp(time, 0, ping ? duration * 2 : duration);
  if (ping && t > duration) t = 2 * duration - t;
  return reverse ? duration - t : t;
}
export function particleFrame(sheet, progress, seed) {
  const x = Math.max(1, sheet._numTilesX || sheet.numTilesX || 1),
    y = Math.max(1, sheet._numTilesY || sheet.numTilesY || 1);
  const v =
    (sheet.cycleCount ?? 1) *
    (sampleRange(sheet.frameOverTime, progress, seed) +
      sampleRange(sheet.startFrame, progress, seed) / (x * y));
  const normalized = ((v % 1) + 1) % 1;
  let index = Math.floor(normalized * x * y);
  if (sheet.animation === 1) {
    const row = sheet.randomRow ? Math.floor(seed * y) : clamp(sheet.rowIndex || 0, 0, y - 1);
    index = row * x + Math.floor(normalized * x);
  }
  return { x, y, index };
}
