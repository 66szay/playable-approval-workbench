import { $ } from '../ui/dom.js';
import { createHistory, timecode } from './history.js';
import { createScreen } from './screen.js';
import { bindPauseKey } from '../runtime/pause-key.js';
import { createKeyframes } from './keyframes.js';
import { createStateView } from './state-view.js';
import { validPicture } from '../runtime/picture.js';
import { createPresentationTrack, nearestState } from './track.js';
import { createSceneMenu } from '../ui/scene-menu.js';
import { createAudioTrack } from './audio-track.js';

const recordingLabels = {
  'mixed-2d': '混合 2D · 分帧读取样式',
  'large-dom': '复杂 DOM · 分帧读取样式',
  canvas: 'Canvas',
  dom: 'DOM',
  cocos: 'Cocos',
  three: 'Three.js',
  webgl: 'WebGL',
  native: '游戏快照',
};

export function createTimeline({
  audio,
  showAudio,
  post,
  request,
  replay,
  createInspector,
  onReset,
  pause,
  beforeMove,
  closeBrush,
  sync,
  toast,
  matchViewport,
  onRestore,
  records,
  events,
  startStage,
  busy = () => false,
  canRestore = () => true,
}) {
  const history = createHistory(),
    { frames } = history;
  const track = createPresentationTrack(frames);
  const screen = createScreen();
  const view = createStateView({
    request,
    post,
    missed(frame) {
      if (cursor !== frame) return false;
      track.reject(frame);
      keys.render(track.points);
      renderMarks();
      if (!track.available) {
        stop();
        return false;
      }
      // A failed presentation is not permission to jump to the live endpoint.
      // Only retry a close neighbour, and expose the actual time on the rail.
      const replacement = ++attempts <= 2 && track.resolve(frame);
      if (!replacement || replacement === frame || Math.abs(replacement.ms - frame.ms) > 250) {
        stop();
        return false;
      }
      snapped = true;
      return move(replacement);
    },
    changed: () => {
      render();
      if (playing) schedule();
    },
  });
  const inspection = createInspector?.(view);
  let parameters = [],
    stateBytes = 0;
  const seek = $('timeline-seek'),
    play = $('timeline-play'),
    rate = $('timeline-rate');
  const marks = $('timeline-marks');
  const keys = createKeyframes(select, request);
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
    snapped = false,
    attempts = 0,
    dragging = false,
    paused = false,
    enabled = true,
    failed = false;
  let playing = false,
    playbackHolds = 0,
    heldAt = 0,
    playStart = 0,
    playFrom = 0,
    timer = 0,
    pending = false,
    markerKey = '';
  const latest = () => track.points.at(-1);
  const current = () => cursor || latest();
  const nearest = (ms) => nearestState(track.points, ms);
  let audioFrame;
  const sounds = createAudioTrack({
    audio,
    showAudio,
    zoomChanged: render,
    selectTime(ms, row) {
      if (busy() || restoring) return false;
      let frame = nearest(ms);
      if (!frame) {
        toast('还没有可定位的录制画面');
        return false;
      }
      if (row && (frame.ms < row.start || (row.end !== null && frame.ms >= row.end))) {
        const inside = track.points.find((f) => f.ms >= row.start && (row.end === null || f.ms < row.end));
        if (inside) frame = inside;
      }
      select(frame);
      if (row) audioFrame = frame;
      return true;
    },
  });
  const scenes = createSceneMenu({
    track,
    startStage,
    records,
    events,
    position: () => cursor,
    freeze,
    select,
    leave,
    busy,
    toast,
  });

  function renderMarks() {
    keys.markers.render(track.points);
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
      first = track.points[0],
      last = latest();
    const ms = frame?.ms || 0;
    const { from, to } = sounds.render(
      first?.ms || 0,
      last?.ms || 0,
      ms,
      !cursor && !paused,
      enabled,
      !!cursor && audioFrame === cursor,
    );
    keys.markers.range(from, to);
    keys.markActive(frame);
    scenes.update(cursor);
    seek.min = from;
    seek.max = to;
    seek.value = ms;
    seek.disabled = !frame;
    seek.setAttribute('aria-valuetext', timecode(ms) + (frame ? ' · 录制帧 ' + frame.serial : ''));
    seek.style.setProperty('--progress', ((ms - from) * 100) / Math.max(1, to - from) + '%');
    const detail = $('audio-zoom').value !== '1';
    $('timeline').toggleAttribute('data-zoom', detail);
    $('timeline-start').textContent = timecode(from, detail);
    $('timeline-end').textContent = timecode(to, detail);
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
      restore.disabled =
        !paused || !cursor.canRestore || restoring || !canRestore() || !frames.includes(cursor);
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
                  ? '审阅无需重演。续玩会重演并截去后续记录'
                  : '恢复快照，清除后续记录点';
      rewindStatus.textContent = status;
      $('timeline-rewind').title = !cursor.canRestore
        ? cursor.unavailable || '调整前或尚未完成加载的画面仅供回看。'
        : '恢复游戏并保持暂停。后续时间点会被清除，批注和待确认建议会保留。自动重演期间可取消。';
    }
    play.disabled = !frame || !track.available;
    const label = playing ? '暂停回放' : '回放';
    play.setAttribute('aria-label', label);
    play.title = !track.available && frame ? '等待可重绘的缓存状态' : label + (cursor ? ' · P' : '');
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
    const stats = history.stats();
    delete record.dataset.profile;
    const size = (n) => (n / 1048576).toFixed(1) + ' MiB';
    record.title =
      (failed ? '当前画面无法读取。' : frame?.surface === 'canvas-only' ? '仅录到画布。' : '') +
      '本地录制最近 2 分钟或 48 MiB。停录画面时仍保留重演需要的操作和时序。重玩、换包或关闭后清空。点击' +
      (enabled ? '停止录制' : '恢复录制') +
      '\n缓存 ' +
      stats.count +
      ' 帧 · PNG ' +
      size(stats.bytes) +
      (inspection ? ' · 对象索引约 ' + size(stats.indexBytes) + ' / 8 MiB' : '') +
      '。另有重演日志和可用快照。';
    if (last?.stateOnly) {
      record.dataset.points = stats.count;
      record.dataset.stateBytes = stateBytes;
      record.dataset.indexBytes = stats.indexBytes;
      $('timeline-frame').textContent = '状态 #' + frame.serial;
      record.title =
        '本地回放 · ' +
        stats.count +
        ' 个时间点 · 画面与状态约 ' +
        size(stateBytes) +
        ' · 索引约 ' +
        size(stats.indexBytes) +
        '。操作日志与游戏快照另计。点击' +
        (enabled ? '停止记录' : '恢复记录');
      if (Object.hasOwn(recordingLabels, last.profile)) {
        record.dataset.profile = last.profile;
        record.title += '\n自动适配 · ' + recordingLabels[last.profile];
        if (enabled && !paused && Number.isFinite(last.sampleInterval))
          record.title += ' · 目标采样间隔 ' + Math.round(last.sampleInterval) + ' 毫秒';
      }
      $('timeline-frame').title = record.title;
      if (cursor) {
        const labels = {
          '2d': '2D 状态',
          native: '游戏快照',
          cocos: 'Cocos 状态',
          three: 'Three.js 状态',
          webgl: 'WebGL 状态',
          unavailable: '无法重绘',
        };
        const method =
          view.edited && view.ready(cursor)
            ? '修改预览 #' + cursor.serial
            : cursor.picture
              ? '录制帧 #' + cursor.serial
              : labels[view.method] || '状态 #' + cursor.serial;
        $('timeline-frame').textContent =
          (snapped ? '就近 · ' : '') + method + (frame.approximate ? ' · 局部简化' : '');
        if (snapped)
          $('timeline-frame').title =
            '已定位到最近的可用状态 · ' + timecode(cursor.ms) + ' · #' + cursor.serial;
      }
    }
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
    if (cursor?.stateOnly && (paused || !track.usable(cursor)) && !restoring)
      view.show(cursor, track.usable(cursor));
    else if (!cursor || restoring) view.leave();
    inspection?.display(
      cursor,
      !!cursor && paused && !restoring && (!cursor.stateOnly || view.ready(cursor)),
      dragging || playing,
    );
  }

  function stop() {
    playing = false;
    clearTimeout(timer);
  }
  function move(frame) {
    if (!frame || restoring || busy()) return false;
    audioFrame = null;
    const entering = !cursor;
    if (entering) closeBrush();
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
  function select(frame, requestedMs = frame?.ms) {
    if (!frame || busy()) return;
    stop();
    attempts = 0;
    const target = track.usable(frame) ? frame : nearest(requestedMs);
    snapped = frame !== target;
    frame = target;
    if (frame !== cursor) beforeMove();
    move(frame);
  }
  function leave() {
    stop();
    if (cursor) {
      beforeMove();
      closeBrush();
    }
    cursor = audioFrame = null;
    snapped = dragging = false;
    if (track.rejected) {
      track.rebuild(true);
      keys.render(track.points);
      renderMarks();
    }
    screen.hide();
    render();
    sync();
  }

  function schedule() {
    clearTimeout(timer);
    if (playbackHolds) return;
    if (cursor?.stateOnly && !view.ready(cursor) && view.method !== 'unavailable') return;
    const points = track.points;
    const next = points[points.indexOf(cursor) + 1];
    if (!next || !playing) {
      stop();
      render();
      return;
    }
    // Skip unrecorded stretches instead of holding an obsolete frame for minutes.
    const speed = Number(rate.value);
    // Use elapsed wall time to avoid accumulating the cost of each draw.
    const elapsed = () => playFrom + (performance.now() - playStart) * speed;
    const delay = cursor.stateOnly
      ? Math.max(0, (next.ms - elapsed()) / speed)
      : Math.max(16, Math.min(500, next.ms - cursor.ms)) / speed;
    timer = setTimeout(() => {
      const due = cursor?.stateOnly ? nearest(elapsed()) : next;
      attempts = 0;
      snapped = false;
      if (move(due?.serial > next.serial ? due : next)) schedule();
      else freeze();
    }, delay);
  }
  // Keep the current cursor and play/pause choice untouched. Otherwise the
  // wall-clock scheduler would skip history while the reference was open.
  function holdPlayback() {
    const owner = session;
    if (!playbackHolds++) {
      heldAt = performance.now();
      clearTimeout(timer);
    }
    return () => {
      if (owner !== session || --playbackHolds || !playing) return;
      playStart += performance.now() - heldAt;
      schedule();
    };
  }
  function freeze() {
    if (playing) {
      stop();
      render();
    }
  }
  function step(by) {
    const points = track.points;
    const i = points.indexOf(current());
    select(points[Math.max(0, Math.min(points.length - 1, i + by))]);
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
    if (busy() || !track.available) return;
    beforeMove();
    if (cursor && inspection) {
      closeBrush();
      inspection.edits.activate('hand');
      sync();
    }
    playing = true;
    attempts = 0;
    snapped = false;
    const start = !cursor || cursor === latest() || !track.usable(cursor) ? track.points[0] : cursor;
    playStart = performance.now();
    playFrom = start.ms;
    if (move(start)) schedule();
    else freeze();
  };
  rate.onchange = () => {
    if (!playing || !cursor) return;
    playStart = performance.now();
    playFrom = cursor.ms;
    schedule();
  };
  $('timeline-prev').onclick = () => step(-1);
  $('timeline-next').onclick = () => step(1);
  $('timeline-live').onclick = () => leave();
  function lock(value) {
    restoring = value;
    for (const el of document.querySelectorAll(
      '#timeline .tl-actions, #timeline .tl-rail, #timeline-keys, .tl-key-label, #timeline-audio',
    ))
      el.inert = value;
    cancel.hidden = !(value && cursor?.replay);
    restore.hidden = !cancel.hidden;
    $('timeline-screen').inert = value;
    $('game-actions').inert = value;
    $('scene-switch').disabled = value;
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
      audio.truncate(frame.ms);
      audioFrame = null;
      parameters = frame.params || [];
      if (frame.replay) {
        if (frame.stateOnly) {
          const rebuilt = new Map(result.rebuilt || []);
          for (const f of frames) {
            f.localState = rebuilt.get(f.serial) || null;
            f.replay = f.canRestore = !!f.trace;
          }
          stateBytes = result.stateBytes || 0;
        }
        post('releaseFrames', { first: frames[0].serial });
        post('recording', { active: enabled });
      }
      cursor = null;
      track.rebuild(true);
      snapped = dragging = false;
      screen.hide();
      keys.render(track.points);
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
    if (frame.stateOnly)
      post('releaseFrames', { protect: frame.serial, keep: !!(frame.pin || frame.stop || frame.note) });
    keys.render(track.points);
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
  seek.onpointerdown = () => {
    dragging = true;
  };
  function endDrag() {
    if (!dragging) return;
    dragging = false;
    render();
  }
  window.addEventListener('pointerup', endDrag, true);
  window.addEventListener('pointercancel', endDrag, true);
  window.addEventListener('blur', endDrag);
  seek.oninput = () => select(history.nearest(seek.valueAsNumber), seek.valueAsNumber);
  // Clicking the active endpoint does not fire an input event.
  seek.onclick = () => {
    if (!cursor || playing) select(history.nearest(seek.valueAsNumber), seek.valueAsNumber);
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
    const frame = nearest(Math.round(+seek.min + ratio * (+seek.max - +seek.min)));
    if (frame) keys.show(frame, event.clientX, box.top);
  };
  seek.onpointerleave = seek.onpointerup = keys.hide;
  $('timeline-screen').onclick = (event) => {
    if (event.target !== $('timeline-image')) return;
    if (playing) freeze();
    if (!restoring) inspection?.pick(event);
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
    if (type === 'audio') audio.receive(data.rows, data.ms);
    else if (type === 'pauseShortcut') togglePause();
    else if (type === 'rewindInvalidated') {
      generation = data.generation;
      for (const frame of frames)
        if (data.keepTrace && frame.trace) {
          frame.replay = frame.canRestore = true;
          if (frame.localState === 'native') frame.localState = null;
        } else if (frame.canRestore) {
          frame.canRestore = false;
          frame.invalidated = true;
        }
      track.rebuild(true);
      keys.render(track.points);
      renderMarks();
      inspection?.invalidate();
      render();
    } else if (type === 'stateEvicted') {
      const gone = new Set(data.ids);
      for (const f of frames) if (gone.has(f.serial)) f.localState = null;
      track.rebuild();
      keys.render(track.points);
      renderMarks();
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
      const { serial, metrics, viewport } = data;
      if (
        (!data.stateOnly && !validPicture(data)) ||
        !Number.isSafeInteger(serial) ||
        !Number.isFinite(metrics?.elapsedMs) ||
        ![viewport?.width, viewport?.height].every((n) => Number.isInteger(n) && n > 0)
      )
        return;
      const start = frames[0];
      if (data.stateOnly) {
        stateBytes = data.stateBytes || 0;
        if (data.parameterData !== undefined) {
          try {
            const list = JSON.parse(data.parameterData);
            parameters = Array.isArray(list) ? list : [];
          } catch {
            parameters = [];
          }
        }
        delete data.parameterData;
        data.params = parameters;
      }
      if (!history.add({ ...data, ms: metrics.elapsedMs })) return;
      if (start && start !== frames[0]) audio.trim(frames[0].ms);
      const ids = history.takeDropped();
      const firstLocal = !track.available;
      if (ids.length || start !== frames[0]) track.rebuild();
      else track.added(frames.at(-1));
      if (ids.length) post('releaseFrames', { ids });
      if (start && start !== frames[0]) post('releaseFrames', { first: frames[0].serial });
      if (ids.length || start !== frames[0] || data.highlight || data.stop || (firstLocal && track.available))
        keys.render(track.points);
      failed = false;
      renderMarks();
      render();
    }
  }
  function mark() {
    freeze();
    if (cursor) {
      if (cursor.stateOnly && !cursor.note) post('releaseFrames', { protect: cursor.serial, keep: true });
      cursor.note = true;
      keys.render(track.points);
      renderMarks();
    }
    return cursor;
  }
  function reset() {
    audioFrame = null;
    sounds.reset();
    audio.reset();
    scenes.close();
    onReset?.();
    parameters = [];
    stateBytes = 0;
    abort?.abort();
    abort = null;
    ++session;
    playbackHolds = 0;
    generation = 0;
    lock(false);
    stop();
    cursor = null;
    snapped = dragging = false;
    screen.hide();
    history.clear();
    track.rebuild(true);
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
    setPreview: scenes.setPreview,
    reset,
    freeze,
    holdPlayback,
    mark,
    inspection,
    jump,
    get active() {
      return !!cursor;
    },
    get current() {
      return cursor;
    },
  };
}
