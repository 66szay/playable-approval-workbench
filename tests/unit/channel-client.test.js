import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createForwardClient } from '../../src/channels/client.js';

const { zipSync } = createRequire(import.meta.url)('../../vendor/fflate/fflate-0.8.2.min.js');
const fixture = 'offline-test-only';
const login = { mode: 'login', username: '测试"用户\\', password: fixture + ':密码' };
const token = Buffer.from(login.username + ':' + login.password).toString('base64');
const api = 'https://lsupload.iepose.cn/api/jobs';
const html = '<!doctype html><html lang="zh"><body>渠道包</body></html>';
const bytes = new TextEncoder().encode(html);
const output = { name: '测试 A.html', size: bytes.length };
const zip = zipSync({ 'index.html': bytes });
const job = (status, extra = {}) => Response.json({ id: 'abc', status, ...extra });
const accepted = (extra = {}) => Response.json({ id: 'abc', ...extra }, { status: 202 });

function form() {
  const data = new FormData();
  data.append('engine', 'html');
  data.append('file', new File([html], 'demo.html'));
  data.append('preset', new File(['{}'], '测试_打包预设.json'));
  return data;
}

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
  return { requests, client: createForwardClient(login) };
}

test('channel sends UTF-8 Basic only for POST and only downloads one archive from the fixed host', async (t) => {
  const { client, requests } = intercept(
    t,
    accepted(),
    job('queued', { queuePosition: 2, queueTotal: 4 }),
    job('running', { stageMessage: '正在生成产物' }),
    job('done', { outputs: [{ ...output, url: 'https://invalid.example/?key=' + fixture }] }),
    new Response(zip),
  );
  const body = form();
  const { id } = await client.submit(body);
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
  assert.deepEqual(new Uint8Array(await (await client.download(id, null)).arrayBuffer()), zip);
  assert.equal(requests[0].body, body);
  assert.deepEqual(
    requests.map((r) => r.method + ' ' + r.url),
    [
      'POST ' + api,
      'GET ' + api + '/abc',
      'GET ' + api + '/abc',
      'GET ' + api + '/abc',
      'GET ' + api + '/abc/archive',
    ],
  );
  for (const r of requests) {
    assert.deepEqual(r.headers, r.method === 'POST' ? { Authorization: 'Basic ' + token } : {});
    assert.equal(r.redirect, 'error');
    assert.equal(r.referrerPolicy, 'no-referrer');
    assert.equal(r.credentials, 'omit');
    assert.equal(r.cache, 'no-store');
    assert.ok(r.signal instanceof AbortSignal);
  }
});

test('anonymous mode omits credentials and strict multipart validation runs before any requests', async (t) => {
  const { requests } = intercept(t, accepted());
  const client = createForwardClient({ mode: 'anonymous', username: 'unused', password: fixture });
  for (const invalid of [undefined, {}, new FormData(), 'api-key']) {
    await assert.rejects(client.submit(invalid), { code: 'SUBMIT_REJECTED' });
  }
  for (const [key, value] of [
    ['forwardPassword', 'removed'],
    ['file', new File(['test'], 'second.html')],
    ['address', 'https://invalid.example'],
  ]) {
    const extra = form();
    extra.append(key, value);
    await assert.rejects(client.submit(extra), { code: 'SUBMIT_REJECTED' });
  }
  const wrong = form();
  wrong.set('engine', 'universal');
  await assert.rejects(client.submit(wrong), { code: 'SUBMIT_REJECTED' });
  await assert.rejects(createForwardClient().submit(form()), { code: 'AUTH' });
  const { id } = await client.submit(form());
  assert.equal(id, 'abc');
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].headers, {});
  assert.deepEqual([...requests[0].body.keys()], ['engine', 'file', 'preset']);
});

test('channel disambiguates refused and unknown submissions and never resubmits POST', async (t) => {
  const stop = new AbortController();
  const { client, requests } = intercept(
    t,
    new Response(fixture, { status: 403 }),
    new Response(fixture, { status: 502 }),
    job('queued'),
    accepted({ id: '' }),
    () => {
      throw TypeError(fixture);
    },
    () => {
      stop.abort();
      throw new DOMException(fixture, 'AbortError');
    },
  );
  await assert.rejects(client.submit(form()), { code: 'SUBMIT_REJECTED', status: 403 });
  for (let i = 0; i < 5; i++) {
    await assert.rejects(client.submit(form(), stop.signal), (e) => {
      assert.equal(e.code, 'SUBMIT_UNKNOWN');
      assert.ok(!e.message.includes(fixture));
      return true;
    });
    assert.equal(requests.length, 2 + i);
  }
  await assert.rejects(client.submit(form(), stop.signal), { name: 'AbortError' });
  assert.equal(requests.length, 6);
  assert.ok(requests.every((r) => r.headers.Authorization === 'Basic ' + token));
});

test('channel retries only transient status queries, never an interrupted archive download', async (t) => {
  const http = (status) => new Response(fixture, { status });
  const { client, requests } = intercept(
    t,
    http(404),
    http(429),
    job('done', { outputs: [output] }),
    http(503),
    http(401),
    http(403),
    job('failed', { error: '打包配置有误' }),
    ...Array.from({ length: 6 }, () => http(503)),
    http(429),
  );
  assert.equal((await client.wait('abc')).status, 'done');
  await assert.rejects(client.download('abc', null), { code: 'DOWNLOAD_FAILED', status: 503 });
  await assert.rejects(client.wait('abc'), { code: 'AUTH', status: 401 });
  await assert.rejects(client.download('abc', null), { code: 'AUTH', status: 403 });
  await assert.rejects(client.wait('abc'), { code: 'JOB_FAILED', message: '打包配置有误' });
  await assert.rejects(client.wait('abc'), { code: 'QUERY_FAILED', status: 503 });
  await assert.rejects(client.download('abc', null), { code: 'DOWNLOAD_FAILED', status: 429 });
  assert.equal(requests.length, 14);
  assert.ok(requests.every((r) => r.method === 'GET'));
});

test('channel rejects invalid credentials, job IDs, per-file requests and empty output lists', async (t) => {
  const { client, requests } = intercept(
    t,
    job('done', { id: 'other', outputs: [output] }),
    job('unknown'),
    job('done', { outputs: [] }),
    job('done', { outputs: ['first.html', { name: '../a.html' }, { url: fixture }] }),
  );
  for (const bad of [
    'api-key',
    {},
    null,
    { mode: 'guest' },
    { mode: 'login' },
    { ...login, username: '' },
    { ...login, username: 'a:b' },
    { ...login, username: 'x\ty' },
    { ...login, password: '' },
    { ...login, password: 'pw\n123' },
    { ...login, password: 'pw\x00' },
  ])
    assert.throws(() => createForwardClient(bad), { code: 'AUTH' });
  for (const id of ['.', '..', 'a/b', '%2e%2e', 'abc\\d', 'abc?query', token]) {
    await assert.rejects(client.wait(id), { code: 'QUERY_FAILED' });
    await assert.rejects(client.download(id, null), { code: 'DOWNLOAD_FAILED' });
  }
  for (const name of ['a%2F..%2fb.html', 'script.exe', 'bad\x00.html', 'a:b.html', 'a?key=x.html'])
    await assert.rejects(client.download('abc', { name }), { code: 'DOWNLOAD_FAILED' });
  assert.equal(requests.length, 0);
  for (let i = 0; i < 3; i++) await assert.rejects(client.wait('abc'), { code: 'QUERY_FAILED' });
  const result = await client.wait('abc');
  assert.deepEqual(
    result.outputs.map((x) => x.name),
    ['first.html', '产物 2', '产物 3'],
  );
  assert.equal(requests.length, 4);
});

test('channel validates archive structure and rejects incomplete HTTP downloads', async (t) => {
  const { client } = intercept(
    t,
    new Response(zip),
    new Response(zipSync({ '../bad.html': bytes })),
    new Response('PK'),
    new Response(html),
    Response.json({ error: '登录失效' }),
    new Response(''),
    new Response(zip, { status: 206 }),
  );
  assert.equal((await client.download('abc', null)).size, zip.length);
  for (let i = 0; i < 6; i++) await assert.rejects(client.download('abc', null), { code: 'DOWNLOAD_FAILED' });
});

test('channel suppresses echoed secrets and service links in status or failure messages', async (t) => {
  const { client } = intercept(
    t,
    job('running', { stageMessage: login.password, stage: 'https://invalid.example/' }),
    job('running', { stageMessage: encodeURIComponent(login.username), stage: token }),
    job('failed', { error: 'message ' + login.password }),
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
  assert.equal(updates[1].stageMessage, '');
  assert.equal(updates[1].stage, '');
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
  const { client } = intercept(t, accepted({ id: 'id-1', status: fixture, url: fixture }));
  const result = await client.submit(form());
  assert.equal(result.id, 'id-1');
  assert.ok(!JSON.stringify(result).includes(fixture));
});
