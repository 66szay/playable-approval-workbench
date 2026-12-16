import { $ } from '../ui/dom.js';
import { reviewGizmo } from '../editor/gizmo.js';
import { axes, fields, editable, vectors, groupPatch, sameVectors } from '../editor/vectors.js';

// Historical gizmos use the recorded viewport, which may differ from the
// live iframe in both size and aspect ratio. Never guess axes for a 3D node.
function projectedNode(node, values, screen, viewport) {
  const b = node.bounds;
  let g = node.gizmo;
  if (!g && b && !node.worldPosition) {
    const angle = (values.rotation[2] * Math.PI) / 180,
      c = Math.cos(angle),
      s = Math.sin(angle);
    g = {
      origin: [b.x + b.w / 2, b.y + b.h / 2],
      moveAxes: [
        [1, 0],
        [0, 1],
        [0, 0],
      ],
      scaleAxes: [
        [c, s],
        [-s, c],
        [0, 0],
      ],
      rotationRings: [
        null,
        null,
        [
          [1, 0],
          [0, 1],
        ],
      ],
    };
  }
  if (!g) return;
  const scale = ([x, y]) => [
    (x * screen.clientWidth) / viewport.width,
    (y * screen.clientHeight) / viewport.height,
  ];
  const origin = g.origin.slice();
  g.moveAxes?.forEach((axis, i) => {
    for (let k = 0; k < 2; k++) origin[k] += axis[k] * (values.position[i] - node.position[i]);
  });
  return {
    ...node,
    ...values,
    gizmo: {
      origin: scale(origin),
      moveAxes: g.moveAxes?.map(scale),
      scaleAxes: g.scaleAxes?.map(scale),
      rotationRings: g.rotationRings?.map((pair) => pair?.map(scale)),
    },
  };
}

// Borrow the live form and its gesture bindings. Only the proposal values
// change here. The original selection, unapplied input and undo stack stay live.
export function createHistoryTransforms({ screen, recordEdit, toast, visibility, renderTree }) {
  const form = $('transform-form'),
    status = $('transform-status'),
    apply = $('apply-transform'),
    undoButton = $('undo-transform');
  const inputs = [...form.querySelectorAll('input')];
  const input = (key, axis) => $('transform-' + key + '-' + axis.toLowerCase());
  const read = () =>
    Object.fromEntries(Object.keys(fields).map((key) => [key, axes.map((a) => input(key, a).valueAsNumber)]));
  let frame,
    nodes = [],
    saved,
    tool = 'hand',
    dirty = false,
    slide;
  const proposals = new Map(),
    stack = [];
  const primary = () => nodes.at(-1);
  // Three.js mesh rows and raw WebGL draws share a display kind. Only
  // enable transforms when the sample supplies all three local vectors.
  const canEdit = () => !!nodes.length && nodes.every((n) => editable(n) && !n.instance);
  const values = (n) => proposals.get(n.id) || vectors(n);
  const gizmo = reviewGizmo.mount(screen, {
    onBegin: () => canEdit() && !dirty && !slide,
    onPreview: (_, patch) => preview({ ...values(primary()), ...patch }),
    onCommit: (_, patch) => commit({ ...values(primary()), ...patch }),
    onCancel: () => reset(),
  });
  function draw(proposal) {
    const enabled = !!frame && canEdit() && tool !== 'hand' && !dirty && $('brush-layer').hidden;
    gizmo.update({
      enabled,
      tool,
      node: enabled ? projectedNode(primary(), proposal || values(primary()), screen, frame.viewport) : null,
    });
  }
  new ResizeObserver(() => draw()).observe(screen);
  function sync() {
    if (!frame) return;
    apply.disabled = !canEdit() || !!slide;
    undoButton.disabled = !stack.length || dirty || !!slide;
    for (const el of inputs) {
      el.disabled = !canEdit() || (el.type === 'range' && dirty) || (!!slide && el !== slide);
      el.readOnly = false;
    }
    draw();
  }
  function preview(next) {
    for (const key of Object.keys(fields)) axes.forEach((a, i) => (input(key, a).value = next[key][i]));
    draw(next);
  }
  function reset() {
    if (!frame) return;
    if (slide?.type === 'range') slide.value = 0;
    slide = null;
    dirty = false;
    form.hidden = !canEdit();
    if (canEdit()) {
      preview(values(primary()));
      status.textContent = proposals.has(primary().id)
        ? '当前为批注建议值，画面保留原始状态。'
        : '松开手柄或滑块即记录历史批注，现场保持不变。';
    }
    sync();
  }
  function display(next, selection) {
    if (frame === next && nodes === selection) return;
    gizmo.cancel();
    if (!frame && next) {
      saved = {
        hidden: form.hidden,
        status: status.textContent,
        label: apply.textContent,
        inputs: inputs.map((el) => ({ value: el.value, disabled: el.disabled, readOnly: el.readOnly })),
      };
      $('history-fields').before(form);
      apply.textContent = '记录变换批注';
    }
    if (frame !== next) {
      proposals.clear();
      stack.length = 0;
      tool = 'hand';
    }
    frame = next;
    nodes = selection;
    if (!frame && saved) {
      $('camera-lens').before(form);
      form.hidden = saved.hidden;
      inputs.forEach((el, i) => Object.assign(el, saved.inputs[i]));
      status.textContent = saved.status;
      apply.textContent = saved.label;
      saved = null;
      dirty = false;
      slide = null;
      draw();
    } else if (frame) {
      if (!canEdit()) tool = 'hand';
      reset();
    }
  }
  function remember(members, changes) {
    changes.forEach(({ target, after }, i) => {
      if (sameVectors(members[i], after)) proposals.delete(target.id);
      else proposals.set(target.id, after);
    });
  }
  function commit(next) {
    if (!frame || !canEdit()) return;
    if (!editable(next)) return toast('各轴必须填写有效数值');
    const base = values(primary());
    if (sameVectors(base, next)) return reset();
    const members = nodes.map((n) => ({
      target: { id: n.id, name: n.name, path: n.path },
      before: values(n),
    }));
    const patches = groupPatch(members, base, next);
    if (!patches.every(editable)) {
      reset();
      return toast('变换值超出范围');
    }
    const changes = members.map((m, i) => ({ ...m, after: vectors(patches[i]) }));
    const row = recordEdit(
      'transform',
      nodes,
      changes.length > 1 ? { changes } : { before: base, after: next },
    );
    if (row) {
      remember(nodes, changes);
      stack.push({ id: row.id, nodes, changes });
    }
    reset();
  }
  function undo() {
    if (!frame || dirty || slide || !stack.length) return;
    const last = stack.pop();
    if (last.eye) {
      const { node, before, after } = last.eye;
      recordEdit('undo', [node], { undoOf: last.id, before: after, after: before });
      updateVisibility(node, before.localVisible);
      return;
    }
    const changes = last.changes.map(({ target, after, before }) => ({
      target,
      before: after,
      after: before,
    }));
    recordEdit('undo', last.nodes, {
      undoOf: last.id,
      ...(changes.length > 1 ? { changes } : { before: changes[0].before, after: changes[0].after }),
    });
    remember(last.nodes, changes);
    reset();
  }
  function updateVisibility(node, value) {
    if (value === (node.localVisible !== false)) visibility().delete(node.id);
    else visibility().set(node.id, value);
    renderTree();
    sync();
  }
  return {
    display,
    sync,
    undo,
    proposals,
    get editable() {
      return canEdit();
    },
    get dirty() {
      return dirty;
    },
    get tool() {
      return tool;
    },
    activate(next) {
      tool = next;
      draw();
    },
    visibility(node) {
      const before = { localVisible: visibility().get(node.id) ?? node.localVisible !== false };
      const after = { localVisible: !before.localVisible };
      const row = recordEdit('visibility', [node], { before, after });
      if (row) {
        stack.push({ id: row.id, eye: { node, before, after } });
        updateVisibility(node, after.localVisible);
      }
    },
    input() {
      if (!canEdit()) return;
      const intent = read();
      dirty = !editable(intent) || !sameVectors(intent, values(primary()));
      status.textContent = dirty ? '有待记录的变换批注' : '仅记录历史批注，现场保持不变。';
      sync();
    },
    submit() {
      commit(read());
    },
    slide(control, key, axis, offset) {
      if (!canEdit() || dirty || (slide && slide !== control)) return;
      const step = $('transform-step').valueAsNumber;
      if (!(step > 0 && Number.isFinite(step))) {
        if (control.type === 'range') control.value = 0;
        return toast('请输入大于 0 的滑动步长');
      }
      slide = control;
      const next = vectors(values(primary()));
      const i = axes.indexOf(axis);
      next[key][i] = Number((next[key][i] + offset * step).toPrecision(14));
      if (!editable(next)) return reset();
      preview(next);
    },
    end(control, cancelled) {
      if (slide === control) cancelled ? reset() : commit(read());
    },
  };
}
