import { renderPose, renderDelta, renderDetails } from './render-transform.js';
import { limitHits } from '../full/history-query.js';

// A conservative path for hand-written 3D renderers: one static geometry
// layout, one program, explicit perspective projection and a cleared default
// framebuffer. A changed pipeline invalidates the pass instead of guessing.
const MAX_BUFFER = 2 * 1024 * 1024;
const normalize = (name) =>
  name
    .replace(/_/g, '')
    .toLowerCase()
    .replace(/^u/, '')
    .replace(/matrix|mat$/g, '');
const projection = (name) => /^(p|proj|projection)$/.test(name);

function positionData(gl, program, buffers) {
  let index = -1;
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES); i++) {
    const attr = gl.getActiveAttrib(program, i);
    if (attr?.type !== gl.FLOAT_VEC3) continue;
    if (index < 0 || /pos|vertex/i.test(attr.name)) index = gl.getAttribLocation(program, attr.name);
    if (/pos/i.test(attr.name)) break;
  }
  if (index < 0 || gl.getVertexAttrib(index, gl.VERTEX_ATTRIB_ARRAY_TYPE) !== gl.FLOAT) return;
  const buffer = gl.getVertexAttrib(index, gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING);
  const element = gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING);
  function bytes(buffer) {
    if (!buffer) return;
    if (!gl.getBufferSubData) return buffers.get(buffer);
    const previous = gl.getParameter(gl.COPY_READ_BUFFER_BINDING);
    try {
      gl.bindBuffer(gl.COPY_READ_BUFFER, buffer);
      const size = gl.getBufferParameter(gl.COPY_READ_BUFFER, gl.BUFFER_SIZE);
      if (!size || size > MAX_BUFFER) return;
      const copy = new Uint8Array(size);
      gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, copy);
      return new DataView(copy.buffer);
    } finally {
      gl.bindBuffer(gl.COPY_READ_BUFFER, previous);
    }
  }
  const vertices = bytes(buffer),
    indices = bytes(element);
  if (!vertices) return;
  const stride = gl.getVertexAttrib(index, gl.VERTEX_ATTRIB_ARRAY_STRIDE) || 12;
  const start = gl.getVertexAttribOffset(index, gl.VERTEX_ATTRIB_ARRAY_POINTER);
  return (draw) => {
    const indexed = draw.method === 'drawElements';
    const [, first, type, offset] = draw.args;
    const size = type === gl.UNSIGNED_INT ? 4 : type === gl.UNSIGNED_SHORT ? 2 : 1;
    if (indexed && !indices) return;
    const count = indexed ? first : type;
    if (count > 65536 || count < 1) return;
    const min = [Infinity, Infinity, Infinity],
      max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < count; ++i) {
      const v = indexed ? indices['getUint' + size * 8](offset + i * size, true) : first + i;
      for (let j = 0; j < 3; ++j) {
        const value = vertices.getFloat32(start + stride * v + 4 * j, true);
        min[j] = Math.min(min[j], value);
        max[j] = Math.max(max[j], value);
      }
    }
    return { min, max };
  };
}

function modelView(values) {
  const matrix = (pattern) => {
    for (const [key, item] of values)
      if (pattern.test(key) && item.method === 'uniformMatrix4fv') return new DOMMatrix(item.args[2]);
  };
  return (
    matrix(/^(mv|modelview|worldview)$/) ||
    (matrix(/^(v|view)$/) || new DOMMatrix()).multiply(matrix(/^(m|model|world)$/) || new DOMMatrix())
  );
}

// Only a single unambiguous affine model or model-view uniform can be
// transformed independently. A projection alone doesn't identify a model.
export function drawTransform(values) {
  let model, view;
  for (const [key, { method, args }] of values) {
    const combined = /^(mv|modelview|worldview)$/.test(key);
    const lens = /^(v|view)$/.test(key);
    if (!combined && !lens && !/^(m|model|world)$/.test(key)) continue;
    const m = args[2];
    if (
      method !== 'uniformMatrix4fv' ||
      args[1] ||
      m?.length !== 16 ||
      !m.every(Number.isFinite) ||
      m[3] !== 0 ||
      m[7] !== 0 ||
      m[11] !== 0 ||
      m[15] !== 1
    )
      return;
    if (lens) {
      if (view) return;
      view = m;
    } else {
      if (model) return;
      model = { key, combined, center: [m[12], m[13], m[14]] };
    }
  }
  if (model && !(model.combined && view)) return { ...model, view };
}

function editDraw(draw, source, patch) {
  const { center, key } = source;
  const pose = renderPose(center, patch);
  const field = draw.values.get(key);
  const delta = renderDelta(center, pose);
  const matrix = delta.multiply(new DOMMatrix(field.args[2])).toFloat32Array();
  if (!matrix.every(Number.isFinite)) throw Error('无效的绘制变换');
  const values = new Map(draw.values);
  values.set(key, { ...field, args: [field.args[0], false, matrix] });
  return { ...draw, values, pose };
}

function outline(row, box, view) {
  const { min, max } = row.geometry;
  const matrix = row.projection.multiply(view).multiply(row.modelView);
  let x = 1,
    y = 1,
    right = -1,
    bottom = -1;
  for (let i = 0; i < 8; ++i) {
    const p = matrix.transformPoint({
      x: (i & 1 ? max : min)[0],
      y: (i & 2 ? max : min)[1],
      z: (i & 4 ? max : min)[2],
    });
    if (p.w <= 0) continue;
    x = Math.min(x, p.x / p.w);
    y = Math.min(y, -p.y / p.w);
    right = Math.max(right, p.x / p.w);
    bottom = Math.max(bottom, -p.y / p.w);
  }
  x = Math.max(-1, x);
  y = Math.max(-1, y);
  right = Math.min(1, right);
  bottom = Math.min(1, bottom);
  if (x >= right || y >= bottom) return;
  return {
    x: box.left + ((x + 1) * box.width) / 2,
    y: box.top + ((y + 1) * box.height) / 2,
    w: ((right - x) * box.width) / 2,
    h: ((bottom - y) * box.height) / 2,
  };
}

export function viewMatrix({ eye, target }) {
  const [x, y, z] = eye.map((n, i) => n - target[i]);
  const yaw = (Math.atan2(x, z) * 180) / Math.PI;
  const pitch = (Math.atan2(y, Math.hypot(x, z)) * 180) / Math.PI;
  return new DOMMatrix()
    .translate(...eye)
    .rotate(0, yaw, 0)
    .rotate(-pitch, 0, 0)
    .inverse();
}

function watch(gl, skip) {
  const canvas = gl.canvas;
  const names = new WeakMap(),
    values = new Map(),
    draws = [],
    rows = new Map();
  const buffers = new WeakMap(),
    bound = new Map();
  let current,
    program,
    key,
    mask = 0,
    invalid = false,
    unsupported = false,
    drawing = false,
    framebuffer;
  let view = new DOMMatrix(),
    captured = 0;
  let resources = 0,
    historical = null;
  let previewGeometry, previewRevision, original, transforms;
  function wrap(method, after) {
    const base = gl[method];
    if (!base) return;
    gl[method] = function (...args) {
      const result = Reflect.apply(base, this, args);
      if (!drawing) {
        try {
          after(args, result);
        } catch {
          unsupported = true;
        }
      }
      return result;
    };
  }
  if (!gl.getBufferSubData) {
    // WebGL 1 can't read buffers. Keep only a small bounded CPU shadow.
    wrap('bindBuffer', ([target, buffer]) => bound.set(target, buffer));
    wrap('bufferData', ([target, src]) => {
      const buffer = bound.get(target);
      if (!buffer) return;
      buffers.delete(buffer);
      if (
        !src.byteLength ||
        src.byteLength > MAX_BUFFER ||
        captured + src.byteLength > MAX_BUFFER * 2 ||
        skip(canvas)
      )
        return;
      captured += src.byteLength;
      const bytes = new Uint8Array(src.buffer || src, src.byteOffset || 0, src.byteLength).slice();
      buffers.set(buffer, new DataView(bytes.buffer));
    });
    wrap('bufferSubData', ([target]) => buffers.delete(bound.get(target)));
  }
  wrap('bindFramebuffer', ([target, value]) => {
    if (target !== gl.READ_FRAMEBUFFER) framebuffer = value;
    if (draws.length) invalid = true;
  });
  wrap('clear', ([bits]) => {
    if (!(bits & gl.COLOR_BUFFER_BIT)) {
      if (draws.length) invalid = true;
      return;
    }
    draws.length = 0;
    invalid = !!framebuffer;
    mask = bits;
  });
  wrap('useProgram', ([p]) => {
    if (draws.length && p !== current) invalid = true;
    current = p;
  });
  wrap('getUniformLocation', ([p, name], location) => {
    if (!location || skip(canvas) || unsupported) return;
    const uniform = normalize(name);
    if (projection(uniform) && !program) {
      program = p;
      key = uniform;
      activate();
    }
    names.set(location, uniform);
  });
  function activate() {
    for (const method of [
      'bindVertexArray',
      'vertexAttribPointer',
      'bindTexture',
      'viewport',
      'enable',
      'disable',
      'blendFunc',
      'depthMask',
      'clearColor',
      'bufferData',
      'bufferSubData',
      'deleteProgram',
      'deleteBuffer',
      'deleteTexture',
      'texImage2D',
      'texSubImage2D',
      'scissor',
      'depthFunc',
      'cullFace',
      'colorMask',
      'frontFace',
      'enableVertexAttribArray',
      'disableVertexAttribArray',
    ]) {
      wrap(method, () => {
        if (
          [
            'bufferData',
            'bufferSubData',
            'texImage2D',
            'texSubImage2D',
            'deleteTexture',
            'deleteBuffer',
            'deleteProgram',
            'bindVertexArray',
            'vertexAttribPointer',
            'bindTexture',
            'clearColor',
            'viewport',
          ].includes(method)
        )
          resources++;
        if (draws.length) invalid = true;
      });
    }
    for (const method of [
      'drawArraysInstanced',
      'drawElementsInstanced',
      'drawRangeElements',
      'blitFramebuffer',
      'beginTransformFeedback',
      'beginQuery',
    ])
      wrap(method, () => {
        invalid = true;
      });
    const methods = ['uniformMatrix2fv', 'uniformMatrix3fv', 'uniformMatrix4fv'];
    for (const family of ['f', 'i', 'ui'])
      for (let i = 1; i <= 4; ++i) methods.push('uniform' + i + family, 'uniform' + i + family + 'v');
    for (const method of methods)
      wrap(method, (args) => {
        if (unsupported || current !== program || !args[0]) return;
        const name = names.get(args[0]);
        if (!name || values.size > 64) {
          unsupported = true;
          return;
        }
        if (method.endsWith('v')) {
          const i = method.includes('Matrix') ? 2 : 1;
          if (args.length !== i + 1 || args[i].length > 64) {
            unsupported = true;
            return;
          }
          args[i] = Array.from(args[i]);
        }
        values.set(name, { method, args });
      });
    for (const method of ['drawArrays', 'drawElements'])
      wrap(method, (args) => {
        if (invalid || unsupported || !mask || skip(canvas)) return;
        const p = values.get(key);
        if (
          !canvas.isConnected ||
          current !== program ||
          draws.length >= 256 ||
          p?.method !== 'uniformMatrix4fv' ||
          p.args[2].length !== 16 ||
          !p.args[2].every(Number.isFinite) ||
          p.args[2][5] <= 0 ||
          Math.abs(p.args[2][11] + 1) > 1e-4 ||
          p.args[2][15] !== 0
        ) {
          invalid = true;
          return;
        }
        draws.push({ method, args, values: new Map(values) });
      });
  }
  const objects = {
    canvas,
    clear: () => rows.clear(),
    append(parent, nodes, limit, index = rows) {
      index.clear();
      try {
        const geometry = positionData(gl, program, buffers);
        if (!geometry) return;
        for (const [i, draw] of (historical || draws).entries()) {
          if (nodes.length >= limit) break;
          const shape = geometry(draw);
          if (!shape) continue;
          const name = 'WebGL 绘制项 ' + (i + 1),
            id = 'webgl:' + i;
          const localVisible = draw.pose?.localVisible !== false;
          const node = {
            id,
            name,
            kind: 'webgl-draw',
            parentId: parent.id,
            path: parent.path + '/' + name,
            components: ['WebGL', draw.method],
            visible: parent.visible && localVisible,
            localVisible,
            hiddenByParent: !parent.visible,
          };
          index.set(id, {
            node,
            transform: historical && transforms?.get(id),
            pose: draw.pose,
            modelView: modelView(draw.values),
            geometry: shape,
            projection: new DOMMatrix(draw.values.get(key).args[2]),
          });
          nodes.push(node);
        }
      } catch {
        /* Unavailable geometry can still be inspected as a canvas. */
      }
    },
    inspect(id, index = rows) {
      const row = index.get(id);
      if (!row) return;
      const rect = canvas.getBoundingClientRect();
      const bounds = row.node.visible ? outline(row, rect, view) : undefined;
      const result = { ...row.node, bounds };
      if (row.transform) {
        const { center, view: parent } = row.transform;
        const pose = row.pose || renderPose(center);
        const projection = parent ? row.projection.multiply(new DOMMatrix(parent)) : row.projection;
        Object.assign(result, renderDetails(pose, projection, rect));
        result.components = [...result.components, '渲染空间相对变换'];
      }
      return result;
    },
    pick(x, y, index = rows, layers) {
      if (!index.size) return;
      const rect = canvas.getBoundingClientRect();
      let selected = null;
      for (const [id, row] of index) {
        if (!row.node.visible) continue;
        const b = outline(row, rect, view);
        if (b && x >= b.x && y >= b.y && x <= b.x + b.w && y <= b.y + b.h) {
          selected = id;
          layers?.push(id);
        }
      }
      return selected;
    },
    pickAll(x, y, index = rows) {
      const layers = [];
      objects.pick(x, y, index, layers);
      // This adapter approximates hits by projected bounds in draw order.
      return layers.reverse();
    },
    historyReader() {
      // Keep recorded geometry out of the live inspector's lookup table.
      const index = new Map();
      const name = canvas.id ? 'canvas#' + canvas.id : 'canvas';
      const root = {
        id: 'webgl:canvas',
        name,
        path: name,
        kind: 'dom',
        components: ['canvas'],
        visible: true,
      };
      let current, nodes;
      function refresh() {
        if (current === historical) return;
        current = historical;
        nodes = [root];
        objects.append(root, nodes, 10000, index);
      }
      return {
        nodes() {
          refresh();
          return nodes;
        },
        inspect(id) {
          refresh();
          return id === root.id ? root : objects.inspect(id, index);
        },
        pick(x, y) {
          refresh();
          return objects.inspect(objects.pick(x, y, index), index) || null;
        },
        pickAll(x, y) {
          refresh();
          return limitHits(objects.pickAll(x, y, index)).map((id) => objects.inspect(id, index));
        },
      };
    },
  };
  const apply = (set, camera) => {
    for (const [k, { method, args }] of set) {
      if (k === key && camera)
        gl.uniformMatrix4fv(args[0], false, new DOMMatrix(args[2]).multiply(camera).toFloat32Array());
      else gl[method](...args);
    }
  };
  const driver = {
    canvas,
    objects,
    history: {
      capture() {
        if (invalid || unsupported || !draws.length || historical || framebuffer) return null;
        // Draw records already own immutable snapshots of their uniforms. No
        // GPU readback. A changed vertex/texture binding invalidates the path.
        let bytes = 128;
        for (const item of draws) {
          bytes += 128;
          for (const data of item.values.values()) bytes += 128 + (data.args.at(-1)?.length || 0) * 8;
        }
        return { state: { list: draws.slice(), resources, mask }, bytes };
      },
      preview(state, width, height, paused) {
        if (state.resources !== resources || !state.list.length) return;
        // Only consult geometry while paused. During play use the recorded
        // projection and model origin without synchronising with the GPU.
        if (paused && previewRevision !== resources) {
          previewGeometry = positionData(gl, program, buffers);
          previewRevision = resources;
        }
        const surface = new OffscreenCanvas(width, height),
          ctx = surface.getContext('2d');
        ctx.fillStyle = '#253448';
        ctx.fillRect(0, 0, width, height);
        const rect = { left: 0, top: 0, width, height },
          identity = new DOMMatrix();
        let count = 0;
        for (const draw of state.list) {
          const matrix = modelView(draw.values);
          const projection = new DOMMatrix(draw.values.get(key).args[2]);
          const shape = previewRevision === resources && previewGeometry?.(draw);
          const b = shape && outline({ geometry: shape, modelView: matrix, projection }, rect, identity);
          ctx.fillStyle = ['#6ebaba', '#ecb573', '#8caad4', '#ba90be'][count % 4];
          if (b) ctx.fillRect(b.x, b.y, b.w, b.h);
          else {
            const p = projection.multiply(matrix).transformPoint({ x: 0, y: 0, z: 0 });
            if (p.w <= 0 || Math.abs(p.x) > p.w || Math.abs(p.y) > p.w) continue;
            ctx.beginPath();
            ctx.arc(((p.x / p.w + 1) * width) / 2, ((1 - p.y / p.w) * height) / 2, 4, 0, 2 * Math.PI);
            ctx.fill();
          }
          count++;
        }
        if (count) return surface.transferToImageBitmap();
      },
      show(state) {
        if (state.resources !== resources || state.mask !== mask) return false;
        original = state;
        historical = original.list;
        transforms = new Map();
        for (const [i, draw] of historical.entries()) {
          const transform = drawTransform(draw.values);
          if (transform) transforms.set('webgl:' + i, { i, ...transform });
        }
        driver.draw(null);
        return true;
      },
      editableIds() {
        return transforms ? [...transforms.keys()] : [];
      },
      edit(edits) {
        if (!original || original.resources !== resources || original.mask !== mask || !Array.isArray(edits))
          return false;
        const next = original.list.slice();
        const previous = historical;
        try {
          for (const patch of edits) {
            const source = transforms.get(patch?.id);
            if (!source || next[source.i] !== original.list[source.i]) return false;
            next[source.i] = editDraw(next[source.i], source, patch);
          }
          historical = next;
          driver.draw(null);
          return true;
        } catch {
          if (historical !== previous) {
            historical = previous;
            try {
              driver.draw(null);
            } catch {
              // The game may have released its WebGL context while paused.
            }
          }
          return false;
        }
      },
      leave() {
        if (!historical) return;
        original = historical = transforms = null;
        driver.draw(null);
      },
    },
    read() {
      const depths = draws
        .map((d) => -modelView(d.values).m43)
        .filter((d) => d > 0)
        .sort((a, b) => a - b);
      const focal = draws[0].values.get(key).args[2][5];
      return {
        eye: [0, 0, 0],
        target: [0, 0, -(depths[depths.length >>> 1] || 5)],
        fov: (360 / Math.PI) * Math.atan(1 / focal),
      };
    },
    draw(camera) {
      if (
        unsupported ||
        invalid ||
        !draws.length ||
        gl.isContextLost() ||
        gl.getParameter(gl.CURRENT_PROGRAM) !== program ||
        gl.getParameter(gl.FRAMEBUFFER_BINDING)
      )
        throw Error('当前 WebGL 绘制状态已改变');
      view = camera ? viewMatrix(camera) : new DOMMatrix();
      drawing = true;
      try {
        gl.clear(mask);
        for (const draw of historical || draws) {
          if (draw.pose?.localVisible === false) continue;
          apply(draw.values, view);
          gl[draw.method](...draw.args);
        }
      } finally {
        try {
          apply(values);
        } finally {
          drawing = false;
        }
      }
    },
  };
  return () =>
    !unsupported && !invalid && draws.length && !framebuffer && canvas.isConnected && !skip(canvas)
      ? driver
      : null;
}

export function observeWebGL(three, internal) {
  const seen = new WeakSet(),
    cameras = [];
  const skip = (el) =>
    !!(
      internal?.has(el) ||
      three.has(el) ||
      window.cc?.director ||
      window.rv?.flow ||
      window.playableReviewCamera
    );
  const proto = HTMLCanvasElement.prototype;
  const original = proto.getContext;
  function getContext(kind, ...args) {
    const gl = Reflect.apply(original, this, [kind, ...args]);
    if (gl && /^(experimental-)?webgl2?$/i.test(kind) && !seen.has(gl) && !skip(this) && cameras.length < 4) {
      seen.add(gl);
      try {
        cameras.push(watch(gl, skip));
      } catch {
        /* Instrumentation is optional. */
      }
    }
    return gl;
  }
  try {
    proto.getContext = getContext;
  } catch {
    /* Locked browser API. */
  }
  return () => {
    for (const read of cameras) {
      const camera = read();
      if (camera) return camera;
    }
  };
}
