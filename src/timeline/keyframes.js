import { $, element } from '../ui/dom.js';
import { timecode } from './history.js';
import { createMarkers, isKey, keyframes, reason } from './markers.js';
import { createStatePreviews } from './previews.js';

export function createKeyframes(select, request) {
  const previews = createStatePreviews(request);
  const strip = $('timeline-keys');
  const pin = $('timeline-pin');
  const cards = new Map();
  const popup = element('div');
  popup.id = 'timeline-hint';
  popup.setAttribute('role', 'tooltip');
  popup.hidden = true;
  const img = element('img'),
    caption = element('span'),
    tip = element('small', '', '点击后按 Shift + ← / → 逐个查看关键帧');
  img.alt = '录制帧预览';
  const canvas = element('canvas');
  canvas.hidden = true;
  popup.append(img, canvas, caption, tip);
  document.body.append(popup);
  const markers = createMarkers($('timeline-ticks'), { select, show, hide });
  let preview, url, selected, first;

  function hide() {
    popup.hidden = true;
    if (url) URL.revokeObjectURL(url);
    img.removeAttribute('src');
    previews.show(canvas, null);
    delete popup.dataset.serial;
    url = preview = null;
  }
  function show(frame, x, top, dot) {
    if (!frame) return;
    if (frame !== preview) {
      hide();
      preview = frame;
      img.hidden = !frame.blob;
      if (frame.stateOnly) previews.show(canvas, frame);
      if (frame.blob) {
        url = URL.createObjectURL(frame.blob);
        img.src = url;
        const scale = Math.min(
          320 / frame.width,
          (innerWidth - 30) / frame.width,
          Math.min(410, innerHeight * 0.48, Math.max(70, top - 58)) / frame.height,
        );
        img.style.width = Math.round(scale * frame.width) + 'px';
        img.style.height = Math.round(scale * frame.height) + 'px';
      }
      popup.dataset.serial = frame.serial;
      popup.hidden = false;
    }
    const kind = frame === first || isKey(frame) ? reason(frame) : '';
    const cluster = +dot?.dataset.count > 1 ? ' · 附近 ' + dot.dataset.count + ' 帧' : '';
    tip.hidden = !cluster;
    const label = (kind ? kind + ' · ' : '') + timecode(frame.ms) + ' · #' + frame.serial + cluster;
    if (caption.textContent !== label) caption.textContent = label;
    popup.dataset.kind = kind;
    anchor = { x, top };
    position();
  }
  let anchor;
  function position() {
    if (!anchor || popup.hidden) return;
    popup.style.left =
      Math.max(6, Math.min(anchor.x - popup.offsetWidth / 2, innerWidth - popup.offsetWidth - 6)) + 'px';
    popup.style.top = Math.max(6, anchor.top - popup.offsetHeight - 8) + 'px';
  }
  new ResizeObserver(position).observe(popup);
  function make(frame) {
    const button = element('button', 'tl-key');
    button.type = 'button';
    button.dataset.serial = frame.serial;
    const thumbnail = element('img');
    if (frame.blob) thumbnail.src = URL.createObjectURL(frame.blob);
    else {
      thumbnail.hidden = true;
      button.classList.add('state-key');
      strip.classList.add('state-keys');
    }
    thumbnail.alt = '';
    thumbnail.draggable = false;
    const mini = frame.stateOnly ? element('canvas') : null;
    if (mini) button.append(mini);
    const text = element('span'),
      kind = element('b');
    text.setAttribute('aria-hidden', 'true');
    text.append(kind, element('time', '', timecode(frame.ms)));
    button.append(thumbnail, text);
    function previewCard() {
      const box = button.getBoundingClientRect();
      const panel = $('timeline').getBoundingClientRect();
      show(frame, box.left + box.width / 2, panel.top >= 200 ? panel.top : box.top);
    }
    button.onpointerenter = (event) => {
      if (event.pointerType !== 'touch') previewCard();
    };
    button.onfocus = () => {
      if (button.matches(':focus-visible')) previewCard();
    };
    button.onpointerleave = button.onblur = hide;
    button.onclick = () => {
      hide();
      select(frame);
    };
    return { button, thumbnail, kind, mini };
  }

  function markActive(frame) {
    if (selected !== frame) {
      cards.get(selected)?.button.removeAttribute('aria-current');
      selected = frame;
      cards.get(frame)?.button.setAttribute('aria-current', 'true');
    }
    pin.disabled = !frame;
    pin.textContent = frame?.pin ? '取消标记' : '＋ 标记';
    pin.title = frame?.pin ? '取消手动标记，保留自动识别的关键帧' : '标记当前录制帧';
  }
  // Only thumbnails own long-lived object URLs. Release them on eviction and
  // reuse the same buttons while recording so keyboard focus and hover survive.
  function render(frames) {
    if (!frames.length) previews.reset();
    first = frames[0];
    const visible = keyframes(frames).slice(-2);
    if (preview && !frames.includes(preview)) hide();
    for (const [frame, card] of cards) {
      if (visible.includes(frame)) continue;
      if (frame === preview) hide();
      if (card.thumbnail.src) URL.revokeObjectURL(card.thumbnail.src);
      card.button.remove();
      cards.delete(frame);
    }
    for (const [index, frame] of visible.entries()) {
      let card = cards.get(frame);
      if (!card) {
        card = make(frame);
        cards.set(frame, card);
        strip.insertBefore(card.button, strip.children[index] || null);
        if (card.mini) previews.show(card.mini, frame);
      }
      const label = reason(frame);
      if (card.kind.textContent !== label) {
        card.kind.textContent = label;
        card.button.dataset.kind = label;
        card.button.setAttribute(
          'aria-label',
          '回看' + label + ' ' + timecode(frame.ms) + ' 录制帧 ' + frame.serial,
        );
      }
      if (frame === selected) card.button.setAttribute('aria-current', 'true');
    }
  }

  window.addEventListener('blur', hide);
  window.addEventListener('resize', hide);
  document.addEventListener('scroll', hide, true);
  return { render, markActive, show, hide, markers };
}
