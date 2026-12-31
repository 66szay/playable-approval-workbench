import { audioNames } from '../assets/audio-identity.js';

// A voice can contain several segments (e.g. a silent section). Keep one use
// per voice in the asset list, but preserve every time boundary on the rail.
function segment(raw, branch) {
  const positive = (n) => Number.isSafeInteger(n) && n > 0;
  if (
    !positive(raw?.id) ||
    !positive(raw.voice) ||
    !Number.isFinite(raw.start) ||
    raw.start < 0 ||
    (raw.end !== null && (!Number.isFinite(raw.end) || raw.end < raw.start))
  )
    return;
  return {
    id: branch + '/' + raw.id,
    voice: branch + '/' + raw.voice,
    start: raw.start,
    end: raw.end,
    kind: raw.kind === 'media' ? 'media' : 'buffer',
    name: typeof raw.name === 'string' ? raw.name.slice(0, 120) : '',
    hash: typeof raw.hash === 'string' && /^[a-f0-9]{64}$/.test(raw.hash) ? raw.hash : '',
    muted: !!raw.muted,
    loop: !!raw.loop,
    gain: Number.isFinite(raw.gain) ? raw.gain : null,
    rate: Number.isFinite(raw.rate) ? raw.rate : 1,
    offset: Number.isFinite(raw.offset) ? raw.offset : 0,
    duration: Number.isFinite(raw.duration) ? raw.duration : 0,
  };
}

export function createAudioHistory(limit = 12000) {
  const records = new Map(),
    listeners = new Set();
  let branch, revision, names, ids, hashes, index, sorted, observedMs;
  function changed() {
    sorted = index = null;
    for (const fn of listeners) fn();
  }
  function reset() {
    revision = {};
    branch = 0;
    observedMs = 0;
    records.clear();
    names = new Map();
    ids = new Map();
    hashes = new Map();
    changed();
  }
  reset();
  async function open(workspace) {
    const token = revision;
    names = audioNames(workspace.items);
    // Work in small batches. A digest failure must not block the other clips.
    const entries = Array.from(names.keys());
    for (let n = 0; n < entries.length; n += 4) {
      const batch = await Promise.all(
        entries.slice(n, n + 4).map(async (i) => {
          try {
            return [i, await workspace.audioDigest(i)];
          } catch {
            return [i, null];
          }
        }),
      );
      if (token !== revision) return;
      for (const [i, hash] of batch) {
        if (!hash) continue;
        if (!ids.has(hash)) ids.set(hash, []);
        ids.get(hash).push(i);
        hashes.set(i, hash);
      }
    }
    changed();
  }
  function receive(rows, ms) {
    if (!Array.isArray(rows)) return;
    if (Number.isFinite(ms)) observedMs = ms;
    let dirty = false;
    for (const raw of rows.slice(0, 128)) {
      const row = segment(raw, branch);
      if (!row) continue;
      // Keep a sparse gain history for ducking and fades without slicing one
      // loop into dozens of adjacent rectangles, or applying its last gain
      // retrospectively. Limit memory even on an automated gain envelope.
      const previous = records.get(row.id);
      if (previous) {
        row.levels = previous.levels;
        if (row.gain !== previous.gain) {
          row.levels ||= [[row.start, previous.gain]];
          if (row.levels.length >= 128) row.levels = row.levels.filter((_, i) => i % 2 === 0);
          row.levels.push([Math.max(row.start, observedMs), row.gain]);
        }
      }
      if (row.end === row.start) records.delete(row.id);
      else records.set(row.id, row);
      if (records.size > limit) {
        // A long background loop can predate every retained one-shot.
        for (const [id, clip] of records) {
          if (clip.end !== null) {
            records.delete(id);
            break;
          }
        }
        if (records.size > limit) records.delete(records.keys().next().value);
      }
      dirty = true;
    }
    if (dirty) changed();
  }
  function truncate(ms) {
    observedMs = ms;
    for (const [id, row] of records) {
      if (row.start >= ms) records.delete(id);
      else if (row.end === null || row.end > ms) {
        row.end = ms;
        if (row.levels) row.levels = row.levels.filter(([t]) => t < ms);
      }
    }
    // An adopted replay frame starts its own instance ids from one.
    branch++;
    changed();
  }
  function trim(first) {
    let dirty = false;
    for (const [id, row] of records)
      if (row.end !== null && row.end <= first) {
        records.delete(id);
        dirty = true;
      }
    if (dirty) changed();
  }
  function list() {
    return (sorted ||= [...records.values()].sort((a, b) => a.start - b.start));
  }
  function uses(i) {
    if (!index) {
      index = new Map();
      const seen = new Set();
      for (const row of list()) {
        if (!ids.has(row.hash) || seen.has(row.voice)) continue;
        seen.add(row.voice);
        if (!index.has(row.hash)) index.set(row.hash, []);
        index.get(row.hash).push({ ...row, shared: ids.get(row.hash).length });
      }
    }
    return index.get(hashes.get(i)) || [];
  }
  return {
    reset,
    open,
    truncate,
    trim,
    receive,
    list,
    uses,
    get observedMs() {
      return observedMs;
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    get count() {
      return names.size;
    },
    name: (i) => names.get(i),
    matches: (row) => ids.get(row.hash) || [],
    label(row) {
      const found = ids.get(row.hash);
      if (found?.length === 1) return names.get(found[0]);
      if (found) return '同源音频 × ' + found.length;
      return row.name || (row.kind === 'media' ? '媒体音频' : '运行时音频') + ' #' + row.voice.split('/')[1];
    },
  };
}
