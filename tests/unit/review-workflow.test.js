import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { Store } from '../../companion/store.js';
import { Chat } from '../../companion/chat.js';
import { sha } from '../../companion/common.js';
import { createProject } from '../../companion/project.js';
import { dispatchTool } from '../../companion/mcp.js';
import { startService } from '../../companion/service.js';
import {
  editReview, editorReview, listReviews, receiveReview, reviewDetail, reviewScreenshot, submitReview,
} from '../../companion/reviews.js';
import { readManifest } from '../../src/approval/review.js';

const demo = readFileSync('examples/approval-demo.html', 'utf8');
const hash = sha(demo);
const still = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const report = {
  format: 'playable-workbench-approval', version: 1, decision: 'changes-requested',
  reviewer: '甲', scene_note: '按钮', param_note: '积分', time: '2026-12-18T10:00:00.000Z',
  html_sha256: hash, manifest: readManifest(demo), runtime_nodes: [], runtime_paths: [],
  preview_reference: { recorded_frame: 88, image: still },
};
const note = (id, extra) => ({
  format: 'workbench-note', version: 1, hash, sessionId: 's',
  row: { id, kind: 'annotation', text: '保持原件', ...extra },
});
function home(t, close) {
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-read-'));
  t.after(async () => {
    await close?.();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 });
  });
  return dataDir;
}
function fixture(t, notify) {
  let store;
  const project = createProject({ dataDir: home(t, () => store?.close()) });
  store = new Store(project, notify);
  return store;
}

test('preview and failed MCP reads keep edits open; successful retrieval closes only that review', async (t) => {
  const notices = [];
  const store = fixture(t, (ids) => notices.push(ids));
  const { reviewId: id, reviewCard } = submitReview(store, report);
  assert.equal(reviewCard.revision, 0);
  assert.equal(reviewCard.readAt, null);
  const change = (changes, revision = 0) => editReview(store, { id, revision, changes });
  const original = reviewScreenshot(store, id);
  assert.equal(editorReview(store, id).editable.scene_note, report.scene_note);
  assert.throws(() => change({ decision: 'approved' }), /未知字段/);
  assert.throws(() => change({ reviewer: ' ' }), /有效/);
  const before = store.get('reviewRevision');
  const edit = { scene_note: '按钮下移', param_note: '积分改为 7' };
  const updated = change(edit);
  assert.equal(updated.reviewId, id);
  assert.equal(updated.reviewCard.revision, 1);
  assert.equal(updated.reviewCard.text, '按钮下移\n积分改为 7');
  assert(store.get('reviewRevision') > before);
  assert.deepEqual(reviewScreenshot(store, id), original);
  assert.deepEqual(store.review(id).payload, { ...report, ...edit });
  assert.throws(() => change({ scene_note: '覆盖' }), { code: 'STALE_REVIEW' });
  for (const retry of [report, { ...report, ...edit }]) {
    assert.equal(submitReview(store, retry).reviewId, id);
    assert.deepEqual(receiveReview(store, retry, 'inbox'), []);
  }
  assert.equal(reviewDetail(store, id).content.scene_note, '按钮下移');
  assert.equal(store.decision(hash), 'changes-requested');
  const issued = store.get('reviewRevision');
  const another = submitReview(store, note('other'));
  const current = store.get('reviewRevision');
  assert(current > issued);
  const get = (expectedSha256) => dispatchTool({ store }, 'wb_review_get', { reportId: id, expectedSha256 });
  await assert.rejects(get(sha('wrong')), { code: 'HASH_MISMATCH' });
  await assert.rejects(dispatchTool({ store }, 'wb_review_get', { reportId: id }, AbortSignal.abort()),
    { name: 'AbortError' });
  await dispatchTool({ store }, 'wb_events_list');
  await dispatchTool({ store }, 'wb_context_get');
  assert.equal(editorReview(store, id).readAt, null);
  assert.deepEqual(notices, []);
  const first = await get(hash);
  assert.equal(first.content.scene_note, '按钮下移');
  assert(Number.isFinite(Date.parse(first.readAt)));
  assert.equal((await get(hash)).readAt, first.readAt);
  assert.deepEqual(notices, [[id]]);
  assert.equal(editorReview(store, id).editable, null);
  assert.equal(listReviews(store, { read: true }).events[0].id, id);
  assert.equal(listReviews(store, { read: false }).events[0].id, another.reviewId);
  assert.equal(store.get('reviewRevision'), current);
  assert.throws(() => change({ scene_note: '覆盖已读' }, 1), { code: 'REVIEW_READ' });
});

test('draft rows never enter the inbox and edited annotations survive delayed screenshot/archive uploads', (t) => {
  const store = fixture(t);
  const draft = note('private', { submission: 'draft' });
  const submitted = note('public', { submission: 'submitted', target: { id: 'btn' }, recordedFrame: 42 });
  const bundle = { schemaVersion: 1, activeSessionId: 's', sessions: [
    { id: 's', source: { sha256: hash }, records: [draft.row, submitted.row] },
  ] };
  assert.throws(() => submitReview(store, draft), /未提交/);
  assert.throws(() => submitReview(store, { ...report, submission: 'draft' }), /未提交/);
  const [event] = receiveReview(store, bundle, 'inbox');
  assert.equal(listReviews(store, {}).events.length, 1);
  const edit = { id: event.id, revision: 0, changes: { text: '修正按钮' } };
  editReview(store, edit);
  assert.deepEqual(receiveReview(store, bundle, 'inbox'), []);
  submitted.row.screenshot = { dataUrl: still };
  const retry = submitReview(store, submitted);
  assert.equal(retry.reviewId, event.id);
  assert.equal(retry.reviewCard.text, '修正按钮');
  assert.equal(retry.reviewCard.hasImage, true);
  assert.equal(retry.reviewCard.recordedFrame, 42);
  assert.deepEqual(reviewDetail(store, event.id).content.target, { id: 'btn' });
  submitted.row.supersededBy = 5;
  submitReview(store, submitted);
  assert.equal(editorReview(store, event.id).editable, null);
  assert.throws(() => editReview(store, { ...edit, revision: 1 }), { code: 'REVIEW_LOCKED' });
});

test('only proposal notes are editable, including full text omitted from the compact projection', (t) => {
  const store = fixture(t);
  const proposal = {
    note: '调整', targets: [], transforms: [], parameters: [], recordedFrame: 1, elapsedMs: 22, status: 'pending',
  };
  const { reviewId: id } = submitReview(store, note('pending', { ...proposal, kind: 'historyProposal' }));
  editReview(store, { id, revision: 0, changes: { note: '参数改为 9' } });
  const { content } = reviewDetail(store, id);
  assert.equal(content.proposal.note, '参数改为 9');
  assert.match(content.text, /参数改为 9/);
  const source = {
    format: 'playable-workbench-history-proposals', version: 1, time: report.time, html_sha256: hash,
    history_proposals: [proposal, { ...proposal, note: '第二条', detail: 'a'.repeat(100000) }],
  };
  const list = submitReview(store, source);
  const value = editorReview(store, list.reviewId);
  assert(value.content.truncated);
  assert.deepEqual(value.editable.notes, ['调整', '第二条']);
  const save = (notes) => editReview(store, { id: list.reviewId, revision: 0, changes: { notes } });
  assert.throws(() => save(['替换']), /条数/);
  const changed = save(['替换', '第二条']);
  assert.equal(changed.reviewCard.text, '替换\n第二条');
  assert.deepEqual(store.review(list.reviewId).payload.history_proposals[1], source.history_proposals[1]);
});

test('Codex acceptance, automatic turns and steering lock the actual revision; rejection releases it', async (t) => {
  const store = fixture(t);
  const { reviewId: id } = submitReview(store, note('A'));
  const { reviewId: other } = submitReview(store, note('B'));
  const begin = Promise.withResolvers();
  const release = Promise.withResolvers();
  let input;
  const chat = new Chat({
    store, notify() {}, connection: { token: 'fixture' }, cli: { version: 'test' },
    processFactory: ({ cwd, onEvent }) => ({
      async initialize() {},
      async close() {},
      async request(method, params) {
        if (method === 'account/read') return { requiresOpenaiAuth: false };
        if (method === 'thread/start') return {
          cwd, thread: { id: 'sample' }, sandbox: { type: 'readOnly' },
          approvalPolicy: 'on-request', approvalsReviewer: 'user',
        };
        if (method === 'turn/steer') return { turnId: 'turn' };
        assert.equal(method, 'turn/start');
        if (!input) {
          input = params.input;
          begin.resolve();
          await release.promise;
          throw Error('rejected');
        }
        input = params.input;
        onEvent('turn/started', { threadId: 'sample', turn: { id: 'turn' } });
        assert(store.review(id).readAt);
        return { turn: { id: 'turn' } };
      },
    }),
  });
  const request = (revision) => ({
    message: '请检查', reviewIds: [id], reviewRevisions: { [id]: revision },
  });
  const rewrite = () => editReview(store, { id, revision: 0, changes: { text: '重新描述' } });
  try {
    const failed = chat.send(request(0));
    await begin.promise;
    assert.throws(rewrite, { code: 'REVIEW_BUSY' });
    assert.equal(store.review(id).readAt, null);
    release.resolve();
    await assert.rejects(failed, /rejected/);
    assert.equal(store.review(id).readAt, null);
    rewrite();
    await assert.rejects(chat.send(request(0)), { code: 'STALE_REVIEW' });
    chat.setAuto(true);
    await chat.send(request(1), true);
    assert.match(input[0].text, /重新描述/);
    assert.equal(store.review(other).readAt, null);
    await chat.send({ message: '补充', reviewIds: [other], steer: true, turnId: 'turn' });
    assert(store.review(other).readAt);
    assert.throws(rewrite, { code: 'REVIEW_READ' });
    assert.equal(store.sendingReviews.size, 0);
    chat.event('turn/completed', { threadId: 'sample', turn: { id: 'turn', status: 'completed' } });
  } finally {
    release.resolve();
    await chat.close();
  }
});

test('previous chat citations migrate across threads and persist after reopening the store', (t) => {
  const project = createProject({ dataDir: home(t) });
  const old = new Store(project);
  const { reviewId: id } = submitReview(old, report);
  const { reviewId: second } = submitReview(old, note('later'));
  const at = '2026-12-19T10:15:00.000Z';
  old.db.prepare('INSERT INTO messages(thread_id,item_id,payload) VALUES(?,?,?)')
    .run('old-thread', 'posted', JSON.stringify({ type: 'user', reviewIds: [id], at }));
  old.db.exec("DROP TABLE review_state; DELETE FROM settings WHERE k='reviewReadsMigrated'");
  old.close();
  const migrated = new Store(project);
  assert.equal(migrated.review(id).readAt, at);
  assert.equal(migrated.review(second).readAt, null);
  editReview(migrated, { id: second, revision: 0, changes: { text: '改稿' } });
  migrated.close();
  const reopened = new Store(project);
  assert.equal(reopened.review(id).readAt, at);
  assert.equal(reopened.review(second).revision, 1);
  assert.equal(editorReview(reopened, second).editable.text, '改稿');
  reopened.close();
});

test('the paired editor API exposes contiguous history, preserves conflict details and excludes cursor gaps', async (t) => {
  let service;
  const dataDir = home(t, () => service?.close());
  service = await startService({ port: 0, dataDir, cli: { version: 'test' } });
  let token = '';
  const api = async (path, body = {}, status = 200) => {
    const response = await fetch(service.origin + '/api/' + path, {
      method: 'POST', body: JSON.stringify(body),
      headers: { Origin: service.origin, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    });
    const result = await response.json();
    assert.equal(response.status, status, result.message);
    return result;
  };
  token = (await api('pair', { key: service.pair().key })).token;
  const { reviewId: id } = await api('report', report);
  const update = { id, revision: 0, changes: { scene_note: '确认' } };
  assert.equal((await api('review-edit', update)).reviewCard.revision, 1);
  assert.equal((await api('review-edit', update, 409)).error, 'STALE_REVIEW');
  assert.equal((await api('review', { id })).editable.scene_note, '确认');
  assert.equal((await api('state')).events[0].readAt, null);
  await dispatchTool(service, 'wb_review_get', { reportId: id });
  assert.equal((await api('state')).events[0].readAt, service.store.review(id).readAt);
  assert.equal((await api('review-edit', update, 409)).error, 'REVIEW_READ');
  receiveReview(service.store, {
    schemaVersion: 1, activeSessionId: 's', sessions: [
      { id: 's', source: { sha256: hash }, records: Array.from({ length: 201 }, (_, i) => note(String(i)).row) },
    ],
  });
  const state = await api('state');
  assert(state.reviewWorkflow && state.reviewHasMore);
  assert.equal(state.events.length, 200);
  const page = await api('reviews', { beforeSeq: state.events.at(-1).seq });
  assert.equal(page.events.length, 2);
  assert.equal(page.events.at(-1).id, id);
  assert.equal(page.hasMore, false);
  assert.equal(new Set([...state.events, ...page.events].map((row) => row.id)).size, 202);
  assert.equal((await api('reviews', { read: true })).events[0].id, id);
});
