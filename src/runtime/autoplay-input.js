// Locate a visible point in the *live* viewport. Never dispatch to a button
// hidden by a loading screen, or through an overlay to a different element.
function visible(node) {
  return node && node.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false;
}

export function blockedAutoplayTarget(node) {
  if (!node?.closest) return true;
  const control = node.closest('button,[role="button"]');
  return Boolean(
    node.isContentEditable ||
      node.closest(
        'a[href],area[href],form,input,label,textarea,select,[role=textbox],iframe,[download],[data-cta],[data-download]',
      ) ||
      node.closest('[id="cta" i],[id="install" i],[id="download" i],.cta,.download,.install') ||
      /^(?:立即|马上|点击|免费)?(?:下载|安装)|^(?:download|install|get app)\b/i.test(
        control?.textContent.trim() || '',
      ),
  );
}

function guard(node) {
  if (blockedAutoplayTarget(node)) throw Error('目标是链接、下载入口或表单，已停止托管');
}

export function locate(target, waitOnly = false, text = '') {
  let x, y, node;
  if (Array.isArray(target)) {
    x = Math.min(innerWidth - 1, target[0] * innerWidth);
    y = Math.min(innerHeight - 1, target[1] * innerHeight);
  } else if (target.startsWith('@')) {
    // Resolve logical board cells on each action, after any animation,
    // rotation, parameter edit or responsive layout change.
    const scene = window.playableReviewScene;
    const id = target.slice(1);
    const item = scene?.inspect?.(id);
    const b = item?.bounds;
    if (!b || item.visible === false || item.bound === false || !(b.w > 0 && b.h > 0)) return;
    x = b.x + b.w / 2;
    y = b.y + b.h / 2;
    if (!(x >= 0 && x < innerWidth && y >= 0 && y < innerHeight)) return;
    if (waitOnly) return true;
    if (/^(?:cta|download|install)$/i.test(id)) throw Error('不能托管下载入口');
    if (scene.pick?.(x, y) !== id) return;
  } else {
    node = document.querySelector(target);
    if (!visible(node)) return;
    const { left, top, right, bottom } = node.getBoundingClientRect();
    const x1 = Math.max(0, left),
      x2 = Math.min(innerWidth, right);
    const y1 = Math.max(0, top),
      y2 = Math.min(innerHeight, bottom);
    if (x1 >= x2 || y1 >= y2) return;
    x = (x1 + x2) / 2;
    y = (y1 + y2) / 2;
  }
  if (waitOnly && node) return node.textContent.includes(text);
  const hit = document.elementFromPoint(x, y);
  if (!visible(hit) || (node && !node.contains(hit))) return;
  if (waitOnly) return hit.textContent.includes(text);
  guard(hit);
  if (hit.closest(':disabled,[aria-disabled=true],[inert]')) return;
  return { x, y, target: hit };
}

function keyGesture({ code }, player, stamp) {
  const keys = { Space: 32, Enter: 13, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
  const keyCode = keys[code] || code.charCodeAt(code.length - 1);
  const key = code === 'Space' ? ' ' : keys[code] ? code : code.at(-1).toLowerCase();
  const target = document.body;
  player.play({ type: 'keydown', code, key, keyCode, stamp }, target);
  return (time, progress) => {
    if (progress === 1) player.play({ type: 'keyup', code, key, keyCode, stamp: time }, target);
  };
}

function gesture(step, player, stamp, start, end) {
  const { target } = start;
  const { input = 'mouse' } = step;
  let x = start.x,
    y = start.y;
  let mouse = input === 'mouse';
  function emit(phase, time, progress) {
    const nextX = start.x + (end.x - start.x) * progress;
    const nextY = start.y + (end.y - start.y) * progress;
    const dx = nextX - x,
      dy = nextY - y;
    x = nextX;
    y = nextY;
    const p = [x, y, x + window.screenX, y + window.screenY];
    const held = phase !== 'up';
    if (input === 'touch') {
      const type = { down: 'touchstart', move: 'touchmove', up: 'touchend' }[phase];
      const changed = [[1, ...p, 1, 1, held ? 0.5 : 0]];
      player.play({ type, stamp: time, changed, touches: held ? changed : [] }, target);
      return;
    }
    // A canvas or a captured drag keeps the same target. Uncaptured HTML
    // drags must reach the cell under the cursor, including the final drop.
    let receiver = target;
    if (step.action === 'drag' && phase !== 'down') {
      receiver = player.captured(1) || document.elementFromPoint(x, y) || target;
      guard(receiver);
    }
    const row = { p, dx, dy, stamp: time, b: 0, bs: held ? 1 : 0, detail: phase === 'move' ? 0 : 1 };
    const accepted = player.play(
      {
        ...row,
        type: 'pointer' + phase,
        pointerId: 1,
        isPrimary: true,
        b: phase === 'move' ? -1 : 0,
        pressure: held ? 0.5 : 0,
        pointerType: input === 'mouse' ? 'mouse' : 'touch',
      },
      receiver,
    );
    if (!accepted && phase === 'down') mouse = false;
    if (mouse) player.play({ ...row, type: 'mouse' + phase }, receiver);
    if (!held && input === 'mouse' && step.action === 'tap' && target.isConnected) {
      if (!target.contains(document.elementFromPoint(x, y))) return;
      guard(target);
      player.play({ ...row, type: 'click' }, target);
    }
  }
  emit('down', stamp, 0);
  return (time, progress) => {
    if (step.action === 'drag') emit('move', time, progress);
    if (progress === 1) emit('up', time, 1);
  };
}

export function press(step, player, stamp) {
  if (step.action === 'key') return keyGesture(step, player, stamp);
  const start = locate(step.action === 'drag' ? step.from : step.target);
  if (!start) return;
  const end = step.action === 'drag' ? locate(step.to) : start;
  if (end) return gesture(step, player, stamp, start, end);
}
