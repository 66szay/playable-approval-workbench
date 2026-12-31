import { $, element } from '../ui/dom.js';
import { previewScale } from '../ui/viewport.js';

// Keep the live iframe mounted at its original size. A past frame can have
// a completely different aspect ratio. Ink must use the historical viewport.
export function createScreen() {
  const well = $('stage-well'),
    brush = $('brush-layer');
  const screen = element('div');
  screen.id = 'timeline-screen';
  screen.hidden = true;
  const picture = element(location.hash === '#image-replay' ? 'img' : 'div');
  picture.alt = '录制的试玩画面';
  picture.id = 'timeline-image';
  picture.draggable = false;
  screen.append(picture);
  well.append(screen);

  // No live scene mutations through controls behind a historical picture.
  const guarded = document.querySelectorAll(
    '#viewport-preview, #inspect-content, ' +
      '#world-toggle, .viewport-controls > :not(#game-actions), ' +
      '#params-pane, #materials-pane, #assets-pane > :not(.resource-groups), ' +
      '#assets-pane .resource-groups > :not(#asset-search, #group-audio)',
  );
  let view, url;
  function layout() {
    if (!view) return;
    const ratio = previewScale(well, view.width, view.height);
    screen.style.width = view.width * ratio + 'px';
    screen.style.height = view.height * ratio + 'px';
  }
  new ResizeObserver(layout).observe(well);
  well.addEventListener('preview-scale', layout);
  function show(frame) {
    if (!view) {
      document.body.dataset.replay = '';
      $('pause-button').removeAttribute('aria-keyshortcuts');
      $('pause-button').title = '返回现场并继续试玩';
      $('timeline-play').setAttribute('aria-keyshortcuts', 'P');
      for (const el of guarded) el.inert = true;
      screen.append(brush);
      screen.hidden = false;
    }
    document.body.toggleAttribute('data-state-timeline', !!(frame.stateOnly && frame.localState));
    if (view?.width !== frame.viewport.width || view?.height !== frame.viewport.height) {
      view = frame.viewport;
      layout();
    }
    if (url) URL.revokeObjectURL(url);
    if (frame.blob) {
      url = URL.createObjectURL(frame.blob);
      picture.src = url;
    }
    picture.dataset.serial = frame.serial;
  }
  function hide() {
    if (!view) return;
    view = null;
    delete document.body.dataset.replay;
    delete document.body.dataset.stateTimeline;
    well.dispatchEvent(new Event('preview-live'));
    $('pause-button').setAttribute('aria-keyshortcuts', 'P');
    $('pause-button').title = '暂停或继续试玩 · P';
    $('timeline-play').removeAttribute('aria-keyshortcuts');
    for (const el of guarded) el.inert = false;
    $('frame-wrap').append(brush);
    screen.hidden = true;
    picture.removeAttribute('src');
    delete picture.dataset.serial;
    if (url) URL.revokeObjectURL(url);
    screen.removeAttribute('data-wait');
    url = null;
  }
  return { show, hide };
}
