// Local files share an opaque origin. Keep their launcher credential in this
// page's closure, separate from the session of the bound project.
export const filePage = location.protocol === 'file:' && window === window.top;
export const serviceOrigin = 'http://127.0.0.1:43127';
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
    fileToken,
    resumeProject,
    socket,
    stopped = false,
    ready = false,
    attempt = 0,
    retry;
  let origin = local ? location.origin : '',
    lifetime = new AbortController();
  const launcherToken = () => filePage ? fileToken : local && sessionStorage.getItem(key);
  async function request(action, data = {}, blob = false, signal) {
    // The page's original credential is only for its own origin. A managed
    // project runs on a separate loopback port and gets a fresh session.
    const binding = (local || filePage) && (action === 'project/bind' || action === 'launcher/ping');
    const destination = binding ? (filePage ? serviceOrigin : location.origin) : origin;
    const bearer = binding ? launcherToken() : token;
    if (!destination || (stopped && !binding) || (!bearer && action !== 'pair')) throw Error('请先启动协同服务。');
    const body = data instanceof Blob ? data : JSON.stringify(data);
    const headers = {
      'Content-Type': data instanceof Blob ? 'application/octet-stream' : 'application/json',
    };
    if (bearer) headers.Authorization = 'Bearer ' + bearer;
    const current = lifetime;
    const timeout = (binding && data.pick) || action === 'references/pick' ? 200000 :
      action === 'chat/send' ? 1800000 : action === 'project/git-save' ? 240000 :
      action === 'references/thumbnail' || action === 'project/thumbnail' ? 140000 : 60000;
    const response = await fetch(destination + '/api/' + action, {
      method: 'POST',
      body,
      headers,
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([current.signal, AbortSignal.timeout(timeout), signal].filter(Boolean)),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      if (response.status === 401 && error.error === 'AUTH' && current === lifetime) {
        if (filePage) fileToken = null;
        if (local && sessionStorage.getItem(key) === bearer) sessionStorage.removeItem(key);
        reset();
        offline('连接已过期，请重新连接。');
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
      // A stale project port must not keep closing a manual connection dialog.
      if (!attempt) offline('协同服务已断开，正在重连…');
      if (filePage && attempt >= 2) return;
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
  const valid = (packet) =>
    /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(packet?.origin) && /^[\w-]{43}$/.test(packet?.key);
  async function bindProject({ folder, doc }, pick) {
    if (!launcherToken()) throw Error('请重新连接本机协同服务。');
    reset();
    stopped = false;
    const current = lifetime;
    // Project commits replace the manifest atomically. Keep an in-place
    // connection from racing a draft save while the service checks that file.
    const prove = async () => {
      // A Windows volume watcher may miss the short-lived marker on a busy
      // drive. Each retry must prove the directory again with a fresh nonce.
      for (let attempt = 0; ; attempt++) {
        try {
          return await proveDirectory(folder, doc, pick, current);
        } catch (error) {
          if (!filePage || pick || error.code !== 'BIND_FAILED' || attempt >= 2) throw error;
          current.signal.throwIfAborted();
        }
      }
    };
    if (filePage && navigator.locks?.request)
      return navigator.locks.request('playable-project:' + doc.id, { signal: current.signal }, prove);
    return prove();
  }
  async function proveDirectory(folder, doc, pick, current) {
    const nonce = crypto.randomUUID();
    const name = 'bind-' + nonce + '.request';
    const meta = await folder.getDirectoryHandle('.workbench');
    current.signal.throwIfAborted();
    // A directory handle does not disclose an absolute path. Prove access to
    // this exact copy, even if two folders have identical manifests.
    await meta.getFileHandle(name, { create: true });
    try {
      current.signal.throwIfAborted();
      const proof = { id: doc.id, folderName: folder.name, nonce, pick };
      let packet;
      try {
        packet = await request('project/bind', proof);
      } catch (error) {
        if (!filePage || error.code !== 'RETRY_PROOF') throw error;
        // The service is now listening for this specific, unpredictable marker.
        current.signal.throwIfAborted();
        await meta.removeEntry(name);
        current.signal.throwIfAborted();
        await meta.getFileHandle(name, { create: true });
        current.signal.throwIfAborted();
        packet = await request('project/bind', proof);
      }
      if (!valid(packet)) throw Error('本机协同服务返回的工程地址无效。');
      origin = packet.origin;
      const result = await request('pair', { key: packet.key });
      token = result.token;
    } finally {
      await meta.removeEntry(name).catch(() => {});
    }
    current.signal.throwIfAborted();
    listen();
  }
  function attachFile(credential) {
    if (!filePage || !/^[\w-]{43}$/.test(credential)) throw Error('本机协同凭据无效。');
    reset();
    origin = serviceOrigin;
    stopped = false;
    fileToken = credential;
  }
  function detachFile() {
    if (!filePage || (!fileToken && !token)) return;
    fileToken = null;
    reset();
    offline('');
  }
  async function checkFile() {
    if (!fileToken || token) return;
    const current = lifetime;
    try {
      await request('launcher/ping');
    } catch {
      if (current !== lifetime) return;
      fileToken = null;
      offline('本机服务已断开，请重新连接。');
    }
  }
  async function start(packet) {
    if (!local && !desktop) return;
    if (desktop) {
      if (!valid(packet)) return;
      reset();
      origin = packet.origin;
    }
    stopped = false;
    const current = lifetime;
    try {
      if (desktop || pair) {
        const result = await request('pair', { key: desktop ? packet.key : pair });
        token = result.token;
        if (local) {
          sessionStorage.setItem(key, token);
          resumeProject = result.resumeProject;
        }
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
    ready = false;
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
    attachFile,
    detachFile,
    checkFile,
    bindProject,
    get resumeProject() {
      return resumeProject;
    },
    get launcher() {
      return !!launcherToken();
    },
    request,
    reset,
    get online() {
      return ready && !stopped && socket?.readyState === WebSocket.OPEN;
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
