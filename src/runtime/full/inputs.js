import { isAutoplayInput } from '../replay-input.js';

// Release held input before entering inspection mode. Gameplay must not see
// the corresponding pointer-up/click when a pick switches modes mid-gesture.
export function installInputs({ clock, send, emit, choose, hover, nextFrame, cancelFrame }) {
  let picking = false;
  const inputEvents = [
    'pointerdown',
    'pointerup',
    'pointermove',
    'pointercancel',
    'pointerover',
    'pointerout',
    'pointerenter',
    'pointerleave',
    'mousedown',
    'mouseup',
    'mousemove',
    'mouseover',
    'mouseout',
    'mouseenter',
    'mouseleave',
    'click',
    'dblclick',
    'auxclick',
    'contextmenu',
    'touchstart',
    'touchend',
    'touchmove',
    'touchcancel',
    'keydown',
    'keyup',
    'keypress',
    'wheel',
    'dragstart',
    'dragover',
    'drop',
    'beforeinput',
    'input',
    'change',
  ];
  let swallowClick = false;
  const heldKeys = new Map(),
    heldPointers = new Map(),
    heldButtons = new Map(),
    heldTouches = new Map();
  function releaseInputs() {
    // A player may still be steering when focus moves to a toolbar button. The
    // original input target needs a release before the game clock stops.
    for (const e of heldKeys.values())
      e.target.dispatchEvent(
        new KeyboardEvent('keyup', {
          key: e.key,
          code: e.code,
          location: e.location,
          bubbles: true,
          composed: true,
        }),
      );
    for (const e of heldPointers.values())
      e.target.dispatchEvent(
        new PointerEvent('pointercancel', {
          pointerId: e.pointerId,
          pointerType: e.pointerType,
          isPrimary: e.isPrimary,
          clientX: e.clientX,
          clientY: e.clientY,
          bubbles: true,
          composed: true,
        }),
      );
    for (const e of heldButtons.values())
      e.target.dispatchEvent(
        new MouseEvent('mouseup', {
          button: e.button,
          clientX: e.clientX,
          clientY: e.clientY,
          bubbles: true,
          composed: true,
        }),
      );
    for (const touch of heldTouches.values())
      touch.target.dispatchEvent(
        new TouchEvent('touchcancel', {
          changedTouches: [touch],
          bubbles: true,
          composed: true,
        }),
      );
    heldKeys.clear();
    heldPointers.clear();
    heldButtons.clear();
    heldTouches.clear();
  }
  function trackInput(e) {
    switch (e.type) {
      case 'keydown':
        heldKeys.set(e.code || e.key, e);
        break;
      case 'keyup':
        heldKeys.delete(e.code || e.key);
        break;
      case 'pointerdown':
        heldPointers.set(e.pointerId, e);
        break;
      case 'pointerup':
      case 'pointercancel':
        heldPointers.delete(e.pointerId);
        break;
      case 'mousedown':
        heldButtons.set(e.button, e);
        break;
      case 'mouseup':
        heldButtons.delete(e.button);
        break;
      case 'touchstart':
        for (const t of e.changedTouches) heldTouches.set(t.identifier, t);
        break;
      case 'touchend':
      case 'touchcancel':
        for (const t of e.changedTouches) heldTouches.delete(t.identifier);
        break;
    }
  }
  window.addEventListener('blur', releaseInputs);

  // Use the native clock: the game's own animation frames are frozen while
  // selecting. Coalesce high-frequency moves and cancel before a real pick.
  let hoverFrame = null,
    pointer,
    previewing = false;
  function clearHover() {
    if (hoverFrame !== null) cancelFrame(hoverFrame);
    hoverFrame = pointer = null;
    if (previewing) send('pickPreview', { node: null });
    previewing = false;
  }
  function movePointer(event) {
    if (event.buttons || (event.pointerType && event.pointerType !== 'mouse')) return clearHover();
    pointer = {
      x: event.clientX,
      y: event.clientY,
      altKey: event.altKey,
      stamp: performance.timeOrigin + event.timeStamp,
    };
    if (hoverFrame !== null) return;
    hoverFrame = nextFrame(() => {
      hoverFrame = null;
      previewing = true;
      hover(pointer);
    });
  }
  window.addEventListener('blur', clearHover);
  window.addEventListener('resize', clearHover);
  function intercept(event) {
    // The controller releases its own held inputs, including during pause.
    if (isAutoplayInput(event)) return;
    const { paused } = clock;
    if (
      paused &&
      event.type === 'keydown' &&
      event.isTrusted &&
      !event.repeat &&
      !event.isComposing &&
      !event.altKey &&
      !event.shiftKey &&
      !event.target?.isContentEditable &&
      !event.target?.closest?.('input,textarea,select')
    ) {
      if (event.ctrlKey || event.metaKey) {
        if (event.code === 'KeyZ' || event.key?.toLowerCase() === 'z') send('toolShortcut', { code: 'Undo' });
      } else if (['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'Escape'].includes(event.code)) {
        send('toolShortcut', { code: event.code });
      }
    }
    if (event.type === 'pointerdown') swallowClick = paused || picking;
    if (
      paused ||
      picking ||
      (swallowClick && ['pointerup', 'mouseup', 'touchend', 'click'].includes(event.type))
    ) {
      event.stopImmediatePropagation();
      if (event.cancelable) event.preventDefault();
      if (picking && event.isTrusted) {
        if (event.type === 'pointermove' || (!window.PointerEvent && event.type === 'mousemove'))
          movePointer(event);
        if (
          event.type === 'pointerdown' ||
          event.type === 'pointercancel' ||
          ((event.type === 'pointerout' || event.type === 'mouseout') && !event.relatedTarget)
        )
          clearHover();
        if (event.type === 'pointerdown' && event.isPrimary && event.button === 0)
          choose(event.clientX, event.clientY, event);
        else if (!window.PointerEvent && (event.type === 'mousedown' || event.type === 'touchstart')) {
          clearHover();
          const point = event.changedTouches?.[0] || event;
          choose(point.clientX, point.clientY, event);
        }
      }
      if (event.type === 'click') swallowClick = false;
      return;
    }
    if (!event.isTrusted) return;
    trackInput(event);
    if (event.type === 'pointerdown')
      emit('input', 'pointerdown', {
        x: Math.round(event.clientX),
        y: Math.round(event.clientY),
        pointer: event.pointerType,
      });
    else if (event.type === 'keydown' && !event.repeat) {
      const editingText = event.target?.matches?.('input,textarea,[contenteditable]');
      emit('input', 'keydown', editingText ? { target: '文本输入' } : { code: event.code });
    }
  }
  for (const type of inputEvents) window.addEventListener(type, intercept, { capture: true, passive: false });

  function setMode(request) {
    clearHover();
    if (!clock.paused && !picking && (request.paused === true || request.picking === true)) releaseInputs();
    if (typeof request.picking === 'boolean') picking = request.picking;
    if (typeof request.paused === 'boolean') clock.setPaused(request.paused);
    return { paused: clock.paused, picking };
  }
  return { setMode };
}
