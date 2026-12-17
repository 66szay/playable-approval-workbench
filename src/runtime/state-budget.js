// Cheap samples run at up to 24 Hz. Back off when the capture work or
// state traffic would consume the frame budget. No synthetic simulation ticks.
export function sampleInterval(cost, bytes) {
  return Math.min(500, Math.max(1000 / 24, Math.ceil(cost * 20), Math.ceil(bytes / 1536)));
}

// On pressure thin crowded stretches of the older half in batches. Keep
// the earliest state, recent motion and pauses rather than losing the start.
export function retirementBatch(keys) {
  const ids = Array.from(keys);
  if (ids.length < 8) return ids.length ? [ids[0]] : [];
  const candidates = [];
  for (let i = 1; i < ids.length / 2; i += 2) {
    candidates.push({ id: ids[i], span: ids[i + 1] - ids[i - 1] });
  }
  candidates.sort((a, b) => a.span - b.span);
  return candidates.slice(0, Math.ceil(ids.length / 16)).map((row) => row.id);
}
