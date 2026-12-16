// Optional direct checkpoints for games that support them. For all other games
// the recorder builds an input and scheduling trace in replay.js.
import { rvRewind } from './adapters/rv-rewind.js';

function customDriver(api) {
  if (typeof api?.capture !== 'function' || typeof api?.restore !== 'function') return null;
  return {
    capture() {
      const data = api.capture();
      if (data == null || typeof data.then === 'function') return null;
      const encoded = JSON.stringify(data);
      if (!encoded || encoded.length > 32768) return null;
      return encoded;
    },
    restore(encoded) {
      const result = api.restore(JSON.parse(encoded));
      if (result === false || typeof result?.then === 'function') throw Error('试玩未同步完成状态恢复');
    },
  };
}

export function createRewind({ clock, send, driverForGame = rvRewind, replay, stateMode = false }) {
  const saved = new Map();
  let driver,
    generation = replay?.generation || 0;
  function discard(serial) {
    const sample = saved.get(serial);
    if (!sample) return;
    saved.delete(serial);
    try {
      driver.release?.(sample.state);
    } catch {}
  }
  function releaseBefore(first) {
    for (const id of saved.keys()) {
      if (id >= first) break;
      discard(id);
    }
  }
  function capture(info) {
    info.generation = generation;
    try {
      driver ||= customDriver(window.playableReviewRewind) || driverForGame();
      if (!driver) return;
      const time = clock.checkpoint();
      const state = driver.capture();
      if (state == null) return;
      info.canRestore = true;
      saved.set(info.serial, { state, time, metrics: info.metrics, viewport: info.viewport });
      // Secondary bound for cases where no further messages reach the host.
      while (saved.size > (stateMode ? 4100 : 1604)) discard(saved.keys().next().value);
    } catch {
      // An unsupported checkpoint should still produce a normal video sample.
    }
  }
  function invalidate() {
    if (replay?.playing) return;
    if (!driver && !replay) return;
    releaseBefore(Infinity);
    if (!stateMode) replay?.release(Infinity);
    send('rewindInvalidated', { generation: ++generation, keepTrace: stateMode });
  }
  function restore({ serial }, closeCamera) {
    const sample = saved.get(serial);
    if (!sample || !clock.paused) throw Error('该录制帧没有可恢复的暂停状态');
    if (sample.viewport.width !== innerWidth || sample.viewport.height !== innerHeight)
      throw Error('视口尺寸尚未匹配，请再试一次');
    closeCamera?.();
    const backup = driver.capture();
    if (backup == null) throw Error('当前状态不支持安全回溯');
    const previous = clock.checkpoint();
    try {
      clock.restore(sample.time);
      driver.restore(sample.state);
    } catch (error) {
      clock.restore(previous);
      driver.restore(backup);
      throw error;
    } finally {
      try {
        driver.release?.(backup);
      } catch {}
    }
    for (const id of saved.keys()) if (id > serial) discard(id);
    driver.truncate?.(sample.state);
    return { metrics: sample.metrics, serial, generation: ++generation };
  }
  let backup;
  function preview(serial) {
    const sample = saved.get(serial);
    if (
      !clock.paused ||
      !sample ||
      sample.viewport.width !== innerWidth ||
      sample.viewport.height !== innerHeight
    )
      return false;
    if (!backup) {
      const state = driver.capture();
      if (state == null) return false;
      backup = { state, time: clock.checkpoint() };
    }
    try {
      driver.restore(sample.state);
      return true;
    } catch {
      leave();
      return false;
    }
  }
  function leave() {
    if (!backup) return;
    driver.restore(backup.state);
    clock.restore(backup.time);
    driver.release?.(backup.state);
    backup = null;
  }
  return {
    preview,
    leave,
    capture,
    restore,
    releaseBefore,
    discard,
    invalidate,
    resume() {
      driver?.resume?.();
    },
    get generation() {
      return generation;
    },
  };
}
