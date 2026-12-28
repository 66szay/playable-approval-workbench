// Protocol 2 stores curves as arrays of keyframes. Never flatten native tangents or game metadata.
export const validCurve = (value) =>
  Array.isArray(value) && value.every((k) => Number.isFinite(k?.time) && Number.isFinite(k?.value));

export const sortedKeys = (keys) => keys.map((k) => ({ ...k })).sort((a, b) => a.time - b.time);
const finite = Number.isFinite;

// Check edits only. Opening a historical or imported curve must not rewrite the original keyframes.
export function curveProblem(keys, limits, fixed) {
  const outside = (n, [min, max]) => n < min || n > max;
  for (let i = 0; i < keys.length; i++) {
    const { time, value } = keys[i];
    if (outside(time, limits.time) || outside(value, limits.value)) return '时间或值超出曲线声明的范围。';
    if (i && time === keys[i - 1].time) return '两个关键帧不能使用相同的时间。';
  }
  if (fixed?.length >= 2 && [0, -1].some((i) =>
    keys.at(i)?.time !== fixed.at(i).time || keys.at(i)?.value !== fixed.at(i).value
  )) return '这条曲线的首尾时间和值已固定。';
  return '';
}

export function curveLimits(options) {
  const pair = (lo, hi) => {
    if (options.normalized) return [0, 1];
    return [finite(lo) ? lo : -Infinity, finite(hi) ? hi : Infinity];
  };
  return {
    time: pair(options.timeMin ?? options.minTime, options.timeMax ?? options.maxTime),
    value: pair(options.min, options.max),
  };
}

// Include both curves, even when a parameter override changes the range by orders of magnitude.
export function plotRange(keys, reference, limits) {
  function axis(name) {
    const [min, max] = limits[name];
    let lo = finite(min) ? min : Infinity;
    let hi = finite(max) ? max : -Infinity;
    for (const group of [keys, reference]) {
      for (const k of group) {
        lo = Math.min(lo, k[name]);
        hi = Math.max(hi, k[name]);
      }
    }
    if (lo === Infinity) lo = hi === -Infinity ? 0 : Math.min(0, hi - 1);
    if (hi === -Infinity) hi = lo + 1;
    if (lo === hi) {
      const pad = Math.max(1, Math.abs(lo) * 0.1);
      if (!finite(min)) lo -= pad;
      if (!finite(max) || lo === hi) hi += pad;
    }
    const margin = (hi - lo) * 0.09;
    return [finite(min) ? lo : lo - margin, finite(max) ? hi : hi + margin];
  }
  return { time: axis('time'), value: axis('value') };
}

function tangent(k, side, delta) {
  const slope = k[side + 'Tangent'];
  const weight = k[side + 'TangentWeight'];
  const weighted = k.tangentWeightMode & (side === 'left' ? 1 : 2);
  const m = finite(slope) ? slope : 0;
  const length = weighted && finite(weight) ? weight / Math.hypot(1, m) : delta / 3;
  const dx = side === 'left' ? -length : length;
  return [k.time + dx, k.value + m * dx];
}

// SVG cubic handles use the same time/value coordinates as Cocos RealKeyframeValue.
export function curvePath(keys, interpolation, x, y) {
  if (!keys.length) return '';
  const point = (t, v) => x(t) + ' ' + y(v);
  let path = 'M' + point(keys[0].time, keys[0].value);
  for (let i = 1; i < keys.length; ++i) {
    const a = keys[i - 1], b = keys[i], dt = b.time - a.time;
    const mode = a.interpolationMode ?? a.interpolation ?? interpolation;
    if (mode === 'cosine' && dt > 0) {
      const steps = Math.min(256, Math.ceil(Math.abs(x(b.time) - x(a.time)) / 2));
      for (let j = 1; j < steps; ++j) {
        const t = j / steps, blend = (1 - Math.cos(Math.PI * t)) / 2;
        path += 'L' + point(a.time + t * dt, a.value + blend * (b.value - a.value));
      }
    } else if (mode === 1 || mode === 'constant' || mode === 'step') {
      path += 'H' + x(b.time);
    } else if ((mode === 2 || mode === 'cubic') && dt > 0) {
      path += 'C' + point(...tangent(a, 'right', dt)) + ' ' + point(...tangent(b, 'left', dt)) + ' ';
      path += point(b.time, b.value);
      continue;
    }
    path += 'L' + point(b.time, b.value);
  }
  return path;
}

export function insertion(keys, selected, limits) {
  if (keys.length < 2) {
    const [lo, hi] = limits.time;
    const time = keys[0]?.time ?? (finite(lo) ? lo : Math.min(0, hi));
    const next = !keys.length ? time : time < hi ? Math.min(hi, time + 1) : Math.max(lo, time - 1);
    const value = keys[0]?.value ?? Math.min(limits.value[1], Math.max(limits.value[0], 0));
    return { time: next, value };
  }
  const i = Math.min(Math.max(0, selected), keys.length - 2);
  const a = keys[i], b = keys[i + 1];
  return { time: (a.time + b.time) / 2, value: (a.value + b.value) / 2 };
}
