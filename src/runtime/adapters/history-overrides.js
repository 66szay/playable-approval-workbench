// A preview replaces the entire previous set. Validate before touching the
// paused renderer, and retain independent values in case a later draw fails.
export function historyOverrides(edits, ids) {
  if (!Array.isArray(edits) || edits.length > (ids === true ? 10000 : ids.size)) return null;
  const result = new Map();
  for (const edit of edits) {
    const id = edit?.id;
    if (
      !(Number.isFinite(id) || (typeof id === 'string' && id.length && id.length <= 256)) ||
      (ids !== true && !ids.has(id)) ||
      result.has(id)
    )
      return null;
    const patch = {};
    for (const key of ['position', 'rotation', 'scale']) {
      const v = edit[key];
      if (v === undefined) continue;
      if (!Array.isArray(v) || v.length !== 3 || ![v[0], v[1], v[2]].every(Number.isFinite)) return null;
      patch[key] = v.slice();
    }
    if (edit.localVisible !== undefined) {
      if (typeof edit.localVisible !== 'boolean') return null;
      patch.localVisible = edit.localVisible;
    }
    result.set(edit.id, patch);
  }
  return result;
}
