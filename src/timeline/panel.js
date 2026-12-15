import { $ } from '../ui/dom.js';
import { createHistory, timecode } from './history.js';
import { createScreen } from './screen.js';
import { bindPauseKey } from '../runtime/pause-key.js';
import { createKeyframes } from './keyframes.js';

export function createTimeline({
  post,
  request,
  replay,
  pause,
  beforeMove,
  closeBrush,
  sync,
  toast,
  matchViewport,
  onRestore,
  busy = () => false,
  canRestore = () => true,
}) {
  const history = createHistory(),
    { frames } = history;
  const screen = createScreen();
  const seek = $('timeline-seek'),
    play = $('timeline-play'),
    rate = $('timeline-rate');
  const marks = $('timeline-marks');
  const keys = createKeyframes(select);
  const record = $('timeline-record');
  const restore = $('timeline-restore');
  const rewindStatus = $('timeline-restore-status');
  const cancel = $('timeline-cancel');
  let abort;
  cancel.onclick = () => abort?.abort();
  let restoring = false,
    generation = 0,
    session = 0;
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
    keys.markers.render(frames);
    const marked = frames.filter((f) => f.stop || f.note || f.pin);
    const key = marked.map((f) => f.serial + (f.note ? '*' : f.pin ? '+' : '')).join(',');
    if (markerKey !== key) {
      markerKey = key;
      marks.length = 1;
      for (const f of marked) {
        const label =
          (f.note ? '批注 ' : f.pin ? '标记 ' : '暂停 ') + timecode(f.ms) + ' · 录制帧 ' + f.serial;
        marks.append(new Option(label, f.serial));
      }
    }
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
    $('timeline-rewind').hidden = !cursor;
    if (cursor) {
      restore.disabled = !paused || !cursor.canRestore || restoring || !canRestore();
      const status = restoring
        ? cursor.replay
          ? '正在重演游戏…'
          : '正在恢复游戏状态…'
        : cursor.invalidated
          ? '调整前仅可回看'
          : !cursor.canRestore
            ? '此帧仅可回看'
            : !canRestore()
              ? '请先提交变换'
              : !paused
                ? '正在暂停…'
                : cursor.replay
                  ? '自动重演并暂停，清除后续录屏'
                  : '恢复并暂停，清除后续录屏';
      rewindStatus.textContent = status;
      $('timeline-rewind').title = !cursor.canRestore
        ? cursor.unavailable || '调整前或尚未完成加载的画面仅供回看。'
        : '恢复游戏并保持暂停。后续录屏会被清除，批注会保留。自动重演期间可取消，校验失败会保留原现场。';
    }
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
      '本地录制最近 2 分钟或 48 MiB。停录画面时仍保留重演需要的操作和时序。重玩、换包或关闭后清空。点击' +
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
    if (!frame || restoring || busy()) return false;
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
  function lock(value) {
    restoring = value;
    for (const el of document.querySelectorAll(
      '#timeline .tl-actions, #timeline .tl-rail, #timeline-keys, .tl-key-label',
    ))
      el.inert = value;
    cancel.hidden = !(value && cursor?.replay);
    restore.hidden = !cancel.hidden;
    $('timeline-screen').inert = value;
    $('game-actions').inert = value;
  }
  restore.onclick = async () => {
    if (!cursor?.canRestore || restore.disabled || restoring || busy()) return;
    const frame = cursor,
      ticket = session;
    stop();
    keys.hide();
    beforeMove();
    closeBrush();
    abort = new AbortController();
    lock(true);
    render();
    let undoSize;
    try {
      undoSize = matchViewport(frame.viewport);
      if (undoSize) {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (ticket !== session) return;
      }
      const result = frame.replay
        ? await replay(
            frame,
            ({ done, total }) => {
              if (ticket === session && total)
                rewindStatus.textContent = '重演中 ' + Math.floor((done * 100) / total) + '%';
            },
            abort.signal,
          )
        : await request('rewind', { serial: frame.serial });
      if (ticket !== session) return;
      undoSize = null;
      generation = result.generation;
      history.truncate(frame);
      if (frame.replay) {
        post('releaseFrames', { first: frames[0].serial });
        post('recording', { active: enabled });
      }
      cursor = null;
      screen.hide();
      keys.render(frames);
      renderMarks();
      onRestore?.(frame);
      sync();
      toast('已回溯到 ' + timecode(frame.ms) + '，暂停中 · 按 P 从这里继续');
    } catch (error) {
      if (ticket !== session) return;
      undoSize?.();
      toast(error.name === 'AbortError' ? '已取消重演，保留原现场' : '回溯失败 · ' + error.message);
    } finally {
      if (ticket === session) {
        abort = null;
        lock(false);
        render();
      }
    }
  };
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
  // Clicking the active endpoint does not fire an input event.
  seek.onclick = () => {
    if (!cursor || playing) select(history.nearest(seek.valueAsNumber));
  };
  seek.onkeydown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const by = ['ArrowLeft', 'ArrowDown'].includes(event.key) ? -1 : 1;
    if (event.shiftKey) keys.markers.step(current(), by);
    else step(by);
  };
  seek.onpointermove = (event) => {
    if (event.pointerType === 'touch') return;
    const box = seek.getBoundingClientRect();
    // The 11px thumb travels between its centre points, not the edges
    // of the input. Use the same millisecond grid as the native range.
    const ratio = Math.max(0, Math.min(1, (event.clientX - box.x - 5.5) / (box.width - 11)));
    const frame = history.nearest(Math.round(+seek.min + ratio * (+seek.max - +seek.min)));
    if (frame) keys.show(frame, event.clientX, box.top);
  };
  seek.onpointerleave = seek.onpointerup = keys.hide;
  $('timeline-screen').onclick = (event) => {
    if (event.target === $('timeline-image')) freeze();
  };
  // Freeze before the first stroke or keystroke, including keyboard access.
  for (const id of [
    'note-text',
    'brush-button',
    'brush-layer',
    'pkg-check',
    'add-note',
    'timeline-restore',
  ]) {
    $(id).addEventListener('pointerdown', freeze, true);
    $(id).addEventListener('focus', freeze);
    $(id).addEventListener('input', freeze);
  }
  $('pause-button').addEventListener(
    'click',
    (event) => {
      if (restoring) return event.stopImmediatePropagation();
      if (!cursor) return;
      leave();
      if (!paused) event.stopImmediatePropagation();
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (
      !cursor ||
      restoring ||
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
    if (restoring) return false;
    const button = cursor ? play : $('pause-button');
    if (button.disabled || document.querySelector('dialog[open]')) return false;
    button.click();
  }
  bindPauseKey(togglePause);

  function receive(type, data) {
    if (type === 'pauseShortcut') togglePause();
    else if (type === 'rewindInvalidated') {
      generation = data.generation;
      for (const frame of frames)
        if (frame.canRestore) {
          frame.canRestore = false;
          frame.invalidated = true;
        }
      render();
    } else if (type === 'mode') {
      paused = !!data.paused;
      pending = false;
      if (!paused && cursor) leave();
      else render();
    } else if (type === 'recordingError') {
      failed = enabled;
      render();
    } else if (type === 'recordedFrame' && enabled) {
      if (data.generation !== generation) return;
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
      if (start && start !== frames[0]) post('releaseFrames', { first: frames[0].serial });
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
    abort?.abort();
    abort = null;
    ++session;
    generation = 0;
    lock(false);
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
