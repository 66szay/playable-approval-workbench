// The offline file never probes localhost. A launcher-created URL pairs once,
// then keeps a per-tab credential. No token is posted to a playable frame.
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
  async function request(action, data = {}, blob = false) {
    const body = data instanceof Blob ? data : JSON.stringify(data);
    const headers = {
      'Content-Type': data instanceof Blob ? 'application/octet-stream' : 'application/json',
    };
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetch('/api/' + action, {
      method: 'POST',
      body,
      headers,
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(action === 'chat/send' ? 100000 : 60000),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      if (response.status === 401 && error.error === 'AUTH') {
        sessionStorage.removeItem(key);
        stopped = true;
        socket?.close();
        offline('连接凭据已过期，请从启动器重新打开。');
      }
      const e = Error(error.message || '本机协同服务暂时不可用');
      e.code = error.error;
      e.status = response.status;
      throw e;
    }
    return blob ? response.blob() : response.json();
  }
  function listen() {
    if (stopped) return;
    socket = new WebSocket('ws://' + location.host + '/events', ['wb-v2', token]);
    socket.onmessage = (e) => {
      const message = JSON.parse(e.data);
      if (message.type === 'connected') {
        ready = true;
        attempt = 0;
        connected(message.value.projectId);
      } else event(message.type, message.value);
    };
    socket.onclose = () => {
      ready = false;
      if (stopped) return;
      offline('协同服务已断开，正在重连…');
      retry = setTimeout(listen, Math.min(8000, 800 * 2 ** Math.min(attempt++, 4)));
    };
  }
  async function start() {
    if (!local) return;
    try {
      if (pair) {
        const result = await request('pair', { key: pair });
        token = result.token;
        sessionStorage.setItem(key, token);
      } else token = sessionStorage.getItem(key);
      if (token) {
        await request('state');
        listen();
      } else offline('请从协同启动器打开工作台。');
    } catch (e) {
      offline(e.message);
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
