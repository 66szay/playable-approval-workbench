export function installDrawCounter() {
  // Count WebGL API draw invocations in a game RAF batch. A DOM-only game and
  // contexts that cannot be instrumented return null instead of a made-up zero.
  let glSeen = false,
    drawBatch = null;
  const wrappedMethods = new WeakSet();
  function wrapDraws(target, names) {
    let supported = false;
    for (const name of names) {
      const original = target[name];
      if (typeof original !== 'function') continue;
      if (wrappedMethods.has(original)) {
        supported = true;
        continue;
      }
      function counted(...args) {
        // A later wrapper (recorder, renderer, shader inspector) can change
        // drawArrays identity before getContext returns. A counted call is
        // direct evidence that this context is instrumented.
        glSeen = true;
        if (drawBatch !== null) drawBatch++;
        return Reflect.apply(original, this, args);
      }
      try {
        target[name] = counted;
        if (target[name] === counted) {
          wrappedMethods.add(counted);
          supported = true;
        }
      } catch {}
    }
    return supported;
  }
  for (const type of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    const proto = type?.prototype;
    if (!proto) continue;
    const supported = wrapDraws(proto, [
      'drawArrays',
      'drawElements',
      'drawArraysInstanced',
      'drawElementsInstanced',
      'drawRangeElements',
    ]);
    const original = proto.getExtension;
    if (!supported || !original || wrappedMethods.has(original)) continue;
    function getExtension(name) {
      const ext = Reflect.apply(original, this, arguments);
      if (ext && /^(ANGLE_instanced_arrays|WEBGL_multi_draw)$/i.test(name)) {
        wrapDraws(ext, [
          'drawArraysInstancedANGLE',
          'drawElementsInstancedANGLE',
          'multiDrawArraysWEBGL',
          'multiDrawElementsWEBGL',
          'multiDrawArraysInstancedWEBGL',
          'multiDrawElementsInstancedWEBGL',
        ]);
      }
      return ext;
    }
    try {
      proto.getExtension = getExtension;
      wrappedMethods.add(getExtension);
    } catch {}
  }
  for (const type of [window.HTMLCanvasElement, window.OffscreenCanvas]) {
    const proto = type?.prototype,
      original = proto?.getContext;
    if (!original) continue;
    try {
      proto.getContext = function (kind, ...args) {
        const ctx = Reflect.apply(original, this, [kind, ...args]);
        if (ctx && /^(?:experimental-)?webgl2?$/i.test(kind) && wrappedMethods.has(ctx.drawArrays))
          glSeen = true;
        return ctx;
      };
    } catch {}
  }

  return {
    begin() {
      drawBatch = 0;
    },
    end() {
      const calls = glSeen ? drawBatch : null;
      drawBatch = null;
      return calls;
    },
  };
}
