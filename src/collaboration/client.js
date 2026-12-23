// Plain file:// pages never probe localhost. Browser sessions pair by URL once,
// native sessions receive a single-use key only through the trusted top frame.
export const desktop =
  location.origin === 'https://workbench.playable.invalid' &&
  window === window.top &&
  !!window.chrome?.webview;
const local = location.protocol === 'http:' && location.hostname === '127.0.0.1';
const pair = local ? new URLSearchParams(location.hash.slice(1)).get('pair') : null;
if (pair) history.replaceState(null, '', location.pathname);
const key = 'workbench.v2.session';

export function createClient({ event, connected, offline }) {
  let token,
    socket,
    stopped = false,
    ready = false,
    attempt = 0,
    retry;
  let origin = local ? location.origin : '',
    lifetime = new AbortController();
  async function request(action, data = {}, blob = false) {
    if (!origin || stopped || (!token && action !== 'pair')) throw Error('请先启动协同服务。');
    const body = data instanceof Blob ? data : JSON.stringify(data);
    const headers = {
      'Content-Type': data instanceof Blob ? 'application/octet-stream' : 'application/json',
    };
    if (token) headers.Authorization = 'Bearer ' + token;
    const current = lifetime;
    const response = await fetch(origin + '/api/' + action, {
      method: 'POST',
      body,
      headers,
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([current.signal, AbortSignal.timeout(action === 'chat/send' ? 1800000 : 60000)]),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      if (response.status === 401 && error.error === 'AUTH' && current === lifetime) {
        if (local) sessionStorage.removeItem(key);
        reset();
        offline(desktop ? '连接已过期，请重新连接。' : '连接凭据已过期，请从启动器重新打开。');
      }
      const e = Error(error.message || '本机协同服务暂时不可用');
      e.code = error.error;
      e.status = response.status;
      throw e;
    }
    const result = await (blob ? response.blob() : response.json());
    current.signal.throwIfAborted();
    return result;
  }
  function listen() {
    if (stopped || !token) return;
    const ws = (socket = new WebSocket('ws://' + new URL(origin).host + '/events', ['wb-v2', token]));
    socket.onmessage = (e) => {
      if (ws !== socket || stopped) return;
      const message = JSON.parse(e.data);
      if (message.type === 'connected') {
        ready = true;
        attempt = 0;
        connected(message.value.projectId);
      } else event(message.type, message.value);
    };
    socket.onclose = () => {
      if (ws !== socket || stopped) return;
      ready = false;
      offline('协同服务已断开，正在重连…');
      retry = setTimeout(listen, Math.min(8000, 800 * 2 ** Math.min(attempt++, 4)));
    };
  }
  function reset() {
    stopped = true;
    clearTimeout(retry);
    lifetime.abort();
    lifetime = new AbortController();
    socket?.close();
    socket = null;
    token = null;
    ready = false;
    attempt = 0;
  }
  async function start(packet) {
    if (!local && !desktop) return;
    if (desktop) {
      if (
        !packet ||
        !/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(packet.origin) ||
        !/^[\w-]{43}$/.test(packet.key)
      )
        return;
      reset();
      origin = packet.origin;
    }
    stopped = false;
    const current = lifetime;
    try {
      if (desktop || pair) {
        const result = await request('pair', { key: desktop ? packet.key : pair });
        token = result.token;
        if (local) sessionStorage.setItem(key, token);
      } else token = sessionStorage.getItem(key);
      if (token) {
        await request('state');
        listen();
      } else offline('请从协同启动器打开工作台。');
    } catch (e) {
      if (current === lifetime) offline(e.message);
    }
  }
  window.addEventListener('pagehide', () => {
    stopped = true;
    clearTimeout(retry);
    socket?.close();
  });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted && token) {
      stopped = false;
      listen();
    }
  });
  return {
    start,
    request,
    reset,
    get online() {
      return ready;
    },
    get paired() {
      return !!token;
    },
  };
}

export async function hashText(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
}
