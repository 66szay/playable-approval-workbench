import { createRewind } from './rewind.js';
import { isAutoplayInput } from './replay-input.js';
import { createState2D } from './full/state-2d.js';
import { createThreeHistory } from './adapters/three-history.js';
import { createCocosHistory, recordedCocosObjects } from './adapters/cocos-history.js';
import { createPictureSampler } from './state-picture.js';
import { maskLiveOverlays, visibleOverlays } from './embedded-overlays.js';
import { visible } from './recording-surface.js';
import { sanitizeFrameNode } from './full/frame-index.js';
import { historyHits, queryHistory } from './full/history-query.js';
import { captureProjection, previewProjection } from './adapters/preview-3d.js';
import { retirementBatch, recordingProfile, recordingInterval, usesStyleCache } from './state-budget.js';
import { applyFrameEdits } from './full/frame-edits.js';

const MB = 1024 * 1024;

// Descriptors change when the game reports or a parameter is applied. A frame
// only transmits a new immutable set when its encoded content changes.
export function parameterSnapshot(report) {
  const fields = [];
  let chars = 0;
  for (const d of report.descriptors || []) {
    if (!d?.path || d.hidden || !Object.hasOwn(report.values || {}, d.path)) continue;
    const value = report.values[d.path];
    if (value === undefined || /password|token|secret|credential|密码|令牌/i.test(d.path)) continue;
    const entry = { path: d.path, label: d.label || d.name || d.path, type: d.type || typeof value, value };
    for (const k of ['options', 'readonly', 'group', 'target', 'node', 'mode'])
      if (d[k] != null) entry[k] = d[k];
    const encoded = JSON.stringify(entry);
    if (encoded.length > 4096 || chars + encoded.length > 65536) continue;
    chars += encoded.length;
    fields.push(entry);
    if (fields.length === 512) break;
  }
  return JSON.stringify(fields);
}

export function createStateRecorder({
  clock,
  send,
  read,
  repeat,
  replay,
  inspectFrame,
  getScene,
  params,
  now,
}) {
  const rewind = createRewind({ clock, send, replay, stateMode: true });
  const samples = new Map();
  let serial = replay.plan?.highSerial || 0,
    last = -Infinity,
    enabled = true,
    input = false,
    cost = 0,
    nextInterval = 1000 / 24,
    traffic = 0,
    bytes = 0,
    active,
    parameterData,
    paramsDirty = true,
    profile,
    lastViewport;
  const flat = createState2D({
    now,
    enabled: () =>
      enabled &&
      !active &&
      !replay.plan?.inspectOnly &&
      !window.rv?.__reviewRewind &&
      getScene?.()?.kind !== 'cocos' &&
      !getScene?.()?.three &&
      !getScene?.()?.webglHistory,
  });
  const three = createThreeHistory(() => getScene?.()?.three);
  const cocos = getScene && createCocosHistory();
  const pictures = createPictureSampler(() => enabled && !active && !clock.paused && !replay.playing);
  const native = { show: (id) => rewind.preview(id), leave: rewind.leave };
  const dormant = new Map(),
    pauses = new Map();
  function forget(id) {
    const sample = samples.get(id);
    if (sample) {
      bytes -= sample.bytes;
      samples.delete(id);
      dormant.delete(id);
      pauses.delete(id);
    }
  }
  function release({ first, ids = [], protect, keep }) {
    if (samples.has(protect)) {
      if (keep && dormant.delete(protect)) pauses.set(protect, true);
      if (!keep && pauses.delete(protect)) dormant.set(protect, true);
    }
    if (first != null) {
      replay.release(first);
      rewind.releaseBefore(first);
      for (const id of samples.keys()) {
        if (id >= first) break;
        forget(id);
      }
    }
    for (const id of ids) {
      replay.discard(id);
      rewind.discard(id);
      forget(id);
    }
  }
  function store(info, driver, result, method, picture) {
    if (!result || !Number.isFinite(result.bytes) || result.bytes < 0 || result.bytes > 8 * MB) return;
    if (samples.has(info.serial)) forget(info.serial);
    const item = { ...result, driver, method, viewport: info.viewport, picture };
    // The host keeps a smaller, separate hot index. Evicting it must not
    // leave an otherwise available picture without its original hit regions.
    if (method === '2d' && info.objectData) {
      item.objectData = info.objectData;
      item.bytes += info.objectData.length * 2;
    }
    if (method === '2d' && usesStyleCache(info.profile)) item.dense = true;
    if (picture) {
      // A late encode may belong to a truncated branch or discarded frame.
      // Charge the compressed size to the same budget as the object state.
      picture.then((shot) => {
        if (samples.get(info.serial) !== item) return;
        if (!shot && (!item.state || item.requiresPicture)) {
          forget(info.serial);
          send('stateEvicted', { ids: [info.serial] });
        } else if (shot) {
          bytes += shot.blob.size;
          item.bytes += shot.blob.size;
          trim();
        }
      });
    }
    if (method === 'cocos' || method === 'three') {
      try {
        const projection = captureProjection(method, item.state, getScene?.()?.three);
        if (
          projection &&
          Number.isFinite(projection.bytes) &&
          projection.bytes > 0 &&
          projection.bytes <= 32768
        ) {
          item.projection = projection;
          item.bytes += projection.bytes;
        }
      } catch {
        /* A miniature is optional. Don't discard the scene state. */
      }
    }
    samples.set(info.serial, item);
    (info.stop ? pauses : dormant).set(info.serial, true);
    info.localState = method;
    if (item.approximate) info.approximate = true;
    bytes += item.bytes;
    trim();
  }
  function trim() {
    const dropped = [];
    while (bytes > 64 * MB || samples.size > 4100) {
      const victims =
        dormant.size > 1 || !pauses.size ? retirementBatch(dormant.keys()) : [pauses.keys().next().value];
      for (const id of victims) {
        forget(id);
        dropped.push(id);
      }
    }
    if (dropped.length) send('stateEvicted', { ids: dropped });
  }
  function leave() {
    if (!active) return;
    const previous = active;
    try {
      if (previous.driver.leave() === false) throw Error('无法还原暂停现场，请重新载入试玩');
      active = null;
      getScene?.()?.resetHistoryPicker();
      previous.resumeCamera?.();
    } finally {
      previous.unmask?.();
    }
  }
  function show(id, shot) {
    if (!clock.paused) throw Error('需要先暂停试玩');
    const item = samples.get(id);
    const scene = getScene?.();
    const resized = item && (item.viewport.width !== innerWidth || item.viewport.height !== innerHeight);
    if (!item || (item.driver !== flat && resized && !shot)) {
      leave();
      return null;
    }
    if (active?.driver !== item.driver) {
      leave();
      // The live picker must use the exact same observer after a read-only
      // timeline visit. Retain its pose across seeks within this driver.
      active = { driver: item.driver, method: item.method, resumeCamera: scene?.suspendCamera() };
      if (item.driver === cocos) active.unmask = maskLiveOverlays();
    }
    if (active.id === id) {
      if (active.edited) {
        if (!item.driver.edit([])) throw Error('无法恢复原始回放画面');
        active.edited = false;
        scene?.resetHistoryPicker();
      }
      return item.method;
    }
    active.id = id;
    active.edited = false;
    active.recorded = null;
    active.imageOnly = false;
    try {
      scene?.resetHistoryPicker();
      if (
        item.state &&
        !item.requiresPicture &&
        (!resized || item.driver === flat) &&
        item.driver.show(item.state, item.driver === cocos ? shot : undefined)
      )
        return item.method;
    } catch {
      // A replaced sprite, destroyed object or different scene is expected.
    }
    if (shot) {
      item.driver.leave();
      active.imageOnly = true;
      if (item.driver === cocos && item.state && inspectFrame)
        active.recorded = recordedCocosObjects(item.state);
      return item.method;
    }
    leave();
    return null;
  }
  // No game ticks, pause, state swap or live-canvas copy on hover.
  async function preview({ requestId, serial, action }) {
    const item = samples.get(serial);
    if (action === 'attachment') {
      let recording;
      try {
        recording = await item?.picture;
        if (!recording && item?.driver === flat && item.state && !item.approximate)
          recording = await flat.attachment(item.state);
      } catch {
        // Rejected image resources and released state still permit a text note.
      }
      send('statePreview', {
        requestId,
        serial,
        recording: samples.get(serial) === item ? recording : undefined,
      });
      return;
    }
    let bitmap,
      compact = false,
      diagram = false,
      picture = false;
    if (item) {
      const { width, height } = item.viewport;
      const scale = Math.min(1, 192 / width, 232 / height);
      const w = Math.max(1, Math.round(width * scale)),
        h = Math.max(1, Math.round(height * scale));
      try {
        const shot = await item.picture;
        if (shot) {
          bitmap = await createImageBitmap(shot.blob, { resizeWidth: w, resizeHeight: h });
          picture = true;
        } else if (item.projection) {
          diagram = true;
          bitmap = await previewProjection(item.projection, w, h);
        } else if (item.driver.preview) {
          compact = action === 'card' && item.dense && !clock.paused;
          bitmap = await item.driver.preview(item.state, w, h, clock.paused, compact);
          diagram = compact || item.driver !== flat;
        }
      } catch {
        /* Use an object diagram when thumbnail rendering is unavailable. */
      }
    }
    try {
      if (bitmap && samples.get(serial) === item) {
        send('statePreview', { requestId, serial, bitmap, diagram, picture, compact }, [bitmap]);
        return;
      }
    } catch {
      /* e.g. non-transferable images */
    }
    bitmap?.close();
    send('statePreview', { requestId, serial });
  }
  let viewRevision = 0;
  async function command(p) {
    const { requestId, serial: id, action } = p;
    if (action === 'leave') {
      ++viewRevision;
      leave();
      if (requestId) send('stateView', { requestId });
      return;
    }
    if (action === 'show') {
      const revision = ++viewRevision;
      const item = samples.get(id);
      const picture = await item?.picture;
      if (revision !== viewRevision || !clock.paused || samples.get(id) !== item) {
        send('stateView', { requestId, serial: id });
        return;
      }
      const method = show(id, picture);
      const editable = !!(method && inspectFrame && !active.imageOnly && active.driver.edit);
      const editableIds = editable ? active.driver.editableIds?.() : undefined;
      const partialCount = editable ? active.driver.partialCount || 0 : 0;
      if (active) active.projectOriginal = !!(picture && partialCount && active.driver === cocos);
      if (active) active.editable = editable && (editableIds ? new Set(editableIds) : true);
      send('stateView', {
        requestId,
        serial: id,
        method,
        editable,
        editableIds,
        partialCount,
        replicaCount: editable ? active.driver.replicaCount || 0 : 0,
        picture: active?.imageOnly || method === 'cocos' ? picture : undefined,
        projected: !!active?.recorded,
        unindexed: active?.imageOnly && !active.recorded,
        objectData: p.needIndex ? item?.objectData : undefined,
      });
      return;
    }
    if (!clock.paused || !active || !Number.isSafeInteger(id) || active.id !== id)
      throw Error('历史状态已经切换');
    if (active.imageOnly && !active.recorded) throw Error('该画面没有可查询的历史场景');
    if (action === 'edit') {
      if (!active.editable || active.imageOnly || !samples.has(id)) throw Error('当前帧仅支持批注');
      const scene = getScene();
      const result = applyFrameEdits(active, p.edits, scene);
      let nodes = result.nodes;
      if (result.applied && !nodes && p.ids?.length) {
        const reader = active.driver === cocos ? cocos : scene.historyReader(active.method);
        nodes = queryHistory(reader, { action: 'inspect', ids: p.ids });
      }
      const patch = result.applied && active.driver === cocos ? cocos.changes() : null;
      send(
        'stateView',
        { requestId, serial: id, applied: result.applied, nodes, patch },
        patch ? [patch] : [],
      );
      return;
    }
    if (action === 'tree' || action === 'inspect') {
      const reader =
        active.driver === flat
          ? null
          : active.driver === cocos
            ? cocos
            : getScene?.()?.historyReader(active.method);
      const nodes = queryHistory(active.recorded || reader, p);
      send('stateView', { requestId, serial: id, nodes });
      return;
    }
    if (action === 'pick') {
      const { x, y } = p;
      if (![x, y].every(Number.isFinite)) throw Error('无效坐标');
      if (active.recorded || (active.projectOriginal && !active.edited) || p.all) {
        let candidates;
        if (active.recorded) candidates = active.recorded.pickAll(x, y);
        else if (active.projectOriginal && !active.edited) candidates = cocos.pickOriginal(x, y);
        else if (active.driver === cocos) candidates = cocos.pickAll(x, y);
        else if (active.driver !== flat) candidates = getScene?.()?.pickHistory(x, y, active.method, true);
        send('stateView', { requestId, serial: id, ...historyHits(candidates || []) });
        return;
      }
      const node =
        active.driver === cocos
          ? cocos.pick(x, y)
          : active.driver !== flat
            ? getScene?.()?.pickHistory(x, y, active.method)
            : null;
      send('stateView', { requestId, serial: id, node: node && sanitizeFrameNode(node) });
      return;
    }
    throw Error('历史状态已经切换');
  }
  function cachePresentation(info, direct = false) {
    const scene = getScene?.();
    function capturePicture(engine, overlays) {
      if (replay.playing) return;
      try {
        return pictures.capture(info, engine, overlays);
      } catch {
        /* Keep the state even if the browser blocks the copy. */
      }
    }
    try {
      if (scene?.kind === 'cocos') {
        const state = cocos.capture();
        const overlays = visibleOverlays(visible);
        const picture = capturePicture(true, overlays);
        if (picture === null || (overlays.length && !picture)) return;
        // A node-only redraw would silently remove the recorded modal. Use
        // the composite image and the read-only recorded Cocos object index.
        if (overlays.length && state) state.requiresPicture = true;
        store(info, cocos, state || (picture && { state: null, bytes: 96 }), 'cocos', picture);
      } else if (scene?.three || scene?.webglHistory) {
        const driver = scene.three ? three : scene.webglHistory;
        const state = driver.capture();
        const picture = capturePicture(true);
        store(
          info,
          driver,
          state || (picture && { state: null, bytes: 96 }),
          scene.three ? 'three' : 'webgl',
          picture,
        );
      } else if (!window.rv?.__reviewRewind) {
        const dense = usesStyleCache(info.profile);
        const state = flat.capture(
          info.objectData,
          dense || scene?.kind === 'custom' || !!window.playableReviewScene,
          dense && !info.stop,
        );
        const picture = !state && !direct && !window.cc?.game && capturePicture(false);
        store(info, flat, state || (picture && { state: null, bytes: 96 }), '2d', picture);
      }
      if (direct && !info.localState)
        store(info, native, { state: info.serial, bytes: 32 }, 'native', capturePicture(false));
    } catch {}
  }
  function capture(stop = false) {
    if (
      !enabled ||
      active ||
      replay.playing ||
      !document.body ||
      !innerWidth ||
      !innerHeight ||
      (!stop && (clock.paused || clock.referenceHeld || document.readyState === 'loading'))
    )
      return;
    const t = clock.gameTime();
    if (!stop && t - last < (input ? recordingInterval(profile, cost, traffic, true) : nextInterval)) return;
    const started = now();
    const current = recordingProfile(getScene?.(), document.body, !!window.rv?.__reviewRewind);
    if (profile !== current) {
      profile = current;
      cost = traffic = 0;
      flat.resetCache();
    }
    if (usesStyleCache(profile) && !stop && !flat.prepare()) return;
    last = t;
    const viewport = { width: innerWidth, height: innerHeight };
    const info = {
      stateOnly: true,
      profile,
      serial: ++serial,
      metrics: read(),
      stop,
      viewport,
      surface: 'state',
      highlight:
        lastViewport && (lastViewport.width !== innerWidth || lastViewport.height !== innerHeight)
          ? 'resize'
          : input
            ? 'input'
            : null,
    };
    lastViewport = viewport;
    rewind.capture(info);
    const direct = !!info.canRestore;
    replay.capture(info, direct);
    if (inspectFrame) {
      try {
        info.objectData = inspectFrame(info, input);
      } catch {}
    }
    cachePresentation(info, direct);
    if (params && (paramsDirty || stop || input)) {
      try {
        const data = parameterSnapshot(params.list());
        if (data !== parameterData) info.parameterData = parameterData = data;
        paramsDirty = false;
      } catch {
        info.parameterData = parameterData = '[]';
      }
    }
    if (info.localState !== capture.lastMethod && !info.highlight) info.highlight = 'change';
    capture.lastMethod = info.localState;
    input = false;
    if (!stop) cost = cost * 0.75 + (now() - started) * 0.25;
    // A first scene snapshot is often much larger than the later sparse
    // updates. Limit its influence on the following recording cadence.
    traffic = traffic * 0.75 + Math.min(128 * 1024, samples.get(info.serial)?.bytes || 0) * 0.25;
    nextInterval = recordingInterval(profile, cost, info.localState ? traffic : 0);
    if (!info.localState) nextInterval = Math.max(80, nextInterval);
    info.sampleInterval = nextInterval;
    info.stateBytes = bytes;
    info.sampleCost = cost;
    if (!info.localState && !info.trace && !info.canRestore && !info.unavailable) return;
    send('recordedFrame', info);
  }
  function note(e) {
    if (enabled && !clock.paused && (e.isTrusted || isAutoplayInput(e)) && !e.repeat) input = true;
  }
  for (const type of ['pointerdown', 'touchstart', 'keydown', 'click']) window.addEventListener(type, note, true);
  repeat(() => {
    if (clock.gameTime() - last >= 115) capture();
  }, 60);
  document.addEventListener('DOMContentLoaded', () => capture(), { once: true });
  return {
    command,
    preview,
    leave,
    release,
    rebuild(info) {
      if (info) return cachePresentation(info);
      return { rebuilt: Array.from(samples, ([id, item]) => [id, item.method]), stateBytes: bytes };
    },
    paramsChanged() {
      paramsDirty = true;
    },
    sample: () => capture(),
    pause() {
      replay.pause();
      flat.resetCache();
      capture(true);
    },
    resume() {
      leave();
      rewind.resume();
      replay.resume();
      last = -Infinity;
    },
    invalidate() {
      leave();
      flat.resetCache();
      paramsDirty = true;
      rewind.invalidate();
    },
    set({ active: value }) {
      enabled = !!value;
      flat.resetCache();
      last = -Infinity;
      input = false;
    },
    replayPlan({ serial: target, requestId, inspectOnly }) {
      leave();
      send('replayPlan', {
        requestId,
        plan: replay.makePlan(target, rewind.generation + 1, serial, !!inspectOnly),
      });
    },
    restore(payload, closeCamera) {
      leave();
      flat.resetCache();
      const result = rewind.restore(payload, closeCamera);
      replay.truncate(payload.serial);
      for (const id of samples.keys()) if (id > payload.serial) forget(id);
      last = -Infinity;
      paramsDirty = true;
      parameterData = undefined;
      return result;
    },
  };
}
