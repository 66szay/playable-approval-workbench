import { projectedHits } from './cocos-projection.js';
import { historyOverrides } from './history-overrides.js';

// Presentation state for an already paused Creator 3.x Web scene. No game
// components are serialized. A sample must never keep a removed scene alive.
const valid = (node) =>
  node?.isValid &&
  node._lpos &&
  node._lrot &&
  node._lscale &&
  typeof node.invalidateChildren === 'function' &&
  typeof node._activeInHierarchy === 'boolean';
const equal3 = (v, a) => v.x === a[0] && v.y === a[1] && v.z === a[2];
const xyz = (v) => [v.x, v.y, v.z];
const matches = (node, row) =>
  equal3(node._lpos, row.position) &&
  equal3(node._lrot, row.rotation) &&
  node._lrot.w === row.rotation[3] &&
  equal3(node._lscale, row.scale);

function viewport(canvas) {
  return [innerWidth, innerHeight, canvas.width, canvas.height];
}

function ready() {
  const cc = window.cc;
  return (
    /^3\./.test(cc?.ENGINE_VERSION) &&
    window.reviewCocos?.ready?.() &&
    typeof cc.director.root?.frameMove === 'function' &&
    typeof WeakRef === 'function'
  );
}

// Suppress render notifications only for the synchronous preview pass. An
// ordinary director.tick(0) would drain input and increment the frame number.
function silent(object, run) {
  const old = Object.getOwnPropertyDescriptor(object, 'emit');
  Object.defineProperty(object, 'emit', { value() {}, configurable: true });
  try {
    return run();
  } finally {
    if (old) Object.defineProperty(object, 'emit', old);
    else delete object.emit;
  }
}

export function drawPausedScene(director) {
  if (!director.isPaused()) throw Error('需要先暂停试玩');
  const root = director.root;
  const stats = {};
  for (const key of ['_frameCount', '_frameTime', '_fpsTime', '_fps', '_cumulativeTime'])
    if (typeof root[key] === 'number') stats[key] = root[key];
  try {
    silent(director, () => root.frameMove(0));
  } finally {
    Object.assign(root, stats);
  }
}

function lensOf(camera) {
  const { projection, fov, orthoHeight, near, far, visibility, rect } = camera;
  return {
    projection,
    fov,
    orthoHeight,
    near,
    far,
    visibility,
    rect: [rect.x, rect.y, rect.width, rect.height],
  };
}

function setLens(camera, lens) {
  for (const field of ['fov', 'orthoHeight', 'near', 'far', 'visibility'])
    if (Number.isFinite(lens[field]) && camera[field] !== lens[field]) camera[field] = lens[field];
}

function setPose(node, row) {
  // Public Node setters emit TRANSFORM_CHANGED and may wake physics listeners.
  node._lpos.set(...row.position);
  node._lrot.set(...row.rotation);
  node._lscale.set(...row.scale);
  node._eulerDirty = true;
  node.invalidateChildren(7);
}

function setUI(node, ui, data) {
  const props = node._uiProps;
  const opacity = data?.opacity ?? 1;
  if (props.localOpacity !== opacity) props.localOpacity = opacity;
  if (!ui) return;
  const size = props._uiTransformComp?._contentSize;
  if (size && data.width != null) {
    size.width = data.width;
    size.height = data.height;
  }
  if (data.text !== undefined) ui._string = data.text;
  if (data.color) ui._color.set(...data.color);
  props.colorDirty = true;
  if (ui.renderData) ui.renderData.vertDirty = true;
  // Label assembly can resize its UITransform. Do not fire user size handlers.
  silent(node, () => ui.updateRenderer());
  ui._renderFlag = data.render;
  if (ui._renderEntity) ui._renderEntity.enabled = data.render;
}

export function createCocosHistory() {
  const refs = new WeakMap(),
    previous = new WeakMap();
  let live, picker, shown, previousModels;
  const undo = [];
  // Entries below this offset restore the original live game. Entries above
  // it undo just the temporary changes to the displayed historical pose.
  let baseDepth = 0,
    ids,
    overrides;
  function ref(item) {
    if (!item) return null;
    let value = refs.get(item);
    if (!value) refs.set(item, (value = new WeakRef(item)));
    return value;
  }

  function uiState(node, ui, old) {
    const props = node._uiProps;
    if (!props || (!ui && props.localOpacity === 1)) return;
    const label = window.cc.Label && ui instanceof window.cc.Label;
    const text = label ? ui._string : undefined;
    if (text != null && (typeof text !== 'string' || text.length > 2048)) throw Error('label');
    const color = ui?._color,
      size = props._uiTransformComp?._contentSize;
    const component = ref(ui),
      sprite = ref(ui?._spriteFrame);
    if (
      old &&
      old.component === component &&
      old.sprite === sprite &&
      old.opacity === props.localOpacity &&
      old.render === ui?._renderFlag &&
      old.text === text &&
      old.width === size?.width &&
      old.height === size?.height &&
      old.color?.[0] === color?.r &&
      old.color?.[1] === color?.g &&
      old.color?.[2] === color?.b &&
      old.color?.[3] === color?.a
    )
      return old;
    return {
      component,
      sprite,
      text,
      render: ui?._renderFlag,
      opacity: props.localOpacity,
      width: size?.width,
      height: size?.height,
      color: color && [color.r, color.g, color.b, color.a],
    };
  }

  function read(node, old, label = old?.label) {
    if (!valid(node)) throw Error('node');
    const parent = ref(node.parent);
    const ui = uiState(node, node._uiProps?._uiComp, old?.ui);
    const camera = window.cc.Camera && node.getComponent(window.cc.Camera);
    if (
      !camera &&
      old &&
      !old.camera &&
      old.label === label &&
      old.name === node.name &&
      old.parent === parent &&
      old.active === node._active &&
      old.visible === node._activeInHierarchy &&
      old.ui === ui &&
      (!label || (old.world && equal3(node.worldPosition, old.world))) &&
      matches(node, old)
    )
      return old;
    return {
      node: ref(node),
      name: node.name,
      label,
      parent,
      active: node._active,
      visible: node._activeInHierarchy,
      position: xyz(node._lpos),
      rotation: [...xyz(node._lrot), node._lrot.w],
      angles: label && xyz(node.eulerAngles),
      world: label && xyz(node.worldPosition),
      scale: xyz(node._lscale),
      ui,
      camera: ref(camera),
      lens: camera && lensOf(camera),
    };
  }

  // A model may be detached while its node remains valid (object pool, LOD
  // or a changed mesh). Do not reactivate components or recreate GPU resources.
  function modelList(scene) {
    const models = scene.renderScene?.models || [];
    if (models.length > 8192) throw Error('models');
    let count = 0,
      changed;
    for (const model of models) {
      if (!model.enabled || !model.node?.activeInHierarchy) continue;
      const key = ref(model);
      if (!changed && previousModels?.[count] !== key) changed = previousModels?.slice(0, count) || [];
      changed?.push(key);
      ++count;
    }
    if (changed) return changed;
    return count === previousModels?.length ? previousModels : previousModels?.slice(0, count) || [];
  }

  // Sparse immutable rows, shared across samples. The index is a flat array
  // (one reference per visible node), with no chain to previous snapshots.
  function capture() {
    if (live || !ready()) return null;
    try {
      const cc = window.cc,
        scene = cc.director.getScene();
      const pending = [scene],
        rows = [];
      let bytes = 160;
      while (pending.length) {
        const node = pending.pop();
        if (!node.activeInHierarchy) continue;
        if (rows.length >= 8192) return null;
        const old = previous.get(node);
        const label = window.reviewCocos.historyLabel?.(node, previous.get(node.parent)?.label, old?.label);
        const row = read(node, old, label);
        if (row !== old) {
          previous.set(node, row);
          bytes += (label ? 464 : 320) + (row.camera ? 160 : 0);
          if (row.name && row.name !== old?.name) bytes += row.name.length * 2;
          if (label && label !== old?.label) bytes += 208 + 2 * label.data.path.length;
          if (row.ui && row.ui !== old?.ui) bytes += 160 + 2 * (row.ui.text?.length || 0);
        }
        rows.push(row);
        const children = node.children;
        for (let i = children.length - 1; i >= 0; --i) pending.push(children[i]);
      }
      if (!rows.length) return null;
      const models = modelList(scene);
      if (models !== previousModels) bytes += 48 + models.length * 10;
      previousModels = models;
      let hits;
      try {
        hits = window.reviewCocos.historyBounds?.(rows, ref);
        if (hits) {
          bytes += 1024 + hits.length * 176;
          for (const hit of hits) if (hit.pose) bytes += 240 + 10 * hit.pose.parts.length;
        }
      } catch {
        /* The pose may still be usable without projected bounds. */
      }
      return {
        state: { scene: ref(scene), size: viewport(cc.game.canvas), rows, models, hits },
        bytes: bytes + rows.length * 10,
      };
    } catch {
      return null;
    }
  }

  function backup(scene) {
    const rows = new Map(),
      stack = [scene],
      flags = [];
    while (stack.length) {
      const node = stack.pop();
      if (rows.size >= 16384) throw Error('scene');
      const saved = read(node, previous.get(node));
      rows.set(saved.node, saved);
      flags.push([node, node._hasChangedFlags, node._flagChangeVersion]);
      for (const child of node.children) stack.push(child);
    }
    return { scene, rows, flags };
  }

  function apply(row, saved) {
    const n = row.node.deref();
    if (
      !saved ||
      !valid(n) ||
      row.parent !== saved.parent ||
      ref(n.parent) !== row.parent ||
      row.camera !== saved.camera
    )
      throw Error('stale');
    if (row.visible !== saved.visible || row.active !== saved.active) {
      // Never call node.active or enable/disable game components.
      undo.push(() => {
        n._active = saved.active;
        n._activeInHierarchy = saved.visible;
      });
      n._active = row.active;
      n._activeInHierarchy = row.visible;
    }
    if (!matches(n, row)) {
      const angles = n._euler && !n._eulerDirty ? xyz(n._euler) : null;
      undo.push(() => {
        setPose(n, saved);
        if (angles) {
          n._euler.set(...angles);
          n._eulerDirty = false;
        }
      });
      setPose(n, row);
    }
    if (row.camera) {
      const camera = row.camera.deref(),
        a = saved.lens,
        b = row.lens;
      if (!camera || a.projection !== b.projection || a.rect.some((v, i) => v !== b.rect[i]))
        throw Error('camera');
      undo.push(() => setLens(camera, a));
      setLens(camera, b);
    }
    if (row.ui !== saved.ui) {
      const a = saved.ui,
        b = row.ui;
      if ((a?.component || null) !== (b?.component || null) || (a?.sprite || null) !== (b?.sprite || null))
        throw Error('ui');
      const ui = b?.component?.deref();
      if (ui && typeof ui.updateRenderer !== 'function') throw Error('renderer');
      undo.push(() => setUI(n, ui, a));
      setUI(n, ui, b);
    }
  }

  function revertTo(depth) {
    let ok = true;
    while (undo.length > depth) {
      try {
        undo.pop()();
      } catch {
        ok = false;
      }
    }
    picker = null;
    return ok;
  }

  function restore() {
    shown = ids = overrides = null;
    baseDepth = 0;
    return revertTo(0);
  }

  function leave() {
    if (!live) return true;
    const { scene, flags } = live;
    live = null;
    const ok = restore();
    try {
      const director = window.cc.director;
      if (!director.isPaused() || director.getScene() !== scene) return false;
      drawPausedScene(director);
      return ok;
    } catch {
      return false;
    } finally {
      for (const [node, mask, version] of flags) {
        if (!node.isValid) continue;
        node._hasChangedFlags = mask;
        node._flagChangeVersion = version;
      }
    }
  }

  function show(state) {
    try {
      if (!state || !ready()) throw Error('unavailable');
      const cc = window.cc,
        director = cc.director,
        scene = director.getScene();
      if (
        !director.isPaused() ||
        state.scene.deref() !== scene ||
        (live && live.scene !== scene) ||
        viewport(cc.game.canvas).some((n, i) => n !== state.size[i])
      )
        throw Error('viewport');
      if (shown === state && !overrides?.size) return true;
      if (!restore()) throw Error('restore');
      // A pooled UI can be inactive even when the original objects survive.
      // Restoring private visibility flags cannot re-enable a renderer. Reject
      // incompatible poses before modifying any of the paused scene.
      for (const row of state.rows) {
        const n = row.node.deref();
        if (!valid(n) || row.parent !== ref(n.parent)) throw Error('removed');
        if (
          row.ui?.component &&
          ((row.ui.render && row.label && !row.ui.component.deref()?.enabledInHierarchy) ||
            row.ui.sprite !== ref(n._uiProps?._uiComp?._spriteFrame))
        )
          throw Error('changed UI');
      }
      live ||= backup(scene);
      const visible = new Set();
      for (const row of state.rows) {
        apply(row, live.rows.get(row.node));
        visible.add(row.node);
      }
      for (const [id, saved] of live.rows) {
        if (!saved.visible || visible.has(id)) continue;
        const node = id.deref();
        if (!valid(node)) throw Error('removed');
        undo.push(() => {
          node._activeInHierarchy = true;
        });
        node._activeInHierarchy = false;
      }
      const models = new Set(state.models);
      for (const model of scene.renderScene?.models || []) {
        if (!model.node) continue;
        const enabled = models.delete(ref(model));
        if (enabled === model.enabled) continue;
        const previousValue = model.enabled;
        undo.push(() => {
          model.enabled = previousValue;
        });
        model.enabled = enabled;
      }
      // Creator detaches pooled meshes (e.g. a route marker) even though
      // the node, material and geometry remain valid. Reuse that exact model
      // in the render list, with no activation or component lifecycle calls.
      for (const key of models) {
        const model = key.deref(),
          list = scene.renderScene?.models;
        if (
          !model ||
          model.scene !== null ||
          !model.node?.isValid ||
          !model.node.activeInHierarchy ||
          !visible.has(ref(model.node)) ||
          !model.subModels?.length ||
          !Array.isArray(list) ||
          typeof model.attachToScene !== 'function' ||
          typeof model.detachFromScene !== 'function'
        )
          throw Error('detached');
        const { enabled } = model;
        undo.push(() => {
          const at = list.indexOf(model);
          if (at !== -1) list.splice(at, 1);
          model.enabled = enabled;
          model.detachFromScene();
        });
        model.attachToScene(scene.renderScene);
        model.enabled = true;
        list.push(model);
      }
      drawPausedScene(director);
      shown = state;
      baseDepth = undo.length;
      return true;
    } catch {
      leave();
      return false;
    }
  }

  function renderEdits(changes) {
    if (!revertTo(baseDepth)) throw Error('restore');
    if (changes?.size) {
      // Capture visits parents first. Propagate visibility without changing
      // any child's local active flag or invoking component lifecycle hooks.
      const hidden = new Set();
      for (const row of shown.rows) {
        const patch = changes.get(row.label?.data.id);
        const inherited = hidden.has(row.parent);
        if (!patch && !inherited) continue;
        const active = patch?.localVisible ?? row.active;
        const visible = active && !inherited;
        const pose = {
          ...row,
          active,
          visible,
          position: patch?.position ?? row.position,
          scale: patch?.scale ?? row.scale,
        };
        if (patch?.rotation) {
          const { Quat } = window.cc;
          const q = Quat.fromEuler(new Quat(), ...patch.rotation);
          pose.rotation = [q.x, q.y, q.z, q.w];
        }
        apply(pose, row);
        if (!visible) {
          hidden.add(row.node);
          // The render camera is independent from the Camera component.
          const camera = row.camera?.deref()?.camera;
          if (camera?.enabled) {
            undo.push(() => (camera.enabled = true));
            camera.enabled = false;
          }
        }
      }
      // Changing private node flags does not remove models from RenderScene.
      if (hidden.size) {
        for (const key of shown.models) {
          const model = key.deref();
          if (model?.enabled && hidden.has(ref(model.node))) {
            undo.push(() => (model.enabled = true));
            model.enabled = false;
          }
        }
      }
    }
    drawPausedScene(window.cc.director);
  }

  function edit(edits) {
    if (
      !shown ||
      !ready() ||
      !window.cc.director.isPaused() ||
      shown.scene.deref() !== window.cc.director.getScene() ||
      viewport(window.cc.game.canvas).some((n, i) => n !== shown.size[i])
    )
      return false;
    ids ||= new Set(shown.rows.flatMap((row) => (row.label ? [row.label.data.id] : [])));
    const next = historyOverrides(edits, ids);
    if (!next) return false;
    try {
      renderEdits(next);
      overrides = next;
      return true;
    } catch {
      try {
        renderEdits(overrides);
      } catch {
        leave();
      }
      return false;
    }
  }

  function reader() {
    if (!shown || !window.cc.director.isPaused() || shown.scene.deref() !== window.cc.director.getScene())
      return null;
    return (picker ||= window.reviewCocos.createHistoryPicker(shown.rows, shown.hits, !!overrides?.size));
  }

  return {
    capture,
    show,
    edit,
    leave,
    get active() {
      return !!shown;
    },
    pick(x, y) {
      return reader()?.(x, y) ?? null;
    },
    nodes() {
      return reader()?.nodes() || [];
    },
    inspect(id) {
      return reader()?.inspect(id) ?? null;
    },
  };
}

// Used when a captured image no longer has a matching renderable scene.
// In particular this must work after *every* weak node reference was cleared.
export function recordedCocosObjects(state) {
  const { rows, hits = [] } = state;
  const labels = rows.map((row) => row.label?.data);
  const byId = new Map(labels.map((label, i) => [label?.id, i]));
  const boxes = new Map(hits.map(({ i, bounds }) => [i, bounds]));
  // Non-rendering prefab roots are still useful selection targets in the
  // hierarchy. Union their visible children without changing hit-test order.
  const groups = new Map();
  for (let i = labels.length - 1; i >= 0; --i) {
    const parent = byId.get(labels[i]?.parentId);
    const b = boxes.get(i) || groups.get(i);
    if (!b || parent == null || boxes.has(parent)) continue;
    const group = groups.get(parent);
    if (!group) groups.set(parent, { ...b });
    else {
      const x = Math.min(group.x, b.x),
        y = Math.min(group.y, b.y);
      group.w = Math.max(group.x + group.w, b.x + b.w) - x;
      group.h = Math.max(group.y + group.h, b.y + b.h) - y;
      group.x = x;
      group.y = y;
    }
  }
  function inspect(id) {
    const i = byId.get(id),
      row = rows[i];
    if (!row || !labels[i]) return null;
    const key = row.lens?.projection === 0 ? 'orthoHeight' : 'fov';
    return {
      ...labels[i],
      position: row.position,
      scale: row.scale,
      rotation: row.angles,
      worldPosition: row.world,
      lens: row.lens && { key, value: row.lens[key] },
      bounds: boxes.get(i) || groups.get(i),
    };
  }
  return {
    nodes: () => labels,
    inspect,
    pickAll(x, y) {
      return projectedHits(hits, x, y)
        .slice(0, 32)
        .map((hit) => inspect(labels[hit.i]?.id))
        .filter(Boolean);
    },
  };
}
