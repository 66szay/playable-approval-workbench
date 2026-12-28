import { applyTransform, applyTransforms } from './transforms.js';
import { clip } from './protocol.js';
import { pickLayerIndex } from './pick-layers.js';

// Keep selection IDs inside the frame. Inspections return serializable snapshots,
// never live engine nodes or DOM objects.
export function createSelection({ scene, send, metrics, clock, layout }) {
  let bottom = false,
    selected = null,
    selectionIds = [];

  function reportInspection(requestId) {
    const ids = selectionIds.includes(selected) ? selectionIds : selected == null ? [] : [selected];
    const nodes = ids.map((id) => scene.active.inspect(id)).filter(Boolean);
    const node = nodes.find((n) => n.id === selected) || null;
    send('inspection', { node, id: selected, ids, nodes, requestId });
    if (!node) selected = null;
  }

  function notifyPick(id, event, world = false) {
    if (typeof id === 'string' || Number.isFinite(id)) selected = id;
    else if (id != null || (world && id !== null)) return;
    send('selected', {
      id,
      world,
      ctrlKey: !!event.ctrlKey,
      metaKey: !!event.metaKey,
      shiftKey: !!event.shiftKey,
    });
  }

  // Reuse the actual picker (including depth tests), but never change selected,
  // request an inspection or copy arbitrary game fields across the bridge.
  function preview(pick, metadata) {
    let node = null;
    try {
      const id = clock.paused ? pick() : null;
      if (typeof id === 'string' || Number.isFinite(id)) {
        const hit = scene.active.preview(id);
        if (hit && hit.visible !== false) {
          node = { id, name: clip(hit.name) };
          if (hit.bounds) {
            const { x, y, w, h } = hit.bounds;
            if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) node.bounds = { x, y, w, h };
          }
        }
      }
    } catch {
      // A transient game node may disappear between hit testing and lookup.
    }
    send('pickPreview', { node, ...metadata, viewport: { width: innerWidth, height: innerHeight } });
  }

  function refresh() {
    if (selected != null) reportInspection();
  }

  function layer(ids, cycle) {
    if (!Array.isArray(ids)) return ids;
    return ids[pickLayerIndex(ids, selected, cycle, bottom)] ?? null;
  }

  function pickLive(x, y, cycle = false) {
    const customWorld = scene.kind === 'custom' && scene.worldAvailable;
    if (clock.paused && (bottom || (cycle && !customWorld)) && scene.active.pickAll)
      return layer(scene.active.pickAll(x, y, cycle), cycle);
    if (clock.paused && scene.kind === 'custom' && !scene.worldAvailable && scene.active.pickLive)
      return scene.active.pickLive(x, y);
    return scene.active.pick(x, y);
  }

  function pickWorld(p) {
    const all = bottom || !!p.altKey;
    const hit = scene.worldCommand({ ...p, action: 'pick', all });
    return all ? layer(hit, p.altKey) : hit;
  }

  function openWorld() {
    if (clock.paused && scene.worldAvailable) {
      scene.worldCommand({ action: 'open', optional: true });
      refresh();
    }
  }

  const commands = {
    inspect(p) {
      if (Array.isArray(p.ids)) selectionIds = p.ids;
      selected = p.id;
      reportInspection(p.requestId);
    },
    clearSelection(p) {
      selectionIds = [];
      selected = null;
      reportInspection(p.requestId);
    },
    context(p) {
      const reading = metrics.read();
      send('context', {
        requestId: p.requestId,
        frame: reading.frame,
        elapsedMs: reading.elapsedMs,
        paused: clock.paused,
        metrics: reading,
        ...(Array.isArray(p.ids)
          ? { nodes: p.ids.map((id) => scene.active.inspect(id)) }
          : { node: p.id != null ? scene.active.inspect(p.id) : null }),
      });
    },
    transform(p) {
      if (Array.isArray(p.entries)) {
        applyTransforms(scene.active, p.entries, layout);
        scene.refreshCamera();
        selectionIds = p.ids || p.entries.map((item) => item.id);
      } else {
        applyTransform(scene.active, p, layout);
        if (scene.kind === 'custom') scene.redraw();
      }
      selected = p.id;
      reportInspection(p.requestId);
    },
    visibilityState(p) {
      const read = scene.visibilityReader(),
        rows = [];
      for (const id of (p.ids || []).slice(0, 256)) {
        const state = read(id);
        if (state) rows.push({ id, ...state });
      }
      send('visibilityState', { rows });
    },
    visibility(p) {
      const adapter = scene.active;
      if (typeof adapter.setVisible !== 'function') throw Error('该试玩未提供对象显隐接口');
      const before = scene.visibilityReader()(p.id);
      if (!before) throw Error('该对象已离开当前场景');
      const value = typeof p.visible === 'boolean' ? p.visible : !before.localVisible;
      adapter.setVisible(p.id, value);
      scene.refreshCamera();
      const node = adapter.inspect(p.id),
        after = layout.visibilityFields(node);
      if (!after || after.localVisible !== value) throw Error('对象未接受显隐修改');
      send('visibility', {
        requestId: p.requestId,
        node,
        before,
        after,
        metrics: metrics.read(),
        paused: clock.paused,
      });
    },
    worldCamera(p) {
      if (p.action === 'hover') {
        preview(() => pickWorld(p), { requestId: p.requestId });
        return;
      }
      if (p.action === 'pick') {
        if (clock.paused) notifyPick(pickWorld(p), p, true);
        return;
      }
      scene.worldCommand(p);
      refresh();
    },
    cameraLens(p) {
      if (scene.kind !== 'cocos') throw Error('当前试玩未提供可编辑的相机');
      const before = scene.active.inspect(p.id)?.lens;
      scene.active.setLens(p.id, p.key, p.value);
      selected = p.id;
      send('cameraLens', { requestId: p.requestId, before, node: scene.active.inspect(p.id) });
    },
  };

  return {
    commands,
    refresh,
    openWorld,
    set pickBottom(value) {
      bottom = !!value;
    },
    hover({ x, y, stamp, altKey }) {
      preview(() => pickLive(x, y, altKey), { stamp });
    },
    choose(x, y, event) {
      notifyPick(pickLive(x, y, event.altKey), event);
    },
    reset() {
      selected = null;
      selectionIds = [];
      send('inspection', { node: null });
    },
  };
}
