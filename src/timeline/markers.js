import { $, element } from '../ui/dom.js';
import { timecode } from './history.js';

const reasons = { change: '画面变化', input: '操作', resize: '视口变化' };
export function reason(frame) {
  if (frame.note) return '批注';
  if (frame.pin) return '已标记';
  if (frame.stop) return '暂停';
  if (frame.serial === 1) return '开始';
  return reasons[frame.highlight] || '起点';
}

export function isKey(frame) {
  return frame.pin || frame.stop || frame.note || frame.highlight;
}
export function keyframes(frames) {
  return frames.filter((f, i) => i === 0 || isKey(f));
}

// Lay out only as many targets as the rail can fit. Keep the representative
// at its real timestamp and prioritise reviewer actions over automatic cuts.
const priority = (f) => (f.note ? 4 : f.pin ? 3 : f.stop ? 2 : f.highlight ? 1 : 0);
export function groupMarkers(events, start, end, width) {
  const span = Math.max(1, end - start);
  const groups = [];
  for (const frame of events) {
    const at = (frame.ms - start) / span;
    const last = groups.at(-1);
    if (last && (at - last.at) * width < 9) {
      last.count++;
      if (priority(frame) > priority(last.frame)) {
        last.frame = frame;
        last.at = at;
      }
    } else groups.push({ frame, at, count: 1 });
  }
  return groups;
}

export function createMarkers(track, { select, show, hide }) {
  const dots = new Map();
  let events = [],
    start = 0,
    end = 0;
  function make(frame) {
    const dot = element('button', 'tl-tick');
    dot.type = 'button';
    // The range is the single tab stop for the rail. Shift+arrows navigates
    // every keyframe, including the members of a dense cluster.
    dot.tabIndex = -1;
    dot.dataset.serial = frame.serial;
    dot.onpointerenter = (event) => {
      if (event.pointerType === 'touch') return;
      const rect = dot.getBoundingClientRect();
      show(frame, rect.left + rect.width / 2, rect.top, dot);
    };
    dot.onpointerleave = hide;
    dot.onclick = () => {
      hide();
      select(frame);
      $('timeline-seek').focus({ preventScroll: true });
    };
    return dot;
  }
  function draw() {
    const groups = groupMarkers(
      events.filter((f) => f.ms >= start && f.ms <= end),
      start,
      end,
      track.clientWidth,
    );
    const visible = new Set(groups.map((g) => g.frame));
    for (const [frame, dot] of dots) {
      if (visible.has(frame)) continue;
      if (dot.matches(':hover')) hide();
      dot.remove();
      dots.delete(frame);
    }
    for (const [i, { frame, at, count }] of groups.entries()) {
      let dot = dots.get(frame);
      if (!dot) {
        dot = make(frame);
        dots.set(frame, dot);
        track.insertBefore(dot, track.children[i] || null);
      }
      const kind = reason(frame);
      if (dot.dataset.kind !== kind || +dot.dataset.count !== count) {
        dot.dataset.kind = kind;
        dot.dataset.count = count;
        dot.setAttribute(
          'aria-label',
          kind +
            ' ' +
            timecode(frame.ms) +
            ' · 录制帧 ' +
            frame.serial +
            (count > 1 ? '，附近共 ' + count + ' 个关键帧' : ''),
        );
      }
      dot.style.left = at * 100 + '%';
    }
  }
  new ResizeObserver(draw).observe(track);
  return {
    render(frames) {
      events = keyframes(frames);
      draw();
    },
    range(from, to) {
      if (start === from && end === to) return;
      start = from;
      end = to;
      draw();
    },
    step(current, direction) {
      if (!current) return;
      const next =
        direction < 0
          ? events.findLast((e) => e.serial < current.serial)
          : events.find((e) => e.serial > current.serial);
      if (next) select(next);
    },
  };
}
