// Follow instanced WebGL2 draws into the canvas on which the player actually
// sees them. A history sample keeps immutable draws, not colour buffers.
// Never call an application's draw loop or read the GPU during sampling.
const MAX_BATCHES = 128;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_INSTANCES = 10000;

function after(target, method, observe) {
  const fn = target?.[method];
  if (typeof fn !== 'function') return;
  try {
    target[method] = function (...args) {
      const value = Reflect.apply(fn, this, args);
      try {
        observe(args, value, this);
      } catch {
        // A locked or unsupported context must still run unmodified.
      }
      return value;
    };
  } catch {}
}

function imageTransform(ctx, [source, ...args]) {
  let sx = 0,
    sy = 0,
    sw = source.width,
    sh = source.height;
  if (args.length === 8) [sx, sy, sw, sh] = args.splice(0, 4);
  let [dx, dy, dw = sw, dh = sh] = args;
  if (!sw || !sh || !dw || !dh) return;
  // Negative drawImage dimensions extend the rectangle without reflecting it.
  if (sw < 0) sx += sw;
  if (sh < 0) sy += sh;
  if (dw < 0) dx += dw;
  if (dh < 0) dy += dh;
  return ctx
    .getTransform()
    .translate(dx, dy)
    .scale(Math.abs(dw / sw), Math.abs(dh / sh))
    .translate(-sx, -sy);
}

function observeCompositing(proto, images) {
  if (!proto) return;
  after(proto, 'drawImage', (args, _, ctx) => {
    const source = images.get(args[0]);
    if (!source && !images.has(ctx.canvas)) return;
    if (ctx.globalCompositeOperation === 'copy') images.delete(ctx.canvas);
    if (!source || !ctx.globalAlpha || source.batches.length === 0) return;
    const m = imageTransform(ctx, args);
    if (!m) return;
    images.set(ctx.canvas, { ...source, matrix: m.multiply(source.matrix) });
  });
  after(proto, 'clearRect', ([x, y, w, h], _, ctx) => {
    if (!images.has(ctx.canvas)) return;
    const m = ctx.getTransform();
    if (m.b || m.c) return;
    if (
      x * m.a + m.e <= 0 &&
      y * m.d + m.f <= 0 &&
      (x + w) * m.a + m.e >= ctx.canvas.width &&
      (y + h) * m.d + m.f >= ctx.canvas.height
    )
      images.delete(ctx.canvas);
  });
  after(proto, 'reset', (_, __, ctx) => images.delete(ctx.canvas));
}

function observeBitmaps(images) {
  // OffscreenCanvas may transfer its finished buffer instead of being drawn
  // directly. Follow ownership of the bitmap without retaining its pixels.
  after(window.OffscreenCanvas?.prototype, 'transferToImageBitmap', (_, bitmap, source) => {
    const record = images.get(source);
    if (!record) return;
    images.set(bitmap, { ...record, bitmapWidth: bitmap.width, bitmapHeight: bitmap.height });
    images.delete(source);
  });
  after(window.ImageBitmapRenderingContext?.prototype, 'transferFromImageBitmap', ([bitmap], _, ctx) => {
    const record = images.get(bitmap);
    if (record) {
      // The bitmap is consumed here, so use the dimensions saved on transfer.
      const m = new DOMMatrix().scale(
        ctx.canvas.width / record.bitmapWidth,
        ctx.canvas.height / record.bitmapHeight,
      );
      images.set(ctx.canvas, { ...record, matrix: m.multiply(record.matrix) });
    } else images.delete(ctx.canvas);
    images.delete(bitmap);
  });
  after(window.ImageBitmap?.prototype, 'close', (_, __, bitmap) => images.delete(bitmap));
}

// Capture the actual upload range (including TypedArray views and WebGL2's
// srcOffset/length overload), not the full backing ArrayBuffer.
function bytesOf(src, first = 0, count = 0) {
  const bytes = src.BYTES_PER_ELEMENT || 1;
  const size = count ? count * bytes : src.byteLength - first * bytes;
  if (size < 0 || size > MAX_BYTES) return null;
  return new Uint8Array(src.buffer || src, (src.byteOffset || 0) + first * bytes, size);
}

function uniformSetters(gl, locations, active) {
  // Keep independent values per draw, including matrices and array elements.
  function watch(name, size, Type, matrix = false) {
    after(gl, name, ([location, ...args]) => {
      if (!active()) return;
      const u = locations.get(location);
      if (!u) return;
      if (matrix) args.shift();
      let values = args,
        offset = 0,
        count = values.length;
      if (name.endsWith('v')) {
        values = args[0];
        offset = args[1] || 0;
        count = args[2] || values.length - offset;
      }
      if (!count || count % size || count > 4096 || count / size > 512) return;
      for (let i = 0; i < count; i += size) {
        const key = u.index + i / size;
        const field = key ? u.base + '[' + key + ']' : u.base;
        if (u.values.size >= 512 && !u.values.has(field)) return;
        const entry = new Type(size);
        for (let c = 0; c < size; c++) entry[c] = values[offset + i + c];
        u.values.set(field, size === 1 ? entry[0] : entry);
      }
    });
  }
  for (let n = 1; n <= 4; n++) {
    for (const [suffix, Type] of [
      ['f', Float32Array],
      ['i', Int32Array],
      ['ui', Uint32Array],
    ]) {
      watch('uniform' + n + suffix, n, Type);
      watch('uniform' + n + suffix + 'v', n, Type);
    }
  }
  for (let n = 2; n <= 4; n++)
    for (let m = 2; m <= 4; m++)
      watch('uniformMatrix' + n + (n === m ? '' : 'x' + m) + 'fv', n * m, Float32Array, true);
}

// Static vertex/index data normally stays on the GPU. Small streaming buffers
// can be rewritten between two draws, so retain their exact uploads and use
// copy-on-write for bufferSubData after a draw has consumed the buffer.
function observeBuffers(gl, bound, active) {
  const buffers = new WeakMap();
  let budget = MAX_BYTES;
  let retained = 0;
  function reserve(buffer, size) {
    const previous = buffers.get(buffer)?.data?.length || 0;
    if (!(size > 0) || size > budget || retained + size - previous > MAX_BYTES) return false;
    if (budget === MAX_BYTES)
      queueMicrotask(() => {
        budget = MAX_BYTES;
      });
    budget -= size;
    return true;
  }
  function replace(buffer, data) {
    if (!buffer) return;
    const old = buffers.get(buffer);
    if (old && !old.data) old.stale = true;
    retained += (data?.length || 0) - (old?.data?.length || 0);
    buffers.set(buffer, { buffer, data });
  }
  after(gl, 'bufferData', ([target, src, usage, first, count]) => {
    const buffer = bound(target);
    if (
      !buffer ||
      !active() ||
      (target !== gl.ARRAY_BUFFER && target !== gl.ELEMENT_ARRAY_BUFFER && !buffers.has(buffer))
    )
      return;
    const stream = usage !== gl.STATIC_DRAW;
    let data;
    if (stream && typeof src === 'number') {
      if (reserve(buffer, src)) data = new Uint8Array(src);
    } else if (stream && src) {
      const bytes = bytesOf(src, first, count);
      if (reserve(buffer, bytes?.length)) data = bytes.slice();
    }
    replace(buffer, data);
  });
  after(gl, 'bufferSubData', ([target, offset, src, first, count]) => {
    const buffer = bound(target);
    if (!buffer || !active()) return;
    const entry = buffers.get(buffer);
    if (!entry) return;
    if (!entry.data) return replace(buffer, null);
    const patch = bytesOf(src, first, count);
    if (!patch || offset + patch.length > entry.data.length) return replace(buffer, null);
    if (entry.used && !reserve(buffer, entry.data.length)) return replace(buffer, null);
    const data = entry.used ? entry.data.slice() : entry.data;
    data.set(patch, offset);
    if (entry.used) replace(buffer, data);
  });
  after(gl, 'copyBufferSubData', ([, target]) => replace(bound(target), null));
  after(gl, 'deleteBuffer', ([buffer]) => {
    retained -= buffers.get(buffer)?.data?.length || 0;
    buffers.delete(buffer);
  });
  return (buffer) => {
    if (!buffer) return null;
    if (!buffers.has(buffer)) replace(buffer, null);
    const entry = buffers.get(buffer);
    entry.used = true;
    return entry;
  };
}

function observeDraws(gl, images, skip) {
  const canvas = gl.canvas;
  const layouts = new WeakMap(),
    bindings = new Map(),
    programs = new WeakMap(),
    locations = new WeakMap();
  const shaders = new WeakMap();
  let current,
    layout,
    framebuffer,
    frame,
    active = false;
  const state = {
    viewport: [0, 0, canvas.width, canvas.height],
    cull: false,
    face: gl.BACK,
    frontFace: gl.CCW,
    depthTest: false,
    depthMask: true,
    depthFunc: gl.LESS,
  };
  function program(p) {
    if (!programs.has(p)) programs.set(p, { program: p, values: new Map() });
    return programs.get(p);
  }
  after(gl, 'createShader', ([type], shader) => shaders.set(shader, { type }));
  after(gl, 'shaderSource', ([shader, source]) => {
    shaders.get(shader).source = source;
  });
  after(gl, 'attachShader', ([p, shader]) => {
    const record = shaders.get(shader);
    if (record) program(p)[record.type === gl.VERTEX_SHADER ? 'vertex' : 'fragment'] = record;
  });
  after(gl, 'linkProgram', ([p]) => {
    const record = program(p);
    record.revision = (record.revision || 0) + 1;
    record.reflection = null;
  });
  after(gl, 'useProgram', ([p]) => {
    current = p && program(p);
  });
  after(gl, 'getUniformLocation', ([p, name], loc) => {
    if (!loc) return;
    const index = Number(/\[(\d+)\]$/.exec(name)?.[1] || 0);
    locations.set(loc, { values: program(p).values, base: name.replace(/\[\d+\]$/, ''), index });
  });
  function bind(vao) {
    const key = vao || gl;
    if (!layouts.has(key)) layouts.set(key, { attributes: new Map() });
    layout = layouts.get(key);
  }
  bind(null);
  after(gl, 'bindVertexArray', ([vao]) => bind(vao));
  after(gl, 'bindBuffer', ([target, buffer]) => {
    if (target === gl.ELEMENT_ARRAY_BUFFER) layout.index = buffer;
    else bindings.set(target, buffer);
  });
  const bound = (target) => (target === gl.ELEMENT_ARRAY_BUFFER ? layout.index : bindings.get(target));
  // Many applications upload the first instance buffer and set shared
  // uniforms *before* assigning a divisor. Include setup until we see the
  // first draw, then stop copying for non-instanced renderers.
  let setup = true;
  for (const method of ['drawArrays', 'drawElements', 'drawRangeElements'])
    after(gl, method, () => {
      setup = false;
    });
  const enabled = () => (active || setup) && !skip(canvas);
  const reference = observeBuffers(gl, bound, enabled);
  let watching = false;
  function update(i, changes) {
    layout.attributes.set(i, { divisor: 0, ...layout.attributes.get(i), ...changes });
  }
  for (const integer of [false, true])
    after(gl, integer ? 'vertexAttribIPointer' : 'vertexAttribPointer', ([i, size, type, ...args]) => {
      const normalized = integer ? false : !!args.shift();
      const [stride, offset] = args;
      update(i, { buffer: bound(gl.ARRAY_BUFFER), size, type, normalized, stride, offset, integer });
      if (!integer && size >= 3 && !watching && !skip(canvas)) {
        watching = true;
        uniformSetters(gl, locations, enabled);
      }
    });
  after(gl, 'enableVertexAttribArray', ([i]) => update(i, { enabled: true }));
  after(gl, 'disableVertexAttribArray', ([i]) => update(i, { enabled: false }));
  after(gl, 'vertexAttribDivisor', ([i, divisor]) => {
    update(i, { divisor });
    if (divisor && !active && !skip(canvas)) active = true;
  });
  after(gl, 'bindFramebuffer', ([target, fbo]) => {
    if (target !== gl.READ_FRAMEBUFFER) framebuffer = fbo;
  });
  for (const on of [false, true])
    after(gl, on ? 'enable' : 'disable', ([cap]) => {
      if (cap === gl.CULL_FACE) state.cull = on;
      if (cap === gl.DEPTH_TEST) state.depthTest = on;
    });
  after(gl, 'cullFace', ([mode]) => {
    state.face = mode;
  });
  after(gl, 'viewport', (args) => {
    state.viewport = args;
  });
  for (const method of ['frontFace', 'depthFunc', 'depthMask'])
    after(gl, method, ([value]) => {
      state[method] = value;
    });
  function clear() {
    if (framebuffer) return;
    frame = null;
    images.delete(canvas);
  }
  after(gl, 'clear', ([bits]) => {
    if (bits & gl.COLOR_BUFFER_BIT) clear();
  });
  for (const method of ['clearBufferfv', 'clearBufferiv', 'clearBufferuiv'])
    after(gl, method, ([target]) => {
      if (target === gl.COLOR) clear();
    });

  function draw(indexed, args) {
    if (!watching || framebuffer || !current || skip(canvas)) return;
    // Screen-space sprite batches have no spatial base geometry. They cannot
    // supply a third axis to the projection probe and belong to the 2D picker.
    let spatial = false;
    for (const attr of layout.attributes.values()) {
      if (attr.enabled && !attr.divisor && !attr.integer && attr.size >= 3) {
        spatial = true;
        break;
      }
    }
    if (!spatial) return;
    active = true;
    const [mode, a, b, offset, instances] = indexed ? args : [args[0], args[2], null, 0, args[3]];
    if (!instances || !a || ![gl.TRIANGLES, gl.TRIANGLE_FAN, gl.TRIANGLE_STRIP].includes(mode)) return;
    if (!frame) {
      frame = {
        gl,
        width: canvas.width,
        height: canvas.height,
        matrix: new DOMMatrix(),
        batches: [],
        total: 0,
      };
      images.set(canvas, frame);
      // Some renderers overwrite the whole image without an explicit clear.
      queueMicrotask(() => {
        frame = null;
      });
    }
    if (frame.batches.length >= MAX_BATCHES || (frame.total += instances) > MAX_INSTANCES) {
      images.delete(canvas);
      return;
    }
    const attributes = new Map();
    for (const [index, attr] of layout.attributes)
      if (attr.enabled && attr.buffer) attributes.set(index, { ...attr, buffer: reference(attr.buffer) });
    frame.batches.push({
      ...state,
      cullFace: state.cull ? state.face : 0,
      shader: current,
      revision: current.revision,
      values: new Map(current.values),
      attributes,
      indices: indexed ? reference(layout.index) : null,
      mode,
      count: a,
      indexType: b,
      offset,
      first: indexed ? 0 : args[1],
      instances,
    });
  }
  after(gl, 'drawArraysInstanced', (args) => draw(false, args));
  after(gl, 'drawElementsInstanced', (args) => draw(true, args));
}

// Uploaded streaming data is already copy-on-write. A static GPU handle
// remains usable until the application mutates that exact buffer. Charge
// every retained upload once per sample, regardless of attribute aliases.
export function retainInstanceState(image, canvas) {
  if (
    !image?.batches.length ||
    image.batches.length > MAX_BATCHES ||
    image.total > MAX_INSTANCES ||
    !canvas.isConnected ||
    !canvas.width ||
    !canvas.height
  )
    return null;
  const rect = canvas.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return null;
  let bytes = 512;
  const used = new Set();
  function count(entry) {
    if (!entry || used.has(entry)) return;
    used.add(entry);
    bytes += 64 + (entry.data?.byteLength || 0);
  }
  for (const b of image.batches) {
    bytes += 384 + b.attributes.size * 160;
    for (const a of b.attributes.values()) count(a.buffer);
    count(b.indices);
    for (const v of b.values.values()) bytes += 96 + (v?.byteLength || 0);
    if (bytes > 8 * 1024 * 1024) return null;
  }
  return {
    bytes,
    state: {
      ...image,
      batches: image.batches.slice(),
      layout: {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        sourceWidth: canvas.width,
        sourceHeight: canvas.height,
        viewportWidth: globalThis.innerWidth,
        viewportHeight: globalThis.innerHeight,
      },
    },
  };
}

// Get static data and program reflection only on pause. Do not bind a VAO, swap
// programs or mutate a game's element array binding while inspecting.
function snapshot({ gl, width, height, matrix, batches, layout }, previous, retained) {
  if (gl.isContextLost() || !width || !height || !batches.length) return null;
  let read;
  const cache = new Map(),
    descriptors = new Map();
  let bytes = 0;
  function data(entry) {
    if (cache.has(entry)) return cache.get(entry);
    if (!entry || entry.stale) throw Error('顶点缓冲区已不可用');
    let buffer = entry.data || previous?.get(entry);
    if (!buffer) {
      if (read === undefined) read = gl.getParameter(gl.COPY_READ_BUFFER_BINDING);
      if (!gl.isBuffer(entry.buffer)) throw Error('顶点缓冲区已被释放');
      gl.bindBuffer(gl.COPY_READ_BUFFER, entry.buffer);
      const size = gl.getBufferParameter(gl.COPY_READ_BUFFER, gl.BUFFER_SIZE);
      if (!size || bytes + size > MAX_BYTES) throw Error('顶点缓冲区超出预览范围');
      buffer = new Uint8Array(size);
      gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, buffer);
    }
    bytes += buffer.byteLength;
    if (bytes > MAX_BYTES) throw Error('顶点缓冲区超出预览范围');
    if (!entry.data) retained?.set(entry, buffer);
    cache.set(entry, buffer);
    return buffer;
  }
  function reflect(shader) {
    if (descriptors.has(shader)) return descriptors.get(shader);
    if (shader.reflection) return shader.reflection;
    const p = shader.program;
    if (
      !gl.isProgram(p) ||
      !shader.vertex?.source ||
      !shader.fragment?.source ||
      gl.getProgramParameter(p, gl.ACTIVE_UNIFORM_BLOCKS)
    )
      throw Error('无法读取当前着色器');
    const attributes = [],
      uniforms = [];
    const columns = new Map([
      [gl.FLOAT_MAT2, 2],
      [gl.FLOAT_MAT2x3, 2],
      [gl.FLOAT_MAT2x4, 2],
      [gl.FLOAT_MAT3, 3],
      [gl.FLOAT_MAT3x2, 3],
      [gl.FLOAT_MAT3x4, 3],
      [gl.FLOAT_MAT4, 4],
      [gl.FLOAT_MAT4x2, 4],
      [gl.FLOAT_MAT4x3, 4],
    ]);
    const attrCount = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES);
    for (let i = 0; i < attrCount; i++) {
      const { name, type } = gl.getActiveAttrib(p, i);
      const location = gl.getAttribLocation(p, name);
      if (location < 0) continue;
      for (let col = 0; col < (columns.get(type) || 1); col++)
        attributes.push({ name, location: location + col });
    }
    const uniformCount = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < uniformCount; i++) {
      const u = gl.getActiveUniform(p, i);
      if (u.size + uniforms.length > 512) throw Error('当前材质参数过多');
      for (let k = 0; k < u.size; k++) {
        const name = u.name.replace('[0]', '[' + k + ']');
        uniforms.push({ name, type: u.type, key: name.replace(/\[0\]$/, '') });
      }
    }
    const info = { attributes, uniforms };
    shader.reflection = info;
    descriptors.set(shader, info);
    return info;
  }

  function materialize(batch) {
    const {
      shader,
      values,
      attributes,
      indices,
      viewport,
      depthTest,
      depthFunc,
      depthMask,
      cullFace,
      frontFace,
      mode,
      count,
      indexType,
      offset,
      first,
      instances,
    } = batch;
    if (layout && batch.revision !== shader.revision) throw Error('实例程序已更新');
    const info = reflect(shader);
    const attrs = info.attributes.map(({ name, location }) => {
      const attr = attributes.get(location);
      if (!attr) throw Error('当前顶点属性未绑定缓冲区');
      const { buffer, enabled, ...format } = attr;
      return { name, location, ...format, data: data(buffer) };
    });
    const uniforms = info.uniforms.map(({ name, type, key }) => {
      if (values.has(key)) return { name, type, value: values.get(key) };
      if (layout && shader.values.has(key)) throw Error('缺少历史实例参数');
      const loc = gl.getUniformLocation(shader.program, name);
      if (!loc) throw Error('当前材质参数不可用');
      return { name, type, value: gl.getUniform(shader.program, loc) };
    });
    return {
      vertex: shader.vertex.source,
      fragment: shader.fragment.source,
      attributes: attrs,
      indices: indices ? data(indices) : null,
      mode,
      count,
      indexType,
      offset,
      first,
      instances,
      uniforms,
      viewport,
      cullFace,
      frontFace,
      depthTest,
      depthFunc,
      depthMask,
    };
  }
  try {
    return { width, height, matrix, layout, batches: batches.map(materialize) };
  } finally {
    if (read !== undefined) gl.bindBuffer(gl.COPY_READ_BUFFER, read);
  }
}

export function observeInstances(skip = () => false) {
  const images = new WeakMap(),
    seen = new WeakSet();
  for (const proto of [window.HTMLCanvasElement?.prototype, window.OffscreenCanvas?.prototype]) {
    after(proto, 'getContext', ([kind], gl, canvas) => {
      if (kind !== 'webgl2' || !gl || seen.has(gl) || skip(canvas)) return;
      seen.add(gl);
      observeDraws(gl, images, skip);
    });
  }
  for (const proto of [
    window.CanvasRenderingContext2D?.prototype,
    window.OffscreenCanvasRenderingContext2D?.prototype,
  ])
    observeCompositing(proto, images);
  observeBitmaps(images);
  return () => {
    let canvas,
      area = 0;
    for (const el of document.querySelectorAll('canvas')) {
      const image = images.get(el);
      if (!image || !image.batches.length || skip(el) || skip(image.gl.canvas)) continue;
      const rect = el.getBoundingClientRect();
      const size = rect.width * rect.height;
      if (size > area && el.checkVisibility?.({ visibilityProperty: true }) !== false) {
        area = size;
        canvas = el;
      }
    }
    if (!canvas) return null;
    return {
      canvas,
      capture: () => retainInstanceState(images.get(canvas), canvas),
      snapshot(state, previous, retained) {
        const image = state || images.get(canvas);
        if (!image) return null;
        return snapshot(image, previous, retained);
      },
    };
  };
}
