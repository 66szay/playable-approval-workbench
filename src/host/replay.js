import { createBridge, frameMessage, postToFrame } from './bridge.js';
import { navigateFrame } from './frame.js';
import { withReplayPlan } from '../source/preview.js';

// Repeated branches always start from the original source, without embedding
// previous plans. A removed frame cannot retain its document through the map.
const originalDocs = new WeakMap();

function resize(candidate, size) {
  const valid = (value) => Number.isSafeInteger(value) && value > 0 && value <= 8192;
  if (!valid(size?.width) || !valid(size?.height)) throw Error('重演画布尺寸无效');
  candidate.style.width = size.width + 'px';
  candidate.style.height = size.height + 'px';
}

function prepareCandidate(source, session, plan) {
  const original = originalDocs.get(source) ?? source.srcdoc;
  const candidate = source.cloneNode(false);
  originalDocs.set(candidate, original);
  candidate.removeAttribute('srcdoc');
  candidate.id = 'replay-candidate';
  candidate.inert = true;
  candidate.setAttribute('aria-hidden', 'true');
  // Keep layout and rendering active. display:none would alter game startup.
  candidate.style.cssText =
    'position:absolute;top:0;left:0;border:0;opacity:0;pointer-events:none;color-scheme:dark';
  resize(candidate, plan.viewport);
  return { candidate, doc: withReplayPlan(original, session, plan) };
}

export function createReplay({ bridge, drop, adopt, receive }) {
  const full = window.reviewPackage.edition === 'full';
  const required = full ? ['ready', 'mode', 'metrics', 'tree'] : ['ready', 'mode'];
  let epoch = 0,
    cancel;
  function reset() {
    ++epoch;
    cancel?.(Error('试玩会话已切换'));
  }

  // Inspection has its own bridge and never enters commit/adopt. The original
  // viewport, selection, journal and input port remain exactly where they were.
  function createProbe(candidate, session, result, signal) {
    const probe = createBridge({
      frame: () => candidate,
      session: () => session,
      replies: ['historyPick'],
      timeoutMs: 8000,
    });
    const receivePick = (event) => {
      if (event.isTrusted) probe.receive(event);
    };
    let idle;
    function close() {
      clearTimeout(idle);
      window.removeEventListener('message', receivePick);
      signal.removeEventListener('abort', close);
      if (cancel === close) cancel = null;
      probe.reset();
      candidate?.remove();
      candidate = null;
    }
    cancel = close;
    window.addEventListener('message', receivePick);
    signal.addEventListener('abort', close, { once: true });
    return {
      get active() {
        return !!candidate?.isConnected && !signal.aborted && cancel === close;
      },
      async read(payload) {
        if (!this.active) throw Error('历史场景已释放，请重新点选');
        clearTimeout(idle);
        if (!result.display) idle = setTimeout(close, 30000);
        const { serial, generation } = result;
        const reply = await probe.request('historyPick', { serial, generation, ...payload }, signal);
        if (reply.serial !== serial || reply.generation !== generation) throw Error('历史帧已切换');
        return reply;
      },
      async pick({ x, y }) {
        return (await this.read({ x, y })).node;
      },
      async nodes(action, ids) {
        return (await this.read({ action, ids })).nodes;
      },
    };
  }

  async function stage(frame, onProgress, signal, inspectOnly) {
    reset();
    const ticket = epoch;
    const { iframe: source, session } = bridge;
    const current = () => ticket === epoch && source === bridge.iframe && session === bridge.session;
    if (!source?.isConnected || !session) throw Error('请先载入试玩');
    const { plan } = await bridge.request('replayPlan', { serial: frame.serial, inspectOnly }, signal);
    if (signal?.aborted) throw new DOMException('已取消重演', 'AbortError');
    if (!current()) throw Error('试玩会话已切换');
    if (
      plan?.serial !== frame.serial ||
      plan.inspectOnly !== inspectOnly ||
      !Number.isSafeInteger(plan.generation)
    )
      throw Error('重演记录与录制帧不匹配');
    const { candidate, doc } = prepareCandidate(source, session, plan);
    return new Promise((resolve, reject) => {
      const pending = new Map();
      let timer,
        port,
        result,
        progress = -1;
      function cleanup() {
        clearTimeout(timer);
        window.removeEventListener('message', listen);
        signal?.removeEventListener('abort', abort);
        cancel = null;
      }
      function abort() {
        fail(new DOMException('已取消重演', 'AbortError'));
      }
      function fail(error) {
        cleanup();
        candidate.remove();
        port?.close();
        reject(error);
      }
      function watch() {
        clearTimeout(timer);
        timer = setTimeout(() => fail(Error('重演超过 60 秒没有进展，已保留原现场')), 60000);
      }
      function checkSize() {
        for (const el of inspectOnly ? [candidate] : [source, candidate]) {
          if (el.clientWidth !== frame.viewport.width || el.clientHeight !== frame.viewport.height)
            throw Error('重演期间视口尺寸发生变化，请重试');
        }
      }
      function commit() {
        checkSize();
        const mode = pending.get('mode').data.payload;
        if (!port || !mode?.paused || (full && !mode.picking)) throw Error('重演未进入暂停状态');
        if (full && !Array.isArray(pending.get('tree').data.payload?.nodes))
          throw Error('无法读取重演场景中的对象');
        cleanup();
        bridge.reset();
        // Keep the source document and its drop port alive until the editor
        // has accepted all initial state from the new runtime.
        try {
          adopt(candidate);
          for (const type of required) receive(pending.get(type));
        } catch (error) {
          bridge.reset();
          adopt(source);
          postToFrame(source, session, 'mode', { paused: true, picking: full });
          if (full) postToFrame(source, session, 'tree');
          throw error;
        }
        // Moving an attached iframe reloads its document. Promote this sibling
        // in place, preserving the simulation and its JavaScript heap.
        drop().reset();
        source.remove();
        candidate.id = 'game-frame';
        candidate.removeAttribute('style');
        candidate.removeAttribute('aria-hidden');
        candidate.inert = !full;
        drop().connect(port);
        resolve(result);
      }
      function listen(event) {
        if (!event.isTrusted) return;
        const message = frameMessage(event, candidate, session);
        if (!message) return;
        const { type, payload: p } = message;
        try {
          if (!current()) throw Error('试玩会话已切换');
          if (type === 'fileDropPort') {
            if (port) event.ports[0]?.close();
            else port = event.ports[0];
          } else if (type === 'replayTraceRequest') {
            if (!plan.rows || p?.serial !== plan.serial || p?.generation !== plan.generation) return;
            postToFrame(candidate, session, 'replayTrace', {
              serial: plan.serial,
              generation: plan.generation,
              rows: plan.rows,
              frames: plan.frames,
            });
            // postMessage has cloned the trace. Keep only the header while
            // waiting for game startup, validation, and optional adoption.
            plan.rows = plan.frames = null;
          } else if (type === 'rewindFailed') {
            throw Error(p?.message || '重演未能恢复所选帧');
          } else if (result) {
            // Keep the previous game intact through the last acknowledgement.
            // During catch-up no events or samples enter the live journal.
            if (type === 'error') throw Error(p?.message || '重演确认失败');
            if (!required.includes(type)) return;
            pending.set(type, event);
            if (pending.size === required.length) commit();
          } else if (type === 'replaySize') {
            resize(candidate, p);
          } else if (type === 'replayProgress' && Number.isFinite(p?.done) && p.done > progress) {
            progress = p.done;
            watch();
            onProgress?.({ done: p.done, total: p.total });
          } else if (type === 'rewindReady') {
            if (
              p?.serial !== frame.serial ||
              p.generation !== plan.generation ||
              p.metrics?.frame !== frame.metrics.frame ||
              p.metrics?.elapsedMs !== frame.metrics.elapsedMs
            )
              throw Error('重演结果与所选录制帧不一致');
            checkSize();
            result = { serial: p.serial, generation: p.generation, metrics: p.metrics };
            if (!inspectOnly && Array.isArray(p.rebuilt)) {
              result.rebuilt = p.rebuilt
                .slice(0, 4100)
                .filter(
                  (r) =>
                    Array.isArray(r) &&
                    Number.isSafeInteger(r[0]) &&
                    ['cocos', '2d', 'three', 'webgl', 'native'].includes(r[1]),
                );
              result.stateBytes = p.stateBytes;
            }
            if (inspectOnly) {
              result.display = !!frame.stateOnly;
              cleanup();
              port?.close();
              resolve(createProbe(candidate, session, result, signal));
              return;
            }
            watch();
            postToFrame(candidate, session, 'replayCommit', { serial: p.serial, generation: p.generation });
          }
        } catch (error) {
          fail(error);
        }
      }
      cancel = fail;
      watch();
      signal?.addEventListener('abort', abort, { once: true });
      window.addEventListener('message', listen);
      try {
        source.before(candidate);
        navigateFrame(candidate, doc);
      } catch (error) {
        fail(error);
      }
    });
  }
  return {
    reset,
    restore: (frame, progress, signal) => stage(frame, progress, signal, false),
    inspect: (frame, progress, signal) => stage(frame, progress, signal, true),
  };
}
