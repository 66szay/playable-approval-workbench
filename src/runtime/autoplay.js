import { locate, press } from './autoplay-input.js';
import { createInputPlayer } from './replay-input.js';
import { resolveAutoplayRoute, resolveAutoplayTargets } from './autoplay-route.js';

// Keep the scheduler out of game checkpoints and replay timers. Only the
// resulting input is recorded. Delays and held gestures use game time.
export function createAutoplay({ clock, send, repeat, cancelRepeat }) {
  let run,
    cursor = 0;
  function report(state, index, message) {
    send('autoplayStatus', { state, index, message });
  }
  function finish(state, message) {
    if (!run) return;
    const { timer, player, index } = run;
    if (run.live) cursor = state === 'done' ? run.steps.length : index;
    run = null;
    cancelRepeat(timer);
    try {
      player.release();
    } finally {
      player.finish();
      report(state, index, message);
    }
  }
  function stop(message = '已停止托管') {
    finish('stopped', message);
  }
  function advance(now) {
    run.started = now;
    run.gesture = null;
    if (run.route && run.index + 1 === run.route.end) {
      // An input finishing does not mean the game accepted it. Wait for the
      // actual gameplay checkpoint to change before sending another gesture.
      run.awaiting = true;
      return false;
    }
    if (run.index + 1 === run.steps.length) return finish('done');
    run.index++;
    report('running', run.index);
    return true;
  }
  function syncRoute(now) {
    const read = window.__WB_AUTOPLAY_STATE__;
    if (typeof read !== 'function') throw Error('当前预览缺少托管进度读取接口');
    const state = read();
    const route = resolveAutoplayRoute(run.plan, state, run.index);
    if (route.done) {
      finish('done', run.route ? '托管目标已完成' : '当前流程已完成，无需继续托管');
      return;
    }
    if (route.busy || (run.awaiting && run.route.index === route.index)) {
      if (now - run.started > (run.steps[run.index].timeout ?? 10000))
        throw Error(route.busy ? '游戏仍在过渡，请稍后再托管' : '操作后进度未更新，已停止托管');
      return;
    }
    if (run.route?.index !== route.index) {
      if (++run.segments > 600) throw Error('托管点位重复切换，已停止托管');
      run.index = route.index;
      run.route = route;
      run.awaiting = false;
      run.started = now;
      report('running', run.index);
    }
    return state;
  }
  function tick() {
    if (!run || clock.paused || clock.referenceHeld) return;
    const now = clock.gameTime();
    try {
      const state = run.routed && !run.gesture ? syncRoute(now) : null;
      if (!run || (run.routed && !run.gesture && !state)) return;
      let step = run.steps[run.index];
      // Recorded gaps precede each action. Do not add a full timer interval
      // between every expiring delay and the start of its gesture.
      while (step.action === 'wait') {
        if (now - run.started < step.ms) return;
        if (!advance(now)) return;
        step = run.steps[run.index];
      }
      if (!run.gesture) {
        if (run.routed) step = resolveAutoplayTargets(step, state);
        if (now - run.started > (step.timeout ?? 10000)) throw Error('等待目标超时，请检查当前画面与脚本');
        if (step.action === 'waitFor') {
          if (locate(step.target, true, step.text)) advance(now);
          return;
        }
        run.gesture = press(step, run.player, now);
        if (!run.gesture) return;
        run.pressed = now;
      }
      const duration = step.duration ?? 80;
      const progress = duration ? Math.min(1, (now - run.pressed) / duration) : 1;
      if (!progress) return;
      run.gesture(now, progress);
      if (progress === 1) advance(now);
    } catch (error) {
      finish('error', error.message || '托管操作失败');
    }
  }
  function start(plan, live = false) {
    stop();
    const routed = !!plan.steps[0].checkpoint;
    if (live && !routed && cursor >= plan.steps.length) {
      report('done', plan.steps.length - 1, '本轮脚本已完成');
      return;
    }
    run = {
      live,
      routed,
      plan,
      segments: 0,
      steps: plan.steps,
      index: live && cursor < plan.steps.length ? cursor : 0,
      started: clock.gameTime(),
      player: createInputPlayer({ autoplay: true }),
      timer: repeat(tick, 16),
    };
    if (!routed) report('running', run.index);
  }
  function takeOver(event) {
    if (!run || !event.isTrusted || clock.paused || clock.referenceHeld || event.repeat) return;
    if (event.type === 'keydown' && event.code === 'KeyP') return;
    stop('已手动接管');
  }
  for (const type of ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'wheel', 'click'])
    window.addEventListener(type, takeOver, { capture: true, passive: true });
  return { start, stop };
}
