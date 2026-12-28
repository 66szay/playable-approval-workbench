// Cheap samples run at up to 24 Hz. Back off when the capture work or
// state traffic would consume the frame budget. No synthetic simulation ticks.
export function sampleInterval(cost, bytes) {
  return Math.min(500, Math.max(1000 / 24, Math.ceil(cost * 20), Math.ceil(bytes / 1536)));
}

// Check the live renderer on each due sample. A loader can be pure HTML,
// then mount a scene or replace a small tutorial with a much larger board.
export function recordingProfile(scene, body, native) {
  if (scene?.kind === 'cocos') return 'cocos';
  if (scene?.three) return 'three';
  if (scene?.webglHistory) return 'webgl';
  if (native) return 'native';
  const canvas = body.querySelector('canvas');
  const nodes = body.getElementsByTagName('*');
  if (nodes.item(79)) return canvas ? 'mixed-2d' : 'large-dom';
  return canvas ? 'canvas' : 'dom';
}

export function usesStyleCache(profile) {
  return profile === 'mixed-2d' || profile === 'large-dom';
}

export function recordingInterval(profile, cost, bytes, input = false) {
  const regular = sampleInterval(cost, bytes);
  if (!usesStyleCache(profile)) return input ? 32 : regular;
  // Coalesce pointerdown/click bursts. Replaying the gesture still uses
  // every original input event. A pause bypasses both limits.
  return input ? Math.max(100, Math.min(250, regular / 2)) : Math.max(160, regular);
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
