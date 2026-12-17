import { $ } from '../ui/dom.js';
import { finite } from '../host/values.js';
import { fields, axes, vectors, editable, sameVectors, groupPatch, groupChanges } from './vectors.js';

export function createCommands({
  state,
  objectRef,
  toast,
  bridge,
  canTransformSelection,
  pauseForEdit,
  drafts,
  records,
  annotations,
  controls,
  hierarchy,
  inspector,
}) {
  const { review, player, scene, editing } = state;
  const { request, post } = bridge;
  const { saveNow } = drafts;
  const { addRecord } = records;
  const { exitBrush } = annotations;
  const { syncControls } = controls;
  const { editVisibility } = hierarchy;
  const { applySelection } = inspector;
  async function editTransform(undo) {
    if (state.tools.timeline.active) {
      const { edits } = state.tools.timeline.inspection;
      return undo ? edits.undo() : edits.submit();
    }
    if (editing.busy || !review.active || (!undo && !canTransformSelection())) return;
    const last = editing.undoStack.at(-1);
    if (undo && !last) return;
    if (undo && last.kind === 'visibility') return editVisibility(last.target.id, last);
    if (undo && last.kind === 'lens') return editLens(last);
    if (undo ? last.changes?.length : scene.selectedIds.size > 1)
      return editGroupTransform(undo ? last : null);
    const id = undo ? last.target.id : scene.selected.id,
      token = player.epoch;
    const base = undo ? last.after : vectors(scene.selected);
    const intent = undo
      ? last.before
      : Object.fromEntries(
          Object.keys(fields).map((key) => [
            key,
            axes.map((axis) => $('transform-' + key + '-' + axis.toLowerCase()).valueAsNumber),
          ]),
        );
    if (!Object.values(intent).flat().every(finite)) {
      toast('各轴必须填写有效数值');
      return;
    }
    if (sameVectors(base, intent)) {
      toast('变换数值没有变化');
      return;
    }
    exitBrush();
    editing.busy = true;
    syncControls();
    try {
      await pauseForEdit();
      if (token !== player.epoch) return;
      const current = (await request('inspect', { id, ids: [id] })).node;
      if (current?.id !== id || !editable(current)) throw new Error('该对象已离开当前场景');
      const before = vectors(current),
        patch = vectors(current);
      for (const key of Object.keys(fields))
        for (let i = 0; i < 3; i++) if (intent[key][i] !== base[key][i]) patch[key][i] = intent[key][i];
      const result = (await request('transform', { id, ...patch })).node;
      if (token !== player.epoch) return;
      if (result?.id !== id || !editable(result)) throw new Error('未取得更新后的变换');
      const after = vectors(result);
      if (sameVectors(before, after) && !sameVectors(before, patch)) throw new Error('对象未接受这些变换值');
      const record = addRecord(undo ? 'undo' : 'transform', {
        target: objectRef(result),
        before,
        after,
        ...(undo ? { undoOf: last.id } : {}),
      });
      if (undo) editing.undoStack.pop();
      else editing.undoStack.push(record);
      applySelection([id], { id, ids: [id], nodes: [result], node: result });
      $('transform-status').textContent = undo ? '已撤销，上一次变换已恢复' : '已应用并记录实际变换值';
      saveNow();
    } catch (err) {
      if (token === player.epoch) {
        $('transform-status').textContent = err.message;
        toast(err.message);
      }
    } finally {
      if (token === player.epoch) {
        editing.busy = false;
        syncControls();
      }
    }
  }
  async function editGroupTransform(undoRecord) {
    const token = player.epoch,
      id = undoRecord?.target.id ?? scene.selectedId;
    const ids = undoRecord ? undoRecord.changes.map((item) => item.target.id) : [...scene.selectedIds];
    const edited = undoRecord
      ? null
      : Object.fromEntries(
          Object.keys(fields).map((key) => [
            key,
            axes.map((axis) => $('transform-' + key + '-' + axis.toLowerCase()).valueAsNumber),
          ]),
        );
    if (edited && !Object.values(edited).flat().every(finite)) {
      toast('各轴必须填写有效数值');
      return;
    }
    const displayed = edited && vectors(scene.selected);
    if (edited && sameVectors(displayed, edited)) {
      toast('变换数值没有变化');
      return;
    }
    exitBrush();
    editing.busy = true;
    syncControls();
    try {
      await pauseForEdit();
      if (token !== player.epoch) return;
      const current = await request('inspect', { id, ids });
      if (token !== player.epoch) return;
      if (current.nodes.length !== ids.length || !current.nodes.every(editable))
        throw Error('选区中的对象已离开场景或无法编辑');
      const members = current.nodes.map((node) => ({ target: objectRef(node), before: vectors(node) }));
      const primary = vectors(current.node);
      let entries;
      if (undoRecord) {
        // Preserve unrelated axes changed since this group edit.
        const changes = new Map(undoRecord.changes.map((change) => [change.target.id, change]));
        entries = members.map(({ target, before }) => {
          const change = changes.get(target.id),
            entry = { id: target.id };
          for (const key of Object.keys(fields))
            entry[key] = before[key].map((value, i) =>
              change.before[key][i] !== change.after[key][i] ? change.before[key][i] : value,
            );
          return entry;
        });
      } else {
        const patch = {};
        for (const key of Object.keys(fields))
          if (edited[key].some((v, i) => v !== displayed[key][i]))
            patch[key] = edited[key].map((v, i) => (v === displayed[key][i] ? primary[key][i] : v));
        entries = groupPatch(members, primary, patch);
      }
      const result = await request('transform', { id, entries });
      if (token !== player.epoch) return;
      const record = addRecord(undoRecord ? 'undo' : 'transform', {
        target: objectRef(result.node),
        before: primary,
        after: vectors(result.node),
        changes: groupChanges(members, result.nodes),
        ...(undoRecord ? { undoOf: undoRecord.id } : {}),
      });
      if (undoRecord) editing.undoStack.pop();
      else editing.undoStack.push(record);
      applySelection(ids, result);
      $('transform-status').textContent =
        (undoRecord ? '已撤销 ' : '已应用 ') + ids.length + ' 个对象的局部变换';
      saveNow();
    } catch (err) {
      if (player.epoch === token) {
        toast(err.message);
        post('inspect', { id: scene.selectedId, ids: [...scene.selectedIds] });
      }
    } finally {
      if (player.epoch === token) {
        editing.busy = false;
        syncControls();
      }
    }
  }
  async function editLens(undo = null) {
    const id = undo?.target.id || scene.selectedId,
      key = undo?.before.key || scene.selected?.lens?.key;
    const value = undo ? undo.before.value : $('lens-value').valueAsNumber,
      token = player.epoch;
    if (editing.busy || !id || !key) return;
    editing.busy = true;
    syncControls();
    try {
      await pauseForEdit();
      if (player.epoch !== token) return;
      const { node, before } = await request('cameraLens', { id, key, value });
      if (player.epoch !== token) return;
      const after = node.lens;
      if (undo || before.value !== after.value) {
        const label = key === 'fov' ? '视野角' : '正交半高';
        const record = addRecord(undo ? 'undo' : 'lens', {
          target: objectRef(node),
          before,
          after,
          text: label + ' ' + before.value + ' → ' + after.value,
          ...(undo ? { undoOf: undo.id } : {}),
        });
        if (undo) editing.undoStack.pop();
        else editing.undoStack.push(record);
      }
      applySelection([id], { id, ids: [id], node, nodes: [node] });
      post('inspect', { id, ids: [id] });
    } catch (err) {
      if (player.epoch === token) toast(err.message);
    } finally {
      if (player.epoch === token) {
        editing.busy = false;
        syncControls();
      }
    }
  }

  return { editTransform, editLens };
}
