import { $ } from '../ui/dom.js';
import { reviewGizmo } from '../editor/gizmo.js';
import { editable, vectors, groupPatch, sameVectors } from '../editor/vectors.js';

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

// Handle gestures produce suggestions for approval. Keep the recorded
// properties and the live inspector's unsaved form values untouched.
export function createHistoryTransforms({ screen, recordEdit, toast, visibility, renderTree }) {
  let frame,
    nodes = [],
    tool = 'hand';
  const proposals = new Map(),
    stack = [];
  const primary = () => nodes.at(-1);
  // Three.js mesh rows and raw WebGL draws share a display kind. Only
  // enable transforms when the sample supplies all three local vectors.
  const canEdit = () => !!nodes.length && nodes.every((n) => editable(n) && !n.instance);
  const values = (n) => proposals.get(n.id) || vectors(n);
  const gizmo = reviewGizmo.mount(screen, {
    onBegin: canEdit,
    onPreview: (_, patch) => draw({ ...values(primary()), ...patch }),
    onCommit: (_, patch) => commit({ ...values(primary()), ...patch }),
    onCancel: () => draw(),
  });
  function draw(proposal) {
    const enabled = !!frame && canEdit() && tool !== 'hand' && $('brush-layer').hidden;
    gizmo.update({
      enabled,
      tool,
      node: enabled ? projectedNode(primary(), proposal || values(primary()), screen, frame.viewport) : null,
    });
  }
  new ResizeObserver(() => draw()).observe(screen);
  function display(next, selection) {
    if (frame === next && nodes === selection) return;
    gizmo.cancel();
    if (frame !== next) {
      proposals.clear();
      stack.length = 0;
      tool = 'hand';
    }
    frame = next;
    nodes = selection;
    if (!canEdit()) tool = 'hand';
    draw();
  }
  function remember(members, changes) {
    changes.forEach(({ target, after }, i) => {
      if (sameVectors(members[i], after)) proposals.delete(target.id);
      else proposals.set(target.id, after);
    });
  }
  function commit(next) {
    if (!frame || !canEdit()) return;
    const base = values(primary());
    if (sameVectors(base, next)) return draw();
    const members = nodes.map((n) => ({
      target: { id: n.id, name: n.name, path: n.path },
      before: values(n),
    }));
    const patches = groupPatch(members, base, next);
    if (!patches.every(editable)) {
      draw();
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
    draw();
  }
  function undo() {
    if (!frame || !stack.length) return;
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
    draw();
  }
  function updateVisibility(node, value) {
    if (value === (node.localVisible !== false)) visibility().delete(node.id);
    else visibility().set(node.id, value);
    renderTree();
    draw();
  }
  return {
    display,
    sync: draw,
    undo,
    proposals,
    get editable() {
      return canEdit();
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
  };
}
