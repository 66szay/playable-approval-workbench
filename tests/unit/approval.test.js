import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assessBindings, makeReport, prepareReview } from '../../src/approval/review.js';
import { prepareBatch } from '../../src/packages/batch.js';
import { withAutoplayPreview } from '../../src/source/autoplay.js';

const spec = {
  version: 1,
  nodes: [
    { id: 'game', name: '场景', selector: '#game' },
    { id: 'claim', name: '领取', parentId: 'game', selector: '#claim' },
  ],
  parameters: [
    {
      path: 'reward.points',
      label: '积分',
      node: 'claim',
      group: '奖励',
      type: 'integer',
      mode: 'live',
      default: 2,
      options: { min: 0, max: 10, step: 1 },
    },
    {
      path: 'game.start',
      label: '开局提示',
      node: 'game',
      group: '开局',
      type: 'boolean',
      mode: 'start',
      default: true,
    },
  ],
};
const originalHTML =
  '\uFEFF<!doctype html>\r\n<script id="playable-workbench" type="application/json">' +
  JSON.stringify(spec) +
  '</script>';
const params = {
  runtimeNodes: ['game', 'claim'],
  descriptors: spec.parameters.map((f) => ({ ...f, target: { injector: 'head-script' } })),
  values: { 'reward.points': 7, 'game.start': true },
};
const notes = { reviewer: ' 单测 ', scene_note: '节点可点选', param_note: '领取积分从 2 调为 7' };
const time = '2026-01-01T00:00:00.000Z';

test('approval binds to the unedited HTML including BOM, newlines and sorted runtime paths', async () => {
  const review = await prepareReview({ originalHTML, html: '<p>Edited</p>', params });
  assert.equal(review.valid, true);
  assert.match(review.summary, /\/场景\/领取 · reward.points/);
  assert.deepEqual(makeReport(review, 'approve', notes, time), {
    format: 'playable-workbench-approval',
    version: 1,
    manifest: spec,
    runtime_nodes: ['game', 'claim'],
    runtime_paths: ['game.start', 'reward.points'],
    html_sha256: createHash('sha256').update(originalHTML).digest('hex'),
    ...notes,
    reviewer: '单测',
    decision: 'approved',
    time,
  });
});

test('incomplete runtime bindings allow requesting changes only', async () => {
  const review = await prepareReview({
    originalHTML,
    params: { runtimeNodes: ['game'], descriptors: [params.descriptors[1]] },
  });
  assert.match(review.summary, /领取（未绑定）/);
  assert.match(review.summary, /（未上报）/);
  assert.throws(() => makeReport(review, 'approve', notes), /只能退回/);
  const report = makeReport(review, 'changes', notes);
  assert.equal(report.decision, 'changes-requested');
  assert.deepEqual(report.runtime_nodes, ['game']);
  assert.deepEqual(report.runtime_paths, ['game.start']);
});

test('no approval for reordered nodes, mismatching defaults/types or no editable field', () => {
  assert.equal(assessBindings(spec, { ...params, runtimeNodes: ['claim', 'game'] }).valid, false);
  for (const patch of [
    { default: 10 },
    { type: 'string' },
    { readonly: true },
    { hidden: true },
    { target: {} },
  ]) {
    const descriptors = params.descriptors.map((f) => ({ ...f, ...patch }));
    assert.equal(assessBindings(spec, { ...params, descriptors }).valid, false);
  }
});

test('either decision requires a reviewer and both observations', async () => {
  const review = await prepareReview({ originalHTML, params });
  for (const action of ['approve', 'changes']) {
    for (const key of Object.keys(notes)) {
      assert.throws(() => makeReport(review, action, { ...notes, [key]: '  ' }), /请填写/);
    }
  }
  assert.throws(() => makeReport(review, 'cancel', notes), /操作无效/);
});

test('an ordinary HTML file without a scene manifest cannot enter approval', async () => {
  await assert.rejects(prepareReview({ originalHTML: '<p>普通 HTML</p>', params }), /未附纯 HTML 场景清单/);
  assert.throws(() => assessBindings({}, params), /缺少节点或参数列表/);
});

function batchSetup() {
  const base = { name: 'base.html', html: originalHTML };
  const other = { name: 'other.html', html: originalHTML };
  return {
    base,
    entries: [base, other],
    descriptors: params.descriptors,
    values: { 'reward.points': 7 },
    strict: false,
    status() {},
    writeParams: (html, values) =>
      html +
      '<script id="review-params-values" type="application/json">' +
      JSON.stringify(values) +
      '</script>',
    probe: async () => assert.fail('unexpected startup check'),
  };
}

test('batch stages changes without altering the inputs and probes unmanifested packages', async () => {
  const job = batchSetup();
  const [base, other] = job.entries;
  const staged = await prepareBatch(job);
  assert.equal(staged.results.get(base), originalHTML);
  assert.match(staged.results.get(other), /"reward.points":7/);
  assert.equal(other.html, originalHTML);
  other.html = '<p>普通 HTML</p>';
  let probes = 0;
  job.probe = async () => {
    probes++;
    return params;
  };
  await prepareBatch(job);
  assert.equal(probes, 1);
  await prepareBatch({ ...job, strict: true });
  assert.equal(probes, 3);
});

test('batch exports probe stripped copies and retain the adjusted previews for later base switches', async () => {
  const job = batchSetup();
  const preview = withAutoplayPreview(
    originalHTML,
    { name: '主线', goal: '领取积分', steps: [{ action: 'tap', target: '#claim' }] },
    'window.__test = true;',
  );
  for (const entry of job.entries) entry.html = preview;
  const checked = [];
  const prepared = await prepareBatch({
    ...job,
    strict: true,
    forExport: true,
    async probe(html) {
      checked.push(html);
      return params;
    },
  });
  assert.deepEqual(checked, [originalHTML, job.writeParams(originalHTML, job.values)]);
  assert.deepEqual([...prepared.results.values()], checked);
  const applied = await prepareBatch(job);
  assert.deepEqual([...prepared.previews.values()], [preview, job.writeParams(preview, job.values)]);
  assert.deepEqual(applied.results, prepared.previews);
  assert.ok(job.entries.every((item) => item.html === preview));
});

test('batch rejects out-of-range values, failed writes and startup mismatches', async () => {
  const job = batchSetup();
  await assert.rejects(prepareBatch({ ...job, values: { 'reward.points': 99 } }), /数值超出范围/);
  await assert.rejects(prepareBatch({ ...job, writeParams: (html) => html }), /参数写入不完整/);
  await assert.rejects(
    prepareBatch({
      ...job,
      strict: true,
      probe: async () => ({ ...params, values: { 'reward.points': 2 } }),
    }),
    /重开后参数不一致/,
  );
  assert.ok(job.entries.every((item) => item.html === originalHTML));
});
