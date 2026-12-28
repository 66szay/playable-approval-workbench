import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAutoplayRoute, resolveAutoplayTargets } from '../../src/runtime/autoplay-route.js';

const route = {
  steps: [
    { action: 'tap', target: '#a', checkpoint: { stage: 'board', point: 'a', position: [-3, 0] } },
    { action: 'wait', ms: 100 },
    { action: 'tap', target: '#b', checkpoint: { stage: 'board', point: 'b', position: [3, 0] } },
    { action: 'tap', target: '$next' },
    { action: 'waitFor', target: '#score', text: '10' },
    { action: 'tap', target: '#end', checkpoint: { stage: '结算', point: 'a' } },
    { action: 'wait', ms: 20 },
  ],
};

test('explicit points outrank distance and delimit contiguous steps within one stage', () => {
  const state = { stage: 'board', point: 'b', position: [-3, 0] };
  assert.deepEqual(resolveAutoplayRoute(route, state), {
    index: 2,
    end: 5,
    stage: 'board',
    point: 'b',
    step: route.steps[2],
  });
  const last = resolveAutoplayRoute(route, { stage: '结算', point: 'a' });
  assert.equal(last.index, 5);
  assert.equal(last.end, route.steps.length);
});

test('excludes completed points, uses Euclidean distance and breaks ties by previous step', () => {
  const state = { stage: 'board', position: [0, -10] };
  assert.equal(resolveAutoplayRoute(route, state, 0).index, 0);
  assert.equal(resolveAutoplayRoute(route, state, 3).index, 2);
  assert.equal(resolveAutoplayRoute(route, { ...state, completed: ['b'] }, 3).index, 0);
  assert.equal(resolveAutoplayRoute(route, { ...state, point: 'unmapped', position: [2, 0] }).index, 2);
  const spatial = {
    steps: [
      [0, 0, 20],
      [3, 3, 3],
      [6, 0, 0],
      [0, 0],
    ].map((position, i) => ({
      action: 'key',
      code: 'KeyA',
      checkpoint: { stage: 'map', point: 'p' + i, position },
    })),
  };
  assert.equal(resolveAutoplayRoute(spatial, { stage: 'map', position: [0, 0, 0] }).index, 1);
});

test('no state, mismatched stages, ambiguous or exhausted checkpoints never replay the opening', () => {
  assert.equal(resolveAutoplayRoute(route, { stage: 'board', completed: ['a'] }).index, 2);
  assert.equal(resolveAutoplayRoute(route, { stage: '结算' }).index, 5);
  for (const state of [
    null,
    undefined,
    {},
    [],
    { stage: 'other', point: 'a' },
    { stage: 'board' },
    { stage: '结算', point: 'unknown' },
    { stage: 'board', position: [0, 0, 0] },
    { stage: 'board', point: 'a', completed: ['a', 'b'] },
  ])
    assert.throws(() => resolveAutoplayRoute(route, state));
});

test('loading and explicit completion dispatch no actions, invalid state is rejected', () => {
  assert.deepEqual(resolveAutoplayRoute(route, { busy: true }), { busy: true });
  assert.deepEqual(resolveAutoplayRoute(route, { done: true }), { done: true });
  for (const patch of [
    { busy: true, done: true },
    { busy: 'true' },
    { done: 1 },
    { stage: '' },
    { point: null },
    { completed: 'a' },
    { completed: [null] },
    { completed: new Array(3) },
    { targets: [] },
    { position: [0] },
    { position: [0, '0'] },
    { position: [1, 2, Infinity] },
    { position: [NaN, 0] },
    { position: new Array(2) },
  ])
    assert.throws(() => resolveAutoplayRoute(route, { stage: 'board', point: 'a', ...patch }));
});

test('live targets resolve per action without changing the plan or aliasing live coordinates', () => {
  const drag = Object.freeze({
    action: 'drag',
    duration: 230,
    from: '$from',
    to: '$to',
    checkpoint: { stage: 'board', point: 'a' },
  });
  const targets = { from: [0, 1], to: '@tile1', next: '#deliver' };
  const state = { stage: 'board', targets };
  const { step } = resolveAutoplayRoute({ steps: [drag] }, state);
  targets.from[0] = 0.5;
  assert.deepEqual(step, { ...drag, from: [0, 1], to: '@tile1' });
  assert.equal(resolveAutoplayTargets(route.steps[3], state).target, '#deliver');
  targets.next = [0.25, 0.5];
  assert.deepEqual(resolveAutoplayTargets(route.steps[3], state).target, targets.next);
  assert.equal(resolveAutoplayTargets(route.steps[0]), route.steps[0]);
});

test('missing, inherited, nested or invalid targets never become script input', () => {
  const action = { action: 'waitFor', target: '$item' };
  for (const targets of [
    undefined,
    Object.create({ item: '#item' }),
    { item: '$another', another: '#item' },
    { item: '#x,#y' },
    { item: [0, 2] },
    { item: [0, NaN] },
    { item: null },
  ])
    assert.throws(() => resolveAutoplayTargets(action, { targets }));
  assert.throws(() => resolveAutoplayTargets({ ...action, text: 'OK' }, { targets: { item: '@tile' } }));
});
