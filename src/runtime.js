// Injected before the playable. Capture the browser's scheduler so the review
// connection and its measurements remain live while the game clock is stopped.
(() => {
  'use strict';
  const session = window.__reviewSession;
  delete window.__reviewSession;
  if (typeof session !== 'string' || parent === window) return;
  // The injected inline script contains the session literal. It has finished
  // loading the adapters, so the game does not need a copy in its DOM tree.
  document.currentScript?.remove();
  const channel = 'playable-review-v1';
  const sendParent = parent.postMessage.bind(parent);
  const realTime = performance.now.bind(performance);
  const nextFrame = window.requestAnimationFrame.bind(window);
  const cancelFrame = window.cancelAnimationFrame.bind(window);
  const later = window.setTimeout.bind(window);
  const repeat = window.setInterval.bind(window);
  const startedAt = realTime();
  let paused = false, picking = false;
  let frame = 0, adapter = null, adapterName = 'dom', selected = null;
  const {gameTime,rafs,nextFrameId,setPaused,holdAnimations} = installPlayableClock({
    onPause(value) { paused=value; adapter?.pause?.(value); },
    onBegin() { drawBatch=0; },
    onEnd() {
      if (adapterName!=='cocos') recordFrame(glSeen ? drawBatch : null);
      drawBatch=null;
    }
  });
  const elapsed = () => Math.max(0, Math.round(gameTime() - startedAt));
  const send = (type, payload) => sendParent({channel, session, type, payload}, '*');
  const params = installReviewParams({}, () => send('paramsChanged',{}));
  const shaderCapture=window.__reviewShaderCapture ||= captureReviewShaders();
  const projectMaterials=window.__reviewMaterials ||= createReviewMaterials(null);
  const shaderMaterials=window.__reviewShaderMaterials ||= createReviewMaterials(shaderCapture,true);
  let shaderWasConfigured=false;
  const hasMaterialAPI=()=>!!(window.项目材质?.schema || window.cc?.director?.getScene());
  function materialConfig() {
    const shader=shaderMaterials.snapshot();
    if(!hasMaterialAPI())return shader;
    if(projectMaterials.snapshot().engine==='')projectMaterials.scan();
    const material=projectMaterials.snapshot();
    shaderWasConfigured ||= !!shader.overrides?.length || !!document.getElementById('review-shader-loader');
    return shaderWasConfigured?{version:2,material,shader:{...shader,engine:'webgl'}}:material;
  }
  function importMaterials(config) {
    if(config?.version===2 && config.material && config.shader) {
      projectMaterials.scan();shaderMaterials.scan();
      const before=projectMaterials.snapshot();
      projectMaterials.apply(config.material);
      try{shaderMaterials.apply(config.shader);}catch(e){projectMaterials.apply(before);throw e;}
    } else {
      const target=config?.engine==='webgl'?shaderMaterials:projectMaterials;
      target.scan();target.apply(config);
    }
  }
  const clip = (s, limit = 160) => String(s ?? '').slice(0, limit);

  // Bound both the wire rate and the size/depth of untrusted event payloads.
  let eventTokens = 24, refillAt = realTime();
  function safeDetail(value, depth = 0) {
    if (value == null || typeof value === 'number' || typeof value === 'boolean') return value ?? null;
    if (typeof value !== 'object') return clip(value, 480);
    if (depth >= 3) return '[…]';
    if (value instanceof Error) return clip(value.message, 480);
    if (Array.isArray(value)) return value.slice(0, 10).map(item => safeDetail(item, depth + 1));
    const result = Object.create(null);
    for (const key of Object.keys(value).slice(0, 10)) {
      try { result[clip(key, 80)] = safeDetail(value[key], depth + 1); } catch {}
    }
    return result;
  }
  function emit(kind, name, detail) {
    const now = realTime();
    eventTokens = Math.min(24, eventTokens + (now - refillAt) / 75);
    refillAt = now;
    if (eventTokens < 1) return;
    eventTokens -= 1;
    try { send('event', {kind: clip(kind, 48), name: clip(name), detail: safeDetail(detail), elapsedMs: elapsed(), frame}); } catch {}
  }
  window.playableReviewEvent = (name, detail) => emit('custom', name, detail);
  const dispatch = EventTarget.prototype.dispatchEvent;
  const noisyEvents = new Set(['tick', 'frame', 'render', 'update', 'animationframe', 'timeupdate',
    'beforerender', 'afterrender', 'mousemove', 'pointermove', 'touchmove', 'scroll', 'resize']);
  EventTarget.prototype.dispatchEvent = function (event) {
    // dispatchEvent observes non-bubbling custom events on standalone
    // EventTargets as well as document/window events. Never consume the event.
    try {
      if (event instanceof CustomEvent && !noisyEvents.has(event.type.toLowerCase())) {
        emit('script', event.type, event.detail);
      }
    } catch {}
    return Reflect.apply(dispatch, this, arguments);
  };
  window.addEventListener('error', e => {
    const resource = e.target?.localName;
    emit('error', e.message || '资源加载失败', e.message ? {file: e.filename, line: e.lineno} : {element: resource});
  }, true);
  window.addEventListener('unhandledrejection', e => emit('error', 'unhandledrejection', e.reason));

  // Count WebGL API draw invocations in a game RAF batch. A DOM-only game and
  // contexts that cannot be instrumented return null instead of a made-up zero.
  let glSeen = false, drawBatch = null;
  const wrappedMethods = new WeakSet();
  function wrapDraws(target, names) {
    let supported = false;
    for (const name of names) {
      const original = target[name];
      if (typeof original !== 'function') continue;
      if (wrappedMethods.has(original)) { supported = true; continue; }
      function counted(...args) {
        if (drawBatch !== null) drawBatch++;
        return Reflect.apply(original, this, args);
      }
      try {
        target[name] = counted;
        if (target[name] === counted) { wrappedMethods.add(counted); supported = true; }
      } catch {}
    }
    return supported;
  }
  for (const type of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    const proto = type?.prototype;
    if (!proto) continue;
    const supported = wrapDraws(proto, ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements']);
    const original = proto.getExtension;
    if (!supported || !original || wrappedMethods.has(original)) continue;
    function getExtension(name) {
      const ext = Reflect.apply(original, this, arguments);
      if (ext && /^(ANGLE_instanced_arrays|WEBGL_multi_draw)$/i.test(name)) {
        wrapDraws(ext, ['drawArraysInstancedANGLE', 'drawElementsInstancedANGLE', 'multiDrawArraysWEBGL', 'multiDrawElementsWEBGL',
          'multiDrawArraysInstancedWEBGL', 'multiDrawElementsInstancedWEBGL']);
      }
      return ext;
    }
    try { proto.getExtension = getExtension; wrappedMethods.add(getExtension); } catch {}
  }
  for (const type of [window.HTMLCanvasElement, window.OffscreenCanvas]) {
    const proto = type?.prototype, original = proto?.getContext;
    if (!original) continue;
    try {
      proto.getContext = function (kind, ...args) {
        const ctx = Reflect.apply(original, this, [kind, ...args]);
        if (ctx && /^(?:experimental-)?webgl2?$/i.test(kind) && wrappedMethods.has(ctx.drawArrays)) glSeen = true;
        return ctx;
      };
    } catch {}
  }

  let sampleTime = startedAt, sampleFrame = 0, lastFps = null, lastDraw = null, measured = false;
  const callCount = value => Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  function recordFrame(calls) {
    if (paused) return;
    frame++;
    measured = true;
    lastDraw = callCount(calls);
  }
  function metrics() {
    return {fps: lastFps, drawCalls: lastDraw, frame, elapsedMs: elapsed(),
      source: adapterName === 'cocos' ? 'Cocos Director' : measured ? 'requestAnimationFrame' : 'DOM'};
  }
  function publishMetrics() {
    const now = gameTime(), diff = now - sampleTime;
    if (!paused && diff >= 450) {
      lastFps = measured ? Math.round((frame - sampleFrame) * 10000 / diff) / 10 : null;
      sampleFrame = frame;
      sampleTime = now;
    }
    send('metrics', metrics());
  }

  const maxNodes = 10000, domIds = new WeakMap(), domIndex = new Map(), edits = new WeakMap();
  const hiddenTags = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'TEMPLATE', 'NOSCRIPT', 'BASE', 'TITLE']);
  let nodeSerial = 0;
  function idFor(el) {
    let id = domIds.get(el);
    if (!id) { id = 'dom:' + ++nodeSerial; domIds.set(el, id); }
    domIndex.set(id, el);
    return id;
  }
  function label(el) {
    const layer = window.reviewSandLayers?.describe(el);
    if (layer) return layer.name;
    const tag = el.localName || el.tagName;
    if (el.id) return clip(tag + '#' + el.id, 160);
    const cls = Array.from(el.classList || []).slice(0, 2);
    const title = el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('data-id');
    return clip(tag + (cls.length ? '.' + cls.join('.') : '') + (title ? ' · '+title : ''), 160);
  }
  function segment(el, index) {
    return el.id || el === document.body ? label(el) : label(el) + ':nth-of-type(' + index + ')';
  }
  function domPath(el) {
    const parts = [];
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
      let index = 1;
      if (!p.id) {
        for (let prior = p.previousElementSibling; prior; prior = prior.previousElementSibling) {
          if (prior.localName === p.localName) index++;
        }
      }
      parts.unshift(segment(p, index));
    }
    return clip(parts.join('/'), 1024);
  }
  function componentNames(el) {
    const layer = window.reviewSandLayers?.describe(el);
    return layer ? [el.localName,layer.kind,'Canvas 2D'] : [el.localName];
  }
  const displayEdits = new WeakMap();
  function domVisibility(el, cache = new WeakMap()) {
    if (cache.has(el)) return cache.get(el);
    const parent = el.parentElement && domVisibility(el.parentElement, cache);
    const css = getComputedStyle(el);
    const collapsed = css.display === 'none' || css.contentVisibility === 'hidden' || Number(css.opacity) === 0;
    const invisible = css.visibility !== 'visible';
    const inheritsHidden = invisible && parent?.invisible && !['hidden', 'collapse'].includes(el.style.visibility);
    const hiddenByParent = !!(parent?.blocksSubtree || inheritsHidden);
    const localVisible = !collapsed && (!invisible || !!inheritsHidden);
    const value = {localVisible, visible: !collapsed && !invisible && !parent?.blocksSubtree, hiddenByParent,
      invisible, blocksSubtree: !!parent?.blocksSubtree || collapsed};
    cache.set(el, value);
    return value;
  }
  function visibilityFields(state) {
    if (!state) return null;
    return {localVisible: state.localVisible, visible: state.visible, hiddenByParent: state.hiddenByParent};
  }
  function setDomVisible(el, visible) {
    const prior = displayEdits.get(el);
    if (prior) {
      for (const [prop, entry] of prior.props) {
        if (el.style.getPropertyValue(prop) !== entry.applied || el.style.getPropertyPriority(prop) !== 'important') continue;
        if (entry.value) el.style.setProperty(prop, entry.value, entry.priority);
        else el.style.removeProperty(prop);
      }
      if (prior.removedHidden && !el.hasAttribute('hidden')) el.setAttribute('hidden', prior.hidden);
      if (el.style.cssText === prior.normalized) {
        if (prior.original == null) el.removeAttribute('style'); else el.setAttribute('style', prior.original);
      }
      displayEdits.delete(el);
    }
    if (domVisibility(el).localVisible === visible) return;
    const edit = {props: new Map(), original: el.getAttribute('style'), normalized: el.style.cssText,
      hidden: el.getAttribute('hidden'), removedHidden: false};
    function override(name, value) {
      if (!edit.props.has(name)) edit.props.set(name, {value: el.style.getPropertyValue(name), priority: el.style.getPropertyPriority(name)});
      el.style.setProperty(name, value, 'important');
      edit.props.get(name).applied = el.style.getPropertyValue(name);
    }
    if (!visible) override('display', 'none');
    else {
      if (el.hasAttribute('hidden')) { el.removeAttribute('hidden'); edit.removedHidden = true; }
      const css = getComputedStyle(el);
      if (css.display === 'none') {
        override('display', 'revert');
        if (css.display === 'none') override('display', 'block');
      }
      if (css.visibility !== 'visible') override('visibility', 'visible');
      if (css.contentVisibility === 'hidden') override('content-visibility', 'visible');
      if (Number(css.opacity) === 0) override('opacity', '1');
    }
    displayEdits.set(el, edit);
  }
  function domNodes() {
    domIndex.clear();
    if (!document.body) return [];
    const nodes = [], seen = new WeakMap(), visibilityCache = new WeakMap();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
      acceptNode: el => hiddenTags.has(el.tagName.toUpperCase()) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    });
    for (let el = document.body; el && nodes.length < maxNodes; el = walker.nextNode()) {
      const parent = seen.get(el.parentElement);
      const index = (parent?.counts.get(el.localName) || 0) + 1;
      parent?.counts.set(el.localName, index);
      const name = label(el), id = idFor(el);
      const path = clip((parent ? parent.path + '/' : '') + segment(el, index), 1024);
      seen.set(el, {id, path, counts: new Map()});
      nodes.push({id, parentId: parent?.id || null, name, path, components: componentNames(el), scripts:window.reviewDOMScripts(el), kind: 'dom',
        ...visibilityFields(domVisibility(el, visibilityCache))});
    }
    return nodes;
  }
  const degrees = 180 / Math.PI;
  const round = n => Math.abs(n) < 0.0000001 ? 0 : Math.round(n * 1e6) / 1e6;
  function transformMatrix(v) {
    const m = new DOMMatrix().translate(...v.position);
    return m.rotate(0, 0, v.rotation[2]).rotate(0, v.rotation[1], 0).rotate(v.rotation[0], 0, 0).scale(...v.scale);
  }
  function readTransform(el) {
    const css = getComputedStyle(el).transform;
    const m = css === 'none' ? new DOMMatrix() : new DOMMatrix(css);
    let sx = Math.hypot(m.m11, m.m12, m.m13);
    const sy = Math.hypot(m.m21, m.m22, m.m23), sz = Math.hypot(m.m31, m.m32, m.m33);
    const determinant = m.m11 * (m.m22 * m.m33 - m.m23 * m.m32) -
      m.m21 * (m.m12 * m.m33 - m.m13 * m.m32) + m.m31 * (m.m12 * m.m23 - m.m13 * m.m22);
    if (determinant < 0) sx = -sx;
    const ry = Math.asin(Math.min(1, Math.max(-1, -m.m13 / (sx || 1))));
    const gimbal = Math.abs(Math.cos(ry)) < 1e-6;
    const rx = gimbal ? 0 : Math.atan2(m.m23 / (sy || 1), m.m33 / (sz || 1));
    const rz = gimbal ? Math.atan2(-m.m21 / (sy || 1), m.m22 / (sy || 1)) : Math.atan2(m.m12 / (sx || 1), m.m11 / (sx || 1));
    const value = {position: [m.m41, m.m42, m.m43].map(round), rotation: [rx, ry, rz].map(n => round(n * degrees)), scale: [sx, sy, sz].map(round)};
    return {m, value};
  }
  const groups = ['position', 'rotation', 'scale'];
  const validVector = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  function transformDom(el, update) {
    let edit = edits.get(el);
    if (!edit) {
      const {m, value} = readTransform(el);
      const inverse = transformMatrix(value).inverse();
      edit = {original: el.style.getPropertyValue('transform'), priority: el.style.getPropertyPriority('transform'),
        base: value, current: value, residual: Number.isFinite(inverse.m11) ? inverse.multiply(m) : new DOMMatrix()};
      edits.set(el, edit);
    }
    const value = {};
    for (const key of groups) value[key] = update[key] || edit.current[key];
    if (groups.every(key => value[key].every((n, i) => n === edit.base[key][i]))) {
      if (edit.original) el.style.setProperty('transform', edit.original, edit.priority); else el.style.removeProperty('transform');
      edits.delete(el);
    } else {
      // Preserve shear and perspective in the remainder of the original matrix.
      el.style.setProperty('transform', transformMatrix(value).multiply(edit.residual).toString(), 'important');
      edit.current = value;
    }
  }
  function domGizmo(el, rect, value) {
    if (!rect.width || !rect.height) return undefined;
    // CSS individual rotations and scales are applied before the authored transform.
    function individual(style) {
      let matrix = new DOMMatrix();
      if (style.rotate && style.rotate !== 'none') {
        const tokens = style.rotate.trim().split(/\s+/);
        const angle = tokens.pop();
        const axis = tokens.length === 3 ? tokens.map(Number) :
          ({ x:[1,0,0], y:[0,1,0], z:[0,0,1] }[tokens[0]] || [0,0,1]);
        const factor = angle.endsWith('turn') ? 360 : angle.endsWith('grad') ? 0.9 : angle.endsWith('rad') ? 180 / Math.PI : 1;
        matrix = matrix.rotateAxisAngle(...axis, parseFloat(angle) * factor);
      }
      if (style.scale && style.scale !== 'none') {
        const [x,y=x,z=1] = style.scale.split(/\s+/).map(v => parseFloat(v) * (v.endsWith('%') ? 0.01 : 1));
        matrix = matrix.scale(x,y,z);
      }
      const zoom = parseFloat(style.zoom);
      return zoom > 0 && zoom !== 1 ? matrix.scale(zoom,zoom,zoom) : matrix;
    }
    const style = getComputedStyle(el);
    let parent = individual(style);
    for (let p = el.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      let local = individual(s);
      if (s.transform !== 'none') local = local.multiply(new DOMMatrix(s.transform));
      parent = local.multiply(parent);
    }
    const axes = [[1,0,0],[0,1,0],[0,0,1]];
    const project = (m, a) => {
      const p = m.transformPoint(new DOMPoint(a[0],a[1],a[2],0));
      return [p.x,p.y];
    };
    const rz = parent.rotate(0,0,value.rotation[2]);
    const ry = rz.rotate(0,value.rotation[1],0);
    const rx = ry.rotate(value.rotation[0],0,0);
    const [ox,oy,oz=0] = style.transformOrigin.split(/\s+/).map(parseFloat);
    let origin = [rect.x + rect.width / 2, rect.y + rect.height / 2];
    if (Number.isFinite(el.offsetWidth) && Number.isFinite(ox) && Number.isFinite(oy)) {
      const current = style.transform === 'none' ? parent : parent.multiply(new DOMMatrix(style.transform));
      const shift = project(current,[ox - el.offsetWidth / 2,oy - el.offsetHeight / 2,oz]);
      origin = origin.map((v,i) => v + shift[i]);
    }
    return { origin, moveAxes:axes.map(a=>project(parent,a)), scaleAxes:axes.map(a=>project(rx,a)),
      rotationRings:[[project(ry,axes[1]),project(ry,axes[2])],[project(rz,axes[2]),project(rz,axes[0])],
        [project(parent,axes[0]),project(parent,axes[1])]] };
  }
  function inspectDom(id) {
    const el = domIndex.get(id);
    if (!el?.isConnected) return null;
    const rect = el.getBoundingClientRect(), value = edits.get(el)?.current || readTransform(el).value;
    return {id, name: label(el), path: domPath(el), components: componentNames(el), scripts:window.reviewDOMScripts(el), ...value,
      ...visibilityFields(domVisibility(el)),
      materialTarget:el.tagName==='CANVAS',
      hasCanvasLayers:el.tagName==='CANVAS' && !!window.reviewSandLayers,
      kind:'dom', gizmo:domGizmo(el, rect, value), bounds: {x: rect.x, y: rect.y, w: rect.width, h: rect.height}};
  }
  const customVisibilityEdits = new Map();
  function customVisibilityReader(list) {
    const nodes = new Map(list.map(n => [n.id, n])), seen = new Map();
    function read(id) {
      if (seen.has(id)) return seen.get(id);
      const n = nodes.get(id);
      if (!n) return null;
      seen.set(id, null);
      const parent = read(n.parentId);
      const explicit = typeof n.localVisible === 'boolean' ? n.localVisible : n.visible;
      const localVisible = typeof explicit === 'boolean' ? explicit : customVisibilityEdits.get(id) ?? true;
      const hiddenByParent = typeof n.hiddenByParent === 'boolean' ? n.hiddenByParent : parent?.visible === false;
      const visible = localVisible && !hiddenByParent && n.visible !== false;
      const value = {localVisible, visible, hiddenByParent};
      seen.set(id, value); return value;
    }
    return read;
  }
  function visibilityReader() {
    if (adapterName === 'custom') return customVisibilityReader(adapter.nodes());
    if (adapterName === 'cocos') return id => adapter.readVisibility(id);
    const cache = new WeakMap();
    return id => {
      const el = domIndex.get(id);
      return el?.isConnected ? visibilityFields(domVisibility(el, cache)) : null;
    };
  }
  function inspect(id) {
    if (!adapter) return inspectDom(id);
    const node = adapter.inspect(id);
    return node && adapterName === 'custom' ? {...node, ...visibilityReader()(id)} : node;
  }
  function treeNodes() {
    if (!adapter) return domNodes();
    const list = adapter.nodes();
    if (adapterName !== 'custom') return list;
    const read = customVisibilityReader(list);
    return list.map(n => ({...n, ...read(n.id)}));
  }
  let selectionIds = [];
  function reportInspection(requestId) {
    const ids = selectionIds.includes(selected) ? selectionIds : selected == null ? [] : [selected];
    const nodes = ids.map(inspect).filter(Boolean);
    const node = nodes.find(n => n.id === selected) || null;
    send('inspection', {node, id:selected, ids, nodes, requestId});
    if (!node) selected = null;
  }
  function writeTransform(id, changes, batch = false) {
    if (adapter) adapter.transform(id, changes, batch);
    else {
      const el = domIndex.get(id);
      transformDom(el, changes);
      window.reviewSandLayers?.changed(el, batch);
    }
  }
  function transformSelection(entries) {
    const prepared = entries.map(({id, ...changes}) => {
      const node = inspect(id);
      if (!node || !groups.every(key => validVector(node[key]))) throw Error('选区中有对象无法编辑局部变换');
      const keys = Object.keys(changes);
      if (!keys.length || !keys.every(key => groups.includes(key) && validVector(changes[key]))) throw Error('变换参数无效');
      return {id, changes, before:Object.fromEntries(keys.map(key => [key, node[key].slice()]))};
    });
    const applied = [];
    try {
      for (const item of prepared) {
        applied.push(item);
        writeTransform(item.id, item.changes, true);
        const result = inspect(item.id);
        const differs = (a,b) => a.some((v,i) => Math.abs(v-b[i])>1e-6);
        if (!result || Object.keys(item.changes).some(key => !validVector(result[key]) ||
            differs(item.changes[key],item.before[key]) && !differs(result[key],item.before[key]))) {
          throw Error('选区中的对象未接受变换');
        }
      }
    } catch (error) {
      for (const item of applied.reverse()) {
        try { writeTransform(item.id, item.before, true); } catch { /* Continue restoring other objects. */ }
      }
      throw error;
    } finally { (adapter || window.reviewSandLayers)?.redraw?.(); }
  }
  function notifyPick(id, event, world = false) {
    if (typeof id === 'string') selected = id;
    else if (!world || id !== null) return;
    send('selected', {id, world, ctrlKey:!!event.ctrlKey, metaKey:!!event.metaKey, shiftKey:!!event.shiftKey});
  }
  function choose(x, y, event) {
    let id;
    if (adapter) id = adapter.pick(x, y);
    else {
      let el = document.elementFromPoint(x, y);
      if (window.reviewSandLayers) el=window.reviewSandLayers.pick(el,x,y);
      if (el && document.body?.contains(el)) id = idFor(el);
    }
    notifyPick(id, event);
  }
  const inputEvents = ['pointerdown', 'pointerup', 'pointermove', 'pointercancel', 'pointerover', 'pointerout', 'pointerenter', 'pointerleave',
    'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'click', 'dblclick', 'auxclick', 'contextmenu',
    'touchstart', 'touchend', 'touchmove', 'touchcancel', 'keydown', 'keyup', 'keypress', 'wheel', 'dragstart', 'dragover', 'drop', 'beforeinput', 'input', 'change'];
  let swallowClick = false;
  const heldKeys = new Map(), heldPointers = new Map(), heldButtons = new Map(), heldTouches = new Map();
  function releaseInputs() {
    // A player may still be steering when focus moves to a toolbar button. The
    // original input target needs a release before the game clock stops.
    for (const e of heldKeys.values()) e.target.dispatchEvent(new KeyboardEvent('keyup', {
      key: e.key, code: e.code, location: e.location, bubbles: true, composed: true
    }));
    for (const e of heldPointers.values()) e.target.dispatchEvent(new PointerEvent('pointercancel', {
      pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary,
      clientX: e.clientX, clientY: e.clientY, bubbles: true, composed: true
    }));
    for (const e of heldButtons.values()) e.target.dispatchEvent(new MouseEvent('mouseup', {
      button: e.button, clientX: e.clientX, clientY: e.clientY, bubbles: true, composed: true
    }));
    for (const touch of heldTouches.values()) touch.target.dispatchEvent(new TouchEvent('touchcancel', {
      changedTouches: [touch], bubbles: true, composed: true
    }));
    heldKeys.clear(); heldPointers.clear(); heldButtons.clear(); heldTouches.clear();
  }
  function trackInput(e) {
    switch (e.type) {
      case 'keydown': heldKeys.set(e.code || e.key, e); break;
      case 'keyup': heldKeys.delete(e.code || e.key); break;
      case 'pointerdown': heldPointers.set(e.pointerId, e); break;
      case 'pointerup':
      case 'pointercancel': heldPointers.delete(e.pointerId); break;
      case 'mousedown': heldButtons.set(e.button, e); break;
      case 'mouseup': heldButtons.delete(e.button); break;
      case 'touchstart': for (const t of e.changedTouches) heldTouches.set(t.identifier, t); break;
      case 'touchend':
      case 'touchcancel': for (const t of e.changedTouches) heldTouches.delete(t.identifier); break;
    }
  }
  window.addEventListener('blur', releaseInputs);
  function intercept(event) {
    if (paused && event.type === 'keydown' && event.isTrusted && !event.repeat && !event.isComposing &&
        !event.altKey && !event.shiftKey && !event.target?.isContentEditable &&
        !event.target?.closest?.('input,textarea,select')) {
      if (event.ctrlKey || event.metaKey) {
        if (event.code === 'KeyZ' || event.key?.toLowerCase() === 'z') send('toolShortcut', {code:'Undo'});
      } else if (['KeyQ','KeyW','KeyE','KeyR','Escape'].includes(event.code)) {
        send('toolShortcut', {code:event.code});
      }
    }
    if (event.type === 'pointerdown') swallowClick = paused || picking;
    if (paused || picking || (swallowClick && ['pointerup', 'mouseup', 'touchend', 'click'].includes(event.type))) {
      event.stopImmediatePropagation();
      if (event.cancelable) event.preventDefault();
      if (picking && event.isTrusted) {
        if (event.type === 'pointerdown' && event.isPrimary && event.button === 0) choose(event.clientX, event.clientY, event);
        else if (!window.PointerEvent && (event.type === 'mousedown' || event.type === 'touchstart')) {
          const point = event.changedTouches?.[0] || event;
          choose(point.clientX, point.clientY, event);
        }
      }
      if (event.type === 'click') swallowClick = false;
      return;
    }
    if (!event.isTrusted) return;
    trackInput(event);
    if (event.type === 'pointerdown') emit('input', 'pointerdown', {x: Math.round(event.clientX), y: Math.round(event.clientY), pointer: event.pointerType});
    else if (event.type === 'keydown' && !event.repeat) {
      const editingText = event.target?.matches?.('input,textarea,[contenteditable]');
      emit('input', 'keydown', editingText ? {target: '文本输入'} : {code: event.code});
    }
  }
  for (const type of inputEvents) window.addEventListener(type, intercept, {capture: true, passive: false});

  function ready() {
    send('ready', {adapter: adapterName, capabilities: {tree: true, pick: true, transform: true, pause: true,
      worldCamera: adapterName === 'cocos', visibility: !adapter || typeof adapter.setVisible === 'function', events: true, metrics: true}});
  }
  const sceneMethods = ['nodes', 'inspect', 'pick', 'transform'];
  function discoverAdapter() {
    if (adapterName === 'cocos') return false;
    const engine = window.reviewCocos, provided = window.playableReviewScene;
    let candidate, name;
    if (engine?.ready() && engine.attach(calls => recordFrame(callCount(calls) ?? callCount(engine.drawCalls())), emit,
      state => send('worldView', state)) !== false) {
      candidate = engine; name = 'cocos';
      sampleFrame = frame; sampleTime = gameTime(); lastDraw = null; lastFps = null; measured = false;
    } else {
      candidate = sceneMethods.every(method => typeof provided?.[method] === 'function') ? provided : null;
      name = candidate ? 'custom' : 'dom';
    }
    if (candidate === adapter && name === adapterName) return false;
    if (paused) adapter?.pause?.(false);
    adapter = candidate;
    adapterName = name;
    observeDom();
    customVisibilityEdits.clear();
    if (paused) adapter?.pause?.(true);
    selected = null;
    send('inspection', {node: null});
    ready();
    return true;
  }
  // Many HTML games construct their hit targets after asynchronous resource loading.
  // Ignore text and style churn from score counters and animation loops.
  let pendingTree = false;
  function publishTree() {
    pendingTree = false;
    send('tree', {nodes:treeNodes(), canvasLayers:!adapter && !!window.reviewSandLayers});
  }
  const domObserver = new MutationObserver(records => {
    if (pendingTree || adapter) return;
    const relevant = el => el.nodeType===1 && !hiddenTags.has(el.tagName.toUpperCase());
    if (!records.some(r=>Array.prototype.some.call(r.addedNodes,relevant) || Array.prototype.some.call(r.removedNodes,relevant))) return;
    pendingTree = true;
    later(()=>{ if (pendingTree && !adapter) publishTree(); },250);
  });
  function observeDom() {
    domObserver.disconnect();
    pendingTree = false;
    if (!adapter && document.body) domObserver.observe(document.body,{childList:true,subtree:true});
  }
  const commands = new Set(['params','material','worldCamera','cameraLens','mode', 'tree', 'inspect', 'transform', 'visibility', 'visibilityState', 'context', 'clearSelection']);
  let pendingResize=null;
  window.addEventListener('resize', () => {
    if (!paused) return;
    if (pendingResize!==null) cancelFrame(pendingResize);
    // Resizing a WebGL drawing buffer clears it. Let the engine finish its
    // layout, then draw the paused scene without scheduling a simulation step.
    pendingResize=nextFrame(() => {
      pendingResize=nextFrame(() => {
        pendingResize=null;
        if (!paused) return;
        adapter?.redraw?.();
        if (selected) reportInspection();
      });
    });
  });
  window.addEventListener('message', async event => {
    const data = event.data;
    if (!event.isTrusted || event.source !== parent || data?.channel !== channel || data.session !== session || !commands.has(data.type)) return;
    event.stopImmediatePropagation();
    const p = data.payload || {};
    try {
      discoverAdapter();
      switch (data.type) {
        case 'params': {
          let value;
          if (p.action==='list') value=params.list();
          else if (p.action==='apply') {value=await params.apply(p.values || {});adapter?.redraw?.();}
          else throw Error('未知参数操作');
          send('params',{requestId:p.requestId,value});
          break;
        }
        case 'worldCamera':
          if (adapterName !== 'cocos') throw Error('当前试玩未提供世界相机');
          if (p.action === 'pick') {
            if (paused) notifyPick(adapter.worldCommand(p), p, true);
            break;
          }
          adapter.worldCommand(p);
          if (selected) reportInspection();
          break;
        case 'cameraLens': {
          if (adapterName !== 'cocos') throw Error('当前试玩未提供可编辑的相机');
          const before = inspect(p.id)?.lens;
          adapter.setLens(p.id, p.key, p.value);
          selected = p.id;
          send('cameraLens', {requestId:p.requestId, before, node:inspect(p.id)});
          break;
        }
        case 'material': {
          let value;
          const native=hasMaterialAPI(),materials=p.layer==='shader' || !native?shaderMaterials:projectMaterials;
          const redrawFrom=nextFrameId();
          switch(p.action) {
            case 'sceneModels': {
              const meshes=new Map();
              const scene=window.cc?.director?.getScene?.();
              for(const r of scene?.getComponentsInChildren('cc.MeshRenderer')||[]){
                const mesh=r.mesh;if(!mesh)continue;
                let model=meshes.get(mesh);
                if(!model){model={name:mesh.name||r.node.name,kind:'Cocos 场景网格',refs:[],users:[]};meshes.set(mesh,model);}
                model.users.push({node:r.node.uuid,path:r.node.getPathInHierarchy?.()||r.node.name});
              }
              value=Array.from(meshes.values());break;
            }
            case 'list': value={...materials.scan(p.node,domIndex.get(p.node),idFor),advanced:native}; break;
            case 'fields': value=materials.describe(p.group); break;
            case 'set': value=materials.set(p.group,p.key,p.value); break;
            case 'reset':
              if(p.group!==undefined)materials.reset(p.group);
              else {projectMaterials.reset();shaderMaterials.reset();}
              break;
            case 'config': value=materialConfig(); break;
            case 'import': importMaterials(p.config); break;
            default: throw Error('未知材质操作');
          }
          if(['set','reset','import'].includes(p.action)) {
            if(paused && window.项目材质) {
              for(const [id,callback] of Array.from(rafs)) if(id>=redrawFrom){
                rafs.delete(id);callback(gameTime());
              }
            }
            adapter?.redraw?.();
          }
          send('material',{requestId:p.requestId,value}); break;
        }
        case 'mode':
          if (!(paused || picking) && (p.paused === true || p.picking === true)) releaseInputs();
          if (typeof p.picking === 'boolean') picking = p.picking;
          if (typeof p.paused === 'boolean') setPaused(p.paused);
          if (pendingTree && (paused || picking)) publishTree();
          send('mode', {paused, picking, frame, elapsedMs: elapsed()});
          if (paused && p.openWorld && adapterName === 'cocos') {
            adapter.worldCommand({action:'open', optional:true});
            if (selected) reportInspection();
          }
          publishMetrics();
          break;
        case 'tree':
          publishTree();
          break;
        case 'visibilityState': {
          const read = visibilityReader(), rows = [];
          for (const id of (p.ids || []).slice(0, 256)) {
            const state = read(id);
            if (state) rows.push({id, ...state});
          }
          send('visibilityState', {rows});
          break;
        }
        case 'visibility': {
          if (adapter && typeof adapter.setVisible !== 'function') throw Error('该试玩未提供对象显隐接口');
          const before = visibilityReader()(p.id);
          if (!before) throw Error('该对象已离开当前场景');
          const value = typeof p.visible === 'boolean' ? p.visible : !before.localVisible;
          if (adapter) {
            adapter.setVisible(p.id, value);
            if (adapterName === 'custom') { customVisibilityEdits.set(p.id, value); adapter.redraw?.(); }
          } else {
            const el = domIndex.get(p.id);
            setDomVisible(el, value);
            window.reviewSandLayers?.changed(el, false);
          }
          const node = inspect(p.id), after = visibilityFields(node);
          if (!after || after.localVisible !== value) throw Error('对象未接受显隐修改');
          send('visibility', {requestId: p.requestId, node, before, after, metrics: metrics(), paused});
          break;
        }
        case 'context': {
          const reading = metrics();
          send('context', {requestId: p.requestId, frame, elapsedMs: reading.elapsedMs, paused,
            metrics: reading, node: p.id ? inspect(p.id) : null});
          break;
        }
        case 'inspect':
          if (Array.isArray(p.ids)) selectionIds = p.ids;
          selected = p.id; reportInspection(p.requestId);
          break;
        case 'transform': {
          if (Array.isArray(p.entries)) {
            transformSelection(p.entries);
            selectionIds = p.ids || p.entries.map(item => item.id);
            selected = p.id; reportInspection(p.requestId); break;
          }
          if (!groups.some(key => key in p) || groups.some(key => key in p && !validVector(p[key]))) throw Error('变换参数须为三个有限数值');
          if (!inspect(p.id)) throw Error('找不到要修改的对象');
          const changes = Object.fromEntries(groups.filter(key => key in p).map(key => [key, p[key]]));
          writeTransform(p.id, changes);
          if (adapterName === 'custom') adapter.redraw?.();
          selected = p.id; reportInspection(p.requestId);
          break;
        }
        case 'clearSelection':
          selectionIds = []; selected = null; reportInspection(p.requestId);
          break;
      }
    } catch (error) { send('error', {message: clip(error.message, 400), requestId: p.requestId}); }
  }, true);
  ready();
  document.addEventListener('DOMContentLoaded', () => {
    if (!discoverAdapter()) { observeDom(); ready(); }
  }, {once: true});
  repeat(() => {
    discoverAdapter();
    if (paused) holdAnimations();
    else publishMetrics();
  }, 250);
})();
