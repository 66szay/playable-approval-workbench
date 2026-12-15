import { finite } from '../host/values.js';

const limits = { metrics: 120, events: 240, screenshots: 12, buckets: 120 };
function pushBounded(session, key, row, limit) {
  session[key].push(row);
  if (session[key].length > limit) {
    session.dropped[key] += session[key].length - limit;
    session[key].splice(0, session[key].length - limit);
  }
}
function newStats() {
  return { samples: 0, fps: null, drawCalls: null };
}
function mergeStats(total, part) {
  total.samples += part.samples;
  for (const key of ['fps', 'drawCalls']) {
    const src = part[key];
    if (!src) continue;
    if (!total[key]) {
      total[key] = { ...src };
      continue;
    }
    const dst = total[key],
      n = dst.count + src.count;
    dst.min = Math.min(dst.min, src.min);
    dst.max = Math.max(dst.max, src.max);
    dst.mean += ((src.mean - dst.mean) * src.count) / n;
    dst.count = n;
  }
}
function trackPerformance(session, row) {
  const previous = session.performance.at(-1);
  if (previous?.frame === row.frame && previous.elapsedMs === row.elapsedMs && previous.source === row.source)
    return;
  pushBounded(session, 'performance', row, limits.metrics);
  if (!finite(row.elapsedMs)) return;
  const history = session.performanceHistory,
    sample = newStats();
  sample.samples = 1;
  for (const key of ['fps', 'drawCalls'])
    if (finite(row[key])) sample[key] = { min: row[key], max: row[key], mean: row[key], count: 1 };
  mergeStats(history.overall, sample);
  const start = Math.floor(row.elapsedMs / history.bucketMs) * history.bucketMs;
  let bucket = history.buckets.at(-1);
  if (!bucket || bucket.startMs !== start) {
    bucket = { startMs: start, ...newStats() };
    history.buckets.push(bucket);
  }
  mergeStats(bucket, sample);
  if (history.buckets.length <= limits.buckets) return;
  history.bucketMs *= 2;
  const merged = new Map();
  for (const old of history.buckets) {
    const t = Math.floor(old.startMs / history.bucketMs) * history.bucketMs;
    if (!merged.has(t)) merged.set(t, { startMs: t, ...newStats() });
    mergeStats(merged.get(t), old);
  }
  history.buckets = Array.from(merged.values());
}

export { limits, pushBounded, newStats, trackPerformance };
