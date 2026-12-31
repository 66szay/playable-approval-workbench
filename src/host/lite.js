import '../ui/layout.js';
import { createBridge, uid } from './bridge.js';
import { holdPlayable } from './reference-hold.js';
import { mountFrame, readRuntime, showFrame, bindGameActions } from './frame.js';
import { createReplay } from './replay.js';
import { createReviewViewport } from '../ui/viewport.js';
import { createLiteReview } from '../review/lite.js';
import { createTimeline } from '../timeline/panel.js';
import { createAudioHistory } from '../timeline/audio-history.js';
import { createWorkspace } from '../workspace/index.js';
import { prepare } from '../source/index.js';
import { stagePreview } from '../source/stages.js';
import { mountReviewFileDrop } from '../files/drop.js';
import { createPlayableImporter } from '../files/import.js';
import { $ } from '../ui/dom.js';
import '../ui/update.js';
import '../ui/theme.js';
import { mountProjects } from '../projects/manager.js';
import { examplePreview } from '../projects/example-preview.js';
const runtime = readRuntime();
const viewport = createReviewViewport(() => {});
const bridge = createBridge({
  frame: () => iframe,
  session: () => session,
  timeoutMs: 5000,
  replies: ['params', 'material', 'capture', 'rewind', 'replayPlan', 'stateView', 'statePreview'],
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
const replay = createReplay({
  bridge,
  receive,
  drop: () => drop,
  adopt(candidate) {
    iframe = candidate;
  },
});
const audio = createAudioHistory();
const timeline = createTimeline({
  audio,
  showAudio: (i) => workbench.showAudio(i),
  startStage: (id) => startStage(id),
  records: () => review.runRecords,
  post,
  request,
  replay: replay.restore,
  onRestore: (frame) => workbench.restoreEdits(frame),
  toast,
  matchViewport: viewport.match,
  pause: () => post('mode', { paused: true }),
  beforeMove: () => review.annotate(),
  closeBrush: () => review.close(),
  sync: syncLabels,
});
const review = createLiteReview({
  onRecord: (row, active, shot) => workbench.recordChanged(row, active, shot),
  changed: () => workbench.projects?.changed(),
  uid,
  toast,
  request,
  timeline,
  pause: () => post('mode', { paused: true }),
});
const workbench = createWorkspace({
  audio,
  post,
  resumeLive() {
    if (timeline.active) throw Error('请先返回现场或回溯到目标画面再托管');
    if (paused) $('pause-button').click();
  },
  updateNote: review.updateNote,
  holdPlayable: () => holdPlayable(bridge, timeline),
  reviewFrame: () => timeline.current,
  loadFile: (file) => importFile(file),
  jumpTo: (sessionId, row) => {
    if (sessionId !== session) throw Error('请回到记录批注的原始会话再定位。');
    timeline.jump(row);
  },
  request,
  toast,
  reload: (html, name, existing) => open(html, name, existing),
});
function syncLabels() {
  $('status-label').textContent = timeline.active ? '历史画面' : paused ? '已暂停' : '运行中';
  $('pause-label').textContent = timeline.active ? '继续试玩' : paused ? '继续' : '暂停';
}
function setPlayback(stopped, ms) {
  paused = stopped;
  syncLabels();
  $('status-dot').dataset.state = paused ? 'paused' : 'on';
  $('pause-button').disabled = false;
  $('pause-button').firstElementChild.textContent = paused ? '▶' : 'Ⅱ';
  iframe.inert = paused;
  review.playback(paused, ms);
}
let loadTicket = 0;
async function unmount() {
  const ticket = ++loadTicket;
  await review.settle();
  if (ticket !== loadTicket) return false;
  timeline.reset();
  replay.reset();
  bridge.reset();
  drop.reset();
  iframe?.remove();
  iframe = session = null;
  paused = false;
  $('status-dot').removeAttribute('data-state');
  $('pause-button').disabled = true;
  $('pause-label').textContent = '暂停';
  $('pause-button').firstElementChild.textContent = 'Ⅱ';
  return true;
}
async function closeGame() {
  if (!review.beforeLoad(false, '关闭') || !(await unmount())) return;
  review.unload();
  workbench.close();
  showFrame(null);
  $('status-label').textContent = '等待导入';
}
async function open(html, name, existing) {
  if (!/<[a-z][\s\S]*>/i.test(html)) throw Error('请选择包含 HTML 标记的单文件试玩');
  const id = uid(),
    preview = stagePreview(html, existing?.stageId),
    doc = prepare(html, id, runtime, preview.id);
  const reload = !!existing?.workspace;
  if (!review.beforeLoad(reload) || !(await unmount())) return;
  session = id;
  review.open(id, name, html, reload, preview.active);
  workbench.open(html, name, existing, preview);
  timeline.setPreview(preview);
  showFrame(name);
  $('status-label').textContent = '正在载入';
  viewport.render();
  iframe = mountFrame(name, doc, 'brush-layer');
}
const importFile = createPlayableImporter(
  (bytes, name, kind, existing) => {
    return open(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), name, existing);
  },
  toast,
  (file) => workbench.projects?.intercept(file),
);
const drop = mountReviewFileDrop(importFile, toast, (data) => workbench.projects.drop(data));
const startStage = bindGameActions(importFile, workbench, closeGame);
mountProjects(workbench, {
  toast,
  reviewBusy: () => paused || timeline.active || review.runRecords.some((row) => row.submission === 'draft'),
  cancelImport: importFile.cancel,
  closeGame,
  load: (bytes, name, info) =>
    open(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), name, info),
  beforeExit: (action) => review.beforeLoad(false, action),
  snapshot: review.snapshot,
  archived: review.archived,
});
$('note-text').addEventListener('input', () => workbench.projects?.changed());
function receive(event) {
  const m = bridge.receive(event);
  if (!m) return;
  const p = m.payload || {};
  workbench.autoplay.receive(m.type, p);
  timeline.receive(m.type, p);
  switch (m.type) {
    case 'fileDropPort':
      drop.connect(event.ports[0]);
      break;
    case 'ready':
      setPlayback(paused);
      workbench.ready('dom');
      break;
    case 'mode':
      setPlayback(!!p.paused, p.elapsedMs);
      break;
    case 'paramsChanged':
      workbench.paramsChanged();
      break;
  }
}
window.addEventListener('message', receive);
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
  importFile(new File([examplePreview(new TextDecoder().decode(game), true)], '补给练习.html', { type: 'text/html' }));
};
$('pause-button').onclick = () => {
  if (paused) review.close();
  post('mode', { paused: !paused });
};
$('group-image').open = true;
new ResizeObserver(viewport.render).observe($('stage-well'));
