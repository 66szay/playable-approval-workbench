// Preview and saved HTML use exactly the same transform decomposition and
// visibility edits. Sharing the WeakMaps also lets a reimport restore authored
// inline styles (for example display:flex) when a hidden item is shown again.
export function createDOMLayout() {
  const edits = new WeakMap();
  const displayEdits = new WeakMap();
  function domVisibility(el, cache = new WeakMap()) {
    if (cache.has(el)) return cache.get(el);
    const parent = el.parentElement && domVisibility(el.parentElement, cache);
    const css = getComputedStyle(el);
    const collapsed =
      css.display === 'none' || css.contentVisibility === 'hidden' || Number(css.opacity) === 0;
    const invisible = css.visibility !== 'visible';
    const inheritsHidden =
      invisible && parent?.invisible && !['hidden', 'collapse'].includes(el.style.visibility);
    const hiddenByParent = !!(parent?.blocksSubtree || inheritsHidden);
    const localVisible = !collapsed && (!invisible || !!inheritsHidden);
    const value = {
      localVisible,
      visible: !collapsed && !invisible && !parent?.blocksSubtree,
      hiddenByParent,
      invisible,
      blocksSubtree: !!parent?.blocksSubtree || collapsed,
    };
    cache.set(el, value);
    return value;
  }
  function visibilityFields(state) {
    if (!state) return null;
    return { localVisible: state.localVisible, visible: state.visible, hiddenByParent: state.hiddenByParent };
  }
  function setDomVisible(el, visible) {
    const prior = displayEdits.get(el);
    if (prior) {
      for (const [prop, entry] of prior.props) {
        if (
          el.style.getPropertyValue(prop) !== entry.applied ||
          el.style.getPropertyPriority(prop) !== 'important'
        )
          continue;
        if (entry.value) el.style.setProperty(prop, entry.value, entry.priority);
        else el.style.removeProperty(prop);
      }
      if (prior.removedHidden && !el.hasAttribute('hidden')) el.setAttribute('hidden', prior.hidden);
      if (el.style.cssText === prior.normalized) {
        if (prior.original == null) el.removeAttribute('style');
        else el.setAttribute('style', prior.original);
      }
      displayEdits.delete(el);
    }
    if (domVisibility(el).localVisible === visible) return;
    const edit = {
      props: new Map(),
      original: el.getAttribute('style'),
      normalized: el.style.cssText,
      hidden: el.getAttribute('hidden'),
      removedHidden: false,
    };
    function override(name, value) {
      if (!edit.props.has(name))
        edit.props.set(name, {
          value: el.style.getPropertyValue(name),
          priority: el.style.getPropertyPriority(name),
        });
      el.style.setProperty(name, value, 'important');
      edit.props.get(name).applied = el.style.getPropertyValue(name);
    }
    if (!visible) override('display', 'none');
    else {
      if (el.hasAttribute('hidden')) {
        el.removeAttribute('hidden');
        edit.removedHidden = true;
      }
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
  const degrees = 180 / Math.PI;
  const round = (n) => (Math.abs(n) < 0.0000001 ? 0 : Math.round(n * 1e6) / 1e6);
  function transformMatrix(v) {
    const m = new DOMMatrix().translate(...v.position);
    return m
      .rotate(0, 0, v.rotation[2])
      .rotate(0, v.rotation[1], 0)
      .rotate(v.rotation[0], 0, 0)
      .scale(...v.scale);
  }
  function readTransform(el) {
    const css = getComputedStyle(el).transform;
    const m = css === 'none' ? new DOMMatrix() : new DOMMatrix(css);
    let sx = Math.hypot(m.m11, m.m12, m.m13);
    const sy = Math.hypot(m.m21, m.m22, m.m23),
      sz = Math.hypot(m.m31, m.m32, m.m33);
    const determinant =
      m.m11 * (m.m22 * m.m33 - m.m23 * m.m32) -
      m.m21 * (m.m12 * m.m33 - m.m13 * m.m32) +
      m.m31 * (m.m12 * m.m23 - m.m13 * m.m22);
    if (determinant < 0) sx = -sx;
    const ry = Math.asin(Math.min(1, Math.max(-1, -m.m13 / (sx || 1))));
    const gimbal = Math.abs(Math.cos(ry)) < 1e-6;
    const rx = gimbal ? 0 : Math.atan2(m.m23 / (sy || 1), m.m33 / (sz || 1));
    const rz = gimbal
      ? Math.atan2(-m.m21 / (sy || 1), m.m22 / (sy || 1))
      : Math.atan2(m.m12 / (sx || 1), m.m11 / (sx || 1));
    const value = {
      position: [m.m41, m.m42, m.m43].map(round),
      rotation: [rx, ry, rz].map((n) => round(n * degrees)),
      scale: [sx, sy, sz].map(round),
    };
    return { m, value };
  }
  const groups = ['position', 'rotation', 'scale'];
  const validVector = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  function transformDom(el, update) {
    let edit = edits.get(el);
    if (!edit) {
      const { m, value } = readTransform(el);
      const inverse = transformMatrix(value).inverse();
      edit = {
        original: el.style.getPropertyValue('transform'),
        priority: el.style.getPropertyPriority('transform'),
        base: value,
        current: value,
        residual: Number.isFinite(inverse.m11) ? inverse.multiply(m) : new DOMMatrix(),
      };
      edits.set(el, edit);
    }
    const value = {};
    for (const key of groups) value[key] = update[key] || edit.current[key];
    if (groups.every((key) => value[key].every((n, i) => n === edit.base[key][i]))) {
      if (edit.original) el.style.setProperty('transform', edit.original, edit.priority);
      else el.style.removeProperty('transform');
      edits.delete(el);
    } else {
      // Preserve shear and perspective in the remainder of the original matrix.
      el.style.setProperty(
        'transform',
        transformMatrix(value).multiply(edit.residual).toString(),
        'important',
      );
      edit.current = value;
    }
  }
  return {
    edits,
    groups,
    validVector,
    domVisibility,
    visibilityFields,
    setDomVisible,
    readTransform,
    transformDom,
  };
}
