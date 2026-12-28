import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDrafts } from '../../src/collaboration/drafts.js';
import { createFeedback, feedbackPrompt } from '../../src/collaboration/feedback.js';

test('direct feedback sends request edits only for actionable comments in a writable conversation', () => {
  const active = [{ kind: 'review.changes' }, { kind: 'review.annotation' }];
  const inactive = [
    { kind: 'review.approved' }, { kind: 'review.history' }, { kind: 'review.proposals' },
    { kind: 'review.annotation', supersededBy: 0 },
  ];
  const analysis = feedbackPrompt('read-only', active);
  assert.match(analysis.message, /分析/);
  assert.match(analysis.placeholder, /分析/);
  assert.deepEqual(feedbackPrompt(undefined, active), analysis);
  for (const mode of ['workspace-write', 'danger-full-access']) {
    assert.deepEqual(feedbackPrompt(mode, inactive), analysis);
    for (const comment of active) {
      const edit = feedbackPrompt(mode, [...inactive, comment]);
      assert.match(edit.message, /实际修改并复验/);
      assert.match(edit.placeholder, /修改并复验/);
    }
  }
});

test('drafts keep pre-binding notes, release only closed tabs and clear on project change', () => {
  const released = [];
  const drafts = createDrafts(() => [], (slot) => released.push(slot));
  const first = drafts.current;
  first.push('pre-binding');
  drafts.activate('a');
  assert.equal(drafts.current, first);
  drafts.activate('b');
  const second = drafts.current;
  assert.deepEqual(second, []);
  drafts.activate('a');
  assert.equal(drafts.current, first);
  assert.equal(drafts.drop('b'), false);
  assert.deepEqual(released, [second]);
  assert.equal(drafts.current, first);
  drafts.activate('c');
  assert.equal(drafts.drop('c'), true);
  drafts.activate('a');
  assert.equal(drafts.current, first);
  drafts.clear();
  drafts.activate('a');
  assert.notEqual(drafts.current, first);
  assert.equal(released.filter((slot) => slot === first).length, 1);
});

function feedbackFixture(t) {
  globalThis.IntersectionObserver = class {};
  t.after(() => { delete globalThis.IntersectionObserver; });
  const drafts = createDrafts(() => ({ items: [], focus: false }));
  const chat = { messages: [] };
  const activate = (id) => {
    chat.tabId = id;
    drafts.activate(id);
  };
  const feedback = createFeedback({
    drafts,
    state: () => ({ chat }),
    ui: {},
    changed() {},
    versionInfo() {},
  });
  const a = { sessionId: 's', row: { kind: 'annotation', id: 'a' } };
  const b = { sessionId: 's', row: { kind: 'annotation', id: 'b' } };
  return { drafts: { activate }, feedback, a, b };
}

test('late review receipt and send completion only affect their originating tab', async (t) => {
  const { drafts, feedback, a, b } = feedbackFixture(t);
  drafts.activate('a');
  feedback.submitted(a);
  drafts.activate('b');
  feedback.submitted(b);
  feedback.received(a, { reviewId: 'first' });
  feedback.received(b, { reviewId: 'second' });
  const second = await feedback.prepare();
  assert.deepEqual(second.reviewIds, ['second']);
  drafts.activate('a');
  assert.equal(second.valid(), true);
  const first = await feedback.prepare();
  assert.deepEqual(first.reviewIds, ['first']);
  second.commit();
  assert(first.valid());
  assert.equal(feedback.count, 1);
  drafts.activate('b');
  assert.equal(feedback.count, 0);
  assert.equal(feedback.takeFocus(), false);
});

test('switching during review preparation keeps the pending batch on its own tab', async (t) => {
  const { drafts, feedback, a } = feedbackFixture(t);
  drafts.activate('a');
  feedback.submitted(a);
  const batch = feedback.prepare();
  drafts.activate('b');
  feedback.received(a, { reviewId: 'saved' });
  assert.deepEqual((await batch).reviewIds, ['saved']);
  assert.equal(feedback.count, 0);
  drafts.activate('a');
  assert.deepEqual((await feedback.prepare()).reviewIds, ['saved']);
});
