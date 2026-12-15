import { $, element } from '../ui/dom.js';
import { createHistory, timecode } from './history.js';
import { createScreen } from './screen.js';
import { bindPauseKey } from '../runtime/pause-key.js';
import { createKeyframes } from './keyframes.js';

export function createTimeline({ post, pause, beforeMove, closeBrush, sync, toast, busy = () => false }) {
  const history = createHistory(),
    { frames } = history;
  const screen = createScreen();
  const seek = $('timeline-seek'),
    play = $('timeline-play'),
    rate = $('timeline-rate');
  const marks = $('timeline-marks'),
    ticks = $('timeline-ticks');
  const keys = createKeyframes(select);
  const record = $('timeline-record');
  let cursor = null,
    paused = false,
    enabled = true,
    failed = false;
  let playing = false,
    timer = 0,
    pending = false,
    markerKey = '';
  const latest = () => frames.at(-1);
  const current = () => cursor || latest();

  function renderMarks() {
    const marked = frames.filter((f) => f.stop || f.note || f.pin).slice(-80);
    const key = marked.map((f) => f.serial + (f.note ? '*' : f.pin ? '+' : '')).join(',');
    if (markerKey !== key) {
      markerKey = key;
      marks.length = 1;
      ticks.replaceChildren();
      for (const f of marked) {
        const label =
          (f.note ? '批注 ' : f.pin ? '标记 ' : '暂停 ') + timecode(f.ms) + ' · 录制帧 ' + f.serial;
        marks.append(new Option(label, f.serial));
        ticks.append(element('i', f.note ? 'note' : ''));
      }
    }
    const first = frames[0]?.ms || 0;
    const span = Math.max(1, (latest()?.ms || 0) - first);
    marked.forEach((f, i) => (ticks.children[i].style.left = ((f.ms - first) * 100) / span + '%'));
    marks.disabled = !marked.length;
  }

  function render() {
    const frame = current(),
      first = frames[0],
      last = latest();
    const from = first?.ms || 0,
      to = last?.ms || 0,
      ms = frame?.ms || 0;
    keys.markActive(frame);
    seek.min = from;
    seek.max = to;
    seek.value = ms;
    seek.disabled = !frame;
    seek.setAttribute('aria-valuetext', timecode(ms) + (frame ? ' · 录制帧 ' + frame.serial : ''));
    seek.style.setProperty('--progress', ((ms - from) * 100) / Math.max(1, to - from) + '%');
    $('timeline-start').textContent = timecode(from, false);
    $('timeline-end').textContent = timecode(to, false);
    $('timeline-time').textContent = timecode(ms);
    $('timeline-frame').textContent = frame ? '录制帧 ' + frame.serial : '';
    $('timeline-frame').title = frame
      ? '第 ' + frame.serial + ' 个采样画面 · 运行帧 ' + frame.metrics.frame
      : '';
    $('timeline-prev').disabled = !frame || frame === first;
    $('timeline-next').disabled = !frame || frame === last;
    $('timeline-live').disabled = !cursor;
    play.disabled = !frame;
    const label = playing ? '暂停回放' : '回放';
    play.setAttribute('aria-label', label);
    play.title = label + (cursor ? ' · P' : '');
    play.lastElementChild.textContent = playing ? '暂停' : '回放';
    play.querySelector('path').setAttribute('d', playing ? 'M3 2h4v12H3zM10 2h4v12h-4z' : 'M3 1v14l11-7z');
    const status = failed
      ? '录制受限'
      : !enabled
        ? '已停录'
        : cursor
          ? '回看中'
          : paused
            ? '已暂停'
            : '录制中';
    record.lastElementChild.textContent = status;
    record.title =
      (failed ? '当前画面无法读取。' : frame?.surface === 'canvas-only' ? '仅录到画布。' : '') +
      '本地录制最近 2 分钟或 48 MiB，重玩和换包后清空。点击' +
      (enabled ? '停止录制' : '恢复录制');
    record.setAttribute('aria-pressed', String(enabled));
    record.dataset.running = String(enabled && !paused && !failed && !cursor);
    const metrics = $('timeline-stats');
    if (metrics && cursor) {
      const { fps, frame, drawCalls } = cursor.metrics;
      metrics.textContent = [
        '历史画面',
        frame > 0 ? '运行帧 ' + frame : '录制帧 ' + cursor.serial,
        fps != null ? fps + ' FPS' : '',
        drawCalls != null ? drawCalls + ' Draw calls' : '',
      ]
        .filter(Boolean)
        .join(' · ');
    }
  }

  function stop() {
    playing = false;
    clearTimeout(timer);
  }
  function move(frame) {
    if (!frame || busy()) return false;
    const entering = !cursor;
    if (entering && !paused && !pending) {
      pending = true;
      pause();
    }
    if (cursor !== frame) {
      cursor = frame;
      screen.show(frame);
    }
    if (entering) sync();
    render();
    return true;
  }
  function select(frame) {
    if (!frame || busy()) return;
    stop();
    if (frame !== cursor) beforeMove();
    move(frame);
  }
  function leave() {
    stop();
    if (cursor) {
      beforeMove();
      closeBrush();
    }
    cursor = null;
    screen.hide();
    sync();
    render();
  }

  function schedule() {
    const next = frames[frames.indexOf(cursor) + 1];
    if (!next || !playing) {
      stop();
      render();
      return;
    }
    // Skip unrecorded stretches instead of holding an obsolete frame for minutes.
    const delay = Math.max(16, Math.min(500, next.ms - cursor.ms)) / Number(rate.value);
    timer = setTimeout(() => {
      if (move(next)) schedule();
      else freeze();
    }, delay);
  }
  function freeze() {
    if (playing) {
      stop();
      render();
    }
  }
  function step(by) {
    const i = frames.indexOf(current());
    select(frames[Math.max(0, Math.min(frames.length - 1, i + by))]);
  }
  function jump(row) {
    const target = row.recordedFrame
      ? frames.find((f) => f.serial === row.recordedFrame)
      : row.kind === 'pause'
        ? frames.find((f) => f.stop && f.ms === row.elapsedMs)
        : history.nearest(row.elapsedMs);
    if (!target || Math.abs(target.ms - row.elapsedMs) > 250) {
      toast?.('这个时间点没有可回看的录制帧');
      return;
    }
    select(target);
  }

  play.onclick = () => {
    if (playing) return freeze();
    if (busy() || !frames.length) return;
    beforeMove();
    playing = true;
    if (move(!cursor || cursor === latest() ? frames[0] : cursor)) schedule();
    else freeze();
  };
  $('timeline-prev').onclick = () => step(-1);
  $('timeline-next').onclick = () => step(1);
  $('timeline-live').onclick = () => leave();
  $('timeline-pin').onclick = () => {
    const frame = current();
    if (!frame || busy()) return;
    select(frame);
    frame.pin = !frame.pin;
    keys.render(frames);
    keys.markActive(frame);
    renderMarks();
  };
  record.onclick = () => {
    enabled = !enabled;
    failed = false;
    post('recording', { active: enabled });
    render();
  };
  marks.onchange = () => {
    select(frames.find((f) => f.serial === Number(marks.value)));
    marks.value = '';
  };
  seek.oninput = () => select(history.nearest(seek.valueAsNumber));
  seek.onkeydown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    step(['ArrowLeft', 'ArrowDown'].includes(event.key) ? -1 : 1);
  };
  seek.onpointermove = (event) => {
    const box = seek.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - box.x - 5) / (box.width - 10)));
    const frame = history.nearest(+seek.min + ratio * (+seek.max - +seek.min));
    if (!frame) return;
    if (event.pointerType !== 'touch') keys.show(frame, event.clientX, box.top);
  };
  seek.onpointerleave = seek.onpointerup = keys.hide;
  $('timeline-screen').onclick = (event) => {
    if (event.target === $('timeline-image')) freeze();
  };
  // Freeze before the first stroke or keystroke, including keyboard access.
  for (const id of ['note-text', 'brush-button', 'brush-layer', 'pkg-check', 'add-note']) {
    $(id).addEventListener('pointerdown', freeze, true);
    $(id).addEventListener('focus', freeze);
    $(id).addEventListener('input', freeze);
  }
  $('pause-button').addEventListener(
    'click',
    (event) => {
      if (!cursor) return;
      leave();
      if (!paused) event.stopImmediatePropagation();
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (
      !cursor ||
      document.querySelector('dialog[open]') ||
      event.target.closest?.('input, select, textarea, [contenteditable]')
    )
      return;
    if (event.key === 'Escape' && $('brush-layer').hidden) leave();
    else if (event.key === 'ArrowLeft') step(-1);
    else if (event.key === 'ArrowRight') step(1);
    else return;
    event.preventDefault();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) freeze();
  });

  function togglePause() {
    const button = cursor ? play : $('pause-button');
    if (button.disabled || document.querySelector('dialog[open]')) return false;
    button.click();
  }
  bindPauseKey(togglePause);

  function receive(type, data) {
    if (type === 'pauseShortcut') togglePause();
    else if (type === 'mode') {
      paused = !!data.paused;
      pending = false;
      if (!paused && cursor) leave();
      else render();
    } else if (type === 'recordingError') {
      failed = enabled;
      render();
    } else if (type === 'recordedFrame' && enabled) {
      const { blob, serial, metrics, viewport, width, height } = data;
      if (
        !(blob instanceof Blob) ||
        blob.type !== 'image/jpeg' ||
        !blob.size ||
        blob.size > 300000 ||
        !Number.isSafeInteger(serial) ||
        !Number.isFinite(metrics?.elapsedMs) ||
        ![width, height, viewport?.width, viewport?.height].every((n) => Number.isInteger(n) && n > 0)
      )
        return;
      const start = frames[0];
      if (!history.add({ ...data, ms: metrics.elapsedMs })) return;
      if (start !== frames[0] || data.highlight || data.stop) keys.render(frames);
      failed = false;
      renderMarks();
      render();
    }
  }
  function mark() {
    freeze();
    if (cursor) {
      cursor.note = true;
      keys.render(frames);
      renderMarks();
    }
    return cursor;
  }
  function reset() {
    stop();
    cursor = null;
    screen.hide();
    history.clear();
    enabled = true;
    pending = paused = failed = false;
    keys.hide();
    keys.render(frames);
    renderMarks();
    render();
  }
  reset();
  return {
    receive,
    reset,
    freeze,
    mark,
    jump,
    get active() {
      return !!cursor;
    },
    get current() {
      return cursor;
    },
  };
}
