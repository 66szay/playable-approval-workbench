import '../ui/layout.js';
import { createBridge, uid } from './bridge.js';
import { mountFrame, readRuntime } from './frame.js';
import { createReviewViewport } from '../ui/viewport.js';
import { createLiteReview } from '../review/lite.js';
import { createWorkspace } from '../workspace/index.js';
import { prepare } from '../source/index.js';
import { mountReviewFileDrop } from '../files/drop.js';
import { createPlayableImporter } from '../files/import.js';
import { $ } from '../ui/dom.js';
import '../ui/update.js';
import '../ui/theme.js';
const runtime = readRuntime();
const viewport = createReviewViewport(() => {});
const bridge = createBridge({
  frame: () => iframe,
  session: () => session,
  timeoutMs: 5000,
  replies: ['params', 'material', 'capture'],
});
const { post, request } = bridge;
let iframe,
  session,
  paused = false,
  timer;
function toast(text) {
  clearTimeout(timer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  timer = setTimeout(() => {
    $('toast').hidden = true;
  }, 3800);
}
const review = createLiteReview({ uid, toast, request, pause: () => post('mode', { paused: true }) });
const workbench = createWorkspace({
  request,
  toast,
  reload: (html, name, existing) => open(html, name, existing),
});
function setPlayback(stopped, ms) {
  paused = stopped;
  $('status-label').textContent = paused ? '已暂停' : '运行中';
  $('status-dot').dataset.state = paused ? 'paused' : 'on';
  $('pause-button').disabled = false;
  $('pause-button').firstElementChild.textContent = paused ? '▶' : 'Ⅱ';
  $('pause-label').textContent = paused ? '继续' : '暂停';
  iframe.inert = paused;
  review.playback(paused, ms);
}
let loadTicket = 0;
async function open(html, name, existing) {
  if (!/<[a-z][\s\S]*>/i.test(html)) throw Error('请选择包含 HTML 标记的单文件试玩');
  const id = uid(),
    doc = prepare(html, id, runtime);
  const reload = !!existing?.workspace;
  if (!review.beforeLoad(reload)) return;
  const ticket = ++loadTicket;
  await review.settle();
  if (ticket !== loadTicket) return;
  bridge.reset();
  drop.reset();
  iframe?.remove();
  session = id;
  review.open(id, name, html, reload);
  workbench.open(html, name, existing);
  $('file-name').textContent = name;
  $('file-name').title = name;
  $('status-label').textContent = '正在载入';
  $('status-dot').removeAttribute('data-state');
  $('pause-button').disabled = true;
  $('pause-label').textContent = '暂停';
  $('pause-button').firstElementChild.textContent = 'Ⅱ';
  $('stage-empty').hidden = true;
  $('frame-wrap').hidden = false;
  viewport.render();
  iframe = mountFrame(name, doc, 'brush-layer');
}
const importFile = createPlayableImporter((bytes, name, kind, existing) => {
  return open(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), name, existing);
}, toast);
const drop = mountReviewFileDrop(importFile, toast);
window.addEventListener('message', (event) => {
  const m = bridge.receive(event);
  if (!m) return;
  const p = m.payload || {};
  switch (m.type) {
    case 'fileDropPort':
      drop.connect(event.ports[0]);
      break;
    case 'ready':
      setPlayback(false);
      workbench.ready('dom');
      break;
    case 'mode':
      setPlayback(!!p.paused, p.elapsedMs);
      break;
    case 'paramsChanged':
      workbench.paramsChanged();
      break;
  }
});
$('skill-guide-button').onclick = () => $('skill-guide').showModal();
$('params-title').firstChild.textContent = '可调参数 ';
$('import-button').onclick = $('stage-import').onclick = () => $('file-input').click();
$('file-input').onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  importFile(file);
};
$('try-example').onclick = () => {
  const game = Uint8Array.from(atob('{{PRACTICE_HTML}}'), (c) => c.charCodeAt(0));
  importFile(new File([game], '补给练习.html', { type: 'text/html' }));
};
$('pause-button').onclick = () => {
  if (paused) review.close();
  post('mode', { paused: !paused });
};
$('group-image').open = true;
new ResizeObserver(viewport.render).observe($('stage-well'));
