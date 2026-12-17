import { prologue } from './prologue.js';
import { createDOMLayout } from './dom-layout.js';
import { localizeParamReports } from './parameters.js';
import { prepareRvRewind } from '../runtime/adapters/rv-rewind.js';
// Prepare an in-memory copy. The selected file and its script order stay intact.
const virtualBase = 'https://playable.invalid/';
const manifestBase = "const base = new URL('.', location.href).href;";
const withBase = "const base = new URL('.', document.baseURI).href;";
// Opaque-origin preview frames cannot use browser storage. Some otherwise
// offline playables read settings during boot. Give each run its own store.
function sessionStorageFallback() {
  for (const key of ['localStorage', 'sessionStorage']) {
    try {
      if (window[key]) continue;
    } catch {
      /* sandboxed origin */
    }
    const values = new Map();
    const api = {
      get length() {
        return values.size;
      },
      key: (index) => Array.from(values.keys())[Number(index) >>> 0] ?? null,
      getItem: (name) => values.get(String(name)) ?? null,
      setItem: (name, value) => {
        values.set(String(name), String(value));
      },
      removeItem: (name) => {
        values.delete(String(name));
      },
      clear: () => values.clear(),
    };
    const store = new Proxy(api, {
      get: (obj, name) => (name in obj ? obj[name] : values.get(String(name))),
      set: (obj, name, value) => {
        values.set(String(name), String(value));
        return true;
      },
      deleteProperty: (obj, name) => {
        values.delete(String(name));
        return true;
      },
      ownKeys: () => Array.from(values.keys()),
      getOwnPropertyDescriptor: (obj, name) =>
        values.has(name) ? { enumerable: true, configurable: true } : undefined,
    });
    try {
      Object.defineProperty(window, key, { value: store, configurable: true });
    } catch {}
  }
}

// Native file drags can enter the sandbox before ever crossing the host page.
function receivePreviewDrops(session) {
  const { port1, port2 } = new MessageChannel();
  const send = port1.postMessage.bind(port1);
  parent.postMessage({ channel: 'playable-review-v1', session, type: 'fileDropPort' }, '*', [port2]);
  for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
    window.addEventListener(
      type,
      (event) => {
        if (!event.isTrusted || !event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (type === 'dragenter' || type === 'dragover') {
          event.dataTransfer.dropEffect = 'copy';
          if (type === 'dragenter') send({ type: 'enter' });
        } else if (type === 'drop') {
          send({ type: 'drop', files: Array.from(event.dataTransfer.files) });
        } else if (!event.relatedTarget) send({ type: 'leave' });
      },
      true,
    );
  }
}

const sessionHeader = (session) => 'window.__reviewSession=' + JSON.stringify(session) + ';\n';

// Reuse the exact prepared preview. Treat logged game input as data, including
// strings containing a script end tag or property names such as __proto__.
export function withReplayPlan(doc, session, plan) {
  const marker = sessionHeader(session);
  const start = doc.indexOf(marker);
  if (start < 0) throw Error('无法定位原试玩的运行环境');
  const offset = start + marker.length;
  // Pass only the startup clocks here. The full trace travels by structured
  // clone after the candidate has installed its private receiver. Neither
  // interaction history nor the image signatures belong in persistent srcdoc.
  const { rows, frames, target, ...header } = plan;
  const data = JSON.stringify(JSON.stringify(header)).replace(/</g, '\\u003c');
  return doc.slice(0, offset) + 'window.__reviewReplay=JSON.parse(' + data + ');\n' + doc.slice(offset);
}

export function prepare(html, session, runtime) {
  html = prepareRvRewind(html);
  if (window.prepareSandPreview) html = window.prepareSandPreview(html);
  html = localizeParamReports(html);
  // Our single-file Cocos packer resolves its embedded resource map against a
  // directory. An about:srcdoc URL has no directory, so use the injected base.
  if (html.includes('function localURL(input)') && html.includes('const manifest =')) {
    html = html.replace(manifestBase, withBase);
  }
  const code =
    '(' +
    receivePreviewDrops.toString() +
    ')(' +
    JSON.stringify(session) +
    ');\n(' +
    sessionStorageFallback.toString() +
    ')();\n' +
    sessionHeader(session) +
    (window.location?.hash === '#image-replay' ? 'window.__reviewImages=true;\n' : '') +
    (window.reviewPackage.edition === 'lite'
      ? ''
      : 'window.__reviewDOMLayout=(' + createDOMLayout.toString() + ')();\n') +
    runtime;
  const policy =
    "default-src data: blob:; script-src 'unsafe-inline' 'unsafe-eval' blob: data:; " +
    "style-src 'unsafe-inline' blob: data:; connect-src blob: data:; form-action 'none'";
  const tag =
    '<meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '">' +
    '<base href="' +
    virtualBase +
    '"><script>' +
    code.replace(/<\/script/gi, '<\\/script') +
    '<' +
    '/script>';
  // Only match document prologue markup. Text in JS, comments or templates
  // later in a headless HTML fragment must never determine the insertion point.
  return html.replace(prologue, (prefix) => prefix + tag);
}
