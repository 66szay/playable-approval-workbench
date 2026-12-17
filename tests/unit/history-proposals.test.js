import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  describeProposal,
  historicalParameters,
  localVectors,
  makeProposal,
  pendingHistory,
  resetHistory,
} from '../../src/approval/history-proposals.js';
import { prepareReview, makeReport, proposalReport } from '../../src/approval/review.js';

const score = {
  path: 'reward.points',
  label: '积分',
  type: 'integer',
  value: 3,
  default: 1,
  options: { min: 0, max: 10, step: 1 },
};
const frame = {
  serial: 15,
  ms: 1234,
  generation: 7,
  viewport: { width: 360, height: 640 },
  metrics: { frame: 72 },
  params: [score],
  blob: new Blob(['not exported']),
};
const nodes = [
  { id: 'game', name: 'Game', worldPosition: [90, 0, 0] },
  {
    id: 'star',
    name: 'Star',
    path: '/Game/Star',
    position: [2, 1, 0],
    rotation: [0, 0, 30],
    history: { source: 'recorded-bounds', recordedFrame: 15 },
  },
];
const change = () =>
  makeProposal(
    frame,
    nodes,
    [[1, { position: [9, 1, 0], rotation: [0, 0, 30] }]],
    [[score.path, 7]],
    '  提高奖励  ',
  );

test('one pending proposal records historical values, local deltas and frame identity without the image', () => {
  const p = change();
  assert.equal(p.status, 'pending');
  assert.equal(p.note, '提高奖励');
  assert.equal(p.recordedFrame, 15);
  assert.equal(p.frame, 72);
  assert.equal(p.elapsedMs, 1234);
  assert.equal(p.generation, 7);
  assert.equal(p.targets.length, 2);
  assert.equal(p.transforms.length, 1);
  assert.deepEqual(p.transforms[0].before, { position: [2, 1, 0] });
  assert.deepEqual(p.transforms[0].after, { position: [9, 1, 0] });
  assert.equal(p.parameters[0].before, 3);
  assert.equal(p.parameters[0].after, 7);
  assert.equal(p.transforms[0].target.history.source, 'recorded-bounds');
  assert.equal('blob' in p, false);
  assert.equal('decision' in p, false);
  assert.match(describeProposal(p), /积分 · reward.points  3 → 7/);
  p.transforms[0].before.position[0] = 100;
  assert.equal(nodes[1].position[0], 2);
});

test('historical controls reject defaults, unrecorded vectors, invalid values and empty submissions', () => {
  assert.deepEqual(localVectors(nodes[0]), []);
  assert.deepEqual(
    historicalParameters([
      { path: 'missing', type: 'number', default: 100 },
      { ...score, readonly: true },
      { ...score, hidden: true },
      { ...score, path: 'bad.__proto__' },
    ]),
    [],
  );
  for (const next of [NaN, 2.5, -1, 12, '5', true])
    assert.throws(() => makeProposal(frame, nodes, [], [[score.path, next]], ''), /参数值/);
  assert.throws(() => makeProposal(frame, nodes, [], [['unknown', 5]], ''), /参数值/);
  assert.throws(() => makeProposal(frame, nodes, [[0, { position: [0, 0, 0] }]], [], ''), /局部变换/);
  assert.throws(() => makeProposal(frame, nodes, [[1, { position: [1, Infinity, 0] }]], [], ''), /局部变换/);
  assert.throws(() => makeProposal(frame, nodes, [], [[score.path, 3]], '   '), /请修改/);
});

test('zero, false, empty strings and typed enum values are preserved', () => {
  const params = [
    { path: 'count', value: 0 },
    { path: 'visible', value: false },
    { path: 'message', value: '' },
    { path: 'choice', value: 1, type: 'enum', options: { items: [1, { value: 2 }] } },
  ];
  const p = makeProposal(
    { ...frame, params },
    [],
    [],
    [
      ['count', 2],
      ['visible', true],
      ['message', 'OK'],
      ['choice', 2],
    ],
    '',
  );
  assert.deepEqual(
    p.parameters.map(({ before }) => before),
    [0, false, '', 1],
  );
  assert.throws(() => makeProposal({ ...frame, params }, [], [], [['choice', '2']], ''), /参数值/);
});

test('vector, list and matrix proposals preserve historical shapes and reject malformed values', () => {
  const params = [
    { path: 'origin', type: 'vector3', value: '1,2,3' },
    { path: 'weights', type: 'list', value: [1, 2] },
    { path: 'board', type: 'matrix', value: [[1, 2]] },
    { path: 'curve', type: 'curve', value: [{ time: 0, value: 1 }] },
  ];
  const proposal = makeProposal(
    { ...frame, params },
    [],
    [],
    [
      ['origin', '4,5,6'],
      ['weights', [1, 2]],
      ['board', [[1], [2]]],
      ['curve', [{ time: 1, value: 2 }]],
    ],
    '',
  );
  assert.deepEqual(
    proposal.parameters.map((p) => p.path),
    ['origin', 'board', 'curve'],
  );
  for (const pair of [
    ['origin', '1,2'],
    ['board', [[1], [1, 2]]],
    ['curve', [{ time: 2 }]],
    ['weights', [Infinity]],
  ])
    assert.throws(() => makeProposal({ ...frame, params }, [], [], [pair], ''), /参数值/);
});

test('proposals bind to the imported bytes independently of any approval decision', async () => {
  const originalHTML =
    '\uFEFF<!doctype html>\r\n<script id="playable-workbench" type="application/json">' +
    JSON.stringify({ nodes: [{ id: 'game', name: 'Game' }], parameters: [score] }) +
    '</script>';
  const params = { descriptors: [{ ...score, target: { injector: 'head-script' } }], runtimeNodes: ['game'] };
  const queue = [change()];
  const review = await prepareReview({ originalHTML, html: 'different', params }, queue);
  queue.pop();
  const expected = createHash('sha256').update(originalHTML).digest('hex');
  const proposal = proposalReport(review);
  assert.equal(proposal.html_sha256, expected);
  assert.equal('decision' in proposal, false);
  assert.equal(proposal.history_proposals[0].status, 'pending');
  for (const action of ['approve', 'changes']) {
    const report = makeReport(review, action, { reviewer: 'A', scene_note: 'B', param_note: 'C' });
    assert.equal(report.html_sha256, expected);
    assert.equal(report.history_proposals[0].status, 'pending');
  }
});

test('packages without manifests can export suggestions only, and switching packages invalidates the queue', async () => {
  const doc = {};
  const list = pendingHistory(doc);
  list.push(change());
  const review = await prepareReview({ originalHTML: '<canvas></canvas>' }, list);
  assert.equal(proposalReport(review).history_proposals.length, 1);
  assert.equal(review.valid, false);
  for (const action of ['approve', 'changes']) assert.throws(() => makeReport(review, action, {}), /仅可/);
  resetHistory(doc);
  assert.notEqual(pendingHistory(doc), list);
  assert.deepEqual(pendingHistory(doc), []);
});
