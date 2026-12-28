import { withAutoplayPreview } from '../source/autoplay.js';

// The examples themselves stay clean. Observe successful claims only in the
// preview, including manual clicks and restores to an earlier score.
function observeClaims(limit) {
  const claims = [];
  let until = 0;
  function score() {
    return (document.getElementById('score') || document.getElementById('total'))?.value;
  }
  window.addEventListener('click', (event) => {
    if (event.target.id !== 'collect') return;
    if (claims.length < limit) claims.push(score());
    until = performance.now() + 750;
  });
  window.__WB_AUTOPLAY_STATE__ = () => {
    const value = score();
    if (value === undefined) return { busy: true };
    if (claims.length && value !== claims.at(-1)) {
      const previous = claims.lastIndexOf(value);
      if (previous >= 0 || value === '0') claims.length = previous + 1;
    }
    if (claims.length >= limit) return { done: true };
    if (performance.now() < until) return { busy: true };
    return { stage: '领取', point: '第' + (claims.length + 1) + '次' };
  };
}

export function examplePreview(html, supply = false) {
  const count = supply ? 2 : 3;
  const plan = {
    name: supply ? '连续补给' : '连续领取积分',
    goal: supply ? '领取两次补给，核对画面累计值。' : '领取三次积分，观察单次奖励与积分变化。',
    steps: Array.from({ length: count }, (_, i) => ({
      action: 'tap',
      label: '点击领取按钮',
      target: '#collect',
      checkpoint: { stage: '领取', point: '第' + (i + 1) + '次' },
    })),
  };
  return withAutoplayPreview(html, plan, '(' + observeClaims.toString() + ')(' + count + ');');
}
