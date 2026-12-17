import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createForwardClient } from '../../src/channels/client.js';

const { zipSync } = createRequire(import.meta.url)('../../vendor/fflate/fflate-0.8.2.min.js');
const fixture = 'offline-test-only';
const api = 'https://lsupload.iepose.cn/api/jobs';
const html = '<!doctype html><html lang="zh"><body>渠道包</body></html>';
const bytes = new TextEncoder().encode(html);
const output = { name: '测试 A.html', size: bytes.length };
const zip = zipSync({ 'index.html': bytes });
const job = (status, extra = {}) => Response.json({ id: 'abc', status, ...extra });

function intercept(t, ...responses) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, ...options });
    const r = responses.shift();
    if (!r) throw Error('Unexpected request');
    return typeof r === 'function' ? r(options) : r;
  });
  const schedule = setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => schedule(fn, ms === 2000 ? 0 : ms, ...args));
  return { requests, client: createForwardClient(fixture) };
}

test('channel uses one authenticated POST and reads progress and files from the fixed host', async (t) => {
  const { client, requests } = intercept(
    t,
    job('queued'),
    job('queued', { queuePosition: 2, queueTotal: 4 }),
    job('running', { stageMessage: '正在生成产物' }),
    job('done', { outputs: [{ ...output, url: 'https://invalid.example/?key=' + fixture }] }),
    new Response(bytes),
    new Response(zip),
  );
  const form = new FormData();
  form.append('file', new File([html], 'demo.html'));
  const { id } = await client.submit(form);
  assert.equal(id, 'abc');
  const states = [];
  const result = await client.wait(id, (info) => states.push(info));
  assert.deepEqual(
    states.map((s) => s.status),
    ['queued', 'running', 'done'],
  );
  assert.equal(states[0].queuePosition, 2);
  assert.equal(states[1].stageMessage, '正在生成产物');
  assert.deepEqual(result.outputs, [output]);
  assert.equal(await (await client.download(id, result.outputs[0])).text(), html);
  assert.deepEqual(new Uint8Array(await (await client.download(id, null)).arrayBuffer()), zip);
  assert.equal(requests[0].body, form);
  assert.deepEqual(
    requests.map((r) => r.method + ' ' + r.url),
    [
      'POST ' + api,
      'GET ' + api + '/abc',
      'GET ' + api + '/abc',
      'GET ' + api + '/abc',
      'GET ' + api + '/abc/files/' + encodeURIComponent(output.name),
      'GET ' + api + '/abc/archive',
    ],
  );
  for (const r of requests) {
    assert.deepEqual(r.headers, { 'X-Forward-Web': '1', 'X-API-Key': fixture });
    assert.equal(r.redirect, 'error');
    assert.equal(r.referrerPolicy, 'no-referrer');
    assert.equal(r.credentials, 'omit');
    assert.equal(r.cache, 'no-store');
    assert.ok(r.signal instanceof AbortSignal);
  }
});

test('channel disambiguates refused and unknown submissions and never resubmits POST', async (t) => {
  const stop = new AbortController();
  const { client, requests } = intercept(
    t,
    new Response(fixture, { status: 403 }),
    new Response(fixture, { status: 502 }),
    new Response(fixture),
    Response.json({}),
    () => {
      throw TypeError(fixture);
    },
    () => {
      stop.abort();
      throw new DOMException(fixture, 'AbortError');
    },
  );
  await assert.rejects(client.submit(new FormData()), { code: 'SUBMIT_REJECTED', status: 403 });
  for (let i = 0; i < 5; i++) {
    await assert.rejects(client.submit(new FormData(), stop.signal), (e) => {
      assert.equal(e.code, 'SUBMIT_UNKNOWN');
      assert.ok(!e.message.includes(fixture));
      return true;
    });
    assert.equal(requests.length, 2 + i);
  }
  await assert.rejects(client.submit(new FormData(), stop.signal), { name: 'AbortError' });
  assert.equal(requests.length, 6);
});

test('channel retries transient GETs only, bounded by attempts with separate auth and terminal errors', async (t) => {
  const http = (status) => new Response(fixture, { status });
  const { client, requests } = intercept(
    t,
    http(404),
    http(429),
    job('done', { outputs: [output] }),
    http(503),
    new Response(html),
    http(401),
    http(403),
    job('failed', { error: '打包配置有误' }),
    ...Array.from({ length: 6 }, () => http(503)),
    ...Array.from({ length: 3 }, () => http(503)),
  );
  assert.equal((await client.wait('abc')).status, 'done');
  assert.equal(await (await client.download('abc', output)).text(), html);
  await assert.rejects(client.wait('abc'), { code: 'AUTH', status: 401 });
  await assert.rejects(client.download('abc', output), { code: 'AUTH', status: 403 });
  await assert.rejects(client.wait('abc'), { code: 'JOB_FAILED', message: '打包配置有误' });
  await assert.rejects(client.wait('abc'), { code: 'QUERY_FAILED', status: 503 });
  await assert.rejects(client.download('abc', output), { code: 'DOWNLOAD_FAILED', status: 503 });
  assert.equal(requests.length, 17);
  assert.ok(requests.every((r) => r.method === 'GET'));
});

test('channel rejects invalid jobs, paths, unsupported files, duplicate or incomplete output lists', async (t) => {
  const { client, requests } = intercept(
    t,
    job('done', { id: 'other', outputs: [output] }),
    job('unknown'),
    job('done', { outputs: [] }),
    job('done', { outputs: [output, output] }),
    job('done', { outputs: [{ name: '../a.html' }] }),
    job('done', { outputs: [{ name: 'a.html', size: 0 }] }),
  );
  for (const bad of [' ', 'key\ninjected']) assert.throws(() => createForwardClient(bad), { code: 'AUTH' });
  for (const id of ['.', '..', 'a/b', '%2e%2e', 'abc\\d', 'abc?query', fixture]) {
    await assert.rejects(client.wait(id), { code: 'QUERY_FAILED' });
    await assert.rejects(client.download(id, output), { code: 'DOWNLOAD_FAILED' });
  }
  for (const name of ['a%2F..%2fb.html', 'script.exe', 'bad\x00.html', 'a:b.html', 'a?key=x.html'])
    await assert.rejects(client.download('abc', { name }), { code: 'DOWNLOAD_FAILED' });
  assert.equal(requests.length, 0);
  for (let i = 0; i < 6; i++) await assert.rejects(client.wait('abc'), { code: 'QUERY_FAILED' });
  assert.equal(requests.length, 6);
});

test('channel validates ZIP structure, HTML, actual byte counts and partial HTTP responses', async (t) => {
  const { client } = intercept(
    t,
    new Response(zip),
    new Response(zipSync({ '../bad.html': bytes })),
    new Response('PK'),
    new Response(html),
    Response.json({ error: '登录失效' }),
    new Response(''),
    new Response(html, { status: 206 }),
  );
  const z = { name: '谷歌.ZIP' };
  assert.equal((await client.download('abc', z)).size, zip.length);
  for (const file of [z, null, { ...output, size: html.length }, { name: 'a.htm' }, output, output])
    await assert.rejects(client.download('abc', file), { code: 'DOWNLOAD_FAILED' });
});

test('channel suppresses echoed secrets and service links in status or failure messages', async (t) => {
  const { client } = intercept(
    t,
    job('running', { stageMessage: fixture, stage: 'https://invalid.example/' }),
    job('failed', { error: 'message ' + fixture }),
  );
  const updates = [];
  await assert.rejects(
    client.wait('abc', (x) => updates.push(x)),
    (error) => {
      assert.equal(error.code, 'JOB_FAILED');
      assert.ok(!error.message.includes(fixture));
      return true;
    },
  );
  assert.equal(updates[0].stageMessage, '');
  assert.equal(updates[0].stage, '');
});

test('channel cancels work locally, including in-flight requests and polling intervals', async (t) => {
  const stop = new AbortController();
  const { client, requests } = intercept(
    t,
    job('queued'),
    ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
  );
  await assert.rejects(
    client.wait('abc', () => queueMicrotask(() => stop.abort()), stop.signal),
    { name: 'AbortError' },
  );
  const next = new AbortController();
  const pending = client.download('abc', null, next.signal);
  next.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(requests.length, 2);
});

test('channel limits active execution time without counting long queue waits', async (t) => {
  let now = 0;
  const running = () => {
    now += 12 * 60 * 1000;
    return job('running');
  };
  const { client, requests } = intercept(t, job('running'), job('queued'), running, running);
  t.mock.method(Date, 'now', () => now);
  await assert.rejects(client.wait('abc'), { code: 'QUERY_FAILED', message: /超时/ });
  assert.equal(requests.length, 4);
});

test('channel keeps a returned job id when the submission has no progress yet', async (t) => {
  const { client } = intercept(t, Response.json({ id: 'id-1', status: fixture, url: fixture }));
  const result = await client.submit(new FormData());
  assert.equal(result.id, 'id-1');
  assert.ok(!JSON.stringify(result).includes(fixture));
});
