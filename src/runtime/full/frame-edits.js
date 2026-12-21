import { historyOverrides } from '../adapters/history-overrides.js';

// A packet replaces the whole temporary edit set. It never goes through the
// live editor, rewind invalidation, input trace, or the recorded sample itself.
export function applyFrameEdits(active, edits, scene) {
  const overrides = historyOverrides(edits, active.editable);
  if (!overrides) throw Error('当前帧不支持此修改');
  const rows = Array.from(overrides, ([id, values]) => ({ id, ...values }));
  try {
    const result = active.driver.edit(rows);
    if (result) {
      active.edited = rows.length !== 0;
      return { applied: true, nodes: result.nodes };
    }
  } catch {
    // A renderer may have lost a resource after show(). Roll back the whole
    // pose, including any rows already drawn before the failure.
  } finally {
    scene.resetHistoryPicker();
  }
  if (!active.driver.edit([])) throw Error('恢复原画失败，请返回现场');
  active.edited = false;
  return { applied: false };
}
