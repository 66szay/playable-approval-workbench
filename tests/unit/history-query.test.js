import test from 'node:test';
import assert from 'node:assert/strict';
import { historyDetails, queryHistory } from '../../src/runtime/full/history-query.js';

test('the frozen tree, duplicate hits and ID details are shared only within one presentation', () => {
  let rays = 0,
    reads = 0;
  function frame(name) {
    const rows = Object.freeze([Object.freeze({ id: 0, name })]);
    return {
      nodes: () => rows,
      ...historyDetails(
        (id) => {
          reads++;
          return { id, name };
        },
        () => {
          rays++;
          return 0;
        },
      ),
    };
  }
  const a = frame('first'),
    b = frame('next');
  const tree = (source) => queryHistory(source, { action: 'tree' });
  assert.equal(tree(a), tree(a));
  assert.equal(a.pick(5, 6).name, 'first');
  assert.equal(a.pick(5, 6).name, 'first');
  assert.equal(queryHistory(a, { action: 'inspect', ids: [0, 0] })[0].name, 'first');
  assert.deepEqual([rays, reads], [1, 1]);
  assert.equal(b.pick(5, 6).name, 'next');
  assert.equal(b.pick(7, 8).name, 'next');
  assert.equal(tree(b)[0].name, 'next');
  assert.deepEqual([rays, reads], [3, 2]);
  for (let i = 1; i < 80; i++) b.inspect(i);
  b.inspect(0);
  assert.equal(reads, 82);
});

test('a recorder switching frames cannot leak a prior local tree', () => {
  let list = Object.freeze([Object.freeze({ id: 1, name: 'prior' })]);
  const reader = { nodes: () => list };
  const tree = () => queryHistory(reader, { action: 'tree' });
  assert.equal(tree()[0].name, 'prior');
  list = Object.freeze([Object.freeze({ id: 1, name: 'new' })]);
  assert.equal(tree()[0].name, 'new');
  list = [];
  assert.deepEqual(tree(), []);
});
