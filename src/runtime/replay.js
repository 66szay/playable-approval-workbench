import { captureLaunchDecodes } from './adapters/cocos-launch-images.js';
import { createCocosReplay } from './adapters/cocos-replay.js';
import { createInputPlayer, observeInputs } from './replay-input.js';

// Whole-run trace, distinct from the sliding *image* buffer. Seeking to an
// old retained frame still needs its entire causal prefix, including startup.
const MAX_ROWS = 120000;
const MAX_BYTES = 16 * 1024 * 1024;

function visualDifference(a, b) {
  if (!a || a.length !== b?.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; ++i) sum += Math.abs(a.charCodeAt(i) - b.charCodeAt(i));
  return sum / a.length;
}
// Small scores and labels can change without moving the coarse colour sample.
// Compare visible text in the sandbox, never send its content to the host.
function textSignature() {
  const text = document.body?.innerText?.trim() || '';
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return hash;
}

function createRandom(seed) {
  let state = seed;
  // Keep the stream private to the sandbox. A new import gets a new seed.
  Math.random = () => {
    let z = (state = (state + 0x6d2b79f5) >>> 0);
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
  return { read: () => state, set: (v) => (state = v) };
}

export function createReplayRuntime(send, realTime, session) {
  const plan = window.__reviewReplay;
  delete window.__reviewReplay;
  const later = window.setTimeout.bind(window);
  const wait = (ms = 0) => new Promise((resolve) => later(resolve, ms));
  const start = plan?.start ?? realTime();
  const viewport = plan?.viewport ?? { width: innerWidth, height: innerHeight };
  const seed = plan?.seed ?? (Math.random() * 4294967296) >>> 0;
  const rng = createRandom(seed);
  let rows = [];
  // Parsing a large single-file game and decoding its images take time before
  // the first RAF. Timers that check an absolute deadline must see the same
  // calendar reads even during this bootstrap phase. Bound each callback's
  // sample independently so an extra read cannot shift all subsequent dates.
  const bootDates = plan?.bootDates || [];
  let calendarRow = null,
    dateIndex = 0;
  function calendar(now) {
    if (fastPath || unsupported || engineStarted || dateIndex >= 64) return now;
    if (playing) return (calendarRow ? calendarRow.dates : bootDates)?.[dateIndex++] ?? now;
    if (bytes + 16 > MAX_BYTES) return now;
    const dates = calendarRow ? (calendarRow.dates ||= []) : bootDates;
    dates[dateIndex++] = now;
    bytes += 16;
    return now;
  }
  const frames = new Map();
  const cocos = createCocosReplay();
  let clock,
    raf,
    expected,
    lastFrame = false,
    currentSize = viewport;
  let bytes = plan?.bytes || 0;
  let playing = !!plan,
    done = false,
    unsupported = '',
    error;
  let fastPath = false,
    engineStarted = !!plan?.boot;
  let player, traceReady;
  if (plan) {
    traceReady = new Promise((resolve) => {
      function receive(event) {
        const message = event.data;
        if (
          !event.isTrusted ||
          event.source !== parent ||
          message?.channel !== 'playable-review-v1' ||
          message.session !== session ||
          message.type !== 'replayTrace'
        )
          return;
        event.stopImmediatePropagation();
        const data = message.payload;
        if (data?.serial !== plan.serial || data.generation !== plan.generation) return;
        window.removeEventListener('message', receive, true);
        rows = data.rows;
        for (const [id, frame] of data.frames) frames.set(id, frame);
        resolve();
      }
      window.addEventListener('message', receive, true);
      send('replayTraceRequest', { serial: plan.serial, generation: plan.generation });
    });
    cocos.boot(plan.boot);
    player = createInputPlayer();
    window.addEventListener(
      'error',
      (e) => {
        if (playing && e.message) error = Error('重演时试玩脚本执行失败');
      },
      true,
    );
  }

  function active() {
    return !playing && !unsupported && !fastPath;
  }
  function releaseTrace() {
    // Retain the prefix until the last reachable replay point has gone.
    if (!playing && (unsupported || fastPath) && !frames.size) {
      rows.length = bootDates.length = 0;
      calendarRow = null;
    }
  }
  function disable(reason) {
    unsupported = reason;
    releaseTrace();
  }
  function append(kind, data = {}, size = 64) {
    if (!active()) return;
    bytes += size;
    if (rows.length >= MAX_ROWS || bytes > MAX_BYTES) {
      disable('重演记录达到容量上限');
      return;
    }
    const row = { kind, time: clock.gameTime(), random: rng.read(), ...data };
    rows.push(row);
    calendarRow = row;
    dateIndex = 0;
    return row;
  }

  function connect(value) {
    clock = value;
    observeInputs(
      (input) => append('input', { input }, 128 + JSON.stringify(input).length * 2),
      // A user may cancel a held scripted gesture while the game is paused.
      (autoplay) => active() && (!clock.paused || autoplay),
      () => disable('此操作包含表单输入，仅可回看'),
    );
    window.addEventListener('resize', () => {
      if (!active() || (currentSize.width === innerWidth && currentSize.height === innerHeight)) return;
      currentSize = { width: innerWidth, height: innerHeight };
      append('resize', { viewport: currentSize });
    });
    window.addEventListener('blur', () => {
      if (active() && !clock.paused) append('release', { manualOnly: true });
    });
  }
  function beforeFrame(stamp) {
    raf = append('frame', { stamp }, 96);
    cocos.beforeFrame(expected, lastFrame);
  }
  function afterFrame() {
    const tick = cocos.afterFrame();
    if (raf && tick) {
      engineStarted = true;
      raf.cocos = tick;
      bytes += 104;
    }
    raf = null;
  }
  function timer({ order, delay, repeating }) {
    append('timer', { order, delay, repeat: repeating });
  }
  function edit(name, payload) {
    if (!active()) return;
    const data = JSON.stringify(payload);
    append('edit', { name, payload: JSON.parse(data) }, 128 + data.length * 2);
  }
  function capture(info, native) {
    if (playing) return;
    if (native && !info.stateOnly) {
      fastPath = true;
      // A driver may register after the loading screen. Keep earlier replay
      // frames usable until they leave the rolling buffer.
      releaseTrace();
      return;
    }
    if (!active()) {
      info.unavailable = unsupported;
      return;
    }
    if (window.cc?.game && window.cc.director?.tick && !engineStarted) {
      info.unavailable = '等待 Cocos 场景启动';
      return;
    }
    const frame = {
      index: rows.length,
      stop: !!info.stop,
      time: clock.gameTime(),
      random: rng.read(),
      viewport: info.viewport,
      metrics: info.metrics,
      bytes,
      progress: clock.progress(),
      text: textSignature(),
    };
    frames.set(info.serial, frame);
    info.trace = true;
    if (!native) info.replay = true;
    info.canRestore = true;
    return frame;
  }
  function release(first) {
    for (const id of frames.keys()) {
      if (id >= first) break;
      frames.delete(id);
    }
    releaseTrace();
  }
  function truncate(serial) {
    const target = frames.get(serial);
    for (const id of frames.keys()) if (id > serial) frames.delete(id);
    if (!target) return;
    rows.length = target.index;
    bytes = target.bytes;
    rng.set(target.random);
    currentSize = target.viewport;
    calendarRow = rows.at(-1) || null;
    dateIndex = calendarRow?.dates?.length || 0;
    unsupported = '';
  }
  function makePlan(serial, generation, highSerial, inspectOnly = false) {
    if (!clock.paused || !frames.has(serial)) throw Error('当前帧无法重演，请先暂停并重新选择');
    const target = frames.get(serial);
    const prefix = rows.slice(0, target.index);
    const begin = prefix.findIndex((row) => row.cocos);
    const initialSize =
      begin > 0 ? prefix.slice(0, begin).findLast((row) => row.kind === 'resize')?.viewport : null;
    return {
      serial,
      generation,
      highSerial,
      rows: prefix,
      inspectOnly,
      frames: inspectOnly ? [[serial, target]] : [...frames].filter(([id]) => id <= serial),
      start,
      bootDates,
      epoch: clock.epochOffset,
      seed,
      viewport: initialSize || viewport,
      bytes: target.bytes,
      boot: prefix[begin]?.cocos || null,
    };
  }

  async function until(check, message, timeout = 6000) {
    const end = realTime() + timeout;
    while (!check()) {
      if (error) throw error;
      if (realTime() > end) throw Error(message);
      await wait(10);
    }
  }
  async function resize(size) {
    if (innerWidth === size.width && innerHeight === size.height) return;
    send('replaySize', size);
    await until(() => innerWidth === size.width && innerHeight === size.height, '无法匹配历史视口');
    await wait(20);
    if (plan.boot) cocos.resize?.();
  }

  async function run({ pause, render, apply, discover, rebuild }) {
    await traceReady;
    const target = frames.get(plan.serial);
    if (!target || target.index !== rows.length) throw Error('重演时序记录不完整');
    const begin = plan.boot ? rows.findIndex((r) => r.cocos) : 0;
    const last = rows.findLastIndex((r) => r.cocos);
    let progress = 0,
      slice = realTime();
    if (plan.boot) await until(cocos.ready, '等待 Cocos 首场景超时', 30000);
    else await until(() => document.readyState === 'complete', '等待试玩资源超时', 20000);
    if (plan.boot) discover();
    // Regenerate the most useful presentation checkpoints in the new
    // instance. Renderer references in the previous sandbox cannot be reused.
    const rebuildAt = new Map();
    if (rebuild && !plan.inspectOnly) {
      const entries = [...frames];
      // Only the explicit restore command reaches this code. Regenerate a
      // sparse track across the entire retained prefix, plus stops and its tail.
      const stride = Math.max(1, Math.ceil(entries.length / 96));
      const retain = new Set(
        entries
          .filter(([, f]) => f.stop)
          .slice(-64)
          .map(([id]) => id),
      );
      for (let j = 0; j < entries.length; j++) {
        const [id, entry] = entries[j];
        if (j % stride !== 0 && j < entries.length - 24 && !retain.has(id)) continue;
        if (entry.index <= begin || !entry.viewport) continue;
        if (!rebuildAt.has(entry.index)) rebuildAt.set(entry.index, new Map());
        rebuildAt.get(entry.index).set(id, entry);
      }
    }
    for (let i = begin; i < rows.length; i++) {
      const row = rows[i];
      calendarRow = row;
      dateIndex = 0;
      clock.drive(row.time);
      rng.set(row.random);
      if (error) throw error;
      switch (row.kind) {
        case 'frame':
          if (!clock.rafs.size) await until(() => clock.rafs.size, '未能重建动画回调');
          expected = row.cocos || null;
          lastFrame = i === last;
          if (plan.boot && i === begin) {
            const decoded = captureLaunchDecodes(() => clock.tick(row.stamp));
            expected = null;
            if (decoded) {
              let settled = false;
              decoded.then(() => { settled = true; });
              await until(() => settled, '等待 Cocos 首帧图片解码超时', 10000);
            }
          } else {
            clock.tick(row.stamp);
            expected = null;
          }
          break;
        case 'timer':
          if (!clock.timer(row) && !plan.boot) {
            await until(
              () => clock.timer(row),
              '计时器与录制过程不一致（' + row.delay + ' ms，第 ' + row.order + ' 个）',
              1800,
            );
          }
          break;
        case 'input':
          player.play(row.input);
          break;
        case 'release':
          player.release(row.manualOnly);
          break;
        case 'resize':
          await resize(row.viewport);
          break;
        case 'edit':
          discover();
          await apply(row.name, row.payload);
          break;
      }
      // Let callbacks scheduled by a frame drain before the next frame.
      await Promise.resolve();
      await Promise.resolve();
      const checkpoints = rebuildAt.get(i + 1);
      if (checkpoints)
        for (const [serial, entry] of checkpoints) {
          if (
            entry.viewport.width === innerWidth &&
            entry.viewport.height === innerHeight &&
            entry.text === textSignature()
          )
            rebuild({ serial, stop: entry.stop, viewport: entry.viewport });
        }
      if (realTime() - slice > 14) {
        if (realTime() - progress > 170) {
          send('replayProgress', { done: i, total: rows.length });
          progress = realTime();
        }
        await wait();
        slice = realTime();
      }
    }
    await resize(target.viewport);
    currentSize = target.viewport;
    clock.drive(target.time);
    rng.set(target.random);
    cocos.finish();
    discover();
    clock.align(target.progress);
    pause(target.metrics);
    clock.finishReplay();
    if (error) throw error;
    if (target.text !== textSignature()) throw Error('重演文字与目标帧不一致，保留原现场');
    if (target.pixels) {
      const actual = await render();
      const diff = visualDifference(target.pixels, actual);
      if (diff > 18) throw Error('重演画面与目标帧不一致，保留原现场');
    }
    if (error) throw error;
    done = true;
    if (plan.inspectOnly) {
      rows = [];
      frames.clear();
      calendarRow = null;
    }
    const states = !plan.inspectOnly && rebuild ? rebuild() : {};
    send('rewindReady', {
      serial: plan.serial,
      generation: plan.generation,
      metrics: target.metrics,
      ...states,
    });
  }

  return {
    plan,
    calendar,
    start,
    connect,
    beforeFrame,
    afterFrame,
    timer,
    edit,
    capture,
    release,
    truncate,
    makePlan,
    get playing() {
      return playing;
    },
    get generation() {
      return plan?.generation || 0;
    },
    discard(serial) {
      frames.delete(serial);
      releaseTrace();
    },
    startReplay(hooks) {
      if (!plan) return;
      document.addEventListener(
        'DOMContentLoaded',
        () =>
          run(hooks).catch((e) => {
            cocos.finish();
            send('rewindFailed', { message: e?.message || '无法恢复该游戏状态' });
          }),
        { once: true },
      );
    },
    canInspect(p) {
      return (
        playing &&
        done &&
        plan?.inspectOnly &&
        clock.paused &&
        p.serial === plan.serial &&
        p.generation === plan.generation
      );
    },
    commit(p) {
      if (
        !playing ||
        !done ||
        plan.inspectOnly ||
        p.serial !== plan.serial ||
        p.generation !== plan.generation
      )
        throw Error('无效的回溯确认');
      playing = false;
      player.finish();
    },
    pause() {
      // A manual pause releases physical input but freezes scripted gestures.
      if (active()) append('release', { manualOnly: true });
    },
    resume() {
      if (player) {
        player.release();
        player = null;
        append('release');
      }
    },
  };
}
