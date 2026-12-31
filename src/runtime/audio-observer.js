import { observeMedia } from './audio-media.js';
import { observeBuffers } from './audio-buffer.js';

// Hash the compressed bytes before decodeAudioData detaches its argument.
// The only data sent to the host is a short description of each interval.
async function digest(data) {
  try {
    if (data.byteLength && data.byteLength <= 64 * 1024 * 1024) {
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
      return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // A non-secure embedding can still show the anonymous playback.
  }
  return '';
}

export function installAudioObserver({ now, emit, paused, active = true }) {
  const open = new Set();
  let nextVoice = 0,
    nextId = 0,
    floor = 0,
    generation = 0;

  function watch(kind) {
    const voice = ++nextVoice;
    const pending = [];
    let row,
      lastGainAt,
      lastGain,
      hash = '',
      name = '';
    function publish(record) {
      emit({ ...record, hash, name });
    }
    function pause(at = now(), discard = false) {
      if (!row) return;
      row.end = Math.max(row.start, at);
      if (!discard) publish(row);
      open.delete(pause);
      row = null;
    }
    return {
      pause,
      identify(identity) {
        if (identity.name) name = identity.name;
        if (identity.hash) hash = identity.hash;
        for (const item of pending) if (item.generation === generation) publish(item.record);
        if (hash) pending.length = 0;
      },
      update({ loop, muted, rate, gain, offset, duration }, at = now()) {
        if (!active || paused()) return;
        at = Math.max(floor, at);
        if (row && (row.loop !== loop || row.muted !== muted || row.rate !== rate)) pause(at);
        if (!row) {
          row = {
            id: ++nextId,
            voice,
            kind,
            start: at,
            end: null,
            loop,
            muted,
            rate,
            gain,
            offset,
            duration,
          };
          open.add(pause);
          // A very short sound can finish before the digest task resolves.
          if (!hash) {
            if (pending.length >= 32) pending.shift();
            pending.push({ generation, record: row });
          }
        } else {
          // Report smooth fades on the same clip without flooding postMessage.
          row.gain = gain;
          if (duration === row.duration && (Math.abs(lastGain - gain) < 0.001 || at - lastGainAt < 50))
            return;
          row.duration = duration;
        }
        lastGainAt = at;
        lastGain = gain;
        publish(row);
      },
    };
  }

  const buffers = observeBuffers({ now, digest, paused, watch: () => watch('buffer') });
  const media = observeMedia({ paused, digest, route: buffers.route, watch: () => watch('media') });
  function sample() {
    if (paused()) return;
    buffers.sample();
    media();
  }
  return {
    sample,
    set(enabled) {
      if (active === enabled) return;
      sample();
      floor = now();
      for (const close of open) close(floor);
      active = enabled;
      if (enabled) sample();
    },
    reset() {
      // The host has already cropped the trace at the restore point.
      generation++;
      floor = now();
      for (const close of open) close(floor, true);
      buffers.reset();
    },
  };
}
