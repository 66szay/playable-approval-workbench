import { $, element } from '../ui/dom.js';
import { clone } from '../host/values.js';
import { vectors, editable, transformSpace } from '../editor/vectors.js';
import { sanitizeFrameNode } from '../runtime/full/frame-index.js';
import { recordedNote, timecode } from '../timeline/history.js';

export function stateTarget(node) {
  const { position, rotation, scale, gizmo, ...details } = node;
  return {
    ...clone(details),
    transform: editable(node) ? vectors(node) : null,
    ...(editable(node) && transformSpace(node) !== 'local' ? { transformSpace: transformSpace(node) } : {}),
    ...(!editable(node) ? clone({ position, rotation, scale }) : {}),
  };
}

// The game can be scaled or scrolled at 1:1. Use the visible outline in screen
// pixels and keep the button outside the iframe, brush and historical layers.
function anchorObjectNote(button, dialog) {
  const well = $('stage-well'),
    preview = $('viewport-preview'),
    history = $('timeline-screen'),
    selection = $('selection-box');
  const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
  const gap = 8;
  function place() {
    if (button.hidden || !well.clientWidth) return;
    const host = well.getBoundingClientRect();
    const frame = (history.hidden ? preview : history).getBoundingClientRect();
    const outline = history.hidden ? selection : history.querySelector('.primary-box');
    const box = outline?.getBoundingClientRect();
    const size = button.offsetWidth;
    const right = host.left + well.clientWidth,
      bottom = host.top + well.clientHeight;
    const visible =
      box?.width &&
      box.height &&
      $('brush-layer').hidden &&
      box.right > Math.max(frame.left, host.left) &&
      box.left < Math.min(frame.right, right) &&
      box.bottom > Math.max(frame.top, host.top) &&
      box.top < Math.min(frame.bottom, bottom);
    const obstacles = [$('main-preview'), $('world-tools'), outline?.firstElementChild]
      .filter(Boolean)
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width);
    const candidates = [];
    if (visible) {
      const top = clamp(box.top - size / 2, host.top + gap, bottom - size - gap);
      // In the 3D camera, adjacent or overlapping instances must remain pickable.
      // Prefer the margin aligned with the selection, then the space above its label.
      if (outline.dataset.kind === 'webgl-draw' || (history.hidden && !$('world-overlay').hidden)) {
        const above = Math.min(box.top, outline.firstElementChild?.getBoundingClientRect().top ?? box.top);
        candidates.push(
          [frame.right + gap, top],
          [frame.left - size - gap, top],
          [box.right - size, above - size - gap],
        );
      }
      candidates.push(
        [box.right + gap, top],
        [box.right + gap, top + size],
        [box.left - size - gap, top],
        [box.right - size, box.bottom + gap],
      );
    }
    // Objects without bounds and active drawing tools keep a reachable corner entry.
    candidates.push([frame.right + gap, host.top + gap], [right - size - gap, host.top + gap]);
    const [x, y] = candidates.find(
      ([x, y]) =>
        x >= host.left + gap &&
        y >= host.top + gap &&
        x + size <= right - gap &&
        y + size <= bottom - gap &&
        !obstacles.some((r) => x < r.right && x + size > r.left && y < r.bottom && y + size > r.top),
    ) || [host.left + gap, host.top + gap];
    button.style.left = Math.round(x - host.left + well.scrollLeft) + 'px';
    button.style.top = Math.round(y - host.top + well.scrollTop) + 'px';
    if (!dialog.open) return;

    const w = dialog.offsetWidth,
      h = dialog.offsetHeight;
    const after = Math.max(x + size, visible ? box.right : 0) + gap,
      before = Math.min(x, visible ? box.left : x) - w - gap;
    let left = after,
      top = clamp(y, host.top + gap, bottom - h - gap);
    if (after + w > right - gap && before >= host.left + gap) left = before;
    else if (after + w > innerWidth - gap && before >= gap) left = before;
    else if (after + w > innerWidth - gap) {
      // In a narrow window stack above/below the object instead of covering it.
      left = x + (size - w) / 2;
      const above = Math.min(y, visible ? box.top : y) - gap - h;
      const below = Math.max(y + size, visible ? box.bottom : 0) + gap;
      top = below + h <= innerHeight - gap || above < innerHeight - below - h ? below : above;
    }
    dialog.style.left = clamp(left, gap, innerWidth - w - gap) + 'px';
    dialog.style.top = clamp(top, gap, innerHeight - h - gap) + 'px';
  }
  const resize = new ResizeObserver(place);
  for (const el of [
    well,
    preview,
    history,
    button,
    dialog,
    $('main-preview'),
    $('world-tools'),
    $('brush-layer'),
  ])
    resize.observe(el);
  const moves = new MutationObserver(place);
  moves.observe(selection, { attributes: true, attributeFilter: ['hidden', 'style'] });
  moves.observe($('history-highlights'), { childList: true });
  well.addEventListener('scroll', place);
  window.addEventListener('scroll', () => {
    if (dialog.open) place();
  });
}

export function bindObjectNote({ state, request, pauseForEdit, objectRef, toast, save }) {
  const { player, review, scene, tools } = state;
  const button = $('object-note-button'),
    dialog = $('object-note-dialog'),
    input = $('object-note-text'),
    submit = $('object-note-save'),
    stamp = $('object-note-time'),
    list = $('object-note-targets');
  let draft;
  anchorObjectNote(button, dialog);

  function update() {
    $('object-note-draft').disabled = submit.disabled = !draft?.targets || !input.value.trim();
  }
  function display(targets, context) {
    const label = context.recordedFrame ? '历史帧 #' + context.recordedFrame : '现场帧 ' + context.frame;
    stamp.textContent = label + ' · ' + timecode(context.elapsedMs);
    const multiple = targets.length > 1;
    $('object-note-count').textContent = multiple ? '× ' + targets.length : '';
    for (const target of targets.slice().reverse()) {
      const primary = multiple && target === targets.at(-1);
      list.append(element('strong', '', (primary ? '主选 · ' : '') + target.name));
      if (target.path && target.path !== target.name) list.append(element('p', 'object-path', target.path));
    }
    update();
  }

  async function open() {
    if (button.hidden || button.disabled || dialog.open || tools.timeline.inspection.busy) return;
    tools.timeline.freeze();
    const recorded = tools.timeline.current;
    const note = { session: review.active, epoch: player.epoch, recorded };
    draft = note;
    input.value = '';
    $('object-note-count').textContent = '';
    stamp.textContent = '正在读取对象…';
    list.replaceChildren();
    update();
    dialog.showModal();
    button.setAttribute('aria-expanded', 'true');
    try {
      if (recorded) {
        const nodes = tools.timeline.inspection.nodes;
        if (!nodes.length || nodes.some((n) => n.history?.recordedFrame !== recorded.serial))
          throw Error('历史选区已变化，请重新选择对象');
        note.targets = nodes.map(stateTarget);
        note.context = recordedNote(recorded);
      } else {
        // Freeze the whole selection on one frame, independently of the live inspector.
        const ids = [...scene.selectedIds];
        await pauseForEdit();
        if (draft !== note || !dialog.open || player.epoch !== note.epoch) return;
        const { nodes, frame, elapsedMs, paused, metrics } = await request('context', { ids });
        if (draft !== note || !dialog.open || player.epoch !== note.epoch) return;
        if (!paused || !ids.length || ids.some((id, i) => nodes[i]?.id !== id))
          throw Error('选中的对象已离开场景，请重新选择');
        note.targets = nodes.map((node) => {
          const safe = sanitizeFrameNode(node, scene.nodeIndex.get(node.id) || node);
          if (!safe) throw Error('无法读取所选对象的状态');
          return { ...objectRef({ ...safe, layoutSelector: node.layoutSelector }), ...stateTarget(safe) };
        });
        note.context = {
          frameSource: 'runtime',
          frame,
          elapsedMs,
          paused,
          metrics,
          viewport: { width: player.iframe.clientWidth, height: player.iframe.clientHeight },
        };
        note.capture = request('capture').catch(() => null);
      }
      display(note.targets, note.context);
    } catch (error) {
      if (draft !== note || !dialog.open) return;
      dialog.close();
      toast(error.message);
    }
  }
  button.addEventListener('pointerdown', tools.timeline.freeze);
  button.addEventListener('focus', tools.timeline.freeze);
  button.addEventListener('click', open);
  input.addEventListener('input', update);
  input.addEventListener('keydown', (event) => {
    if (!event.isComposing && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      if (!submit.disabled) input.form.requestSubmit();
    }
  });
  $('object-note-cancel').onclick = () => dialog.close();
  dialog.onclose = () => {
    if (!dialog.open) {
      draft = null;
      button.setAttribute('aria-expanded', 'false');
    }
  };
  input.form.onsubmit = (event) => {
    event.preventDefault();
    if (submit.disabled || !dialog.open) return;
    const note = draft;
    dialog.close();
    if (
      note.session !== review.active ||
      note.epoch !== player.epoch ||
      note.recorded !== tools.timeline.current
    )
      return toast('试玩或历史画面已切换，请重新选择对象');
    save(input.value.trim(), note, event.submitter === submit);
  };
}
