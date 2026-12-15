import { installReviewParams } from '../parameters/runtime.js';
import { prepare } from '../source/index.js';

// Reopen one package in an opaque-origin frame, independently of the active game.
export function probeStartup(html, paths) {
  const frame = document.createElement('iframe');
  const session = crypto.randomUUID();
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.style.cssText =
    'position:fixed;width:390px;height:844px;left:-2000px;top:0;pointer-events:none;opacity:0';

  // Serialize the installer as an expression so bundling may rename its function.
  const code =
    'const pkgParams=(' +
    installReviewParams.toString() +
    ')();' +
    'addEventListener("message",e=>{if(e.source===parent && e.data==="list")' +
    'parent.postMessage({session:window.__reviewSession,type:"pkg-report",report:pkgParams.list()},"*")});';
  frame.srcdoc = prepare(html, session, code);

  return new Promise((resolve, reject) => {
    let last;
    function end(error) {
      clearTimeout(timer);
      clearInterval(tick);
      window.removeEventListener('message', receive);
      frame.remove();
      if (error) reject(error);
      else resolve(last);
    }
    function receive(event) {
      const m = event.data;
      if (event.source !== frame.contentWindow || m?.session !== session || m.type !== 'pkg-report') return;
      last = m.report;
      if (last?.descriptors?.length && paths.every((key) => Object.hasOwn(last.values, key))) end();
    }
    const timer = setTimeout(() => end(last?.descriptors?.length ? null : Error('未收到参数报告')), 9000);
    const tick = setInterval(() => frame.contentWindow?.postMessage('list', '*'), 180);
    window.addEventListener('message', receive);
    document.body.append(frame);
  });
}
