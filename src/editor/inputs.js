import { $, element } from '../ui/dom.js';
import { finite } from '../host/values.js';
import { fields, axes, vectors, editable } from './vectors.js';

export function createTransformInputs({
  state,
  toast,
  bridge,
  canTransformSelection,
  pauseForEdit,
  controls,
  inspector,
  gestures,
}) {
  const { player, scene, editing } = state;
  const { request } = bridge;
  const { syncControls } = controls;
  const { inspectResponse } = inspector;
  const { previewGesture, finishGesture, gestureMembers } = gestures;
  const history = () => (state.tools.timeline?.active ? state.tools.timeline.inspection : null);
  const primary = () => (history() ? history().nodes.at(-1) : scene.selected);
  function buildTransformFields() {
    const host = $('transform-fields');
    for (const [key, title] of Object.entries(fields)) {
      const group = element('div', 'vector');
      group.append(element('span', 'vector-title', title));
      for (const axis of axes) {
        const label = element('label', 'axis-name', axis),
          input = element('input');
        input.type = 'number';
        input.step = 'any';
        input.required = true;
        input.id = 'transform-' + key + '-' + axis.toLowerCase();
        input.dataset.field = key;
        input.dataset.axis = axis;
        input.title = '单击输入，按住数字向左或向右拖动调节';
        input.setAttribute('aria-label', title + ' ' + axis);
        input.addEventListener('input', () => {
          if (history()) return history().edits.input();
          editing.dirtyInputs = Object.keys(fields).some((k) =>
            axes.some(
              (a, i) =>
                $('transform-' + k + '-' + a.toLowerCase()).valueAsNumber !== scene.selected?.[k]?.[i],
            ),
          );
          $('transform-status').textContent = editing.dirtyInputs ? '有待应用的变更' : '';
          syncControls();
        });
        const slider = element('input');
        slider.type = 'range';
        slider.min = -10;
        slider.max = 10;
        slider.step = 1;
        slider.value = 0;
        slider.dataset.field = key;
        slider.dataset.axis = axis.toLowerCase();
        slider.setAttribute('aria-label', '滑动调节' + title + ' ' + axis);
        slider.title = '从当前数值增减，松开提交，Esc 取消';
        let pressed = false,
          cancelled = false;
        slider.onpointerdown = () => {
          pressed = true;
          cancelled = false;
        };
        slider.oninput = () => {
          if (cancelled) slider.value = 0;
          else slideInput(slider, key, axis);
        };
        slider.onchange = () => {
          if (!pressed) endSlide(slider, false);
        };
        slider.onpointerup = () => {
          pressed = false;
          cancelled = false;
          endSlide(slider, false);
        };
        slider.onpointercancel = () => {
          pressed = false;
          cancelled = false;
          endSlide(slider, true);
        };
        slider.onkeydown = (e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            cancelled = pressed;
            endSlide(slider, true);
          }
        };
        const cell = element('div', 'axis');
        label.htmlFor = input.id;
        cell.append(label, input, slider);
        group.append(cell);
      }
      host.append(group);
    }
    bindNumberDrag(host);
  }
  function bindNumberDrag(host) {
    let pointer = null;
    host.addEventListener('pointerdown', (e) => {
      const input = e.target;
      if (
        pointer ||
        !e.isPrimary ||
        e.button !== 0 ||
        !input.matches('.axis input[type=number]') ||
        input.disabled ||
        input.readOnly ||
        !editable(primary())
      )
        return;
      pointer = {
        input,
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        epoch: player.epoch,
        nodeId: primary().id,
        frame: state.tools.timeline.current,
        draft: history()?.edits.dirty ?? editing.dirtyInputs,
        startValue: input.value,
        step: $('transform-step').valueAsNumber,
        offset: 0,
      };
      input.setPointerCapture(e.pointerId);
    });
    function move(e) {
      const p = pointer;
      if (!p || p.id !== e.pointerId) return;
      if (
        p.epoch !== player.epoch ||
        p.frame !== state.tools.timeline.current ||
        p.nodeId !== primary()?.id
      ) {
        finish(true);
        return;
      }
      const dx = e.clientX - p.x;
      // Leave clicks, small hand movements and vertical touch scrolling to the browser.
      if (!p.dragging && (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(e.clientY - p.y))) return;
      e.preventDefault();
      const offset = Math.trunc(dx / 8);
      if (offset === p.offset) return;
      p.dragging = true;
      p.offset = offset;
      if (!(p.step > 0 && finite(p.step))) {
        toast('请输入大于 0 的滑动步长');
        finish(true);
        return;
      }
      p.input.classList.add('number-dragging');
      if (p.draft) {
        if (p.startValue === '' || !finite(Number(p.startValue))) return;
        p.input.value = Number((Number(p.startValue) + offset * p.step).toPrecision(14));
        p.input.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        slideInput(p.input, p.input.dataset.field, p.input.dataset.axis, offset);
      }
    }
    function finish(cancelled) {
      const p = pointer;
      if (!p) return;
      pointer = null;
      if (p.input.hasPointerCapture(p.id)) p.input.releasePointerCapture(p.id);
      p.input.classList.remove('number-dragging');
      if (
        !p.dragging ||
        p.epoch !== player.epoch ||
        p.frame !== state.tools.timeline.current ||
        p.nodeId !== primary()?.id
      )
        return;
      if (!p.draft) endSlide(p.input, cancelled);
      else if (cancelled) {
        p.input.value = p.startValue;
        p.input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    host.addEventListener('pointermove', move);
    host.addEventListener('pointerup', (e) => {
      if (e.pointerId === pointer?.id) {
        move(e);
        finish(false);
      }
    });
    for (const type of ['pointercancel', 'lostpointercapture']) {
      host.addEventListener(type, (e) => {
        if (e.pointerId === pointer?.id) finish(true);
      });
    }
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape' && pointer?.dragging) {
          e.preventDefault();
          e.stopPropagation();
          finish(true);
        }
      },
      true,
    );
    window.addEventListener('blur', () => finish(true));
  }
  function slidePatch(s) {
    const values = s.node[s.key].slice(),
      i = axes.indexOf(s.axis);
    values[i] = Number((values[i] + s.offset * s.step).toPrecision(14));
    return { [s.key]: values };
  }
  async function slideInput(control, key, axis, offset = control.valueAsNumber) {
    if (history()) return history().edits.slide(control, key, axis, offset);
    if (editing.slide?.control === control) {
      if (editing.slide.ending) return;
      editing.slide.offset = offset;
      if (editing.slide.node && !editing.slide.raf) {
        const s = editing.slide;
        s.raf = requestAnimationFrame(() => {
          s.raf = 0;
          if (editing.slide === s) previewGesture(s.node, slidePatch(s));
        });
      }
      return;
    }
    const step = $('transform-step').valueAsNumber;
    if (editing.busy || !canTransformSelection() || editing.dirtyInputs || !finite(step) || step <= 0) {
      if (control.type === 'range') control.value = 0;
      if (!(step > 0)) toast('请输入大于 0 的滑动步长');
      return;
    }
    const s = { control, key, axis, step, offset, id: scene.selectedId, epoch: player.epoch };
    editing.slide = s;
    editing.busy = true;
    syncControls();
    try {
      await pauseForEdit();
      if (editing.slide !== s) return;
      const response = await request('inspect', { id: s.id, ids: [...scene.selectedIds] });
      if (editing.slide !== s) return;
      const node = response.node;
      inspectResponse(response);
      if (!editable(node) || node.id !== s.id) throw Error('对象已离开当前场景');
      s.node = node;
      editing.gesture = {
        id: s.id,
        epoch: player.epoch,
        before: vectors(node),
        input: control.type === 'range' ? 'slider' : 'number-drag',
        tool: key,
        axis: axis.toLowerCase(),
        step,
      };
      if (scene.selectedIds.size > 1) editing.gesture.members = gestureMembers();
      if (s.ending) completeSlide(s);
      else previewGesture(node, slidePatch(s));
    } catch (err) {
      if (editing.slide === s) {
        clearSlide(s);
        editing.slide = null;
        editing.busy = false;
        syncControls();
        toast(err.message);
      }
    }
  }
  function endSlide(control, cancelled) {
    if (history()) return history().edits.end(control, cancelled);
    const s = editing.slide;
    if (!s || s.control !== control || s.ending) return;
    s.ending = true;
    s.cancelled = cancelled;
    if (s.node) completeSlide(s);
  }
  function clearSlide(s) {
    cancelAnimationFrame(s.raf);
    if (s.control.type === 'range') s.control.value = 0;
  }
  function completeSlide(s) {
    clearSlide(s);
    editing.slide = null;
    finishGesture(s.node, slidePatch(s), s.cancelled);
  }

  return { buildTransformFields, clearSlide, endSlide };
}
