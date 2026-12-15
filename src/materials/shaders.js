// Reflect linked WebGL programs. Overrides are scoped to each draw, so clearing
// a field immediately hands the original uniform or buffer bytes back to the game.
export function captureReviewShaders() {
  const programs = new Map(),
    contexts = new WeakMap();
  const pending = new Map();
  let preset = [];
  let nextContext = 0;
  function signature(s) {
    let a = 2166136261;
    for (let i = 0; i < s.length; i++) a = Math.imul(a ^ s.charCodeAt(i), 16777619);
    return (a >>> 0).toString(16);
  }
  function register(gl, program, state, sources) {
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    const code = sources.sort().join('\n');
    const hash = signature(code),
      number = state.names.get(hash) || 0;
    state.names.set(hash, number + 1);
    const id = 'gl/' + state.id + '/' + hash + '/' + number;
    const item = {
      id,
      gl,
      program,
      overrides: new Map(),
      label: 'WebGL ' + state.id + ' · 程序 ' + state.namesCreated++,
      info: 'Shader ' + hash + ' · 参数覆盖在下一次绘制生效',
    };
    programs.set(id, item);
    state.items.set(program, item);
    for (const row of preset)
      if (row.group === id && properties(item).has(row.key)) {
        item.overrides.set(row.key, row.value);
        state.edited++;
      }
  }
  function shape(gl, type) {
    const name = Object.keys(types).find((k) => gl[k] === type);
    if (name) return types[name];
    return [1, 'i', '纹理单元'];
  }
  const types = { FLOAT: [1, 'f'], INT: [1, 'i'], UNSIGNED_INT: [1, 'ui'], BOOL: [1, 'i', '布尔'] };
  for (const [name, suffix] of [
    ['FLOAT', 'f'],
    ['INT', 'i'],
    ['UNSIGNED_INT', 'ui'],
    ['BOOL', 'i'],
  ])
    for (let n = 2; n <= 4; n++)
      types[name + '_VEC' + n] = [n, suffix, name === 'BOOL' ? '布尔向量' : '向量'];
  for (let c = 2; c <= 4; c++)
    for (let r = 2; r <= 4; r++) {
      const dims = c === r ? String(c) : c + 'x' + r;
      types['FLOAT_MAT' + dims] = [c * r, 'm' + dims, '矩阵', c, r];
    }
  function properties(item) {
    if (item.props) return item.props;
    const { gl, program } = item,
      props = new Map(),
      count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) {
      const u = gl.getActiveUniform(program, i);
      if (!u) continue;
      const [size, fmt, label, cols, rows] = shape(gl, u.type);
      const blockInfo = (p) => gl.getActiveUniforms(program, [i], p)[0];
      const block = gl.getActiveUniforms ? blockInfo(gl.UNIFORM_BLOCK_INDEX) : -1;
      for (let j = 0; j < u.size; j++) {
        const key = u.size > 1 ? u.name.replace('[0]', '[' + j + ']') : u.name;
        const loc = gl.getUniformLocation(program, key);
        const f = {
          key,
          label: key,
          info: label || (fmt === 'f' ? '浮点数' : '整数'),
          size,
          fmt,
          cols,
          rows,
          loc,
          integer: fmt === 'i' || fmt === 'ui',
          kind: size === 1 ? 'number' : 'vector',
        };
        if (label?.startsWith('布尔')) f.range = [0, 1, 1];
        if (label === '纹理单元') f.range = [0, gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) - 1, 1];
        if (fmt === 'ui') f.range = [0, 4294967295, 1];
        if (loc === null) {
          if (block < 0 || block === 0xffffffff) continue;
          Object.assign(f, {
            block,
            offset: blockInfo(gl.UNIFORM_OFFSET) + j * blockInfo(gl.UNIFORM_ARRAY_STRIDE),
            stride: blockInfo(gl.UNIFORM_MATRIX_STRIDE),
            rowMajor: blockInfo(gl.UNIFORM_IS_ROW_MAJOR),
          });
        }
        props.set(key, f);
      }
    }
    item.props = props;
    return props;
  }
  function withBuffer(item, f, fn) {
    const { gl, program } = item;
    const slot = gl.getActiveUniformBlockParameter(program, f.block, gl.UNIFORM_BLOCK_BINDING);
    const buffer = gl.getIndexedParameter(gl.UNIFORM_BUFFER_BINDING, slot);
    if (!buffer) return null;
    const prev = gl.getParameter(gl.UNIFORM_BUFFER_BINDING);
    gl.bindBuffer(gl.UNIFORM_BUFFER, buffer);
    try {
      return fn(gl, gl.getIndexedParameter(gl.UNIFORM_BUFFER_START, slot) + f.offset);
    } finally {
      gl.bindBuffer(gl.UNIFORM_BUFFER, prev);
    }
  }
  function blockValues(item, f, value) {
    return withBuffer(item, f, (gl, start) => {
      const count = f.size,
        Type = f.fmt === 'i' ? Int32Array : f.fmt === 'ui' ? Uint32Array : Float32Array;
      const array = value !== undefined ? Type.from(Array.isArray(value) ? value : [value]) : new Type(count);
      for (let i = 0; i < count; i++) {
        const col = Math.floor(i / (f.rows || 1)),
          row = i % (f.rows || 1);
        const offset = f.cols ? (f.rowMajor ? row * f.stride + col * 4 : col * f.stride + row * 4) : i * 4;
        const cell = array.subarray(i, i + 1);
        if (value !== undefined) gl.bufferSubData(gl.UNIFORM_BUFFER, start + offset, cell);
        else gl.getBufferSubData(gl.UNIFORM_BUFFER, start + offset, cell);
      }
      return count === 1 ? array[0] : Array.from(array);
    });
  }
  function read(item, f) {
    if (f.block !== undefined) return blockValues(item, f);
    const v = item.gl.getUniform(item.program, f.loc);
    return f.size === 1 ? Number(v) : Array.from(v, Number);
  }
  function write(item, f, value) {
    if (f.block !== undefined) {
      blockValues(item, f, value);
      return;
    }
    const gl = item.gl,
      vals = Array.isArray(value) ? value : [value];
    if (f.cols) gl['uniformMatrix' + f.fmt.slice(1) + 'fv'](f.loc, false, vals);
    else gl['uniform' + f.size + f.fmt + 'v'](f.loc, vals);
  }
  function wrapDraw(target, name, state, gl) {
    const original = target[name];
    if (typeof original !== 'function') return;
    target[name] = function (...args) {
      const item = state.edited ? state.items.get(gl.getParameter(gl.CURRENT_PROGRAM)) : null;
      if (!item?.overrides.size) return original.apply(this, args);
      const restore = [];
      try {
        for (const [key, value] of item.overrides) {
          const f = properties(item).get(key),
            old = read(item, f);
          if (old !== null) {
            restore.push([f, old]);
            write(item, f, value);
          }
        }
        return original.apply(this, args);
      } finally {
        for (const [f, v] of restore) write(item, f, v);
      }
    };
  }
  function attach(gl) {
    if (contexts.has(gl)) return;
    const state = { id: ++nextContext, names: new Map(), items: new WeakMap(), namesCreated: 1, edited: 0 };
    contexts.set(gl, state);
    const link = gl.linkProgram,
      del = gl.deleteProgram,
      ext = gl.getExtension,
      extensions = new WeakSet();
    const sources = new WeakMap(),
      attached = new WeakMap();
    const source = gl.shaderSource,
      attachShader = gl.attachShader,
      detachShader = gl.detachShader;
    gl.shaderSource = function (s, code) {
      const r = source.call(this, s, code);
      sources.set(s, code);
      return r;
    };
    gl.attachShader = function (p, s) {
      const r = attachShader.call(this, p, s);
      if (!attached.has(p)) attached.set(p, new Set());
      attached.get(p).add(s);
      return r;
    };
    gl.detachShader = function (p, s) {
      const r = detachShader.call(this, p, s);
      attached.get(p)?.delete(s);
      return r;
    };
    function remove(program) {
      pending.delete(program);
      const item = state.items.get(program);
      if (item) {
        state.edited -= item.overrides.size;
        programs.delete(item.id);
        state.items.delete(program);
      }
    }
    gl.linkProgram = function (p) {
      const r = link.call(this, p);
      remove(p);
      const args = [this, p, state, Array.from(attached.get(p) || [], (s) => sources.get(s) || '')];
      if (preset.length) register(...args);
      else pending.set(p, args);
      return r;
    };
    gl.deleteProgram = function (p) {
      remove(p);
      return del.call(this, p);
    };
    for (const name of [
      'drawArrays',
      'drawElements',
      'drawArraysInstanced',
      'drawElementsInstanced',
      'drawRangeElements',
    ])
      wrapDraw(gl, name, state, gl);
    gl.getExtension = function (name) {
      const obj = ext.call(this, name);
      if (obj && !extensions.has(obj) && /instanced_arrays|multi_draw/i.test(name)) {
        extensions.add(obj);
        for (const method of [
          'drawArraysInstancedANGLE',
          'drawElementsInstancedANGLE',
          'multiDrawArraysWEBGL',
          'multiDrawElementsWEBGL',
          'multiDrawArraysInstancedWEBGL',
          'multiDrawElementsInstancedWEBGL',
        ])
          wrapDraw(obj, method, state, gl);
      }
      return obj;
    };
    gl.canvas?.addEventListener('webglcontextlost', () => {
      for (const [p, args] of pending) if (args[0] === gl) pending.delete(p);
      for (const item of programs.values()) if (item.gl === gl) remove(item.program);
      state.names.clear();
      state.namesCreated = 1;
    });
  }
  for (const ctor of [window.HTMLCanvasElement, window.OffscreenCanvas]) {
    const proto = ctor?.prototype,
      get = proto?.getContext;
    if (!get) continue;
    proto.getContext = function (kind, ...args) {
      const gl = get.call(this, kind, ...args);
      if (gl && /^(experimental-)?webgl2?$/i.test(kind)) attach(gl);
      return gl;
    };
  }
  return {
    prime(rows) {
      preset = rows.map((r) => ({ ...r }));
    },
    groups() {
      for (const args of pending.values()) register(...args);
      pending.clear();
      return programs.values();
    },
    fields(id) {
      const item = programs.get(id);
      return Array.from(properties(item).values(), (f) => {
        const value = item.overrides.get(f.key) ?? read(item, f);
        return {
          key: f.key,
          label: f.label,
          info: f.info,
          kind: value === null ? 'readonly' : f.kind,
          integer: f.integer,
          range: f.range,
          value: value ?? '等待游戏绑定缓冲区',
        };
      });
    },
    set(id, key, value) {
      const item = programs.get(id);
      if (!item.overrides.has(key)) contexts.get(item.gl).edited++;
      item.overrides.set(key, value);
      const saved = preset.find((r) => r.group === id && r.key === key);
      if (saved) saved.value = value;
    },
    reset(id, key) {
      preset = preset.filter((r) => r.group !== id || r.key !== key);
      const item = programs.get(id);
      if (item.overrides.delete(key)) contexts.get(item.gl).edited--;
    },
  };
}
