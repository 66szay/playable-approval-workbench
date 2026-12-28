import { $ } from '../ui/dom.js';
export function readRuntime() {
  return new TextDecoder().decode(
    Uint8Array.from(atob(window.reviewPackage.runtimeBase64), (c) => c.charCodeAt(0)),
  );
}
export function bindGameActions(importFile, workbench, closeGame) {
  function restart(stageId) {
    importFile.cancel();
    return workbench.restart(stageId);
  }
  $('restart-button').onclick = () => restart();
  $('switch-game').onclick = () => {
    if (workbench.projects?.active) return workbench.projects.center();
    if (workbench.confirmLeave('换包')) $('file-input').click();
  };
  $('close-game').onclick = () => {
    if (workbench.projects?.active) return workbench.projects.closePreview();
    if (!workbench.confirmLeave('关闭')) return;
    importFile.cancel();
    closeGame();
  };
  return restart;
}
export function showFrame(name) {
  if (name) document.body.removeAttribute('data-launch');
  $('file-name').textContent = name || '试玩视口';
  $('file-name').title = name || '';
  $('game-actions').hidden = !name;
  $('scene-switch').hidden = !name;
  $('stage-empty').hidden = !!name;
  $('frame-wrap').hidden = !name;
}
export function navigateFrame(frame, doc) {
  // The first inline script may read the viewport immediately. Commit layout
  // before navigation so a fresh frame and a replay start at the same size.
  if (!frame.clientWidth || !frame.clientHeight) throw Error('无法初始化试玩画布');
  frame.srcdoc = doc;
}
export function mountFrame(name, doc, before) {
  const frame = document.createElement('iframe');
  frame.id = 'game-frame';
  frame.title = name + ' · 试玩画面';
  frame.setAttribute('sandbox', 'allow-scripts allow-pointer-lock');
  frame.setAttribute('allow', 'autoplay');
  $('frame-wrap').insertBefore(frame, $(before));
  navigateFrame(frame, doc);
  return frame;
}
