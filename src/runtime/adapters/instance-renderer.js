import { createLens, modelBounds, recoverProjection } from './instance-projection.js';
import { renderDelta } from './render-transform.js';

// Independent WebGL2 replica. All programs, buffers and framebuffer bindings
// below belong to the editor. Game-side resources are never bound for drawing.
const ids = `#version 300 es
precision highp float;
flat in highp int prwInstance;
out vec4 key;
void main(){
  key = vec4(float(prwInstance & 255),float((prwInstance >> 8) & 255),0.,255.) / 255.;
}`;

// For a through pick, align the queried pixel of each instance with its own
// texel. Keep the original depth and pixel scale. The depth test then finds
// the nearest surface of *each* instance in one pass, even behind other ones.
// The capture limit is 10,000 instances, with one-based keys.
const layerVertex = `
  vec2 slot = vec2(prwInstance % 128, prwInstance / 128);
  gl_Position.xy = ((gl_Position.xy + gl_Position.ww) * prwSample.xy +
    2. * (slot - prwSample.zw) * gl_Position.w) / 128. - gl_Position.ww;`;

const layerDepths = `#version 300 es
precision highp float;
precision highp int;
flat in highp int prwInstance;
uniform bool prwLinearDepth;
out vec4 key;
void main(){
  ivec2 slot = ivec2(prwInstance % 128, prwInstance / 128);
  if (ivec2(gl_FragCoord.xy) != slot) discard;
  // The observer has a common projection. Keep its linear depth so closely
  // spaced surfaces at a distance do not collapse into the same depth bin.
  float depth = prwLinearDepth ? gl_FragCoord.z / gl_FragCoord.w : gl_FragCoord.z;
  int z = floatBitsToInt(depth) + 1;
  key = vec4(z & 255, (z >> 8) & 255, (z >> 16) & 255, z >> 24) / 255.;
}`;

// Editing is an optional variant of the independent historical shader. One
// lookup per instance key keeps gl_InstanceID and all original attributes
// intact, including custom packed matrices, animation and shared divisors.
const applyEdit = `
  ivec2 at = ivec2((prwInstance % 128) * 5, prwInstance / 128);
  float mode = texelFetch(prwEdits, at, 0).x;
  if(mode < 0.){
    gl_Position = vec4(2.,0.,0.,1.);
    return;
  }
  if(mode > 0.){
    gl_Position = mat4(
      texelFetch(prwEdits, at + ivec2(1,0), 0),
      texelFetch(prwEdits, at + ivec2(2,0), 0),
      texelFetch(prwEdits, at + ivec2(3,0), 0),
      texelFetch(prwEdits, at + ivec2(4,0), 0)
    ) * gl_Position;
  }`;

function observerVertex(source, edited, layers) {
  const pattern = /\bvoid\s+main\s*\(\s*(?:void\s*)?\)\s*\{/;
  if (!pattern.test(source)) throw Error('无法识别顶点着色器的入口');
  return (
    source.replace(pattern, 'void prwSource(){') +
    `
uniform highp mat4 prwObserver;
uniform highp int prwBase;
${layers ? 'uniform highp vec4 prwSample;' : ''}
${edited ? 'uniform highp sampler2D prwEdits;' : ''}
flat out highp int prwInstance;
out highp vec4 prwOriginal;
void main(){
  prwSource();
  prwOriginal=gl_Position;
  prwInstance=prwBase+gl_InstanceID;
  ${edited ? applyEdit : ''}
  gl_Position=prwObserver*gl_Position;
  ${layers ? layerVertex : ''}
}`
  );
}

function link(gl, resources, batch, picking, edited) {
  const program = resources('Program');
  const layers = picking === 'layers';
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, observerVertex(batch.vertex, edited, layers)],
    [gl.FRAGMENT_SHADER, layers ? layerDepths : picking ? ids : batch.fragment],
  ]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  const used = new Set();
  for (const attr of batch.attributes)
    if (!used.has(attr.name)) {
      gl.bindAttribLocation(program, attr.location, attr.name);
      used.add(attr.name);
    }
  if (!picking) gl.transformFeedbackVaryings(program, ['prwOriginal'], gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error('当前着色器无法在独立视图里重建');
  return {
    program,
    sample: layers && gl.getUniformLocation(program, 'prwSample'),
    linear: layers && gl.getUniformLocation(program, 'prwLinearDepth'),
    edits: edited && gl.getUniformLocation(program, 'prwEdits'),
    observer: gl.getUniformLocation(program, 'prwObserver'),
    base: gl.getUniformLocation(program, 'prwBase'),
    uniforms: batch.uniforms.map((u) => gl.getUniformLocation(program, u.name)),
  };
}

function use(gl, shader, matrix, first, uniforms) {
  gl.useProgram(shader.program);
  for (let i = 0; i < uniforms.length; i++) {
    const loc = shader.uniforms[i];
    if (!loc) continue;
    const { type, value } = uniforms[i];
    let matched = false;
    for (const [base, vec2, kind] of [
      [gl.FLOAT, gl.FLOAT_VEC2, 'f'],
      [gl.INT, gl.INT_VEC2, 'i'],
      [gl.BOOL, gl.BOOL_VEC2, 'i'],
      [gl.UNSIGNED_INT, gl.UNSIGNED_INT_VEC2, 'ui'],
    ]) {
      if (type === base) gl['uniform1' + kind](loc, value);
      else if (type >= vec2 && type <= vec2 + 2) gl['uniform' + (type - vec2 + 2) + kind + 'v'](loc, value);
      else continue;
      matched = true;
      break;
    }
    if (matched) continue;
    for (const dim of ['2', '3', '4', '2x3', '2x4', '3x2', '3x4', '4x2', '4x3'])
      if (type === gl['FLOAT_MAT' + dim]) {
        gl['uniformMatrix' + dim + 'fv'](loc, false, value);
        matched = true;
        break;
      }
    if (!matched) throw Error('实例材质依赖未捕获的纹理或外部数据');
  }
  gl.uniformMatrix4fv(shader.observer, false, matrix.toFloat32Array());
  if (shader.base) gl.uniform1i(shader.base, first);
  if (shader.edits) gl.uniform1i(shader.edits, 0);
}

function prepareGeometry(gl, batch, resources, upload) {
  const vao = resources('VertexArray');
  gl.bindVertexArray(vao);
  function bind(a) {
    upload(a.data, gl.ARRAY_BUFFER);
    if (a.integer) gl.vertexAttribIPointer(a.location, a.size, a.type, a.stride, a.offset);
    else gl.vertexAttribPointer(a.location, a.size, a.type, a.normalized, a.stride, a.offset);
    gl.enableVertexAttribArray(a.location);
    gl.vertexAttribDivisor(a.location, a.divisor);
  }
  batch.attributes.forEach(bind);
  let first = batch.first,
    count = batch.count;
  if (batch.indices) {
    upload(batch.indices, gl.ELEMENT_ARRAY_BUFFER);
    const ArrayType =
      batch.indexType === gl.UNSIGNED_INT
        ? Uint32Array
        : batch.indexType === gl.UNSIGNED_SHORT
          ? Uint16Array
          : Uint8Array;
    const indices = new ArrayType(batch.indices.buffer, batch.indices.byteOffset + batch.offset, batch.count);
    const restart = 2 ** (ArrayType.BYTES_PER_ELEMENT * 8) - 1;
    let end = -1;
    first = Infinity;
    for (const v of indices)
      if (v !== restart) {
        first = Math.min(first, v);
        end = Math.max(end, v);
      }
    count = end - first + 1;
  }
  return { vao, first, count, bind };
}

// Transform feedback gives us the position *after* all game vertex animation,
// rotations and packed instance transformations. Query a basis to calibrate
// depth, then read a bounded set of actual vertices for the orbit targets.
function measure(gl, canvas, frame, batch, geometry, buffer, probe) {
  function positions(first, count, instances) {
    const result = new Float32Array(count * instances * 4);
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, buffer);
    gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, result.byteLength, gl.STREAM_READ);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, buffer);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArraysInstanced(gl.POINTS, first, count, instances);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, result);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    return result;
  }
  let projection;
  // No name assumptions. Probe vertex inputs with a single mesh instance
  // and all other attributes fixed. Normals and colours have zero derivative.
  for (const attr of batch.attributes) {
    if (attr.divisor || attr.integer || attr.size < 3) continue;
    gl.bindBuffer(gl.ARRAY_BUFFER, probe);
    const basis = new Float32Array(16);
    for (let i = 0; i < 4; i++) {
      gl.vertexAttribPointer(attr.location, 4, gl.FLOAT, false, 0, i * 16);
      basis.set(positions(0, 1, 1), i * 4);
    }
    geometry.bind(attr);
    projection = recoverProjection(canvas, frame, batch, basis);
    if (projection) break;
  }
  if (!projection) throw Error('未识别到可旋转的三维投影');
  const n = Math.min(geometry.count, Math.floor(800000 / batch.instances));
  if (!(n > 0)) throw Error('没有可检查的顶点');
  const models = modelBounds(projection, positions(geometry.first, n, batch.instances), n);
  return { models, projection };
}

// For history we already have the original clip-space position. Map it to
// the exact recorded rectangle, retaining Z/W for depth and perspective.
export function historyProjection(frame, viewport) {
  const r = frame.layout,
    [x, y, w, h] = viewport;
  return new DOMMatrix()
    .translate(-1, 1)
    .scale(2 / (r.viewportWidth || innerWidth), -2 / (r.viewportHeight || innerHeight))
    .translate(r.x, r.y)
    .scale(r.width / r.sourceWidth, r.height / r.sourceHeight)
    .multiply(frame.matrix)
    .translate(x + w / 2, frame.height - y - h / 2)
    .scale(w / 2, -h / 2);
}

// Five texels per key: mode (0 original, -1 hidden, 1 transformed) followed by
// four columns of the clip-space delta. Keys are one-based across batches.
export function editTexture(count, changes) {
  const data = new Float32Array(128 * 20 * Math.ceil((count + 1) / 128));
  for (const [key, { localVisible, matrix }] of changes) {
    if (!Number.isSafeInteger(key) || key < 1 || key > count) throw Error('未知历史实例');
    const at = key * 20;
    if (!localVisible) data[at] = -1;
    else if (matrix) {
      if (matrix.length !== 16 || !matrix.every(Number.isFinite)) throw Error('无效的实例变换');
      data[at] = 1;
      data.set(matrix, at + 4);
    }
  }
  return data;
}

export function createInstanceRenderer(gl, canvas, frame, resources, programs, size) {
  const buffers = new Map();
  let feedback, probe;
  function ensureProbe() {
    if (feedback) return;
    feedback = resources('Buffer');
    probe = resources('Buffer');
    gl.bindBuffer(gl.ARRAY_BUFFER, probe);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]),
      gl.STATIC_DRAW,
    );
  }
  function upload(data, target) {
    if (buffers.has(data)) return gl.bindBuffer(target, buffers.get(data));
    const buffer = resources('Buffer');
    buffers.set(data, buffer);
    gl.bindBuffer(target, buffer);
    gl.bufferData(target, data, gl.STATIC_DRAW);
  }
  const models = [],
    draws = [];
  let base = 1;
  for (const batch of frame.batches) {
    const geometry = prepareGeometry(gl, batch, resources, upload);
    const signature =
      programs &&
      [
        batch.vertex,
        batch.fragment,
        batch.attributes.map((a) => a.name + ':' + a.location).join(','),
        batch.uniforms.map((u) => u.name + ':' + u.type).join(','),
      ].join('\0');
    function shaders(edited) {
      const key = edited ? 'edited\0' + signature : signature;
      let pair = programs?.get(key);
      if (!pair) {
        pair = {
          color: link(gl, resources, batch, false, edited),
          pick: link(gl, resources, batch, true, edited),
        };
        programs?.set(key, pair);
      }
      return pair;
    }
    const normal = shaders(false);
    let projection;
    if (frame.layout) {
      projection = { screen: historyProjection(frame, batch.viewport) };
    } else {
      ensureProbe();
      use(gl, normal.color, new DOMMatrix(), base, batch.uniforms);
      const result = measure(gl, canvas, frame, batch, geometry, feedback, probe);
      models.push(...result.models);
      projection = result.projection;
    }
    draws.push({ batch, base, geometry, normal, shaders, projection });
    base += batch.instances;
  }
  // The historical pass checks GL errors after its draw. Do not force a
  // second synchronous validation just before submitting that same geometry.
  if (!draws.length || (!frame.layout && gl.getError() !== gl.NO_ERROR))
    throw Error('无法还原当前模型的渲染数据');
  const lens = frame.layout
    ? null
    : createLens(
        draws[0].projection,
        models.map((m) => m.center),
      );
  let framebuffer, pixels, depthPixels, width, height;
  function target() {
    if (!framebuffer) {
      framebuffer = resources('Framebuffer');
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      for (const [point, type] of [
        [gl.COLOR_ATTACHMENT0, gl.RGBA8],
        [gl.DEPTH_ATTACHMENT, gl.DEPTH_COMPONENT24],
      ]) {
        const buffer = resources('Renderbuffer');
        gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
        gl.renderbufferStorage(gl.RENDERBUFFER, type, Math.max(128, width), Math.max(128, height));
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, point, gl.RENDERBUFFER, buffer);
      }
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        throw Error('无法初始化模型点选缓冲区');
    }
    return framebuffer;
  }
  const scale = Math.min(2, 1600 / Math.max(innerWidth, innerHeight));
  width = size?.width || Math.max(1, Math.round(innerWidth * scale));
  height = size?.height || Math.max(1, Math.round(innerHeight * scale));
  if (gl.canvas.width !== width) gl.canvas.width = width;
  if (gl.canvas.height !== height) gl.canvas.height = height;
  // Seeking and playing never probe the GPU. Calibrate a draw only when one
  // of its instances is inspected, and reuse the result for the whole gesture.
  function model(key) {
    if (!frame.layout || size) return;
    const draw = draws.find((d) => key >= d.base && key < d.base + d.batch.instances);
    if (!draw) return;
    if (!draw.measured) {
      draw.measured = true;
      try {
        ensureProbe();
        gl.bindVertexArray(draw.geometry.vao);
        use(gl, draw.normal.color, new DOMMatrix(), draw.base, draw.batch.uniforms);
        const result = measure(gl, canvas, frame, draw.batch, draw.geometry, feedback, probe);
        const space = result.projection.screen;
        const inverse = space.inverse();
        if (gl.getError() !== gl.NO_ERROR || !inverse.toFloat32Array().every(Number.isFinite)) return;
        draw.space = {
          projection: draw.projection.screen.multiply(inverse),
          models: result.models,
          matrix: (center, pose) =>
            inverse.multiply(renderDelta(center, pose)).multiply(space).toFloat32Array(),
        };
      } catch {
        // An unknown projection can still be isolated, picked and hidden.
        return;
      }
    }
    const center = draw.space?.models[key - draw.base]?.center;
    if (center?.every(Number.isFinite)) return { center, ...draw.space };
  }
  let texture,
    edited = false;
  function edit(changes) {
    if (!frame.layout || size) throw Error('仅可调整历史实例');
    if (changes.size) {
      const pixels = editTexture(base - 1, changes);
      for (const draw of draws) draw.edited ||= draw.shaders(true);
      texture ||= resources('Texture');
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA32F,
        640,
        pixels.length / (640 * 4),
        0,
        gl.RGBA,
        gl.FLOAT,
        pixels,
      );
    }
    edited = changes.size > 0;
  }
  function render(view, picking = false, sample) {
    const matrix = lens?.matrix(view || lens.initial);
    gl.bindFramebuffer(gl.FRAMEBUFFER, picking ? target() : null);
    gl.viewport(0, 0, sample ? 128 : width, sample ? 128 : height);
    if (picking) gl.clearColor(0, 0, 0, 0);
    else gl.clearColor(0.101, 0.125, 0.168, 1);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT);
    for (const draw of draws) {
      const { batch: b, base, geometry, projection } = draw;
      gl.bindVertexArray(geometry.vao);
      if (b.cullFace) {
        gl.enable(gl.CULL_FACE);
        gl.cullFace(b.cullFace);
        gl.frontFace(b.frontFace);
      } else gl.disable(gl.CULL_FACE);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(b.depthTest ? b.depthFunc : gl.LESS);
      gl.depthMask(true);
      const shaders = edited ? draw.edited : draw.normal;
      const shader = sample
        ? (shaders.layers ||= link(gl, resources, b, 'layers', edited))
        : picking ? shaders.pick : shaders.color;
      use(
        gl,
        shader,
        matrix ? matrix.multiply(projection.screen) : projection.screen,
        base,
        b.uniforms,
      );
      if (sample) {
        gl.uniform4f(shader.sample, width, height, sample.x, sample.y);
        gl.uniform1i(shader.linear, lens ? 1 : 0);
      }
      if (b.indices) gl.drawElementsInstanced(b.mode, b.count, b.indexType, b.offset, b.instances);
      else gl.drawArraysInstanced(b.mode, b.first, b.count, b.instances);
    }
    if (sample) {
      const h = Math.ceil(base / 128);
      depthPixels ||= new Uint8Array(128 * h * 4);
      gl.readPixels(0, 0, 128, h, gl.RGBA, gl.UNSIGNED_BYTE, depthPixels);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const hits = [];
      for (let key = 1; key < base; key++) {
        const i = key * 4;
        // Positive IEEE float bit patterns sort numerically. The shader's +1
        // distinguishes near-plane hits from empty (zero) texels.
        const depth =
          depthPixels[i] |
          (depthPixels[i + 1] << 8) |
          (depthPixels[i + 2] << 16) |
          (depthPixels[i + 3] << 24);
        if (depth) hits.push({ key, depth });
      }
      return hits.sort((a, b) => a.depth - b.depth).map((hit) => hit.key);
    }
    if (picking) {
      pixels ||= new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return pixels;
    }
  }
  return { render, models, initial: lens?.initial, width, height, model, edit, count: base - 1 };
}
