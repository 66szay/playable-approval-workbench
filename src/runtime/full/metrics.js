import { installDrawCounter } from './webgl.js';

const callCount = (value) => (Number.isFinite(value) && value >= 0 ? Math.round(value) : null);

// Cocos reports draw calls on the Director's end-frame event. Reset the FPS
// sample window at hand-off and count only one source for each frame.
export function createMetrics({ clock, send, startedAt }) {
  const { gameTime } = clock;
  const draws = installDrawCounter();
  let frame = 0,
    cocos = false;
  let sampleTime = startedAt,
    sampleFrame = 0,
    lastFps = null,
    lastDraw = null,
    measured = false;
  const elapsed = () => Math.max(0, Math.round(gameTime() - startedAt));

  function recordFrame(calls) {
    if (clock.paused) return;
    frame++;
    measured = true;
    lastDraw = callCount(calls);
  }
  function metrics() {
    return {
      fps: lastFps,
      drawCalls: lastDraw,
      frame,
      elapsedMs: elapsed(),
      source: cocos ? 'Cocos Director' : measured ? 'requestAnimationFrame' : 'DOM',
    };
  }
  function publishMetrics() {
    const now = gameTime(),
      diff = now - sampleTime;
    if (!clock.paused && diff >= 450) {
      lastFps = measured ? Math.round(((frame - sampleFrame) * 10000) / diff) / 10 : null;
      sampleFrame = frame;
      sampleTime = now;
    }
    send('metrics', metrics());
  }

  function useDirector() {
    cocos = true;
    sampleFrame = frame;
    sampleTime = gameTime();
    lastDraw = lastFps = null;
    measured = false;
  }

  return {
    get frame() {
      return frame;
    },
    elapsed,
    read: metrics,
    restore(snapshot) {
      frame = sampleFrame = snapshot.frame;
      lastFps = snapshot.fps;
      lastDraw = snapshot.drawCalls;
      sampleTime = gameTime();
    },
    publish: publishMetrics,
    begin: draws.begin,
    end() {
      const calls = draws.end();
      if (!cocos) recordFrame(calls);
    },
    useDirector,
    directorFrame(calls, engine) {
      recordFrame(callCount(calls) ?? callCount(engine.drawCalls()));
    },
  };
}
