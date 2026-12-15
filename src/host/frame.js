import { $ } from '../ui/dom.js';
export function readRuntime() {
  return new TextDecoder().decode(
    Uint8Array.from(atob(window.reviewPackage.runtimeBase64), (c) => c.charCodeAt(0)),
  );
}
export function bindGameActions(importFile, workbench, closeGame) {
  $('restart-button').onclick = () => {
    importFile.cancel();
    workbench.restart();
  };
  $('switch-game').onclick = () => {
    if (workbench.confirmLeave('换包')) $('file-input').click();
  };
  $('close-game').onclick = () => {
    if (!workbench.confirmLeave('关闭')) return;
    importFile.cancel();
    closeGame();
  };
}
export function showFrame(name) {
  $('file-name').textContent = name || '试玩视口';
  $('file-name').title = name || '';
  $('game-actions').hidden = !name;
  $('stage-empty').hidden = !!name;
  $('frame-wrap').hidden = !name;
}
export function mountFrame(name, doc, before) {
  const frame = document.createElement('iframe');
  frame.id = 'game-frame';
  frame.title = name + ' · 试玩画面';
  frame.setAttribute('sandbox', 'allow-scripts allow-pointer-lock');
  frame.setAttribute('allow', 'autoplay');
  frame.srcdoc = doc;
  $('frame-wrap').insertBefore(frame, $(before));
  return frame;
}
