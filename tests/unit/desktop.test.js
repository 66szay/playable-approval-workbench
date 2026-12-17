import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { WebSocket } from 'ws';
import { accountModels } from '../../companion/codex-process.js';
import { desktopCandidates, newer } from '../../companion/codex-install.js';
import { startService } from '../../companion/service.js';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-v21-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
  return dir;
}
function mockRpc(config = {}, pages = {}) {
  return {
    calls: [],
    async request(action, params) {
      this.calls.push([action, params]);
      switch (action) {
        case 'account/read':
          return { account: { type: 'chatgpt' } };
        case 'config/read':
          return { config };
        case 'model/list':
          return pages[params.cursor || 'initial'];
        default:
          throw Error(action);
      }
    },
    async initialize() {},
    async close() {},
  };
}

test('the picker follows the desktop installation without relying on an inherited PATH', (t) => {
  const local = temp(t);
  const path = (tag) => join(local, 'OpenAI', 'Codex', 'bin', tag, 'codex.exe');
  for (const tag of ['old', 'current', 'bad']) {
    mkdirSync(join(local, 'OpenAI', 'Codex', 'bin', tag), { recursive: true });
    if (tag !== 'bad') writeFileSync(path(tag), 'fixture');
  }
  assert.deepEqual(desktopCandidates(local, path('current')), [path('current'), path('old')]);
  assert.deepEqual(desktopCandidates('relative', null), []);
  const builds = ['1.0.1', '0.99.9', '0.200.3', '0.99.10'].map((version) => ({
    version: 'codex-cli ' + version,
  }));
  assert.deepEqual(
    builds.sort(newer).map((b) => b.version.split(' ')[1]),
    ['1.0.1', '0.200.3', '0.99.10', '0.99.9'],
  );
});
test('model pages filter hidden IDs, deduplicate and follow only available configuration', async () => {
  const rpc = mockRpc(
    { model: 'custom', secret: 'do not share' },
    {
      initial: {
        data: [
          { id: 'primary', isDefault: true },
          { id: 'hidden', hidden: true },
        ],
        nextCursor: 'more',
      },
      more: {
        data: [{ id: 'primary' }, { id: 'custom', displayName: 'Workspace', inputModalities: ['text'] }],
      },
    },
  );
  const result = await accountModels(rpc);
  assert.deepEqual(
    result.models.map((m) => m.id),
    ['primary', 'custom'],
  );
  assert.equal(result.configured, 'custom');
  assert.equal(result.models[1].acceptsImages, false);
  assert(!JSON.stringify(result).includes('do not share'));
  assert.deepEqual(
    rpc.calls.filter(([k]) => k === 'model/list').map(([, p]) => [p.includeHidden, p.cursor]),
    [
      [false, undefined],
      [false, 'more'],
    ],
  );
  const loop = mockRpc({}, { initial: { data: [], nextCursor: 'a' }, a: { data: [], nextCursor: 'a' } });
  await assert.rejects(accountModels(loop), /分页/);
  assert.deepEqual(await accountModels(mockRpc({ model_provider: 'private' })), { models: [] });
  await assert.rejects(accountModels({ request: async () => ({ requiresOpenaiAuth: true }) }), /登录/);
});
test('refresh recovers from removed models and protects a running turn', async (t) => {
  const dir = temp(t);
  const pages = {
    initial: {
      data: [
        { id: 'primary', isDefault: true },
        {
          id: 'configured',
          defaultReasoningEffort: 'low',
          supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
        },
        { id: 'chosen', defaultReasoningEffort: 'medium' },
      ],
    },
  };
  const rpc = mockRpc({ model: 'configured', model_reasoning_effort: 'high' }, pages);
  const app = await startService({
    port: 0,
    dataDir: dir,
    cli: { version: 'QA' },
    processFactory: () => rpc,
  });
  try {
    const chat = app.chat;
    await chat.connect();
    assert.equal(chat.state().model, 'configured');
    assert.equal(chat.effort, 'high');
    assert.throws(() => chat.chooseEffort({ model: 'configured', effort: 'invalid' }), /不支持/);
    chat.chooseEffort({ model: 'configured', effort: 'low' });
    assert.equal(chat.effort, 'low');
    chat.chooseModel('chosen');
    assert.equal(chat.effort, 'medium');
    chat.chooseModel('');
    assert.equal(chat.effort, 'low');
    chat.chooseEffort({ model: 'configured', effort: '' });
    assert.equal(chat.effort, 'high');
    chat.chooseModel('chosen');
    assert.equal(chat.state().following, false);
    chat.turnId = 'busy';
    await assert.rejects(chat.refreshModels(), /空闲/);
    assert.throws(() => chat.chooseModel('primary'), /空闲/);
    chat.turnId = null;
    await chat.refreshModels();
    assert.equal(chat.state().model, 'chosen');
    pages.initial = { data: [{ id: 'new', isDefault: true }] };
    await chat.refreshModels();
    assert.equal(chat.state().model, 'new');
    assert.equal(chat.state().following, true);
    assert.throws(() => chat.chooseModel('chosen'), /当前/);
    chat.chooseModel('new');
    chat.chooseModel('');
    assert.equal(chat.state().following, true);
  } finally {
    await app.close();
  }
});

const native = 'https://workbench.playable.invalid';
test('desktop CORS and WebSockets require the exact top origin and a one-use key, without opening MCP', async (t) => {
  const dir = temp(t);
  for (const desktop of [false, true]) {
    const app = await startService({ port: 0, dataDir: dir, cli: { error: 'isolated' }, desktop });
    try {
      const send = (path, origin, body = {}, method = 'POST', token) =>
        fetch(app.origin + path, {
          method,
          headers: {
            Origin: origin,
            'Content-Type': 'application/json',
            'Access-Control-Request-Method': 'POST',
            ...(token ? { Authorization: 'Bearer ' + token } : {}),
          },
          body: JSON.stringify(body),
        });
      const key = app.link().split('#pair=')[1];
      for (const invalid of [
        'null',
        'http://workbench.playable.invalid',
        native + '.example.org',
        'https://untrusted.invalid',
      ]) {
        const reply = await send('/api/pair', invalid, { key });
        assert.equal(reply.status, 403);
        assert(!reply.headers.has('Access-Control-Allow-Origin'));
      }
      const reply = await send('/api/pair', native, {}, 'OPTIONS');
      if (!desktop) {
        assert(!reply.ok);
        assert.equal((await send('/api/pair', native, { key })).status, 403);
        continue;
      }
      assert.equal(reply.status, 204);
      assert.equal(reply.headers.get('access-control-allow-origin'), native);
      assert(!(await send('/mcp', native)).headers.has('access-control-allow-origin'));
      assert.equal((await send('/launcher/pair', native)).status, 403);
      const { token } = await (await send('/api/pair', native, { key })).json();
      assert(token);
      assert.equal((await send('/api/pair', native, { key })).status, 401);
      assert.equal((await send('/api/state', native)).status, 401);
      const ws = new WebSocket(app.origin.replace('http:', 'ws:') + '/events', ['wb-v2', token], {
        origin: native,
      });
      const [event] = await once(ws, 'message');
      assert.equal(JSON.parse(event).value.projectId, app.project.id);
      ws.close();
    } finally {
      await app.close();
    }
  }
});

test(
  'parent pipe can renew a key, exits on EOF, and releases its own port',
  { timeout: 20000 },
  async (t) => {
    const dataDir = temp(t);
    const child = spawn(process.execPath, ['companion/desktop.js'], {
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stderr.resume();
    t.after(() => {
      if (child.exitCode === null) child.kill();
    });
    const lines = createInterface({ input: child.stdout });
    async function command(packet) {
      const output = once(lines, 'line');
      child.stdin.write(JSON.stringify(packet) + '\n');
      return JSON.parse((await output)[0]);
    }
    const a = await command({ type: 'start', dataDir, codex: join(dataDir, 'missing.exe') });
    const b = await command({ type: 'pair' });
    assert.equal(a.type, 'ready');
    assert.equal(a.origin, b.origin);
    assert.notEqual(a.key, b.key);
    const reply = await fetch(a.origin + '/api/pair', {
      method: 'POST',
      headers: { Origin: native, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: b.key }),
    });
    assert(reply.ok);
    const exit = once(child, 'exit');
    child.stdin.end();
    assert.equal((await exit)[0], 0);
    await assert.rejects(fetch(a.origin + '/'));
  },
);
