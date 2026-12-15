// Both editions use an opaque-origin iframe. Check the sender and session before
// correlating any reply. A session switch cancels every in-flight request.
export const uid = () =>
  globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);

const channel = 'playable-review-v1';
export function postToFrame(iframe, session, type, payload = {}) {
  iframe?.contentWindow?.postMessage({ channel, session, type, payload }, '*');
}
export function frameMessage(event, iframe, session) {
  const source = iframe?.contentWindow;
  const message = event.data;
  if (source && event.source === source && message?.channel === channel && message.session === session)
    return message;
}
export function createBridge({ frame, session, timeoutMs = 3500, replies }) {
  const pending = new Map();
  function post(type, payload = {}) {
    postToFrame(frame(), session(), type, payload);
  }
  function request(type, payload = {}, signal) {
    const requestId = uid();
    return new Promise((resolve, reject) => {
      function cleanup() {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
        pending.delete(requestId);
      }
      function abort() {
        cleanup();
        reject(new DOMException('操作已取消', 'AbortError'));
      }
      const timeout = setTimeout(
        () => {
          cleanup();
          reject(new Error('试玩未及时响应，请重新读取'));
        },
        type === 'replayPlan' ? 60000 : type === 'rewind' ? 20000 : timeoutMs,
      );
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, { once: true });
      pending.set(requestId, { resolve, reject, cleanup });
      post(type, { ...payload, requestId });
    });
  }
  function reset() {
    for (const entry of pending.values()) {
      entry.cleanup();
      entry.reject(new Error('试玩会话已切换'));
    }
    pending.clear();
  }
  // Returns a validated notification for the edition's own event handlers.
  function receive(event) {
    const message = frameMessage(event, frame(), session());
    if (!message) return;
    const { type, payload } = message,
      id = payload?.requestId;
    const entry = pending.get(id);
    if (!entry || !(type === 'error' || replies.includes(type))) return message;
    entry.cleanup();
    if (type === 'error') entry.reject(new Error(payload.message || '无法完成操作'));
    else entry.resolve(payload);
  }
  return {
    post,
    request,
    reset,
    receive,
    get iframe() {
      return frame();
    },
    get session() {
      return session();
    },
    get pendingCount() {
      return pending.size;
    },
  };
}
