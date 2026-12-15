// Creator 3.x loads a launch scene asynchronously. The pacer can request many
// frames without updating a scene, and the number varies between launches.
// Synchronize at the first actual scene tick.
const candidates = new WeakSet();
export const replayingDirector = (director) => candidates.has(director);

function resetPacer(game) {
  const now = performance.now();
  if (typeof game?._startTime === 'number') game._startTime = now;
  const pacer = game?._pacer;
  if (!pacer) return;
  // The web pacer counts elapsed frame intervals from a private start time.
  // An old start time can defer the next real update for the entire rewind.
  for (const prefix of ['_ccprivate$_', '_']) {
    if (typeof pacer[prefix + 'startTime'] !== 'number' || typeof pacer[prefix + 'frameCount'] !== 'number')
      continue;
    pacer[prefix + 'startTime'] = now;
    pacer[prefix + 'frameCount'] = 0;
  }
}

// Preserve Director's input dispatch, systems, animation, scene updates and
// render events. Skip only GPU submission on intermediate catch-up frames.
function skipPipeline(root) {
  const pipeline = root?.pipeline;
  if (typeof pipeline?.render !== 'function') return;
  const original = Object.getOwnPropertyDescriptor(pipeline, 'render');
  try {
    Object.defineProperty(pipeline, 'render', { value() {}, configurable: true, writable: true });
  } catch {
    return;
  }
  return () => {
    if (original) Object.defineProperty(pipeline, 'render', original);
    else delete pipeline.render;
  };
}

export function createCocosReplay() {
  let replay = false,
    launch,
    director,
    original,
    target,
    current;
  let inside = false,
    lastFrame = false,
    rendered = false,
    failure,
    width,
    height;

  function resized() {
    width = innerWidth;
    height = innerHeight;
  }

  function tick(dt, ...args) {
    const scene = this.getScene?.();
    if (!scene || this._invalid || this.isPaused?.() || (!replay && !inside))
      return original.call(this, dt, ...args);
    // Block a candidate's early scene update and any extra tick when its
    // pacer runs on a frame where the original pacer was idle.
    if (replay && (!inside || !target || current)) return;
    const game = window.cc.game,
      root = this.root;
    const name = String(scene.name || '');
    if (!replay) {
      current = {
        scene: name,
        dt,
        frame: this.getTotalFrames?.(),
        total: root?._cumulativeTime,
        age: game._startTime - game._initTime,
      };
      return original.call(this, dt, ...args);
    }
    if (target.scene !== name || !Number.isFinite(target.dt)) {
      failure = Error('重演时 Cocos 场景或帧时间未对齐');
      return;
    }
    current = target;
    if (Number.isFinite(target.frame) && typeof this._totalFrames === 'number')
      this._totalFrames = target.frame;
    if (Number.isFinite(target.total) && typeof root?._cumulativeTime === 'number')
      root._cumulativeTime = target.total;
    if (typeof game._startTime === 'number') {
      game._startTime = performance.now();
      if (Number.isFinite(target.age)) game._initTime = game._startTime - target.age;
    }
    if (typeof game._deltaTime === 'number') game._deltaTime = target.dt;
    const restore = !lastFrame && skipPipeline(root);
    try {
      const result = original.call(this, target.dt, ...args);
      rendered = !restore;
      return result;
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      if (restore) restore();
    }
  }

  function attach() {
    const next = window.cc?.director;
    if (
      !next ||
      next === director ||
      typeof next.tick !== 'function' ||
      typeof next.getScene !== 'function' ||
      !window.cc?.game
    )
      return;
    original = next.tick;
    try {
      next.tick = tick;
      if (next.tick === tick) {
        director = next;
        if (replay) candidates.add(director);
      }
    } catch {
      // Non-writable native directors are not eligible for this adapter.
    }
  }

  return {
    boot(expected) {
      launch = expected?.cocos || expected;
      replay = !!launch;
      if (director && replay) candidates.add(director);
      if (replay) {
        resized();
        window.addEventListener('resize', resized, true);
      }
    },
    resize() {
      // Hidden frames can receive the real resize much later than the CSS
      // change. Creator needs its canvas and input transform before this tick.
      if (replay && (width !== innerWidth || height !== innerHeight))
        window.dispatchEvent(new Event('resize'));
    },
    beforeFrame(expected = null, last = false) {
      attach();
      inside = true;
      current = failure = null;
      target = expected;
      lastFrame = last;
    },
    afterFrame() {
      try {
        // A different launch time can make the engine's frame limiter skip
        // an expected tick. Advance it once using the recorded time step.
        if (replay && target && !current && !failure) director?.tick(target.dt);
        if (failure) throw failure;
        if (replay && target && !current) throw Error('重演时 Cocos 场景尚未就绪');
        return current;
      } finally {
        inside = false;
      }
    },
    ready() {
      attach();
      const scene = director?.getScene?.();
      return !!(
        scene &&
        director.root?.device &&
        window.cc?.game?.canvas &&
        !director._invalid &&
        (!launch || launch.scene === String(scene.name || ''))
      );
    },
    finish() {
      if (!replay) return;
      replay = inside = false;
      window.removeEventListener('resize', resized, true);
      target = launch = null;
      if (!director) return;
      candidates.delete(director);
      resetPacer(window.cc.game);
      if (!rendered && director.getScene?.()) director.root?.frameMove?.(0);
    },
  };
}
