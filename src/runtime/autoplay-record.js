import { blockedAutoplayTarget } from './autoplay-input.js';

// Demonstrations use one physical input stream. A touch can produce pointer,
// touch, mouse and click events for the same gesture, so only observe pointers.
const gameKey = /^(?:Key[A-Z]|Digit[0-9]|Arrow(?:Up|Down|Left|Right)|Space|Enter)$/;

function buttonId(button) {
  const id = button?.id;
  return id && /^[A-Za-z_][A-Za-z0-9_-]{0,78}$/.test(id) && document.getElementById(id) === button
    ? '#' + id
    : null;
}

function point({ clientX, clientY }) {
  const x = clientX / window.innerWidth;
  const y = clientY / window.innerHeight;
  if (x >= 0 && x <= 1 && y >= 0 && y <= 1) return [x, y];
}

export function createAutoplayRecorder({ clock, send }) {
  let steps, held, origin, previous;

  function cancel() {
    steps = held = null;
  }
  function finish(error) {
    const result = error ? { error } : { steps };
    cancel();
    send('autoplayRecording', result);
  }
  function append(step, now) {
    let gap = held.start - previous;
    const duration = Math.max(step.action === 'drag' ? 1 : 0, now - held.start);
    if (duration > 30000) return finish('单次按住不能超过 30 秒，请重新录制');
    if (held.start + duration > 600000) return finish('示范超过 10 分钟，请缩短流程再录制');
    if (steps.length + Math.ceil(gap / 60000) + 1 > 300) return finish('示范超过 300 步，请缩短流程再录制');
    // The game clock excludes both review pauses and temporary reference holds.
    while (gap > 0) {
      const ms = Math.min(gap, 60000);
      steps.push({ action: 'wait', ms });
      gap -= ms;
    }
    steps.push({ ...step, duration });
    previous = held.start + duration;
    held = null;
    send('autoplayCount', { count: steps.length });
  }

  function observe(e) {
    if (!steps || !e.isTrusted || clock.paused || clock.referenceHeld) return;
    if (e.type === 'blur') {
      if (held && e.target === window) finish('操作中断，请松开后重新录制');
      return;
    }
    const target = e.composedPath?.()[0] || e.target;
    if (
      e.type === 'beforeinput' ||
      e.isComposing ||
      blockedAutoplayTarget(target) ||
      (target !== e.target && blockedAutoplayTarget(e.target))
    )
      return finish('不录制表单、链接、下载或文本输入，请只演示游戏操作');
    if (e.code === 'KeyP') return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return finish('不支持组合键，请重新录制');
    if (e.repeat) return;
    const now = Math.max(previous, Math.round(clock.gameTime() - origin));
    if (e.type === 'pointerdown' || e.type === 'keydown') {
      if (held || e.isPrimary === false) return finish('一次只能演示一个操作，请重新录制');
      if (e.type === 'keydown') {
        if (!gameKey.test(e.code)) return finish('仅支持字母、数字、方向键、空格和回车');
        held = { start: now, code: e.code };
        return;
      }
      if (e.button !== 0) return finish('仅支持左键或单指操作');
      const from = point(e);
      if (!from) return finish('请在试玩画面内操作');
      const button = target?.closest?.('button,[role=button]');
      held = {
        start: now,
        pointer: e.pointerId,
        from,
        selector: buttonId(button),
        touch: !button && e.pointerType === 'touch',
      };
      return;
    }
    if (!held) return;
    if (e.type === 'keyup') {
      if (held.code === e.code) append({ action: 'key', code: held.code }, now);
      return;
    }
    if (held.pointer !== e.pointerId) return;
    if (e.type === 'pointercancel') return finish('手势中断，请重新录制');
    const to = point(e);
    if (!to || blockedAutoplayTarget(document.elementFromPoint(e.clientX, e.clientY)))
      return finish('请在试玩画面内完成操作，避开链接和表单');
    // Store only the endpoints of a straight drag. Keep coordinates for a
    // canvas tap even if the canvas has an id, or all taps would hit its centre.
    const { from } = held;
    const dx = (to[0] - from[0]) * window.innerWidth;
    const dy = (to[1] - from[1]) * window.innerHeight;
    const action =
      Math.hypot(dx, dy) < 4
        ? { action: 'tap', target: held.selector || from }
        : { action: 'drag', from, to };
    if (held.touch) action.input = 'touch';
    append(action, now);
  }

  // Install before game handlers that may stop propagation. No events are
  // retained outside an explicit recording, nor are keys read from forms.
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'keydown', 'keyup', 'blur', 'beforeinput'])
    window.addEventListener(type, observe, true);
  return {
    start() {
      steps = [];
      held = null;
      origin = clock.gameTime();
      previous = 0;
    },
    stop() {
      if (!steps) return;
      if (held) return finish('还有操作未松开，请重新录制');
      finish(steps.length ? null : '未录到游戏操作，请重新录制');
    },
    cancel,
  };
}
