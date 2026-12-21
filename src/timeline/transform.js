import { $ } from '../ui/dom.js';
import { reviewGizmo } from '../editor/gizmo.js';
import { editable, vectors, groupPatch, sameVectors, topLevelSelected } from '../editor/vectors.js';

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

// Keep the annotation baseline separate from the renderer's projected pose.
// A later pick may hit a moved object, but approval still needs the original.
export function createHistoryTransforms({
  screen,
  recordEdit,
  toast,
  model,
  renderTree,
  view,
  repaint,
  sync,
}) {
  const visibility = () => model().visibility;
  let frame,
    nodes = [],
    targets = [],
    comparing = false,
    draft,
    tool = 'hand';
  const proposals = new Map(),
    originals = new Map(),
    poses = new Map(),
    stack = [];
  const compare = $('history-compare'),
    undoButton = $('history-undo');
  const primary = () => targets.at(-1);
  const supported = (id) => view.canEdit(frame, id);
  const canEdit = () =>
    !comparing &&
    !!targets.length &&
    targets.every((n) => editable(n) && (supported(n.id) || (!n.instance && n.kind !== 'canvas-draw')));
  const values = (n) => proposals.get(n.id) || vectors(n);
  function original(node) {
    const recorded = originals.get(node.id);
    return recorded ? { ...recorded, history: node.history } : node;
  }
  function selected(node) {
    // 3D readers inspect the current edited presentation. The 2D tree,
    // however, always supplies its original serialized hit records.
    if (frame?.localState === '2d') return node;
    if (!screen.hasAttribute('data-edited')) {
      originals.set(node.id, node);
      return node;
    }
    poses.set(node.id, node);
    if (!originals.has(node.id)) {
      const tree = model().nodeIndex;
      const seen = new Set();
      // A child first picked under an edited ancestor has its original local
      // vectors but newly projected bounds. Do not export those as recorded.
      for (let id = node.parentId; id != null && !seen.has(id); id = tree.get(id)?.parentId) {
        if (proposals.has(id) || visibility().has(id)) {
          const { bounds, worldPosition, gizmo, ...local } = node;
          originals.set(node.id, { ...local, ...tree.get(node.id) });
          break;
        }
        seen.add(id);
      }
    }
    return original(node);
  }
  function displayed(node) {
    const pose = poses.get(node.id);
    return pose ? { ...node, ...pose, bounds: pose.bounds, gizmo: pose.gizmo } : node;
  }
  function controls() {
    const bar = $('history-edit-bar');
    bar.hidden = !frame || (!nodes.length && !stack.length);
    if (bar.hidden) return;
    const available = supported() && (!nodes.length || targets.some((n) => supported(n.id)));
    const mixed = available && nodes.some((n) => !supported(n.id));
    const changed = [...proposals.keys(), ...visibility().keys()].some(supported);
    compare.disabled = !supported() || !changed;
    compare.textContent = comparing ? '查看修改' : '查看原画';
    compare.setAttribute('aria-pressed', String(comparing));
    undoButton.disabled = comparing || !stack.length;
    $('history-edit-label').textContent = comparing
      ? '原始画面'
      : !available
        ? '仅批注'
        : changed
          ? '修改预览'
          : '单帧编辑';
    $('history-edit-hint').textContent = comparing
      ? '正在查看录制原画，切回修改后可继续编辑。'
      : !available
        ? '此对象仅保留录制信息，可记录状态或提交数值建议。'
        : mixed
          ? '选区包含仅批注对象，拖动只会影响可编辑对象。'
          : changed
            ? '换帧或返回现场会清除预览，保留批注。'
            : !canEdit() || (!displayed(primary()).bounds && !displayed(primary()).gizmo)
              ? '点左侧层级的眼睛切换显隐。此对象没有变换手柄。'
              : (frame.localState === 'webgl' ? '渲染空间 · ' : '') +
                '按 W 移动、E 旋转、R 缩放。点层级眼睛切换显隐。';
    const fields = { position: '位置', rotation: '旋转°', scale: '缩放' };
    const updated = primary() && (draft?.at(-1) || proposals.get(primary().id));
    const text = $('history-edit-vector');
    text.hidden = !updated || comparing;
    if (!text.hidden)
      text.textContent = Object.keys(fields)
        .filter((key) => updated[key].some((n, i) => Math.abs(n - primary()[key][i]) > 1e-7))
        .map((key) => fields[key] + '  ' + updated[key].map((n) => Number(n.toFixed(3))).join('  '))
        .join('\n');
  }
  function redraw() {
    controls();
    draw();
    if (!supported()) return;
    const rows = new Map();
    if (!comparing) {
      for (const [id, vectors] of proposals) if (supported(id)) rows.set(id, { id, ...vectors });
      for (const patch of draft || []) if (supported(patch.id)) rows.set(patch.id, patch);
      for (const [id, localVisible] of visibility())
        if (supported(id)) rows.set(id, { ...rows.get(id), id, localVisible });
    }
    view.edit(
      frame,
      [...rows.values()],
      nodes.map((n) => n.id),
      (result, applied) => {
        poses.clear();
        if (!result.applied) {
          comparing = false;
          toast('此帧无法继续重绘，修改仅保留为批注');
          controls();
          renderTree();
          sync();
        } else if (applied.length || frame.localState !== '2d') {
          // DOM bounds are already transformed. Use the submitted position as
          // the new pivot baseline so the next gesture does not apply it twice.
          const positions = new Map(applied.map((row) => [row.id, row.position]));
          for (const row of result.nodes || []) {
            const position = positions.get(row.id);
            poses.set(row.id, position ? { ...row, position } : row);
          }
        }
        repaint();
        draw();
      },
    );
  }
  function members() {
    return targets.map((n) => ({ target: { id: n.id, name: n.name, path: n.path }, before: values(n) }));
  }
  const gizmo = reviewGizmo.mount(screen, {
    onBegin: canEdit,
    onPreview: (_, patch) => {
      const changes = groupPatch(members(), values(primary()), { ...values(primary()), ...patch });
      if (!changes.every(editable)) return;
      draft = changes;
      redraw();
    },
    onCommit: (_, patch) => commit({ ...values(primary()), ...patch }),
    onCancel: () => {
      if (!draft) return draw();
      draft = null;
      redraw();
    },
  });
  function draw() {
    const enabled = !!frame && canEdit() && tool !== 'hand' && $('brush-layer').hidden;
    gizmo.update({
      enabled,
      tool,
      node: enabled
        ? projectedNode(displayed(primary()), draft?.at(-1) || values(primary()), screen, frame.viewport)
        : null,
    });
  }
  new ResizeObserver(() => draw()).observe(screen);
  function display(next, selection) {
    if (frame === next && nodes === selection) return;
    if (frame !== next) draft = null;
    gizmo.cancel();
    if (frame !== next) {
      proposals.clear();
      originals.clear();
      poses.clear();
      comparing = false;
      stack.length = 0;
      tool = 'hand';
    }
    frame = next;
    nodes = selection;
    targets = frame?.localState === 'cocos' ? nodes.filter((n) => supported(n.id)) : nodes;
    if (targets.length > 1) {
      const roots = topLevelSelected({
        selectedIds: new Set(targets.map((n) => n.id)),
        nodeIndex: model().nodeIndex,
      });
      targets = targets.filter((node) => roots.has(node.id));
    }
    if (!canEdit()) tool = 'hand';
    controls();
    draw();
  }
  function remember(members, changes) {
    changes.forEach(({ target, after }, i) => {
      if (sameVectors(members[i], after)) proposals.delete(target.id);
      else proposals.set(target.id, after);
    });
  }
  function commit(next) {
    draft = null;
    if (!frame || !canEdit()) return;
    const base = values(primary());
    if (sameVectors(base, next)) return redraw();
    const group = members();
    const patches = groupPatch(group, base, next);
    if (!patches.every(editable)) {
      redraw();
      return toast('变换值超出范围');
    }
    const changes = group.map((m, i) => ({ ...m, after: vectors(patches[i]) }));
    const row = recordEdit(
      'transform',
      targets,
      changes.length > 1 ? { changes } : { before: base, after: next },
    );
    if (row) {
      for (const n of nodes) if (!originals.has(n.id)) originals.set(n.id, n);
      remember(targets, changes);
      stack.push({ id: row.id, nodes: targets, changes });
    }
    redraw();
  }
  function undo() {
    if (!frame || comparing || !stack.length) return;
    gizmo.cancel();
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
    redraw();
  }
  function updateVisibility(node, value) {
    if (value === (node.localVisible !== false)) visibility().delete(node.id);
    else visibility().set(node.id, value);
    renderTree();
    redraw();
  }
  compare.onclick = () => {
    gizmo.cancel();
    comparing = !comparing;
    renderTree();
    redraw();
    sync();
  };
  undoButton.onclick = undo;
  return {
    display,
    sync: draw,
    undo,
    proposals,
    supported,
    selected,
    displayed,
    get comparing() {
      return comparing;
    },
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
      if (comparing) return;
      node = original(node);
      if (!originals.has(node.id)) originals.set(node.id, node);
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
