// Capture native draw properties only. In particular never clone a prefab,
// its scripts, event targets, input handlers, tweens or gameplay components.
const frames = new WeakMap();
const labelKeys = [
  '_horizontalAlign',
  '_verticalAlign',
  '_fontSize',
  '_fontFamily',
  '_lineHeight',
  '_overflow',
  '_enableWrapText',
  '_isSystemFontUsed',
  '_spacingX',
  '_isItalic',
  '_isBold',
  '_isUnderline',
  '_underlineHeight',
  '_enableOutline',
  '_outlineWidth',
  '_enableShadow',
  '_shadowBlur',
  '_font',
];
const spriteKeys = [
  '_type',
  '_fillType',
  '_fillStart',
  '_fillRange',
  '_isTrimmedMode',
  '_useGrayscale',
  '_srcBlendFactor',
  '_dstBlendFactor',
];

// Dynamic atlases move, and a pooled sprite can be rebound between samples.
// Freeze the source rectangle, not the current packing coordinates. Keep no
// strong reference to the SpriteFrame (its listeners may own scene nodes).
function sourceFrame(frame) {
  if (!frame) return null;
  const packed = frame._original;
  const texture = packed?._texture || frame.texture;
  const rect = frame.rect,
    offset = frame.offset,
    size = frame.originalSize;
  if (!texture || !rect || !offset || !size) return null;
  const x = packed?._x ?? rect.x,
    y = packed?._y ?? rect.y;
  const old = frames.get(frame);
  if (
    old &&
    old.texture === texture &&
    old.rect.x === x &&
    old.rect.y === y &&
    old.rect.width === rect.width &&
    old.rect.height === rect.height &&
    old.offset.x === offset.x &&
    old.offset.y === offset.y &&
    old.originalSize.width === size.width &&
    old.originalSize.height === size.height &&
    old.isRotate === frame.rotated &&
    old.borderTop === frame.insetTop &&
    old.borderBottom === frame.insetBottom &&
    old.borderLeft === frame.insetLeft &&
    old.borderRight === frame.insetRight &&
    old.flipX === frame.flipUVX &&
    old.isFlipUv === frame.flipUVY
  )
    return old;
  const data = {
    texture,
    rect: { x, y, width: rect.width, height: rect.height },
    originalSize: { width: size.width, height: size.height },
    offset: { x: offset.x, y: offset.y },
    isRotate: frame.rotated,
    borderTop: frame.insetTop,
    borderBottom: frame.insetBottom,
    borderLeft: frame.insetLeft,
    borderRight: frame.insetRight,
    flipX: frame.flipUVX,
    isFlipUv: frame.flipUVY,
  };
  frames.set(frame, data);
  return data;
}

export function captureStyle(ui, old) {
  if (!ui) return;
  const { Sprite, Label } = window.cc;
  const sprite = Sprite && ui.constructor === Sprite;
  if (!sprite && !(Label && ui.constructor === Label)) return;
  if (ui._customMaterial?._owner || ui._customMaterial?.owner) return;
  const frame = sprite && sourceFrame(ui._spriteFrame);
  const keys = sprite ? spriteKeys : labelKeys;
  const point = sprite ? ui._fillCenter : ui._shadowOffset;
  const outline = ui._outlineColor?._val,
    shadow = ui._shadowColor?._val;
  if (
    old &&
    old.sprite === !!sprite &&
    old.frame === frame &&
    old.x === point?.x &&
    old.y === point?.y &&
    old.outline === outline &&
    old.shadow === shadow &&
    old.material === ui._customMaterial &&
    keys.every((k) => old.fields[k] === ui[k])
  )
    return old;
  const fields = {};
  for (const key of keys) if (key in ui) fields[key] = ui[key];
  return {
    sprite: !!sprite,
    frame,
    fields,
    x: point?.x,
    y: point?.y,
    outline,
    shadow,
    material: ui._customMaterial,
  };
}

function replicaFrame(data, cache) {
  if (cache.has(data)) return cache.get(data);
  if (data.texture?.isValid === false) throw Error('texture');
  const frame = new window.cc.SpriteFrame();
  frame.reset(data);
  frame.packable = false;
  if (data.flipX) frame.flipUVX = true;
  cache.set(data, frame);
  return frame;
}

export function restoreUI(node, data, cache) {
  if (!data) return;
  if (data.unavailable) throw Error('ui');
  const cc = window.cc;
  const transform = node.addComponent(cc.UITransform || cc.js.getClassByName('cc.UITransform'));
  transform.setContentSize(data.width, data.height);
  transform.setAnchorPoint(data.anchorX, data.anchorY);
  node._uiProps.localOpacity = data.opacity;
  if (!data.render) return;
  const style = data.style;
  if (!style || style.material?.isValid === false) throw Error('style');
  const renderer = node.addComponent(style.sprite ? cc.Sprite : cc.Label);
  Object.assign(renderer, style.fields);
  if (style.material) renderer.customMaterial = style.material;
  if (data.color) renderer._color.set(...data.color);
  if (style.sprite) {
    if (!style.frame) throw Error('sprite');
    renderer._sizeMode = 0;
    if (style.x != null) renderer._fillCenter.set(style.x, style.y);
    renderer._spriteFrame = replicaFrame(style.frame, cache);
  } else {
    renderer._string = data.text;
    if (style.x != null) renderer._shadowOffset.set(style.x, style.y);
    if (style.outline != null) renderer._outlineColor._val = style.outline;
    if (style.shadow != null) renderer._shadowColor._val = style.shadow;
  }
  return renderer;
}
