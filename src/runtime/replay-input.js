// Capture only gameplay input inside this sandbox. Never retain text editor
// contents, clipboard data or values entered into a form.
const kinds = [
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'mousedown',
  'mousemove',
  'mouseup',
  'click',
  'dblclick',
  'wheel',
  'touchstart',
  'touchmove',
  'touchend',
  'touchcancel',
  'keydown',
  'keyup',
];
const coords = (e) => [e.clientX, e.clientY, e.screenX, e.screenY];
const contacts = (list) =>
  Array.from(list, (t) => [t.identifier, ...coords(t), t.radiusX, t.radiusY, t.force]);

// A live scripted gesture belongs in the rewind trace. Only accept the exact
// event while our driver is dispatching it, never an arbitrary game event.
const scripted = new WeakSet();
export const isAutoplayInput = (event) => scripted.has(event);

function pathTo(element) {
  if (element === window) return 'window';
  if (element === document) return 'document';
  const path = [];
  for (let node = element; node?.parentElement; node = node.parentElement) {
    path.push(Array.prototype.indexOf.call(node.parentElement.children, node));
  }
  return path.reverse();
}

export function observeInputs(record, active, unsupported) {
  function capture(event) {
    const autoplay = isAutoplayInput(event);
    if ((!event.isTrusted && !autoplay) || !active(autoplay)) return;
    const target = event.target;
    if (target?.isContentEditable || target?.closest?.('textarea,input,select,[role=textbox]')) {
      if (event.type === 'keydown' || event.type === 'input' || event.type === 'change') unsupported();
      return;
    }
    if (event.type === 'input' || event.type === 'change') return;
    const type = event.type;
    const row = {
      type,
      id: target?.id || '',
      tag: target?.localName,
      path: pathTo(target),
      modifiers:
        (event.shiftKey ? 1 : 0) | (event.altKey ? 2 : 0) | (event.ctrlKey ? 4 : 0) | (event.metaKey ? 8 : 0),
      stamp: event.timeStamp,
    };
    if (autoplay) row.autoplay = true;
    if (type.startsWith('key')) {
      if (event.metaKey || event.ctrlKey) return;
      Object.assign(row, {
        code: event.code,
        key: event.key,
        repeat: event.repeat,
        keyCode: event.keyCode,
        location: event.location,
      });
    } else if (type.startsWith('touch')) {
      Object.assign(row, { touches: contacts(event.touches), changed: contacts(event.changedTouches) });
    } else {
      Object.assign(row, {
        p: coords(event),
        b: event.button,
        bs: event.buttons,
        detail: event.detail,
        dx: event.movementX,
        dy: event.movementY,
      });
      if (type === 'wheel') row.delta = [event.deltaX, event.deltaY, event.deltaZ, event.deltaMode];
      if (event.pointerId != null)
        Object.assign(row, {
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          isPrimary: event.isPrimary,
          pressure: event.pressure,
          width: event.width,
          height: event.height,
        });
    }
    record(row);
  }
  for (const type of [...kinds, 'input', 'change']) window.addEventListener(type, capture, true);
}

function targetOf(row) {
  if (row.path === 'window') return window;
  if (row.path === 'document') return document;
  if (row.id) {
    const found = document.getElementById(row.id);
    if (found) return found;
  }
  let node = document.documentElement;
  for (const index of row.path) node = node?.children[index];
  if (node?.localName === row.tag) return node;
  const xy = row.p || row.changed?.[0]?.slice(1);
  const hit = xy && document.elementFromPoint(xy[0], xy[1]);
  if (hit?.localName === row.tag) return hit;
  if (row.tag === 'canvas' && window.cc?.game?.canvas) return window.cc.game.canvas;
  throw Error('找不到原操作对应的游戏元素');
}

export function createInputPlayer({ autoplay = false } = {}) {
  const held = new Map();
  const captured = new Map();
  let dispatching = false;
  // The browser has no physical pointer for a replayed drag. Emulate capture
  // only while dispatching the recorded events, then restore the native API.
  const methods = new Map();
  for (const name of ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture']) {
    const original = Element.prototype[name];
    if (!original) continue;
    const wrapper = function (id) {
      if (!dispatching) return Reflect.apply(original, this, arguments);
      if (name === 'hasPointerCapture') return captured.get(id) === this;
      if (name === 'releasePointerCapture') captured.delete(id);
      else if (held.has('p' + id)) captured.set(id, this);
    };
    Element.prototype[name] = wrapper;
    methods.set(name, { original, wrapper });
  }

  function play(row, target = targetOf(row)) {
    const { type, modifiers: m } = row;
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      shiftKey: !!(m & 1),
      altKey: !!(m & 2),
      ctrlKey: !!(m & 4),
      metaKey: !!(m & 8),
    };
    let event, key;
    if (type.startsWith('key')) {
      event = new KeyboardEvent(type, {
        ...init,
        code: row.code,
        key: row.key,
        location: row.location,
        repeat: row.repeat,
        keyCode: row.keyCode,
        which: row.keyCode,
      });
      key = 'k' + row.code;
    } else if (type.startsWith('touch')) {
      const convert = (list) =>
        list.map(
          ([identifier, clientX, clientY, screenX, screenY, radiusX, radiusY, force]) =>
            new Touch({
              identifier,
              target,
              clientX,
              clientY,
              screenX,
              screenY,
              pageX: clientX + scrollX,
              pageY: clientY + scrollY,
              radiusX,
              radiusY,
              force,
            }),
        );
      const touches = convert(row.touches);
      event = new TouchEvent(type, {
        ...init,
        touches,
        targetTouches: touches,
        changedTouches: convert(row.changed),
      });
      key = 'touch';
    } else {
      const [clientX, clientY, screenX, screenY] = row.p;
      Object.assign(init, {
        clientX,
        clientY,
        screenX,
        screenY,
        button: row.b,
        buttons: row.bs,
        detail: row.detail,
        movementX: row.dx,
        movementY: row.dy,
      });
      if (row.delta) {
        const [deltaX, deltaY, deltaZ, deltaMode] = row.delta;
        event = new WheelEvent(type, { ...init, deltaX, deltaY, deltaZ, deltaMode });
      } else if (row.pointerId != null) {
        event = new PointerEvent(type, {
          ...init,
          pointerId: row.pointerId,
          pointerType: row.pointerType,
          isPrimary: row.isPrimary,
          pressure: row.pressure,
          width: row.width,
          height: row.height,
        });
        key = 'p' + row.pointerId;
      } else {
        event = new MouseEvent(type, init);
        key = 'm' + row.b;
      }
    }
    try {
      Object.defineProperty(event, 'timeStamp', { value: row.stamp });
    } catch {}
    if (/(down|start)$/.test(type)) held.set(key, { row, target });
    if (type === 'pointerdown' && row.pointerType === 'touch') captured.set(row.pointerId, target);
    if (type === 'pointerup' || type === 'pointercancel') captured.delete(row.pointerId);
    if (autoplay && type.endsWith('move') && held.has(key)) {
      const down = held.get(key).row;
      down.p = row.p;
      down.changed = row.changed;
    }
    if (/(up|cancel)$/.test(type) || (type === 'touchend' && !row.touches.length)) held.delete(key);
    // Do not activate hyperlinks or submit forms in the staging frame.
    if (type === 'click' && target.closest?.('a[href],form')) event.preventDefault();
    dispatching = true;
    if (autoplay) scripted.add(event);
    try {
      return target.dispatchEvent(event);
    } finally {
      if (autoplay) scripted.delete(event);
      dispatching = false;
    }
  }
  function release(manualOnly = false) {
    for (const { target, row } of [...held.values()]) {
      if (manualOnly && row.autoplay) continue;
      const type = {
        keydown: 'keyup',
        pointerdown: 'pointercancel',
        mousedown: 'mouseup',
        touchstart: 'touchcancel',
      }[row.type];
      const stamp = autoplay ? performance.now() : row.stamp;
      play({ ...row, type, stamp, bs: 0, pressure: 0, touches: [] }, captured.get(row.pointerId) || target);
    }
    if (!manualOnly) held.clear();
  }
  return {
    play,
    release,
    captured: (id) => captured.get(id),
    finish() {
      for (const [name, { original, wrapper }] of methods) {
        if (Element.prototype[name] === wrapper) Element.prototype[name] = original;
      }
    },
  };
}
