// Shared pause controller. Only the full editor supplies frame instrumentation.
export function installPlayableClock(options) {
  'use strict';
  const { onPause, onBegin, onEnd, onTimer, simulation } = options || {};
  const realTime = performance.now.bind(performance);
  const nextFrame = window.requestAnimationFrame.bind(window);
  const cancelFrame = window.cancelAnimationFrame.bind(window);
  const later = window.setTimeout.bind(window);
  const cancelLater = window.clearTimeout.bind(window);
  // The reviewer's pause owns the editing/recording lifecycle. Temporary
  // reference holds only suspend scheduling, sound and animation.
  const holds = new Set();
  let paused = false,
    reviewPaused = false,
    pausedAt = 0,
    pausedDuration = 0;
  // In a replay candidate only the recorded scheduler advances game time.
  // Cocos boots normally until its first playable scene is ready.
  let virtual = simulation && !simulation.boot ? simulation.start : null;
  const gameTime = () => virtual ?? (paused ? pausedAt : realTime()) - pausedDuration;
  // Game countdowns use both monotonic timestamps and calendar timestamps.
  // Only the imported frame receives this clock. Explicit dates, parsing,
  // subclass construction and native Date instance methods keep their semantics.
  try {
    Object.defineProperty(performance, 'now', { value: gameTime, configurable: true });
  } catch {}
  const NativeDate = window.Date;
  const epochOffset = simulation?.epoch ?? NativeDate.now() - realTime();
  const virtualDateNow = () => {
    const now = Math.floor(epochOffset + gameTime());
    return !paused && options?.calendar ? options.calendar(now) : now;
  };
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
  let booting = !!simulation?.boot;
  function disarm() {
    if (armedFrame !== null) (booting ? cancelLater : cancelFrame)(armedFrame);
    armedFrame = null;
  }
  function scheduleFrame() {
    if (paused || virtual != null || armedFrame !== null || !rafs.size) return;
    // A hidden staging iframe may only receive one browser RAF every second.
    // Keep the engine's async loading screen moving until its scene is ready.
    armedFrame = booting ? later(() => runFrame(realTime()), 16) : nextFrame(runFrame);
  }
  function runFrame(stamp) {
    armedFrame = null;
    if (paused) return;
    const batch = Array.from(rafs.keys());
    const frameStamp = virtual == null ? stamp - pausedDuration : stamp;
    onBegin?.(frameStamp);
    for (const id of batch) {
      const fn = rafs.get(id);
      if (!fn) continue;
      rafs.delete(id);
      try {
        fn.call(window, frameStamp);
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
    if (!rafs.size) disarm();
  };
  function fireTimer(timer) {
    onTimer?.(timer);
    if (timer.repeating) {
      timer.left = timer.delay;
      armTimer(timer);
    } else timers.delete(timer.id);
    if (typeof timer.fn === 'function') timer.fn.apply(window, timer.args);
    else (0, eval)(timer.fn); // Same global scope as a native string timer.
  }
  function armTimer(timer) {
    timer.due = gameTime() + timer.left;
    if (virtual == null) timer.handle = later(() => fireTimer(timer), timer.left);
  }
  let timerOrder = 0;
  function addTimer(fn, delay, args, repeating) {
    const id = nextId++;
    delay = Math.max(0, Number(delay) | 0);
    const timer = {
      id,
      order: ++timerOrder,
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
    heldMedia = new Map(),
    detachedMedia = new Set();
  // Stage replay silently, including detached media played from a click.
  // Restore the original mute flags only when the recovered game resumes.
  let staging = !!simulation;
  const muted = new Map();
  const mediaPlay = HTMLMediaElement.prototype.play;
  // A common game soundtrack uses new Audio() without adding it to the DOM.
  // The document's capturing play listener never sees those elements.
  function forgetMedia({ currentTarget: element }) {
    if (!element.paused && !element.ended && !element.error) return;
    detachedMedia.delete(element);
    for (const type of ['pause', 'ended', 'error']) element.removeEventListener(type, forgetMedia);
  }
  HTMLMediaElement.prototype.play = function (...args) {
    if (staging && !muted.has(this)) {
      muted.set(this, this.muted);
      this.muted = true;
    }
    const result = Reflect.apply(mediaPlay, this, args);
    if (!this.isConnected && !this.paused && !detachedMedia.has(this)) {
      detachedMedia.add(this);
      for (const type of ['pause', 'ended', 'error']) this.addEventListener(type, forgetMedia);
      if (paused && !staging) holdMedia(this);
    }
    return result;
  };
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
      } else if (paused || staging) holdAudio(ctx);
    });
    if (paused || staging) holdAudio(ctx);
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
      heldMedia.set(element, !element.isConnected);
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
      if (staging && e.target instanceof HTMLMediaElement && !muted.has(e.target)) {
        muted.set(e.target, e.target.muted);
        e.target.muted = true;
      }
      if (paused) holdMedia(e.target);
    },
    true,
  );
  function suspend(value, notify) {
    if (value === paused) return;
    const now = realTime();
    // Queue child freezes before the recorder requests the pause picture.
    options?.onSuspend?.(value);
    if (value) {
      pausedAt = now;
      paused = true;
      disarm();
      for (const t of timers.values()) {
        cancelLater(t.handle);
        t.left = Math.max(0, t.due - gameTime());
      }
      if (notify) onPause?.(true);
      holdAnimations();
      document.querySelectorAll('video,audio').forEach(holdMedia);
      if (!staging) detachedMedia.forEach(holdMedia);
      for (const ref of contexts) {
        const ctx = ref.deref();
        if (ctx) holdAudio(ctx);
        else contexts.delete(ref);
      }
    } else {
      if (staging) {
        staging = false;
        for (const [el, original] of muted) {
          if (!el.isConnected) el.pause();
          el.muted = original;
        }
        muted.clear();
      }
      pausedDuration += now - pausedAt;
      paused = false;
      for (const t of timers.values()) armTimer(t);
      scheduleFrame();
      for (const a of heldAnimations) if (a.playState === 'paused') a.play();
      for (const [m, detached] of heldMedia)
        if ((m.isConnected || detached) && m.paused) m.play().catch(() => {});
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
      if (notify) onPause?.(false);
    }
  }
  function setPaused(value) {
    if (reviewPaused === value) return;
    reviewPaused = value;
    if (holds.size) onPause?.(value);
    else suspend(value, true);
  }
  function referenceHold({ id, held }) {
    if (!id || typeof id !== 'string' || typeof held !== 'boolean') return;
    if (held) holds.add(id);
    else holds.delete(id);
    suspend(reviewPaused || holds.size > 0, false);
  }

  // These callbacks stay in the original sandbox. Game-owned mutable data
  // referenced by a callback is restored by the game's checkpoint adapter.
  function checkpoint() {
    return {
      time: gameTime(),
      frames: [...rafs],
      timers: Array.from(timers.values(), (timer) => ({
        ...timer,
        handle: null,
        left: paused ? timer.left : Math.max(0, timer.due - gameTime()),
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
    epochOffset,
    progress() {
      // Only timing metadata crosses the staging boundary. Real callbacks
      // and Animation objects are newly created by the candidate's scripts.
      const now = gameTime();
      return {
        timers: Array.from(timers.values())
          .slice(0, 96)
          .map((t) => [t.order, t.delay, t.repeating, paused ? t.left : Math.max(0, t.due - now)]),
        animations: (document.getAnimations?.() || [])
          .slice(0, 64)
          .map((a) => (typeof a.currentTime === 'number' ? a.currentTime : null)),
      };
    },
    align(progress) {
      const byOrder = new Map([...timers.values()].map((t) => [t.order, t]));
      for (const [order, delay, repeating, left] of progress.timers) {
        const t = byOrder.get(order);
        if (t && t.delay === delay && t.repeating === repeating) t.due = gameTime() + left;
      }
      const active = document.getAnimations?.() || [];
      progress.animations.forEach((time, i) => {
        if (time != null && active[i]) {
          try {
            active[i].currentTime = time;
          } catch {}
        }
      });
    },
    drive(time) {
      if (virtual == null) {
        disarm();
        booting = false;
        for (const timer of timers.values()) cancelLater(timer.handle);
      }
      virtual = time;
    },
    tick(stamp) {
      if (virtual == null || paused) throw Error('重演时钟未就绪');
      runFrame(stamp);
    },
    timer(row) {
      const active = [...timers.values()];
      const match = (t) => t.delay === row.delay && t.repeating === row.repeat;
      const timer =
        active.find((t) => t.order === row.order && match(t)) ||
        active.filter(match).sort((a, b) => a.due - b.due)[0];
      if (!timer) return false;
      fireTimer(timer);
      return true;
    },
    finishReplay() {
      if (virtual == null || !paused) throw Error('重演未完成暂停');
      pausedDuration = pausedAt - virtual;
      virtual = null;
    },
    checkpoint,
    restore,
    setPaused,
    referenceHold,
    get referenceHeld() {
      return holds.size > 0;
    },
    holdAnimations,
    gameTime,
    rafs,
    nextFrameId: () => nextId,
    get paused() {
      return reviewPaused;
    },
  };
}
