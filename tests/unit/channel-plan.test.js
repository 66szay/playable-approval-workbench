import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packageNames, sourceKey, fingerprint, freezeInputs, engineOf } from '../../src/channels/plan.js';
import { executeTask, newTask } from '../../src/channels/jobs.js';
import { withAutoplayPreview } from '../../src/source/autoplay.js';
import { hash } from '../../src/knowledge/zip.js';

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
  const file = new File(['old'], 'index.html');
  assert.equal(await sourceKey('raw', [{ file }]), await sourceKey('raw', [{ name: file.name, file }]));
  assert.notEqual(await sourceKey('raw', [{ file }]), await sourceKey('unity', [{ file }]));
});

test('raw input follows the selected source, with no content analysis or legacy 15 MiB cap', async () => {
  assert.deepEqual(['raw', 'html', 'batch', 'unity', 'cocos'].map(engineOf), [
    'html',
    'html',
    'html',
    'unity',
    'cocos',
  ]);
  const signal = new AbortController().signal;
  const raw = new File(['\uFEFF\r\n<!-- external -->\n'], 'google-test.HTM', { lastModified: 20000 });
  for (const engine of ['html', 'unity']) {
    const [input] = await freezeInputs([{ file: raw }], ['a'], engine, signal);
    assert.equal(input.file.name, raw.name);
    assert.equal(input.file.lastModified, raw.lastModified);
    assert.deepEqual(await input.file.bytes(), await raw.bytes());
    assert.match(input.sha256, /^[0-9a-f]{64}$/);
  }
  const large = new File([new Uint8Array(15 * 1024 * 1024 + 1)], 'web-mobile.zip');
  const [copy] = await freezeInputs([{ file: large }], ['big'], 'cocos', signal);
  assert.equal(copy.file.size, large.size);
  assert.ok(await sourceKey('cocos', [{ file: large, name: large.name }]));
  await assert.rejects(freezeInputs([{ file: raw }], ['a'], 'cocos', signal), /不匹配/);
  await assert.rejects(freezeInputs([{ file: large }], ['a'], 'unity', signal), /不匹配/);
  await assert.rejects(freezeInputs([{ file: raw }], ['a'], 'universal', signal), /来源/);
  await assert.rejects(freezeInputs([{ name: 'a.html', html: '' }], ['a'], 'html', signal), /为空/);
  await assert.rejects(freezeInputs([{ name: 'a.html' }], ['a'], 'html', signal), /缺少/);
  await assert.rejects(freezeInputs([{ file: raw }], ['a'], 'html', AbortSignal.abort()), {
    name: 'AbortError',
  });
});
const preset = {
  file: new File(['{}'], '测试_打包预设.json'),
  name: '常用',
  id: '1',
  engine: 'html',
  digest: 'fake',
  assets: { storeLinkLogos: [] },
  config: { selectedChannels: ['appLovin'], storeLinks: { groups: [] } },
};
const input = { file: new File(['demo'], 'demo.html'), sha256: 'a', packageName: 'sample' };
test('only marked preview blocks leave HTML uploads, with original bindings and actual upload digests', async () => {
  const html = '\uFEFF<!doctype html><head><meta charset="utf-8"></head>\r\n<body>测试</body>';
  const preview = withAutoplayPreview(
    html,
    { name: '开局', goal: '领取积分', steps: [{ action: 'tap', target: '#claim' }] },
    'window.__test = true;',
  );
  const signal = new AbortController().signal;
  const suffix = new Uint8Array([0, 254, 255]);
  const file = new File([preview, suffix], 'a.html', { lastModified: 3000 });
  const binding = await sourceKey('raw', [{ file }]);
  for (const engine of ['unity', 'html']) {
    const [upload] = await freezeInputs([{ file }], ['a'], engine, signal);
    const expected = await new Blob([html, suffix]).bytes();
    assert.deepEqual(await upload.file.bytes(), expected);
    assert.equal(upload.file.lastModified, file.lastModified);
    assert.equal(upload.sha256, await hash(expected));
    assert.notEqual(binding, await sourceKey('raw', [upload]));
  }
  assert.equal(binding, await sourceKey('raw', [{ file }]));
  const [adjusted] = await freezeInputs([{ name: 'a.html', html: preview }], ['a'], 'html', signal);
  const game = new TextEncoder().encode(html);
  assert.deepEqual(await adjusted.file.bytes(), game);
  assert.equal(adjusted.sha256, await hash(game));
  const archive = new File([preview, suffix], 'web-mobile.zip');
  const [zip] = await freezeInputs([{ file: archive }], ['a'], 'cocos', signal);
  assert.deepEqual(await zip.file.bytes(), await archive.bytes());
  const incomplete = new File([preview.replace('<!--wb-autoplay:end-->', '')], 'broken.html');
  await assert.rejects(freezeInputs([{ file: incomplete }], ['b'], 'html', signal), /托管预览块/);
});
test('duplicate detection follows uploads and ignores the local ZIP label', async () => {
  const a = await fingerprint(input, preset);
  assert.equal(a, await fingerprint({ ...input, packageName: 'other' }, preset));
  for (const change of [{ sha256: 'b' }, { file: new File(['demo'], 'other.html') }])
    assert.notEqual(a, await fingerprint({ ...input, ...change }, preset));
  assert.notEqual(a, await fingerprint(input, { ...preset, digest: 'revision' }));
  assert.notEqual(a, await fingerprint(input, { ...preset, engine: 'unity' }));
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
test('submit-only saves a job ID and leaves all polling to an explicit resume', async () => {
  const events = [];
  let saved;
  const ctx = {
    signal: new AbortController().signal,
    update() {},
    checkpoint: (job) => (saved = structuredClone(job)),
    client: {
      async submit() {
        events.push('submit');
        return { id: 'remote-id' };
      },
      async wait(id) {
        events.push('query-' + id);
        throw Object.assign(Error('invalid input'), { code: 'JOB_FAILED' });
      },
    },
  };
  const job = newTask(input, preset, 'sig');
  await executeTask({ ...ctx, job, initial: { file: input.file, preset, submitOnly: true } });
  assert.deepEqual(events, ['submit']);
  assert.equal(saved.id, 'remote-id');
  assert.equal(saved.state, 'submitted');
  await executeTask({ ...ctx, job: saved });
  assert.deepEqual(events, ['submit', 'query-remote-id']);
  assert.equal(saved.state, 'failed');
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
test('archive rate limits pause the batch without discarding legacy saved paths', async () => {
  const job = newTask(input, preset, 'sig');
  job.id = 'remote-id';
  job.files = [{ name: 'a.html', path: 'sample/a.html' }, { name: 'b.html' }, { name: 'c.html' }];
  const requests = [];
  const result = await executeTask({
    job,
    client: {
      async download(id, file) {
        requests.push([id, file]);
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
  assert.deepEqual(requests, [['remote-id', null]]);
});
