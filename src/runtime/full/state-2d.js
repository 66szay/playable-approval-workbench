// Per-game drawing state. Never retain a live DOM subtree. Embedded raster
// assets and small mixed-renderer layers stay local to the sandbox.
import { attachment2D, preview2D } from './state-2d-preview.js';
import { elementIds, lastDraw } from './state-2d-ids.js';
import { createPresentationEdits } from './state-2d-edit.js';
import { createStyleCache } from './style-cache.js';
import { liveLayer } from '../recording-surface.js';

const MAX_BYTES = 128 * 1024;
const MAX_OPERATIONS = 512;
const MAX_PIXELS = 8 * 1024 * 1024;
const unsupportedState = new Error('此画面需要其他回放方式');
const unsupported = () => {
  throw unsupportedState;
};
const paths = [
  'arc',
  'arcTo',
  'bezierCurveTo',
  'closePath',
  'ellipse',
  'lineTo',
  'moveTo',
  'quadraticCurveTo',
  'rect',
  'roundRect',
];
const paints = [
  'clearRect',
  'fillRect',
  'strokeRect',
  'fillText',
  'strokeText',
  'drawImage',
  'stroke',
  'fill',
];
const common = [
  'globalAlpha',
  'globalCompositeOperation',
  'shadowBlur',
  'shadowColor',
  'shadowOffsetX',
  'shadowOffsetY',
  'filter',
];
const stroke = ['strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'miterLimit', 'lineDashOffset'];
const font = [
  'font',
  'textAlign',
  'textBaseline',
  'direction',
  'letterSpacing',
  'wordSpacing',
  'fontKerning',
  'fontStretch',
  'fontVariantCaps',
  'textRendering',
];

// Use the original decoded image only while it is unchanged. Do not import
// canvas, video or mutable pixel sources into a second recording pipeline.
function staticImages() {
  const images = new WeakMap();
  function save(image) {
    if (
      !(image instanceof HTMLImageElement) ||
      !image.complete ||
      !image.naturalWidth ||
      !/^(data:image\/(png|jpeg|webp)[;,]|blob:)/i.test(image.currentSrc)
    )
      unsupported();
    let record = images.get(image);
    if (record?.url !== image.currentSrc) {
      record = { url: image.currentSrc, ref: new WeakRef(image) };
      images.set(image, record);
    }
    return record.ref;
  }
  function load(ref) {
    const image = ref.deref();
    if (!image || save(image) !== ref) unsupported();
    return image;
  }
  return { save, load };
}

function transform(ctx) {
  const { a, b, c, d, e, f } = ctx.getTransform();
  return [a, b, c, d, e, f];
}

function styleOf(ctx, method) {
  const style = {};
  function copy(keys) {
    for (const key of keys) {
      const value = ctx[key];
      if (value === undefined) continue;
      if (
        !(typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) ||
        (typeof value === 'string' && (value.length > 512 || /url\(/i.test(value)))
      )
        unsupported();
      style[key] = value;
    }
  }
  if (method !== 'clearRect') {
    copy(common);
    if (method === 'drawImage') copy(['imageSmoothingEnabled', 'imageSmoothingQuality']);
    else copy(method.startsWith('stroke') ? stroke : ['fillStyle']);
    if (method.endsWith('Text')) copy(font);
  }
  return style;
}

function commands(enabled, images) {
  const states = new WeakMap();
  const detached = new WeakSet();
  const proto = window.CanvasRenderingContext2D?.prototype;
  if (!proto) return () => null;
  function empty(el, ctx) {
    return {
      width: el.width,
      height: el.height,
      ops: [],
      bytes: 0,
      path: [],
      depth: 0,
      clip: null,
      alpha: ctx.getContextAttributes?.()?.alpha ?? true,
      invalid: detached.delete(el),
    };
  }
  function observe(ctx, key, args) {
    const el = ctx.canvas;
    let s = states.get(el);
    if (!el.isConnected || el.getRootNode() !== document) {
      if (s) states.delete(el);
      detached.add(el);
      return;
    }
    if (!s || s.width !== el.width || s.height !== el.height || key === 'reset') {
      s = empty(el, ctx);
      states.set(el, s);
    }
    if (key === 'reset') {
      s.invalid = false;
      return;
    }
    if (key === 'save') {
      s.depth++;
      return;
    }
    if (key === 'restore') {
      if (s.depth && s.depth-- === s.clip) s.clip = null;
      return;
    }
    if (key === 'clip') {
      s.clip ??= s.depth;
      return;
    }
    if (key === 'beginPath') {
      s.path = [];
      return;
    }
    if (!enabled()) {
      s.invalid = true;
      s.path = null;
      return;
    }
    if (paths.includes(key)) {
      if (
        !s.path ||
        s.path.length >= 128 ||
        args.length > 8 ||
        !args.every((v) => Number.isFinite(v) || typeof v === 'boolean')
      )
        s.path = null;
      else s.path.push({ key, args, matrix: transform(ctx) });
      return;
    }
    if (s.clip !== null || !paints.includes(key)) {
      s.invalid = true;
      return;
    }
    const clearing =
      key === 'clearRect' ||
      (key === 'fillRect' &&
        /^#[0-9a-f]{6}$/i.test(ctx.fillStyle) &&
        ctx.globalAlpha === 1 &&
        ctx.globalCompositeOperation === 'source-over' &&
        (!ctx.filter || ctx.filter === 'none'));
    if (s.invalid && !clearing) return;
    const matrix = transform(ctx);
    const opaque = clearing && matrix[1] === 0 && matrix[2] === 0 && matrix[0] > 0 && matrix[3] > 0;
    if (opaque && args.length === 4 && args.every(Number.isFinite)) {
      const [x, y, w, h] = args;
      const left = x * matrix[0] + matrix[4],
        top = y * matrix[3] + matrix[5];
      if (left <= 0 && top <= 0 && left + w * matrix[0] >= el.width && top + h * matrix[3] >= el.height) {
        s.ops = [];
        s.bytes = 0;
        s.invalid = false;
        if (key === 'clearRect') return;
      }
    }
    if (s.invalid) return;
    if (s.ops.length >= MAX_OPERATIONS || args.length > 9) unsupported();
    const command = { key, args, matrix, style: styleOf(ctx, key) };
    // The full adapter's draw observer runs synchronously inside our wrapper.
    // Each hit is immutable and carries its own original canvas pixel bounds.
    const hit = lastDraw.get(ctx);
    if (hit?.method === key) command.hit = hit;
    if (key === 'drawImage') {
      command.image = images.save(args[0]);
      command.args = args.slice(1);
    }
    if (key === 'stroke' || key === 'fill') {
      if (!s.path) unsupported();
      command.path = s.path.slice();
    }
    if (key.startsWith('stroke')) {
      command.dash = ctx.getLineDash();
      if (command.dash.length > 128) unsupported();
    }
    if (!command.args.every((v) => Number.isFinite(v) || (typeof v === 'string' && v.length <= 1024)))
      unsupported();
    const prev = s.ops.at(-1);
    // A HUD often repaints a single opaque strip without a clear.
    if (
      opaque &&
      prev?.key === key &&
      matrix.every((v, i) => v === prev.matrix[i]) &&
      args.every((v, i) => v === prev.args[i]) &&
      command.style.shadowColor === 'rgba(0, 0, 0, 0)' &&
      prev.style.shadowColor === command.style.shadowColor
    ) {
      s.bytes -= prev.bytes;
      s.ops.pop();
    }
    // Account for numeric arguments and the fixed drawing fields without
    // serializing every single operation on the game's animation hot path.
    command.bytes =
      336 + command.args.length * 8 + (command.dash?.length || 0) * 8 + (command.path?.length || 0) * 192;
    if (command.hit) command.bytes += 112 + 2 * command.hit.name.length;
    for (const v of command.args) if (typeof v === 'string') command.bytes += v.length * 2;
    for (const k in command.style) {
      const v = command.style[k];
      command.bytes += typeof v === 'string' ? v.length * 2 + 16 : 16;
    }
    if ((s.bytes += command.bytes) > MAX_BYTES) unsupported();
    s.ops.push(command);
  }

  // Install before the game starts. The target of show() is built detached,
  // outside the observed document and before its insertion into a shadow root.
  const methods = [
    ...paths,
    ...paints,
    'reset',
    'save',
    'restore',
    'clip',
    'beginPath',
    'putImageData',
    'drawFocusIfNeeded',
  ];
  let ready = true;
  for (const key of methods) {
    const original = proto[key];
    if (typeof original !== 'function') continue;
    try {
      proto[key] = function (...args) {
        const value = Reflect.apply(original, this, args);
        try {
          observe(this, key, args);
        } catch {
          const s = states.get(this.canvas);
          if (s) s.invalid = true;
        }
        return value;
      };
    } catch {
      ready = false;
    }
  }
  // Assigning the same dimensions also resets a canvas.
  for (const key of ['width', 'height']) {
    const owner = HTMLCanvasElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    if (!descriptor?.set) continue;
    try {
      Object.defineProperty(owner, key, {
        ...descriptor,
        set(value) {
          descriptor.set.call(this, value);
          states.delete(this);
          detached.delete(this);
        },
      });
    } catch {
      ready = false;
    }
  }
  return (el) => {
    const s = states.get(el);
    if (!ready || !s || s.invalid || s.width !== el.width || s.height !== el.height) return null;
    return { width: s.width, height: s.height, alpha: s.alpha, ops: s.ops.slice(), bytes: s.bytes };
  };
}

function paint(canvas, data, images, width = data.width, height = data.height, edits) {
  // Check weak image handles before clearing a currently displayed canvas.
  if (edits) for (const op of data.ops) if (op.image) images.load(op.image);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: data.alpha });
  if (!ctx) unsupported();
  const sx = width / data.width,
    sy = height / data.height;
  function apply([a, b, c, d, e, f], edit) {
    if (!edit) return ctx.setTransform(a * sx, b * sy, c * sx, d * sy, e * sx, f * sy);
    ctx.setTransform(...edit);
    ctx.transform(a, b, c, d, e, f);
  }
  for (const op of data.ops) {
    const edit = op.hit && edits?.get(op.hit.id);
    if (edit === null) continue;
    if (op.path) {
      ctx.beginPath();
      for (const step of op.path) {
        apply(step.matrix, edit);
        ctx[step.key](...step.args);
      }
    }
    apply(op.matrix, edit);
    Object.assign(ctx, op.style);
    if (op.dash) ctx.setLineDash(op.dash);
    if (op.image) ctx.drawImage(images.load(op.image), ...op.args);
    else ctx[op.key](...op.args);
  }
}

// Rebuild presentation properties only, never markup, handlers or form values.
const properties = (
  'display position top right bottom left width height boxSizing ' +
  'marginTop marginRight marginBottom marginLeft paddingTop paddingRight paddingBottom paddingLeft ' +
  'overflow zIndex opacity visibility transform transformOrigin translate rotate scale ' +
  'borderTop borderBottom borderLeft borderRight borderRadius boxShadow ' +
  'backgroundColor backgroundImage backgroundSize backgroundPosition backgroundRepeat backgroundBlendMode ' +
  'color fontFamily fontWeight fontStyle fontSize lineHeight letterSpacing textAlign textShadow ' +
  'whiteSpace wordBreak textTransform direction writingMode verticalAlign objectFit objectPosition ' +
  'flexDirection flexWrap alignContent alignItems justifyContent justifyItems alignSelf justifySelf ' +
  'order gridTemplateColumns gridTemplateRows gridColumn gridRow gap filter mixBlendMode ' +
  'flexGrow flexShrink flexBasis isolation appearance clipPath maskImage maskPosition maskSize ' +
  'maskComposite maskRepeat maskMode maskOrigin maskClip backgroundAttachment backgroundClip ' +
  'backgroundOrigin transformBox transformStyle perspective perspectiveOrigin'
).split(' ');
const baseline = {
  position: 'static',
  top: 'auto',
  right: 'auto',
  bottom: 'auto',
  left: 'auto',
  overflow: 'visible',
  zIndex: 'auto',
  opacity: '1',
  transform: 'none',
  translate: 'none',
  rotate: 'none',
  scale: 'none',
  borderRadius: '0px',
  boxShadow: 'none',
  backgroundImage: 'none',
  backgroundBlendMode: 'normal',
  filter: 'none',
  mixBlendMode: 'normal',
  order: '0',
  flexDirection: 'row',
  flexWrap: 'nowrap',
  gridColumn: 'auto',
  gridRow: 'auto',
  gridTemplateRows: 'none',
  gridTemplateColumns: 'none',
  gap: 'normal',
  alignContent: 'normal',
  alignItems: 'normal',
  justifyContent: 'normal',
  justifyItems: 'normal',
  alignSelf: 'auto',
  justifySelf: 'auto',
  flexGrow: '0',
  flexShrink: '1',
  flexBasis: 'auto',
  isolation: 'auto',
  appearance: 'none',
  clipPath: 'none',
  maskImage: 'none',
  maskPosition: '0% 0%',
  maskSize: 'auto',
  maskRepeat: 'repeat',
  maskComposite: 'add',
  maskMode: 'match-source',
  maskOrigin: 'border-box',
  maskClip: 'border-box',
  backgroundAttachment: 'scroll',
  backgroundClip: 'border-box',
  backgroundOrigin: 'padding-box',
  transformBox: 'view-box',
  transformStyle: 'flat',
  perspective: 'none',
};

// SVG is rebuilt from inert geometry, never from serialized markup. Keep a
// separate budget so a decorative icon cannot crowd out the rest of a HUD.
const svgNamespace = 'http://www.w3.org/2000/svg';
const svgGeometry = {
  svg: ['viewBox', 'preserveAspectRatio', 'x', 'y', 'width', 'height'],
  g: [],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  line: ['x1', 'x2', 'y1', 'y2'],
  polygon: ['points'],
  polyline: ['points'],
  path: ['d'],
  text: ['x', 'y', 'dx', 'dy', 'rotate'],
  tspan: ['x', 'y', 'dx', 'dy', 'rotate'],
};
const svgPaint = (
  'color fill fillOpacity fillRule stroke strokeWidth strokeOpacity strokeLinecap strokeLinejoin ' +
  'strokeMiterlimit strokeDasharray strokeDashoffset paintOrder shapeRendering textAnchor ' +
  'fontFamily fontSize fontWeight fontStyle letterSpacing whiteSpace visibility'
).split(' ');
const svgLocal = [
  'opacity',
  'transform',
  'transformOrigin',
  'transformBox',
  'vectorEffect',
  'dominantBaseline',
];
const resource = /url\(|image-set\(|paint\(/i;
const svgSkip = new Set(['script', 'style', 'title', 'desc', 'metadata', 'defs', 'symbol']);

function captureSvg(root, style, budget) {
  const omit = () => {
    budget.approximate = true;
  };
  function copy(el, parentCss, depth) {
    if (depth > 24 || ++budget.visited > 192 || budget.bytes > 48 * 1024) return omit();
    if (el.nodeType !== 1 || el.namespaceURI !== svgNamespace || svgSkip.has(el.localName)) return;
    const css = getComputedStyle(el);
    if (css.display === 'none') return;
    const tag = el.localName;
    if (!Object.hasOwn(svgGeometry, tag) || el.isContentEditable || el.matches('[role=textbox]'))
      return omit();
    const row = { svg: true, tag, attrs: {}, style: depth ? {} : style, children: [] };
    if (elementIds.has(el)) row.id = elementIds.get(el);
    budget.bytes += 160;
    for (const name of svgGeometry[tag]) {
      const value = el.getAttribute(name);
      if (!value) continue;
      if (value.length > 8192 || !/^[a-z0-9.,%\s+-]+$/i.test(value)) return omit();
      row.attrs[name] = value;
      budget.bytes += 24 + value.length * 2;
    }
    for (const key of ['clipPath', 'maskImage', 'filter', 'markerStart', 'markerMid', 'markerEnd'])
      if (css[key] && css[key] !== 'none') omit();
    function save(key) {
      const value = css[key];
      if (!value || value.length > 512 || resource.test(value)) {
        if (value) omit();
        return;
      }
      row.style[key] = value;
      budget.bytes += 24 + value.length * 2;
    }
    for (const key of svgPaint) if (css[key] !== parentCss?.[key]) save(key);
    for (const key of svgLocal) {
      if (key === 'transformOrigin' && css.transform === 'none') continue;
      if (css[key] !== baseline[key] && !['auto', 'none', 'view-box'].includes(css[key])) save(key);
    }
    if (budget.bytes > 48 * 1024) return omit();
    const text = tag === 'text' || tag === 'tspan';
    if (tag !== 'svg' && tag !== 'g' && !text) budget.drawn = true;
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (budget.visited >= 192 || budget.bytes >= 48 * 1024) {
        omit();
        break;
      }
      if (child.nodeType === 3 && text) {
        if (child.length > 1024) {
          omit();
          continue;
        }
        row.children.push(child.data);
        budget.bytes += 16 + child.length * 2;
        if (child.data.trim()) budget.drawn = true;
      } else {
        const item = copy(child, css, depth + 1);
        if (item) row.children.push(item);
      }
    }
    return row;
  }
  return copy(root, null, 0);
}

// Only the browser's canonical serialization of inline bitmap URLs is
// accepted. No fetched URLs, HTML, executable stylesheets or SVG documents.
// CSSOM separates layers AND color stops with commas. Consume complete layers
// from left to right. Gradients admit only literal values and RGB functions.
const rasterLayer = /url\("data:image\/(?:png|jpeg|webp|gif|avif);base64,[a-z0-9+/=]+"\)/iy;
const gradientLayer = /(?:repeating-)?(?:linear|radial|conic)-gradient\((?:[a-z0-9.,% +\-]|rgba?\([0-9.,% +\-]+\))+\)/iy;
function inlineBackground(value) {
  let offset = 0, layers = 0, raster = false;
  while (offset < value.length && ++layers <= 64) {
    rasterLayer.lastIndex = offset;
    if (rasterLayer.test(value)) {
      raster = true;
      offset = rasterLayer.lastIndex;
    } else {
      gradientLayer.lastIndex = offset;
      if (!gradientLayer.test(value) || gradientLayer.lastIndex - offset > 1024) return false;
      offset = gradientLayer.lastIndex;
    }
    if (offset === value.length) return raster;
    if (!value.startsWith(', ', offset)) return false;
    offset += 2;
  }
  return false;
}

// Unround CSSOM's six significant figures only within its rounding error.
// Otherwise e.g. 25.28125px is serialized as 25.2812px and becomes 25.265625px
// in Chromium layout. This can move the edge of a whole column by a pixel.
function layoutNumber(value) {
  const number = Number(value);
  const exact = Math.round(number * 64) / 64;
  return Math.abs(exact - number) <= 0.00051 ? String(exact) : value;
}
function layoutValue(key, value) {
  if (key === 'transform' && value.startsWith('matrix(1, 0, 0, 1, ')) {
    return value.replace(
      /(-?[\d.]+), (-?[\d.]+)\)$/,
      (_, x, y) => layoutNumber(x) + ', ' + layoutNumber(y) + ')',
    );
  }
  if (
    /^(width|height|top|right|bottom|left|padding\w+|margin\w+|gridTemplate\w+)$/.test(key) &&
    value.includes('.')
  )
    return value.replace(/(-?\d+\.\d+)px/g, (_, n) => layoutNumber(n) + 'px');
  return value;
}

// Pool only canonical, allowlisted bitmap layers. A changed source must pass
// the same validation as a new one, regardless of its length or element ID.
function bitmapPool() {
  const assets = new Map();
  let size = 0;
  return (value) => {
    if (value.length > 2 * 1024 * 1024 || !value.includes('url(')) return;
    const saved = assets.get(value);
    if (saved) return saved;
    if (!inlineBackground(value)) return;
    if (size + value.length > 2 * 1024 * 1024 || assets.size >= 256) {
      assets.clear();
      size = 0;
    }
    size += value.length;
    assets.set(value, value);
    return value;
  };
}

function presentation(el, css, old, mixed, bitmap, svg) {
  const assets = [];
  let bytes = 0;
  function style(css, old, isSvg = false, element) {
    const next = {};
    let cost = 0,
      same = !!old,
      keys = 0;
    let typed;
    for (const key of properties) {
      let value = css[key];
      if (!value || value === baseline[key]) continue;
      // Chromium can report 0px for the physical sides of margin-inline:auto
      // on a centered grid. Keep the authored keyword in the inert layout.
      if (value === '0px' && key.startsWith('margin') && element?.computedStyleMap) {
        typed ||= element.computedStyleMap();
        if (typed.get('margin-' + key.slice(6).toLowerCase())?.value === 'auto') value = 'auto';
      }
      const image = key === 'backgroundImage' && bitmap(value);
      if (image) {
        value = image;
        if (value !== old?.[key]) assets.push(image);
      } else if (value.length > 1024 || resource.test(value)) {
        if (!isSvg) unsupported();
        svg.approximate = true;
        continue;
      } else {
        if (mixed) value = layoutValue(key, value);
        cost += 16 + 2 * value.length;
      }
      same &&= old[key] === value;
      next[key] = old?.[key] === value ? old[key] : value;
      keys++;
    }
    if (same && Object.keys(old).length === keys) return old;
    bytes += cost;
    return next;
  }
  function decoration(el, pseudo, old) {
    if (!mixed) return;
    const css = getComputedStyle(el, pseudo);
    if (css.display === 'none' || css.visibility === 'hidden' || css.content !== '""') return;
    return { tag: 'div', style: style(css, old?.style), children: [] };
  }
  const result = { style: style(css, old?.style, !!svg, el) };
  if (!svg && mixed && el.localName !== 'canvas' && el.localName !== 'img') {
    result.before = decoration(el, '::before', old?.before);
    result.after = decoration(el, '::after', old?.after);
  }
  return { ...result, bytes, assets };
}

function captureTree(read, images, previous, mixed, bitmap, cache) {
  const svg = { visited: 0, bytes: 0, drawn: false, approximate: false };
  const limit = mixed ? 2 * 1024 * 1024 : MAX_BYTES;
  const assets = new Set();
  const sources = new Map();
  let count = 0,
    pixels = 0,
    bytes = 0;
  function copy(el) {
    if (++count > (mixed ? 1024 : 192) || bytes + svg.bytes > limit) unsupported();
    if (el.nodeType === 3) {
      bytes += 16 + 2 * el.length;
      if (el.data.trim()) svg.drawn = true;
      return el.data;
    }
    if (
      el.nodeType !== 1 ||
      el.matches('script,style,link,template,meta,title,head,noscript,audio,source,base')
    )
      return;
    const css = getComputedStyle(el);
    if (css.display === 'none') return;
    if (
      el.isContentEditable ||
      el.shadowRoot ||
      el.matches('select,input,textarea,iframe,object,embed,video,math,[role=textbox],[role=searchbox]')
    )
      unsupported();
    const old = previous.get(el);
    const appearance = cache?.get(el) ||
      presentation(el, css, old, mixed, bitmap, el.namespaceURI === svgNamespace ? svg : null);
    if (appearance !== old?.appearance) {
      bytes += appearance.bytes;
      for (const image of appearance.assets) {
        if (!assets.has(image)) bytes += image.length;
        assets.add(image);
      }
    }
    const row = { style: appearance.style, children: [] };
    if (elementIds.has(el)) row.id = elementIds.get(el);
    bytes += 160;
    if (el.namespaceURI === svgNamespace) return captureSvg(el, row.style, svg);
    if (el.localName === 'canvas' || el.localName === 'img') {
      const rect = el.getBoundingClientRect?.();
      if (rect) {
        row.box = { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
        bytes += 64;
      }
    }
    if (el.localName === 'canvas') {
      row.drawing = read(el);
      if (!row.drawing && mixed && el.width && el.height && bytes + el.width * el.height * 4 <= limit) {
        // A DOM game can mix e.g. Spine canvas portraits with a CSS board.
        // A layer without replayable commands must not discard the board.
        const copy = new OffscreenCanvas(el.width, el.height);
        const image = liveLayer(el);
        if (!image) unsupported();
        copy.getContext('2d').drawImage(image, 0, 0, el.width, el.height);
        row.raster = copy;
        bytes += el.width * el.height * 4;
      } else if (!row.drawing) unsupported();
      pixels += el.width * el.height;
      bytes += row.drawing?.bytes || 0;
      if (row.raster || row.drawing.ops.length) svg.drawn = true;
    } else if (el.localName === 'img') {
      if (
        mixed &&
        el.complete &&
        el.naturalWidth &&
        /^data:image\/(?:png|jpeg|webp|avif);base64,/i.test(el.currentSrc)
      ) {
        // The game can replace or remove this img at any time. A detached
        // bitmap source retains the original independently of that element.
        const src = el.currentSrc;
        if (sources.has(src)) row.source = sources.get(src);
        else if (src === old?.source?.src) row.source = old.source;
        else {
          if (src.length > limit) unsupported();
          row.source = new Image();
          row.source.src = src;
          bytes += src.length;
        }
        sources.set(src, row.source);
      } else row.image = images.save(el);
      pixels += el.naturalWidth * el.naturalHeight;
      svg.drawn = true;
    } else {
      row.tag = ['br', 'button'].includes(el.localName) ? el.localName : 'div';
      const { before, after } = appearance;
      if (before) row.children.push(before);
      for (let child = el.firstChild; child; child = child.nextSibling) {
        const item = copy(child);
        if (item != null) row.children.push(item);
      }
      if (after) row.children.push(after);
      previous.set(el, { appearance, style: row.style, before, after });
      return row;
    }
    previous.set(el, { appearance, style: row.style, source: row.source });
    return row;
  }
  if (!document.body || window.scrollX || window.scrollY) return null;
  const root = getComputedStyle(document.documentElement);
  if (root.backgroundImage !== 'none' || root.transform !== 'none') return null;
  const body = copy(document.body);
  bytes += svg.bytes;
  if (svg.approximate && !svg.drawn) return null;
  if (!body || bytes > limit || pixels > MAX_PIXELS) return null;
  return {
    state: { width: innerWidth, height: innerHeight, background: root.backgroundColor, body },
    bytes,
    ...(svg.approximate ? { approximate: true } : {}),
  };
}

function build(row, images, preview = false, register, shareBackground) {
  if (typeof row === 'string') return document.createTextNode(row);
  const el = row.svg
    ? document.createElementNS(svgNamespace, row.tag)
    : document.createElement(
        row.source && !preview
          ? 'img'
          : row.drawing || row.image || row.raster || row.source
            ? 'canvas'
            : row.tag,
      );
  if (row.svg)
    for (const name of svgGeometry[row.tag]) {
      if (row.attrs[name]) el.setAttribute(name, row.attrs[name]);
    }
  if (row.drawing && !preview) paint(el, row.drawing, images);
  else if (row.source && !preview) el.src = row.source.src;
  else if ((row.image || row.raster) && !preview) {
    const image = row.raster || images.load(row.image);
    el.width = image.naturalWidth || image.width;
    el.height = image.naturalHeight || image.height;
    el.getContext('2d').drawImage(image, 0, 0);
  }
  // Only allowlisted inline backgrounds can exceed the capture string limit.
  // Skip parsing these per element when serializing a thumbnail or attachment.
  const background = row.style.backgroundImage;
  const shared = shareBackground && background?.length > 1024;
  Object.assign(el.style, shared ? { ...row.style, backgroundImage: 'none' } : row.style);
  if (row.id != null) register?.(row, el);
  if (preview && (row.drawing || row.image || row.raster || row.source)) el.style.opacity = '0';
  for (const child of row.children) el.append(build(child, images, preview, register, shareBackground));
  if (preview && el.querySelector?.('canvas')) {
    // Keep placeholders for layout without obscuring the command layers.
    el.style.backgroundColor = 'transparent';
    el.style.backgroundImage = 'none';
  } else if (shared) el.style.backgroundImage = shareBackground(background);
  return el;
}

export function createState2D({ enabled = () => true, now = () => performance.now() } = {}) {
  let host, shadow, presentationEdits, cache;
  const images = staticImages();
  const bitmap = bitmapPool();
  const previous = new WeakMap();
  const read = commands(enabled, images);
  function leave() {
    host?.remove();
    host = shadow = presentationEdits = null;
  }
  function resetCache() {
    cache?.disconnect();
    cache = null;
  }
  function prepare() {
    try {
      cache ||= createStyleCache(
        (el, css) => presentation(el, css, previous.get(el), true, bitmap),
        now,
      );
      return cache.prepare();
    } catch {
      resetCache();
      return true;
    }
  }
  function capture(objectData, mixed = false, prepared = false) {
    try {
      if (host || !enabled()) return null;
      const sample = captureTree(read, images, previous, mixed, bitmap, prepared ? cache : null);
      // Reuse the serialized index already accounted for by state-recorder.
      if (sample && typeof objectData === 'string') sample.state.objectData = objectData;
      return sample;
    } catch {
      return null;
    }
  }
  function show(state) {
    try {
      const view = document.createElement('div');
      view.style.cssText = 'position:relative;overflow:hidden;transform-origin:0 0;pointer-events:none';
      view.style.width = state.width + 'px';
      view.style.height = state.height + 'px';
      view.style.transform = 'scale(' + innerWidth / state.width + ',' + innerHeight / state.height + ')';
      view.style.backgroundColor = state.background;
      presentationEdits = createPresentationEdits(state, view, (el, drawing, edits) =>
        paint(el, drawing, images, drawing.width, drawing.height, edits),
      );
      const body = build(state.body, images, false, presentationEdits?.register);
      if (state.background === 'rgba(0, 0, 0, 0)') view.style.backgroundColor = body.style.backgroundColor;
      view.append(body);
      if (!host) {
        host = document.createElement('div');
        host.inert = true;
        host.setAttribute('aria-hidden', 'true');
        host.dataset.reviewState = '2d';
        host.style.cssText =
          'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;overflow:hidden!important;pointer-events:none!important;background:Canvas!important';
        shadow = host.attachShadow({ mode: 'closed' });
      }
      shadow.replaceChildren(view);
      if (!host.isConnected) document.documentElement.append(host);
      return true;
    } catch {
      leave();
      return false;
    }
  }
  return {
    capture,
    prepare,
    resetCache,
    show,
    leave,
    editableIds: () => presentationEdits?.ids() || [],
    edit: (edits) => presentationEdits?.edit(edits) || false,
    preview: (state, w, h, paused, compact) => preview2D(state, w, h, images, paint, build, compact),
    attachment: (state) => attachment2D(state, images, build),
    get active() {
      return !!host?.isConnected;
    },
  };
}
