import { $, element } from '../ui/dom.js';
import { timecode } from './history.js';

// Zoom the existing input rail, keyframe markers and audio together. Keep a
// selected range stable during scrubbing, and follow the live end as it grows.
export function timeWindow(from, to, ms, zoom, previous) {
  if (zoom <= 1 || to <= from) return { from, to };
  const width = Math.max(1, Math.round((to - from) / zoom));
  const left =
    previous && previous.from <= ms && ms <= previous.to && ms !== to
      ? previous.from
      : Math.round(ms - width / 2);
  const start = Math.max(from, Math.min(to - width, left));
  return { from: start, to: start + width };
}

export const activeAt = (row, ms) => row.start <= ms && (row.end === null || ms < row.end);
const clamp = (n, max) => Math.min(max, Math.max(0, n));
const point = (ms) => timecode(ms, false) + '.' + String(Math.floor(ms % 1000)).padStart(3, '0');

export function audioLanes(rows, from, to, width) {
  const scale = width / Math.max(1, to - from);
  const clips = [],
    ends = [0, 0, 0];
  for (const row of rows) {
    if (row.start > to) break;
    if (row.end !== null && row.end <= from) continue;
    const x = clamp((row.start - from) * scale, width);
    const end = clamp(((row.end ?? to) - from) * scale, width);
    clips.push({ row, x, end });
  }
  // Reserve the top lane for music when present. Colliding shots share the
  // bottom lanes, with all voices still available in the cursor list.
  const loops = clips.some((c) => c.row.loop);
  for (const clip of clips) {
    const first = loops && !clip.row.loop ? 1 : 0;
    let lane = first;
    for (let i = first + 1; ends[lane] > clip.x && i < 3; i++) if (ends[i] < ends[lane]) lane = i;
    clip.lane = lane;
    ends[lane] = Math.max(ends[lane], clip.end);
  }
  return clips;
}

export function createAudioTrack({ audio, showAudio, selectTime, zoomChanged }) {
  const canvas = $('audio-track'),
    ctx = canvas.getContext('2d');
  const summary = $('audio-now'),
    details = $('audio-details'),
    zoom = $('audio-zoom');
  const tip = element('div');
  tip.id = 'audio-tip';
  tip.hidden = true;
  document.body.append(tip);
  let view,
    range,
    clips = [],
    current = [],
    gesture,
    selected,
    dirty = false;
  const caption = (row) => (row.muted ? '静音 · ' : '') + (row.loop ? '↻ ' : '') + audio.label(row);
  const describe = (row, at) => {
    const gain = row.levels?.findLast(([t]) => t <= at)?.[1] ?? row.gain;
    return [
      point(row.start) + ' – ' + (row.end === null ? '持续中' : point(row.end)),
      row.kind === 'media' ? '媒体' : 'Web Audio',
      gain !== null && !row.muted ? '采样增益 ' + Number(gain.toFixed(3)) : '',
      row.rate !== 1 ? row.rate + '×' : '',
      row.offset > 0 ? '偏移 ' + row.offset.toFixed(2) + 's' : '',
    ]
      .filter(Boolean)
      .join(' · ');
  };

  function locate(row, ms = row.start) {
    if (!view || !audio.list().some((r) => r.id === row.id)) return false;
    const target = Math.max(row.start, Math.min(ms, row.end === null ? ms : row.end - 0.01));
    if (!selectTime(target, row)) return false;
    selected = row.id;
    // Keep the precise audio time visible even if a 60 ms shot fell entirely
    // between two pictures. The video and annotation clock stays on its frame.
    view.exact = target;
    draw();
    return true;
  }
  audio.seek = locate;
  $('audio-assets').onclick = () => showAudio();
  zoom.onchange = () => {
    range = null;
    zoomChanged();
  };

  function draw() {
    if (!view) return;
    const { from, to, ms, live, enabled } = view;
    // Audio updates can arrive between two image samples. At live speed use
    // their clock for the current voices, retaining the frame clock on replay.
    const at = live && enabled ? Math.max(ms, audio.observedMs) : (view.exact ?? ms);
    view.at = at;
    const width = canvas.clientWidth,
      height = canvas.clientHeight;
    const all = audio.list();
    current = all.filter((row) => activeAt(row, at));
    const heard = current.filter((row) => !row.muted);
    const label = current.length
      ? (current.length > 1
          ? heard.length +
            ' 声' +
            (current.length > heard.length ? ' · 静音 ' + (current.length - heard.length) : '') +
            '　'
          : '') + current.map(caption).join('  ·  ')
      : all.length
        ? '此处无音频'
        : audio.count
          ? '等待游戏播放音频'
          : '暂无音频记录';
    summary.disabled = !current.length;
    summary.textContent =
      (view.exact != null && Math.abs(ms - at) >= 1
        ? '音频 ' + point(at) + ' · '
        : !live
          ? '游标处 · '
          : !enabled
            ? '已停录 · '
            : '') + label;
    summary.title = current.length ? '查看此刻所有声音，定位音频资产' : '仅显示游戏播放，面板试听不计入记录';
    canvas.dataset.clips = all.length;
    canvas.dataset.active = heard.length;
    if (!width || !height) return;
    const ratio = Math.min(3, devicePixelRatio || 1);
    if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
    if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!all.length) {
      clips = [];
      return;
    }
    const style = getComputedStyle(canvas);
    const color = (token) => style.getPropertyValue('--' + token).trim();
    const muted = color('muted'),
      accent = color('accent'),
      green = color('success'),
      text = color('text');
    clips = audioLanes(all, from, to, width);
    const lanes = clips.reduce((n, clip) => Math.max(n, clip.lane + 1), 1);
    const top = lanes === 1 ? height - 2 : 14;
    ctx.font = '11px "Segoe UI","Microsoft YaHei",sans-serif';
    ctx.textBaseline = 'middle';
    for (const clip of clips) {
      const { row, lane, x, end } = clip;
      const h = lane ? (height - 2 - top) / (lanes - 1) : top;
      const y = lane ? 1 + top + h * (lane - 1) : 1;
      const w = Math.max(2, end - x - 0.5);
      clip.y = y;
      clip.h = h;
      const ink = row.muted ? muted : row.loop ? green : accent;
      ctx.fillStyle = ctx.strokeStyle = ink;
      ctx.globalAlpha = w < 5 ? 0.9 : activeAt(row, at) ? 0.48 : 0.26;
      ctx.beginPath();
      ctx.roundRect(Math.min(width - 2, x), y, w, h - 1, Math.min(3, w / 2));
      ctx.fill();
      ctx.globalAlpha = 1;
      if (row.loop || selected === row.id) {
        ctx.setLineDash(selected === row.id ? [] : [3, 2]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (h >= 13 && w > 25) {
        ctx.save();
        ctx.clip();
        ctx.fillStyle = text;
        ctx.fillText(caption(row), x + 4, y + h / 2);
        ctx.restore();
      }
    }
    const x = clamp(((at - from) * width) / Math.max(1, to - from), width - 1);
    ctx.fillStyle = accent;
    ctx.fillRect(x, 0, 1.5, height);
  }

  function place(node, x, y) {
    node.style.left =
      Math.max(6, Math.min(innerWidth - node.offsetWidth - 6, x - node.offsetWidth / 2)) + 'px';
    node.style.top = Math.max(6, y - node.offsetHeight - 6) + 'px';
  }
  function popup(rows, at) {
    details.replaceChildren(element('strong', '', point(at) + ' · ' + rows.length + ' 个播放实例'));
    for (const row of rows) {
      const ids = audio.matches(row);
      for (const i of ids.length ? ids : [null]) {
        const b = element('button');
        b.type = 'button';
        b.append(
          element('span', '', caption(row) + (ids.length > 1 ? ' · ' + audio.name(i) : '')),
          element('small', '', describe(row, at) + (i === null ? ' · 未匹配资产' : '')),
        );
        b.disabled = i === null;
        b.onclick = () => {
          details.hidePopover();
          showAudio(i);
        };
        details.append(b);
      }
    }
    details.showPopover();
    const rect = summary.getBoundingClientRect();
    place(details, rect.x + rect.width / 2, rect.y);
  }
  summary.onclick = () => popup(current, view.at);
  details.ontoggle = () => summary.setAttribute('aria-expanded', String(details.matches(':popover-open')));

  function hit(event) {
    const box = canvas.getBoundingClientRect();
    const x = clamp(event.clientX - box.x, box.width),
      y = event.clientY - box.y;
    const ms = view.from + (x / box.width) * (view.to - view.from);
    let row,
      best = 5;
    for (const clip of clips) {
      if (y < clip.y - 1 || y > clip.y + clip.h) continue;
      const distance = Math.max(0, clip.x - x, x - clip.end);
      if (distance <= best) {
        row = clip.row;
        best = distance;
      }
    }
    return { row, ms, box };
  }
  canvas.onpointerdown = (event) => {
    if (event.button || !event.isPrimary) return;
    gesture = { x: event.clientX, ...hit(event) };
    canvas.setPointerCapture(event.pointerId);
    tip.hidden = true;
  };
  canvas.onpointermove = (event) => {
    const { row, ms, box } = hit(event);
    if (gesture) {
      if (gesture.drag || Math.abs(event.clientX - gesture.x) > 3) {
        gesture.drag = true;
        selectTime(ms);
      }
      return;
    }
    if (event.pointerType === 'touch') return;
    tip.hidden = !row;
    if (!row) return;
    tip.textContent =
      caption(row) +
      '\n' +
      describe(row, ms) +
      '\n点击定位' +
      (audio.matches(row).length ? '并查看资产' : '');
    place(tip, event.clientX, box.y);
  };
  canvas.onpointerup = () => {
    if (!gesture) return;
    const { row, ms, drag } = gesture;
    gesture = null;
    if (drag) return;
    if (!row) return selectTime(ms);
    if (!locate(row, ms)) return;
    const ids = audio.matches(row);
    if (ids.length === 1) showAudio(ids[0]);
    else popup([row], view.exact);
  };
  canvas.onpointercancel = () => {
    gesture = null;
  };
  canvas.onpointerleave = () => {
    tip.hidden = true;
  };
  new ResizeObserver(draw).observe(canvas);
  new MutationObserver(draw).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  audio.subscribe(() => {
    if (dirty) return;
    dirty = true;
    requestAnimationFrame(() => {
      dirty = false;
      draw();
    });
  });
  return {
    render(from, to, ms, live, enabled, preserve) {
      range = timeWindow(from, to, ms, Number(zoom.value), range);
      if (!preserve) selected = null;
      view = { ...range, ms, live, enabled, exact: preserve ? view?.exact : null };
      draw();
      return range;
    },
    reset() {
      zoom.value = '1';
      tip.hidden = true;
      details.hidePopover();
      selected = gesture = view = range = null;
    },
  };
}
