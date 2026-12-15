import { $, element } from '../ui/dom.js';
import { timecode } from './history.js';

const reasons = { change: '画面变化', input: '操作', resize: '视口变化' };
function reason(frame) {
  if (frame.note) return '批注';
  if (frame.pin) return '已标记';
  if (frame.stop) return '暂停';
  if (frame.serial === 1) return '开始';
  return reasons[frame.highlight] || '起点';
}

export function createKeyframes(select) {
  const strip = $('timeline-keys');
  const pin = $('timeline-pin');
  const cards = new Map();
  const popup = element('div');
  popup.id = 'timeline-hint';
  popup.hidden = true;
  const img = element('img'),
    caption = element('span');
  img.alt = '录制帧预览';
  popup.append(img, caption);
  document.body.append(popup);
  let preview, url, selected;

  function hide() {
    popup.hidden = true;
    if (url) URL.revokeObjectURL(url);
    img.removeAttribute('src');
    url = preview = null;
  }
  function show(frame, x, top) {
    if (!frame) return;
    if (frame !== preview) {
      hide();
      preview = frame;
      url = URL.createObjectURL(frame.blob);
      img.src = url;
      const scale = Math.min(246 / frame.width, Math.min(280, innerHeight * 0.34) / frame.height);
      img.style.width = Math.round(scale * frame.width) + 'px';
      img.style.height = Math.round(scale * frame.height) + 'px';
      caption.textContent = timecode(frame.ms) + '  ·  #' + frame.serial;
      popup.hidden = false;
    }
    const w = popup.offsetWidth;
    popup.style.left = Math.max(6, Math.min(x - w / 2, innerWidth - w - 6)) + 'px';
    popup.style.top = Math.max(6, top - popup.offsetHeight - 8) + 'px';
  }
  function make(frame) {
    const button = element('button', 'tl-key');
    button.type = 'button';
    button.dataset.serial = frame.serial;
    const thumbnail = element('img');
    thumbnail.src = URL.createObjectURL(frame.blob);
    thumbnail.alt = '';
    thumbnail.draggable = false;
    const text = element('span'),
      kind = element('b');
    text.append(kind, element('time', '', timecode(frame.ms)));
    button.append(thumbnail, text);
    function previewCard() {
      const box = button.getBoundingClientRect();
      show(frame, box.left + box.width / 2, box.top);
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
    return { button, thumbnail, kind };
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
    const important = frames.filter((f) => f.pin || f.stop || f.note).slice(-48);
    const auto = frames.filter((f) => f.highlight && !f.pin && !f.stop && !f.note);
    const visible = new Set([...important, ...auto.slice(important.length - 64)]);
    if (frames.length) visible.add(frames[0]);
    const following =
      strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 12 &&
      !strip.matches(':hover,:focus-within');
    for (const [frame, card] of cards) {
      if (visible.has(frame)) continue;
      if (frame === preview) hide();
      URL.revokeObjectURL(card.thumbnail.src);
      card.button.remove();
      cards.delete(frame);
    }
    let index = 0;
    for (const frame of frames) {
      if (!visible.has(frame)) continue;
      let card = cards.get(frame);
      if (!card) {
        card = make(frame);
        cards.set(frame, card);
        strip.insertBefore(card.button, strip.children[index] || null);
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
      index++;
    }
    if (following) strip.scrollLeft = strip.scrollWidth;
  }

  strip.addEventListener(
    'wheel',
    (event) => {
      if (event.deltaX || !event.deltaY || strip.scrollWidth <= strip.clientWidth) return;
      const start = strip.scrollLeft;
      strip.scrollLeft += event.deltaY;
      if (strip.scrollLeft !== start) event.preventDefault();
    },
    { passive: false },
  );
  window.addEventListener('blur', hide);
  window.addEventListener('resize', hide);
  document.addEventListener('scroll', hide, true);
  return { render, markActive, show, hide };
}
