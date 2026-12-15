import { vectors, sameVectors, gesturePayload, groupChanges } from './vectors.js';

export function createGestures({
  state,
  objectRef,
  toast,
  bridge,
  canTransformSelection,
  drafts,
  records,
  controls,
  inspector,
}) {
  const { player, scene, editing } = state;
  const { request, post } = bridge;
  const { saveNow } = drafts;
  const { addRecord } = records;
  const { syncControls } = controls;
  const { inspectResponse } = inspector;
  function gestureMembers() {
    return [...scene.selectedIds].map((id) => {
      const node = scene.inspected.get(id);
      return { target: objectRef(node), before: vectors(node) };
    });
  }
  function topLevelSelected() {
    return new Set(
      [...scene.selectedIds].filter((id) => {
        const seen = new Set([id]);
        let parent = scene.nodeIndex.get(id)?.parentId;
        while (parent != null && !seen.has(parent)) {
          if (scene.selectedIds.has(parent)) return false;
          seen.add(parent);
          parent = scene.nodeIndex.get(parent)?.parentId;
        }
        return true;
      }),
    );
  }
  function beginGesture(node, tool, axis) {
    if (editing.busy || !player.paused || !canTransformSelection() || scene.selectedId !== node.id)
      return false;
    editing.gesture = { id: node.id, epoch: player.epoch, before: vectors(node), tool, axis, input: 'gizmo' };
    if (scene.selectedIds.size > 1) {
      editing.gesture.members = gestureMembers();
      editing.gesture.roots = topLevelSelected();
    }
    editing.busy = true;
    syncControls();
    return true;
  }
  function previewGesture(node, patch) {
    if (editing.gesture?.epoch === player.epoch && editing.gesture.id === node.id && player.paused) {
      editing.gesture.previewed = true;
      post('transform', gesturePayload(editing.gesture, patch));
    }
  }
  async function finishGesture(node, patch, cancelled) {
    const edit = editing.gesture;
    if (!edit || edit.epoch !== player.epoch || edit.id !== node.id || edit.ending) return;
    edit.ending = true;
    try {
      if (cancelled && !edit.previewed) return;
      // All previews and the final write go through the same ordered frame message queue.
      const response = await request('transform', gesturePayload(edit, patch, cancelled));
      const result = response.node;
      if (player.epoch !== edit.epoch || !result || result.id !== edit.id) return;
      const after = vectors(result);
      const changes = edit.members && groupChanges(edit.members, response.nodes);
      if (
        !cancelled &&
        (changes ? changes.some((c) => !sameVectors(c.before, c.after)) : !sameVectors(edit.before, after))
      ) {
        const record = addRecord('transform', {
          target: objectRef(result),
          before: edit.before,
          after,
          input: edit.input,
          tool: edit.tool,
          axis: edit.axis,
          ...(edit.step !== undefined ? { step: edit.step } : {}),
          ...(changes ? { changes } : {}),
        });
        editing.undoStack.push(record);
        saveNow();
      }
      inspectResponse(response, true);
    } catch (err) {
      if (player.epoch === edit.epoch) {
        if (edit.members && edit.previewed) {
          try {
            inspectResponse(await request('transform', gesturePayload(edit, null, true)), true);
          } catch {
            /* The scene may have unloaded. */
          }
        }
        toast(err.message);
      }
    } finally {
      if (player.epoch === edit.epoch) {
        editing.gesture = null;
        editing.busy = false;
        syncControls();
      }
    }
  }

  return { beginGesture, previewGesture, finishGesture, gestureMembers };
}
