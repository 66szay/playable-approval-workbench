import { prepareReference } from '../source/preview.js';
import { hash } from '../knowledge/zip.js';
import { decodeHtmlSource } from './html-source.js';
import { readKey, transaction } from '../storage/database.js';

// Only one playable may boot at a time. Retain bounded JPEGs across dialog
// reopens, never the original HTML, a browsing context or a live game.
const prefix = 'reference-cover.v1/';
let queue = Promise.resolve();

// Keep only a bounded set of compressed results. Content hashes invalidate
// a replaced project file even if its name and byte length are unchanged.
function remember(key, jpeg) {
  return transaction(['settings'], 'readwrite', (get) => {
    const store = get('settings');
    const rows = store.getAll(IDBKeyRange.bound(prefix, prefix + '\uffff'));
    rows.onsuccess = () => {
      const old = rows.result.sort((a, b) => b.time - a.time).slice(47);
      for (const entry of old) store.delete(entry.key);
      store.put({ key, jpeg, time: Date.now() }, key);
    };
  });
}

export function htmlCover({ item, read, signal }) {
  const job = queue.then(async () => {
    signal.throwIfAborted();
    const file = await read(item.id);
    signal.throwIfAborted();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const key = prefix + (item.digest || await hash(bytes));
    signal.throwIfAborted();
    const cached = await readKey('settings', key).catch(() => null);
    signal.throwIfAborted();
    if (cached?.jpeg instanceof Blob && cached.jpeg.type === 'image/jpeg' && cached.jpeg.size <= 262144)
      return cached.jpeg;
    const doc = prepareReference(decodeHtmlSource(bytes).text, window.reviewPackage.referenceCover);
    const jpeg = await capture(doc, signal);
    await remember(key, jpeg).catch(() => {});
    return jpeg;
  });
  queue = job.catch(() => {});
  return job;
}

function capture(doc, signal) {
  const frame = document.createElement('iframe');
  frame.dataset.referenceCover = '';
  frame.inert = true;
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('allow', "autoplay 'none'; fullscreen 'none'");
  frame.referrerPolicy = 'no-referrer';
  frame.style.cssText = 'position:fixed;left:0;top:0;width:288px;height:512px;opacity:0;border:0;pointer-events:none';
  let port, cleanup, animation;
  const timeout = AbortSignal.timeout(35000);
  const lifetime = AbortSignal.any([signal, timeout]);
  return new Promise((resolve, reject) => {
    function receive(event) {
      if (port || !event.isTrusted || event.source !== frame.contentWindow || event.origin !== 'null' ||
          event.data !== 'workbench-reference-cover' || event.ports.length !== 1) return;
      port = event.ports[0];
      port.onmessage = ({ data }) => {
        if (data === 'raf') {
          animation ??= requestAnimationFrame(() => {
            animation = null;
            port.postMessage('frame');
          });
          return;
        }
        if (data instanceof Blob && data.type === 'image/jpeg' && data.size && data.size <= 262144)
          resolve(data);
        else reject(Error('未能获取参考作品首屏。'));
      };
    }
    lifetime.throwIfAborted();
    window.addEventListener('message', receive);
    function abort() {
      reject(lifetime.reason);
    }
    function dispose() {
      lifetime.removeEventListener('abort', abort);
      window.removeEventListener('message', receive);
      if (animation != null) cancelAnimationFrame(animation);
      port?.close();
      frame.remove();
    }
    cleanup = dispose;
    lifetime.addEventListener('abort', abort, { once: true });
    document.body.append(frame);
    if (!frame.clientWidth || !frame.clientHeight) throw Error('无法初始化封面视口。');
    frame.srcdoc = doc;
  }).finally(() => cleanup?.());
}
