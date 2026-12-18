import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packageNames, sourceKey, fingerprint, freezeInputs, limit } from '../../src/channels/plan.js';
import { executeTask, newTask } from '../../src/channels/jobs.js';

const files = [{ name: '甲.html' }, { name: '乙.htm' }];
test('channel names respect the workbench override, extension and per-input templates', () => {
  assert.deepEqual(packageNames(files, '', '方案-v1.2'), ['方案-v1.2-01', '方案-v1.2-02']);
  assert.deepEqual(packageNames(files, '{包名}-{序号}-{源名}', '活动.html'), ['活动-01-甲', '活动-02-乙']);
  assert.deepEqual(packageNames(files, '{源名}', ''), ['甲', '乙']);
  for (const name of ['foo/evil', '..', 'CON.log', 'a|b', 'a'.repeat(80)])
    assert.throws(() => packageNames(files, name, '方案'));
  assert.throws(() => packageNames([{ name: 'a.html' }, { name: 'A.htm' }], '{源名}', ''), /重复/);
});
test('settings bind to original bytes, mode, names and order, independently of current edits', async () => {
  const base = { name: 'index.html', originalHTML: 'old', html: 'new' };
  const key = await sourceKey('html', [base]);
  assert.equal(key, await sourceKey('html', [{ ...base, html: 'changed' }]));
  assert.notEqual(key, await sourceKey('batch', [base]));
  assert.notEqual(key, await sourceKey('html', [{ ...base, originalHTML: 'different' }]));
  assert.notEqual(key, await sourceKey('html', [{ ...base, name: 'other.html' }]));
  await assert.rejects(
    () =>
      freezeInputs(
        [{ file: { name: 'big.zip', size: limit + 1 } }],
        ['big'],
        'cocos',
        new AbortController().signal,
      ),
    /15 MiB/,
  );
});
const preset = {
  name: '常用',
  id: '1',
  engine: 'html',
  digest: 'fake',
  assets: { storeLinkLogos: [] },
  config: { selectedChannels: ['appLovin'], storeLinks: { groups: [] } },
};
const input = { file: new File(['demo'], 'demo.html'), sha256: 'a', packageName: 'sample' };
test('duplicate detection includes applied source, effective name and preset contents', async () => {
  const a = await fingerprint(input, preset);
  for (const change of [{ sha256: 'b' }, { packageName: 'other' }])
    assert.notEqual(a, await fingerprint({ ...input, ...change }, preset));
  assert.notEqual(a, await fingerprint(input, { ...preset, digest: 'revision' }));
});
test('submit ambiguity never creates a second request or stores credentials', async () => {
  const signal = new AbortController().signal;
  const records = [];
  let submits = 0;
  const client = {
    submit: async () => {
      submits++;
      throw Object.assign(Error('结果不明'), { code: 'SUBMIT_UNKNOWN' });
    },
  };
  const job = newTask(input, preset, 'sig');
  const ctx = {
    job,
    client,
    signal,
    update() {},
    checkpoint: async (value) => records.push(structuredClone(value)),
  };
  await executeTask({ ...ctx, initial: { ...input, preset, password: 'never-store' } });
  assert.equal(job.state, 'unknown');
  assert.equal(submits, 1);
  assert.ok(!JSON.stringify(records).includes('never-store'));
  assert.deepEqual(
    records.map((v) => v.state),
    ['posting', 'unknown'],
  );
});
test('a local interruption after the POST retains the id and resume only polls that job', async () => {
  const job = newTask(input, preset, 'sig');
  const controller = new AbortController(),
    records = [];
  let submits = 0;
  const client = {
    async submit() {
      submits++;
      return { id: 'remote-id' };
    },
    async wait(id) {
      assert.equal(id, 'remote-id');
      controller.abort();
      controller.signal.throwIfAborted();
    },
  };
  const ctx = {
    job,
    client,
    signal: controller.signal,
    update() {},
    checkpoint: async (value) => records.push(structuredClone(value)),
  };
  await executeTask({ ...ctx, initial: { ...input, preset, password: 'test' } });
  assert.equal(job.state, 'paused');
  assert.ok(records.some((v) => v.id === 'remote-id' && v.state === 'queued'));
  client.wait = async (id) => {
    assert.equal(id, 'remote-id');
    throw Object.assign(Error('invalid input'), { code: 'JOB_FAILED' });
  };
  await executeTask({ ...ctx, signal: new AbortController().signal });
  assert.equal(submits, 1);
  assert.equal(job.state, 'failed');
});
test('download rate limits pause the batch without discarding saved files', async () => {
  const job = newTask(input, preset, 'sig');
  job.id = 'remote-id';
  job.files = [{ name: 'a.html', path: 'sample/a.html' }, { name: 'b.html' }, { name: 'c.html' }];
  const requests = [];
  const result = await executeTask({
    job,
    client: {
      async download(id, file) {
        requests.push([id, file.name]);
        throw Object.assign(Error('HTTP 429'), { status: 429 });
      },
    },
    dir: { name: 'folder' },
    signal: new AbortController().signal,
    update() {},
    checkpoint: async () => {},
  });
  assert.equal(result?.status, 429);
  assert.equal(job.state, 'partial');
  assert.equal(job.files[0].path, 'sample/a.html');
  assert.deepEqual(requests, [['remote-id', 'b.html']]);
});
