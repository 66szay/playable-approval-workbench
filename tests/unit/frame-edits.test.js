import test from 'node:test';
import assert from 'node:assert/strict';
import { applyFrameEdits } from '../../src/runtime/full/frame-edits.js';
import { topLevelSelected } from '../../src/editor/vectors.js';

test('only selected roots are transformed, even across unselected intermediate nodes', () => {
  const nodeIndex = new Map([
    ['head', { parentId: 'neck' }],
    ['neck', { parentId: 'body' }],
    ['body', {}],
    ['other', {}],
  ]);
  const selectedIds = new Set(['body', 'head', 'other']);
  assert.deepEqual([...topLevelSelected({ selectedIds, nodeIndex })], ['body', 'other']);
});

test('history edits whitelist targets and fields, copy vectors, and reject invalid packets before rendering', () => {
  const writes = [];
  const active = {
    editable: new Set(['a']),
    driver: {
      edit(rows) {
        writes.push(rows);
        return true;
      },
    },
  };
  const scene = { resetHistoryPicker() {} };
  for (const edits of [
    [{ id: 'b' }],
    [{ id: 'a', scale: [1, NaN, 1] }],
    [{ id: 'a', localVisible: 1 }],
    [{ id: 'a' }, { id: 'a' }],
  ])
    assert.throws(() => applyFrameEdits(active, edits, scene));
  assert.equal(writes.length, 0);
  const patch = { id: 'a', position: [1, 2, 3], userData: 'ignore' };
  applyFrameEdits(active, [patch], scene);
  patch.position[0] = 9;
  assert.deepEqual(writes, [[{ id: 'a', position: [1, 2, 3] }]]);
  assert.equal(active.edited, true);
  applyFrameEdits(active, [], scene);
  assert.equal(active.edited, false);
});

test('failure after a partial edit reverts the entire preview and invalidates picking', () => {
  let invalidated = false,
    visible = true;
  const active = {
    editable: true,
    driver: {
      edit(rows) {
        visible = rows[0]?.localVisible ?? true;
        if (rows.length) throw Error('resource lost');
        return true;
      },
    },
  };
  const result = applyFrameEdits(active, [{ id: 'a', localVisible: false }], {
    resetHistoryPicker() {
      invalidated = true;
    },
  });
  assert.equal(result.applied, false);
  assert.equal(visible, true);
  assert.equal(invalidated, true);
});
