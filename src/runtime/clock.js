// Shared pause controller. Only the full editor supplies frame instrumentation.
export function installPlayableClock(options) {
  'use strict';
  const { onPause, onBegin, onEnd } = options || {};
  const realTime = performance.now.bind(performance);
  const nextFrame = window.requestAnimationFrame.bind(window);
  const cancelFrame = window.cancelAnimationFrame.bind(window);
  const later = window.setTimeout.bind(window);
  const cancelLater = window.clearTimeout.bind(window);
  let paused = false,
    pausedAt = 0,
    pausedDuration = 0;
  const gameTime = () => (paused ? pausedAt : realTime()) - pausedDuration;
  // Game countdowns use both monotonic timestamps and calendar timestamps.
  // Only the imported frame receives this clock. Explicit dates, parsing,
  // subclass construction and native Date instance methods keep their semantics.
  try {
    Object.defineProperty(performance, 'now', { value: gameTime, configurable: true });
  } catch {}
  const NativeDate = window.Date;
  const epochOffset = NativeDate.now() - realTime();
  const virtualDateNow = () => Math.floor(epochOffset + gameTime());
  const GameDate = new Proxy(NativeDate, {
    apply: (target) => new target(virtualDateNow()).toString(),
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length ? args : [virtualDateNow()], newTarget),
  });
  NativeDate.now = virtualDateNow;
  NativeDate.prototype.constructor = GameDate;
  window.Date = GameDate;

  const rafs = new Map(),
    timers = new Map();
  let nextId = 0x40000000,
    armedFrame = null;
  function scheduleFrame() {
    if (!paused && armedFrame === null && rafs.size) armedFrame = nextFrame(runFrame);
  }
  function runFrame(stamp) {
    armedFrame = null;
    if (paused) return;
    const batch = Array.from(rafs.keys());
    onBegin?.();
    for (const id of batch) {
      const fn = rafs.get(id);
      if (!fn) continue;
      rafs.delete(id);
      try {
        fn.call(window, stamp - pausedDuration);
      } catch (error) {
        if (window.reportError) window.reportError(error);
        else
          later(() => {
            throw error;
          });
      }
    }
    onEnd?.();
    scheduleFrame();
  }
  window.requestAnimationFrame = function (fn) {
    if (typeof fn !== 'function') throw new TypeError('requestAnimationFrame expects a function');
    const id = nextId++;
    rafs.set(id, fn);
    scheduleFrame();
    return id;
  };
  window.cancelAnimationFrame = function (id) {
    if (!rafs.delete(Number(id))) cancelFrame(id);
    if (!rafs.size && armedFrame !== null) {
      cancelFrame(armedFrame);
      armedFrame = null;
    }
  };
  function armTimer(timer) {
    timer.due = realTime() + timer.left;
    timer.handle = later(() => {
      if (timer.repeating) {
        timer.left = timer.delay;
        armTimer(timer);
      } else timers.delete(timer.id);
      if (typeof timer.fn === 'function') timer.fn.apply(window, timer.args);
      else (0, eval)(timer.fn); // Same global scope as a native string timer.
    }, timer.left);
  }
  function addTimer(fn, delay, args, repeating) {
    const id = nextId++;
    delay = Math.max(0, Number(delay) | 0);
    const timer = {
      id,
      fn: typeof fn === 'function' ? fn : String(fn),
      delay,
      left: delay,
      repeating,
      args,
      handle: null,
    };
    timers.set(id, timer);
    if (!paused) armTimer(timer);
    return id;
  }
  function clearTimer(id) {
    const timer = timers.get(Number(id));
    if (timer) {
      cancelLater(timer.handle);
      timers.delete(timer.id);
    } else cancelLater(id);
  }
  window.setTimeout = (fn, ms, ...args) => addTimer(fn, ms, args, false);
  window.setInterval = (fn, ms, ...args) => addTimer(fn, ms, args, true);
  window.clearTimeout = window.clearInterval = clearTimer;

  const heldAnimations = new Set(),
    heldMedia = new Set();
  const contexts = new Set(),
    heldContexts = new Set(),
    suspendOperations = new WeakMap();
  function holdAudio(ctx) {
    if (ctx.state !== 'running' || suspendOperations.has(ctx)) return;
    heldContexts.add(ctx);
    const work = ctx
      .suspend()
      .catch(() => heldContexts.delete(ctx))
      .finally(() => suspendOperations.delete(ctx));
    suspendOperations.set(ctx, work);
  }
  function watchAudio(ctx) {
    const ref = typeof WeakRef === 'function' ? new WeakRef(ctx) : { deref: () => ctx };
    contexts.add(ref);
    ctx.addEventListener('statechange', () => {
      if (ctx.state === 'closed') {
        contexts.delete(ref);
        heldContexts.delete(ctx);
      } else if (paused) holdAudio(ctx);
    });
    if (paused) holdAudio(ctx);
  }
  // Only track realtime contexts. An OfflineAudioContext may be an asset
  // decoder and has different suspend semantics.
  const audioConstructors = new Map();
  for (const name of ['AudioContext', 'webkitAudioContext']) {
    const Original = window[name];
    if (typeof Original !== 'function' || !Original.prototype.suspend || !Original.prototype.resume) continue;
    try {
      if (!audioConstructors.has(Original)) {
        const Wrapped = new Proxy(Original, {
          construct(target, args, newTarget) {
            const context = Reflect.construct(target, args, newTarget);
            watchAudio(context);
            return context;
          },
        });
        audioConstructors.set(Original, Wrapped);
      }
      window[name] = audioConstructors.get(Original);
    } catch {}
  }
  function holdMedia(element) {
    if (element instanceof HTMLMediaElement && !element.paused && !element.ended) {
      heldMedia.add(element);
      element.pause();
    }
  }
  function holdAnimations() {
    for (const animation of document.getAnimations?.() || []) {
      if (animation.playState !== 'running') continue;
      heldAnimations.add(animation);
      animation.pause();
    }
  }
  document.addEventListener(
    'play',
    (e) => {
      if (paused) holdMedia(e.target);
    },
    true,
  );
  function setPaused(value) {
    if (value === paused) return;
    const now = realTime();
    if (value) {
      pausedAt = now;
      paused = true;
      if (armedFrame !== null) cancelFrame(armedFrame);
      armedFrame = null;
      for (const t of timers.values()) {
        cancelLater(t.handle);
        t.left = Math.max(0, t.due - now);
      }
      onPause?.(true);
      holdAnimations();
      document.querySelectorAll('video,audio').forEach(holdMedia);
      for (const ref of contexts) {
        const ctx = ref.deref();
        if (ctx) holdAudio(ctx);
        else contexts.delete(ref);
      }
    } else {
      pausedDuration += now - pausedAt;
      paused = false;
      for (const t of timers.values()) armTimer(t);
      scheduleFrame();
      for (const a of heldAnimations) if (a.playState === 'paused') a.play();
      for (const m of heldMedia) if (m.isConnected && m.paused) m.play().catch(() => {});
      heldAnimations.clear();
      heldMedia.clear();
      for (const ctx of heldContexts) {
        // A rapid resume may arrive before the browser finishes suspending.
        Promise.resolve(suspendOperations.get(ctx))
          .then(() => {
            if (paused || !heldContexts.delete(ctx) || ctx.state !== 'suspended') return;
            return ctx.resume();
          })
          .catch(() => {});
      }
      onPause?.(false);
    }
  }

  // These callbacks stay in the original sandbox. Game-owned mutable data
  // referenced by a callback is restored by the game's checkpoint adapter.
  function checkpoint() {
    const now = realTime();
    return {
      time: gameTime(),
      frames: [...rafs],
      timers: Array.from(timers.values(), (timer) => ({
        ...timer,
        handle: null,
        left: paused ? timer.left : Math.max(0, timer.due - now),
      })),
      animations: (document.getAnimations?.() || []).map((a) => ({
        animation: a,
        time: a.currentTime,
        resume: heldAnimations.has(a) || a.playState === 'running',
      })),
    };
  }
  function restore(snapshot) {
    if (!paused) throw Error('恢复时间前需要先暂停试玩');
    pausedDuration = pausedAt - snapshot.time;
    rafs.clear();
    for (const [id, fn] of snapshot.frames) rafs.set(id, fn);
    timers.clear();
    for (const timer of snapshot.timers) timers.set(timer.id, { ...timer });
    // Keep ID allocation monotone. Late cancellations from a discarded
    // branch must never cancel a newly created timer with a reused ID.
    for (const a of heldAnimations) {
      if (!snapshot.animations.some((entry) => entry.animation === a)) a.cancel();
    }
    heldAnimations.clear();
    for (const { animation, time, resume } of snapshot.animations) {
      try {
        animation.pause();
        animation.currentTime = time;
        if (resume) heldAnimations.add(animation);
      } catch {
        // A stylesheet animation can lose its owner when a node is removed.
      }
    }
  }

  return {
    checkpoint,
    restore,
    setPaused,
    holdAnimations,
    gameTime,
    rafs,
    nextFrameId: () => nextId,
    get paused() {
      return paused;
    },
  };
}
