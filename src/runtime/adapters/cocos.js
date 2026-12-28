// Cocos Creator 3.x. Inject before the game starts and attach after its first scene is live.
import { replayingDirector } from './cocos-replay.js';
import { drawPausedScene } from './cocos-history.js';
import { historyDetails, limitHits } from '../full/history-query.js';
import { captureRays, containsPixel, meshPose, spriteMask } from './cocos-projection.js';

(() => {
  'use strict';

  const currentScene = () => window.cc?.director?.getScene?.();
  const ready = () => Boolean(currentScene() && window.cc.director.root?.device && window.cc.game?.canvas);
  const vec = (value) => [value.x, value.y, value.z];
  const componentsOf = (node) => node.components || node._components || [];
  const className = (component) => window.cc.js?.getClassName?.(component) || component.constructor.name;
  let indexedScene = null;
  let byId = new Map();
  let attached = false;
  let paused = false;
  let alreadyPaused = false;
  let sceneAtFrame = null;
  let emitEvent = null;
  let world = null;

  function walk(root, visit, activeOnly = false) {
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (node === world?.observer?.node) continue;
      if (activeOnly && !node.activeInHierarchy) continue;
      visit(node);
      const children = node.children;
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
  }

  function indexScene() {
    indexedScene = currentScene();
    byId = new Map();
    if (indexedScene) walk(indexedScene, (node) => byId.set(node.uuid, node));
  }

  function lookup(id) {
    const scene = currentScene();
    if (!scene) return null;
    let node = byId.get(id);
    if (indexedScene !== scene || !node?.isValid || node.scene !== scene) {
      indexScene();
      node = byId.get(id);
    }
    return node || null;
  }

  function pathOf(node) {
    const parts = [];
    for (let n = node; n; n = n.parent) parts.push(n.name);
    return parts.reverse().join('/');
  }

  const classes = new WeakMap();
  function classInfo(component) {
    const type = component.constructor;
    let info = classes.get(type);
    if (info) return info;
    const name = className(component);
    const id = window.cc.js?._getClassId?.(type) || type.prototype.__cid__ || '';
    const script =
      /^(?:[0-9a-f]{5}[\w+/]{18}|[a-f\d-]{36})$/i.test(id) ||
      !/^(?:cc|cclegacy|sp|dragonBones|gfx|physics|builtin)\./.test(name);
    classes.set(type, (info = { name, script }));
    return info;
  }

  function describe(node, path = pathOf(node)) {
    const attached = componentsOf(node).map(classInfo);
    const components = attached.map((item) => item.name);
    const scripts = attached.filter((item) => item.script).map((item) => item.name);
    let kind = 'node';
    if (node === indexedScene) kind = 'scene';
    else if (components.includes('cc.Camera')) kind = 'camera';
    else if (components.includes('cc.UITransform')) kind = 'ui';
    else if (components.some((name) => /MeshRenderer$/.test(name))) kind = 'mesh';
    return {
      id: node.uuid,
      parentId: node.parent?.uuid ?? null,
      name: node.name,
      scripts,
      path,
      components,
      kind,
      active: node.activeInHierarchy,
      ...visibilityOf(node),
    };
  }

  // Snapshot the names of components and parents when recording. Unchanged
  // labels can be shared, but never borrow a renamed live object on seek.
  function historyLabel(node, parent, old) {
    const attached = componentsOf(node);
    if (
      old &&
      old.parent === parent &&
      old.data.name === node.name &&
      old.data.id === node.uuid &&
      old.data.components.length === attached.length
    ) {
      let i = 0;
      while (i < attached.length && classInfo(attached[i]).name === old.data.components[i]) ++i;
      if (i === attached.length) return old;
    }
    const data = describe(node, parent ? parent.data.path + '/' + node.name : node.name);
    if (!parent) data.kind = 'scene';
    Object.freeze(data.components);
    Object.freeze(data.scripts);
    return { parent, data: Object.freeze(data) };
  }

  function visibilityOf(node) {
    return {
      localVisible: node.active,
      visible: node.activeInHierarchy,
      hiddenByParent: !!node.parent && !node.parent.activeInHierarchy,
    };
  }

  function readVisibility(id) {
    const node = lookup(id);
    return node ? visibilityOf(node) : null;
  }

  function setVisible(id, value) {
    const node = lookup(id);
    if (!node || typeof value !== 'boolean') throw Error('没有可设置显隐的节点');
    node.active = value;
    redraw();
  }

  function nodes() {
    indexScene();
    return Array.from(byId.values(), (node) => describe(node));
  }

  function viewInfo() {
    const canvas = window.cc.game.canvas;
    const rect = canvas.getBoundingClientRect();
    if (!(rect.width && rect.height && canvas.width && canvas.height)) return null;
    // Forced mobile orientation rotates the Cocos game frame clockwise a quarter turn.
    let rotated = false;
    for (let el = canvas; el; el = el.parentElement) {
      if (/rotate\(90deg\)/.test(el.style.transform)) {
        rotated = true;
        break;
      }
    }
    const cameras = world?.observer
      ? [world.observer]
      : currentScene()
          .getComponentsInChildren('cc.Camera')
          .filter(
            (c) =>
              c.enabledInHierarchy &&
              c.node.activeInHierarchy &&
              c.camera &&
              !c.targetTexture &&
              c.camera.window?.swapchain,
          )
          .sort((a, b) => b.priority - a.priority);
    return { rect, rotated, cameras };
  }

  function screenPoint(world, camera, view) {
    const p = camera.worldToScreen(world);
    if (!(p.z >= 0 && p.z <= 1) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    const u = p.x / camera.camera.width;
    const v = p.y / camera.camera.height;
    const { rect, rotated } = view;
    const x = rect.left + rect.width * (rotated ? v : u);
    const y = rect.top + rect.height * (rotated ? u : 1 - v);
    return [x, y];
  }

  function project(world, camera, view, box) {
    const point = screenPoint(world, camera, view);
    if (!point) return;
    const [x, y] = point;
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y);
    box.bottom = Math.max(box.bottom, y);
  }

  function visibleTo(node, camera) {
    return Boolean(node.layer & camera.visibility);
  }

  function nodeBox(node, view, ownOnly = false, history) {
    const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
    const cc = window.cc;
    function add(n) {
      if (history && history.idOf(n) == null) return;
      const cam = view.cameras.find((c) => visibleTo(n, c));
      if (!cam) return;
      const ui = n.getComponent('cc.UITransform');
      if (ui && ui.width > 0 && ui.height > 0) {
        const anchor = ui.anchorPoint;
        for (const u of [0, 1])
          for (const v of [0, 1]) {
            const corner = new cc.Vec3((u - anchor.x) * ui.width, (v - anchor.y) * ui.height, 0);
            project(ui.convertToWorldSpaceAR(corner), cam, view, box);
          }
        return;
      }
      for (const component of componentsOf(n)) {
        const bound = component.model?.worldBounds;
        if (!bound || !component.enabledInHierarchy) continue;
        const { center, halfExtents: h } = bound;
        for (const x of [-1, 1])
          for (const y of [-1, 1])
            for (const z of [-1, 1]) {
              project(
                new cc.Vec3(center.x + x * h.x, center.y + y * h.y, center.z + z * h.z),
                cam,
                view,
                box,
              );
            }
      }
    }
    if (!node.activeInHierarchy) return undefined;
    add(node);
    // Groups and prefab roots can have no geometry of their own.
    if (!ownOnly && !Number.isFinite(box.left)) {
      for (const child of node.children) walk(child, add, true);
    }
    if (!Number.isFinite(box.left)) return undefined;
    const left = Math.max(view.rect.left, box.left),
      right = Math.min(view.rect.right, box.right);
    const top = Math.max(view.rect.top, box.top),
      bottom = Math.min(view.rect.bottom, box.bottom);
    return right > left && bottom > top ? { x: left, y: top, w: right - left, h: bottom - top } : undefined;
  }

  function projectedMask(n, ui, view, bounds, recordedMask) {
    if (
      bounds &&
      !view.rotated &&
      Math.abs(n.worldRotation.w) > 0.9999 &&
      bounds.x > 0 &&
      bounds.y > 0 &&
      bounds.x + bounds.w < innerWidth &&
      bounds.y + bounds.h < innerHeight
    )
      return spriteMask(ui) || recordedMask;
  }

  // Project while this exact camera, sprite and mesh still exist. Only store
  // screen extents and draw order, never references to renderers or textures.
  function historyBounds(rows, ref) {
    const view = viewInfo(),
      hits = [],
      rays = [];
    if (!view) return hits;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i],
        n = row.node.deref();
      const props = n?._uiProps,
        ui = props?.uiComp;
      let model;
      if (ui) {
        if (
          !ui.enabledInHierarchy ||
          props.opacity === 0 ||
          ui.color?.a === 0 ||
          ui.string === '' ||
          ui.spriteFrame === null
        )
          continue;
      } else {
        model = n && componentsOf(n).find((c) => c.model?.worldBounds && c.enabledInHierarchy)?.model;
        if (!model) continue;
      }
      const layer = view.cameras.findIndex((c) => visibleTo(n, c));
      if (layer < 0) continue;
      const bounds = nodeBox(n, view, true);
      if (!bounds) continue;
      const hit = { i, layer, ui: !!ui, bounds };
      try {
        if (ui) hit.mask = projectedMask(n, ui, view, bounds);
        else {
          hit.pose = meshPose(n, model, ref);
          if (hit.pose) hit.rays = rays[layer] ||= captureRays(view.cameras[layer], view);
        }
      } catch {
        /* Keep bounds even when a camera or texture is unsupported. */
      }
      hits.push(hit);
    }
    return hits;
  }

  function gizmoProjection(n, view) {
    if (!n.activeInHierarchy || !view) return undefined;
    const camera =
      world?.observer && n.getComponent('cc.Camera')
        ? world.observer
        : view.cameras.find((c) => visibleTo(n, c));
    if (!camera) return undefined;
    const { Vec3, Quat } = window.cc;
    const pivot = n.worldPosition;
    const origin = screenPoint(pivot, camera, view);
    if (!origin) return undefined;
    const axes = [new Vec3(1, 0, 0), new Vec3(0, 1, 0), new Vec3(0, 0, 1)];
    const parent = n.parent?.worldMatrix;
    function direction(vector) {
      const delta = vector.clone();
      if (parent) Vec3.transformMat4Normal(delta, delta, parent);
      // Compute the projection differential at the pivot. Keeping this step small
      // also works with UI units, scaled parents, perspective and a near clip plane.
      const step = Math.min(1, 0.0125 / (delta.length() || 1));
      const displacement = Vec3.scaleAndAdd(new Vec3(), pivot, delta, step);
      const point = screenPoint(displacement, camera, view);
      return point ? [(point[0] - origin[0]) / step, (point[1] - origin[1]) / step] : [0, 0];
    }
    const euler = vec(n.eulerAngles);
    const baseline = Quat.fromEuler(new Quat(), ...euler);
    const inverse = Quat.invert(new Quat(), baseline);
    const rotationRings = axes.map((_, i) => {
      // Cocos composes the three Euler angles in a specific order. Differentiate
      // the engine's quaternion so increasing this actual Euler field follows the ring.
      const angles = euler.slice();
      angles[i] += 0.1;
      const next = Quat.fromEuler(new Quat(), ...angles);
      const dq = Quat.multiply(new Quat(), next, inverse);
      const normal = new Vec3(dq.x, dq.y, dq.z).normalize();
      const ref = Math.abs(normal.y) < 0.85 ? axes[1] : axes[0];
      const u = Vec3.cross(new Vec3(), normal, ref).normalize();
      const v = Vec3.cross(new Vec3(), normal, u);
      return [direction(u), direction(v)];
    });
    return {
      origin,
      moveAxes: axes.map(direction),
      scaleAxes: axes.map((axis) => direction(Vec3.transformQuat(new Vec3(), axis, n.rotation))),
      rotationRings,
    };
  }

  function inspect(id) {
    const n = lookup(id);
    return n ? inspectNode(n, viewInfo()) : null;
  }

  function preview(id) {
    const n = lookup(id),
      view = viewInfo();
    return n && view ? { name: n.name, bounds: nodeBox(n, view) } : null;
  }

  function inspectNode(n, view, label = describe(n), history) {
    const camera = n.getComponent('cc.Camera');
    const key = camera?.projection === 0 ? 'orthoHeight' : 'fov';
    return {
      ...label,
      position: vec(n.position),
      worldPosition: vec(n.worldPosition),
      rotation: vec(n.eulerAngles),
      scale: vec(n.scale),
      lens: camera ? { key, value: camera[key] } : undefined,
      bounds: view ? nodeBox(n, view, false, history) : undefined,
      gizmo: gizmoProjection(n, view),
    };
  }

  function pause(value) {
    if (!ready() || paused === Boolean(value)) return;
    const director = window.cc.director;
    paused = Boolean(value);
    if (paused) {
      alreadyPaused = director.isPaused();
      director.pause();
    } else {
      world?.close();
      if (!alreadyPaused) director.resume();
    }
  }

  function redraw(refreshGame = true) {
    // The bridge freezes RAF and timers. The paused director skips component, scheduler and system updates.
    if (!paused || !ready()) return;
    const view = world?.observer && viewInfo();
    if (view) world.render(view, refreshGame);
    else window.cc.director.tick(0);
  }

  function worldCommand(p) {
    if (!paused || !world) throw Error('请先暂停试玩');
    if (p.action === 'pick') {
      if (!world.observer || !Number.isFinite(p.u) || !Number.isFinite(p.v)) return p.all ? [] : undefined;
      return (p.all ? pickAll : pick)(p.u * innerWidth, p.v * innerHeight);
    }
    if (p.action === 'open') {
      if (!world.open(p.optional)) return;
    } else if (p.action === 'close') {
      if (!world.observer) return;
      world.close();
      return drawPausedScene(window.cc.director);
    } else world.navigate(p.action, p.dx || 0, p.dy || 0, p.id && lookup(p.id));
    try {
      redraw(p.action === 'open');
    } catch (error) {
      world.close();
      redraw();
      throw error;
    }
  }

  function setLens(id, key, value) {
    const camera = lookup(id)?.getComponent('cc.Camera');
    // Recorded edits run between ticks in a staged director. The interactive
    // editor still must pause the live game before applying a lens change.
    if (
      (!paused && !replayingDirector(window.cc.director)) ||
      !camera ||
      key !== (camera.projection === 0 ? 'orthoHeight' : 'fov')
    )
      throw Error('相机或投影模式已改变');
    if (!Number.isFinite(value) || value <= 0 || (key === 'fov' && value >= 180))
      throw Error('正交半高须大于 0，透视视角须在 0° 与 180° 之间');
    camera[key] = value;
    redraw();
  }

  function transform(id, changes, deferRedraw = false) {
    const node = lookup(id);
    if (!node || !changes || typeof changes !== 'object') return null;
    const setters = { position: 'setPosition', rotation: 'setRotationFromEuler', scale: 'setScale' };
    const entries = Object.entries(changes).filter(([key]) => Object.hasOwn(setters, key));
    if (
      entries.some(
        ([, v]) => !Array.isArray(v) || v.length !== 3 || ![v[0], v[1], v[2]].every(Number.isFinite),
      )
    )
      return null;
    for (const [key, value] of entries) node[setters[key]](...value);
    if (deferRedraw) return;
    redraw();
    return inspect(id);
  }

  function modelHit(ray, model) {
    const { intersect, ERaycastMode } = window.cc.geometry;
    const broad = intersect.rayAABB(ray, model.worldBounds);
    if (!(broad > 0)) return 0;
    // GPU-skinned poses, GPU-only meshes and particles do not expose current CPU triangles.
    if (model.type !== 0 || !intersect.rayModel) return broad;
    const parts = model.subModels || [];
    if (!parts.length || parts.some((part) => !part.subMesh?.geometricInfo?.indices?.length)) return broad;
    return intersect.rayModel(ray, model, {
      mode: ERaycastMode?.CLOSEST ?? 1,
      distance: Infinity,
      doubleSided: true,
    });
  }

  function uiPlaneHit(ui, ray, rayEnd) {
    // UITransform.hitTest searches the game's cameras. A world-space UI quad
    // seen from the observer needs the observer ray in the quad's local space.
    const start = ui.convertToNodeSpaceAR(ray.o),
      end = ui.convertToNodeSpaceAR(rayEnd);
    const dz = end.z - start.z;
    if (Math.abs(dz) < 1e-8) return 0;
    const d = -start.z / dz;
    const x = start.x + d * (end.x - start.x) + ui.anchorPoint.x * ui.width;
    const y = start.y + d * (end.y - start.y) + ui.anchorPoint.y * ui.height;
    return x >= 0 && x <= ui.width && y >= 0 && y <= ui.height ? d : 0;
  }

  // The same node can render through several cameras or own several models.
  // Keep its frontmost hit, in camera priority order.
  function pickAll(x, y, history = null) {
    const ids = new Set();
    pick(x, y, history, ids);
    return [...ids];
  }

  function pick(x, y, history = null, ids = null) {
    if (!ready() || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    const view = history?.view || viewInfo();
    if (!view) return null;
    const { rect, rotated } = view;
    const dx = (x - rect.left) / rect.width,
      dy = (y - rect.top) / rect.height;
    if (dx < 0 || dx > 1 || dy < 0 || dy > 1) return null;
    const u = rotated ? dy : dx,
      v = rotated ? dx : 1 - dy;
    const scene = currentScene();
    const active = history?.active || [];
    if (!history?.active) walk(scene, (node) => active.push(node), true);
    for (const camera of view.cameras) {
      const r = camera.rect;
      if (u < r.x || u > r.x + r.width || v < r.y || v > r.y + r.height) continue;
      const point = new window.cc.Vec2(u * camera.camera.width, v * camera.camera.height);
      const ray = camera.screenPointToRay(point.x, point.y);
      const { Vec3 } = window.cc,
        hit = new Vec3();
      const rayEnd = world?.observer ? Vec3.add(new Vec3(), ray.o, ray.d) : null;
      const depthHits = ids && [];
      let best = null,
        distance = Infinity;
      function consider(node, d) {
        if (!(d > 0 && d < distance)) return;
        Vec3.scaleAndAdd(hit, ray.o, ray.d, d);
        const depth = camera.worldToScreen(hit).z;
        if (depth >= 0 && depth <= 1) {
          // With the editor camera, world-space UI and meshes share depth.
          // Single picks retain the nearest-distance shortcut.
          if (depthHits) {
            depthHits.push({ node, d });
            return;
          }
          distance = d;
          best = node;
        }
      }
      // Sibling draw order is forward depth-first, hit-test topmost painted UI first.
      for (let i = active.length - 1; i >= 0; i--) {
        const node = active[i];
        if (node.isValid === false || (history && !node.activeInHierarchy)) continue;
        const props = node._uiProps,
          renderer = props?.uiComp;
        if (
          !visibleTo(node, camera) ||
          !renderer?.enabledInHierarchy ||
          props.opacity === 0 ||
          renderer.color?.a === 0 ||
          renderer.string === '' ||
          renderer.spriteFrame === null
        )
          continue;
        const ui = node.getComponent('cc.UITransform');
        if (!ui) continue;
        if (rayEnd) consider(node, uiPlaneHit(ui, ray, rayEnd));
        else if (ui.hitTest(point, camera.camera.systemWindowId)) {
          const id = history ? history.idOf(node) : node.uuid;
          if (id == null) continue;
          if (history?.edited && !history.masks.has(id)) {
            // A parent or camera edit can move an otherwise unchanged sprite.
            // Reproject only the UI candidates touched by a pointer.
            const bounds = nodeBox(node, view, true);
            const mask = projectedMask(node, renderer, view, bounds, history.replicaMasks?.get(id));
            history.masks.set(id, { bounds, mask });
          }
          const hit = history?.masks?.get(id);
          if (hit?.mask) {
            const b = hit.bounds;
            if (!containsPixel(hit.mask, (x - b.x) / b.w, (y - b.y) / b.h)) continue;
          }
          if (!ids) return id;
          ids.add(id);
        }
      }
      for (const model of scene.renderScene?.models || []) {
        const node = model.node;
        if (!node?.activeInHierarchy || !model.enabled || !model.worldBounds || !visibleTo(node, camera))
          continue;
        // A replaced model can still occupy the original UUID. Reject it
        // before depth sorting so it cannot occlude a historical replica.
        if (node.isValid === false || (history && history.idOf(node) == null)) continue;
        consider(node, modelHit(ray, model));
      }
      if (best) return history ? history.idOf(best) : best.uuid;
      if (depthHits) {
        for (const { node } of depthHits.sort((a, b) => a.d - b.d)) {
          const id = history ? history.idOf(node) : node.uuid;
          if (id != null) ids.add(id);
        }
      }
    }
    return null;
  }

  function createHistoryPicker(rows, hits, edited = false, skipped, replicas) {
    const scene = currentScene(),
      entries = new Map(),
      labels = new Map(),
      replicaIds = replicas?.size ? new WeakMap() : null,
      replicaMasks = edited && replicaIds ? new Map() : null;
    const valid = () => paused && !world?.observer && scene === currentScene() && ready();
    if (valid()) {
      // A local presentation only knows sampled nodes. In particular, newly
      // spawned live objects must not become selectable from an earlier frame.
      if (rows) {
        for (const row of rows) {
          if (skipped?.has(row.node) || !row.label) continue;
          const replica = replicas?.get(row.node);
          const node = replica || row.node.deref();
          if (!node?.isValid) continue;
          const data = row.label.data;
          entries.set(data.id, node);
          if (replica) replicaIds.set(node, data.id);
          // Keep hidden rows addressable for the inspector and the eye tool.
          // The original label is frozen and may be shared by adjacent frames.
          labels.set(
            data.id,
            !node.activeInHierarchy ? { ...data, active: false, ...visibilityOf(node) } : data,
          );
        }
      } else walk(scene, (node) => entries.set(node.uuid, node));
    }
    const masks = new Map();
    if (rows && hits && (!edited || replicaMasks)) {
      for (const hit of hits) {
        const row = rows[hit.i];
        if (!hit.mask || !row?.label) continue;
        const id = row.label.data.id;
        if (!entries.has(id)) continue;
        if (!edited) masks.set(id, hit);
        else if (replicas.has(row.node)) replicaMasks.set(id, hit.mask);
      }
    }
    const history = {
      view: valid() && viewInfo(),
      active: Array.from(entries.values()).filter((n) => n.activeInHierarchy),
      edited,
      masks,
      replicaMasks,
      idOf(node) {
        const id = replicaIds?.get(node) ?? node.uuid;
        return entries.get(id) === node ? id : null;
      },
    };
    function labelFor(node, id) {
      if (!labels.has(id)) {
        const label = describe(node);
        if (node === scene) label.kind = 'scene';
        labels.set(id, label);
      }
      return labels.get(id);
    }
    const details = historyDetails(
      (id) => {
        const node = entries.get(id);
        if (!node?.isValid) return null;
        return inspectNode(node, history.view, labelFor(node, id), history);
      },
      (x, y) => pick(x, y, history),
    );
    let list;
    const query = (x, y) => {
      if (!valid() || !history.view) return null;
      const item = details.pick(x, y);
      const node = entries.get(item?.id);
      return node?.isValid && node.activeInHierarchy ? item : null;
    };
    query.pickAll = (x, y) => {
      if (!valid() || !history.view) return [];
      return limitHits(pickAll(x, y, history)).map(details.inspect).filter(Boolean);
    };
    query.inspect = (id) => (valid() && entries.get(id)?.isValid ? details.inspect(id) : null);
    query.nodes = () =>
      valid() ? (list ||= Object.freeze(Array.from(entries, ([id, node]) => labelFor(node, id)))) : [];
    return query;
  }

  function drawCalls() {
    const count = window.cc?.director?.root?.device?.numDrawCalls;
    return Number.isInteger(count) && count >= 0 ? count : null;
  }

  function notify(name, detail) {
    // An observer must never interrupt a game method or its other listeners.
    try {
      emitEvent?.('script', name, detail);
    } catch (_) {}
  }

  function monitorNodeEvents() {
    const cc = window.cc;
    if (!cc.Node?.prototype?.emit) return;
    const original = cc.Node.prototype.emit;
    const engineEvents = new Set([...Object.values(cc.Node.EventType || {}), 'childrenSiblingOrderChanged']);
    cc.Node.prototype.emit = function (name, ...args) {
      if (typeof name === 'string' && !engineEvents.has(name)) {
        const fields = args.slice(0, 4).map((v) => {
          if (v == null || ['number', 'string', 'boolean'].includes(typeof v)) return String(v).slice(0, 160);
          return typeof v.name === 'string' ? v.name.slice(0, 100) : '[对象]';
        });
        notify(name, [pathOf(this), ...fields].join(' · '));
      }
      return original.call(this, name, ...args);
    };
  }

  function observeScene() {
    const scene = currentScene();
    if (scene !== sceneAtFrame) {
      sceneAtFrame = scene;
      byId.clear();
      indexedScene = null;
      if (scene) notify('场景进入', scene.name);
    }
  }

  function attach(onFrame, onEvent, onWorld) {
    if (!ready()) return false;
    if (attached) return true;
    const cc = window.cc;
    const event = cc.Director?.EVENT_END_FRAME || cc.Director?.EVENT_AFTER_DRAW;
    if (!event) return false;
    emitEvent = onEvent;
    world = window.createReviewWorldCamera(onWorld, screenPoint);
    monitorNodeEvents();
    observeScene();
    cc.director.on(event, () => {
      observeScene();
      onFrame?.(drawCalls());
    });
    attached = true;
    return true;
  }

  window.reviewCocos = {
    ready,
    pause,
    nodes,
    inspect,
    preview,
    transform,
    pick,
    pickAll: (x, y) => pickAll(x, y),
    createHistoryPicker,
    historyLabel,
    historyBounds,
    drawCalls,
    attach,
    redraw,
    readVisibility,
    setVisible,
    suspendCamera() {
      const resume = world?.suspend();
      if (!resume) return;
      drawPausedScene(window.cc.director);
      return () => {
        if (paused && resume()) redraw();
      };
    },
    worldCommand,
    setLens,
  };
})();
