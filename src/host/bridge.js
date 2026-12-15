// Both editions use an opaque-origin iframe. Check the sender and session before
// correlating any reply. A session switch cancels every in-flight request.
export const uid = () =>
  globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);

const channel = 'playable-review-v1';
export function createBridge({ frame, session, timeoutMs = 3500, replies }) {
  const pending = new Map();
  function post(type, payload = {}) {
    frame()?.contentWindow?.postMessage({ channel, session: session(), type, payload }, '*');
  }
  function request(type, payload = {}) {
    const requestId = uid();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error('试玩未及时响应，请重新读取'));
      }, type === 'rewind' ? 20000 : timeoutMs);
      pending.set(requestId, { resolve, reject, timeout });
      post(type, { ...payload, requestId });
    });
  }
  function reset() {
    for (const entry of pending.values()) {
      clearTimeout(entry.timeout);
      entry.reject(new Error('试玩会话已切换'));
    }
    pending.clear();
  }
  // Returns a validated notification for the edition's own event handlers.
  function receive(event) {
    const message = event.data,
      source = frame()?.contentWindow;
    if (!source || event.source !== source || message?.channel !== channel || message.session !== session())
      return;
    const { type, payload } = message,
      id = payload?.requestId;
    const entry = pending.get(id);
    if (!entry || !(type === 'error' || replies.includes(type))) return message;
    clearTimeout(entry.timeout);
    pending.delete(id);
    if (type === 'error') entry.reject(new Error(payload.message || '无法完成操作'));
    else entry.resolve(payload);
  }
  return {
    post,
    request,
    reset,
    receive,
    get pendingCount() {
      return pending.size;
    },
  };
}
