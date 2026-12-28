import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Chat } from '../../companion/chat.js';
import { launcher, localVersion } from '../../companion/cocos-contract.js';
import { CodexProcess, codexWorkingDirectory } from '../../companion/codex-process.js';
import { dispatchTool } from '../../companion/mcp.js';
import { sha } from '../../companion/common.js';
import { createProject } from '../../companion/project.js';
import { saveSnapshot } from '../../companion/snapshots.js';
import { Store } from '../../companion/store.js';
import { addVersion, project } from '../../src/projects/model.js';
import { parseAutoplay, stripAutoplayPreview } from '../../src/source/autoplay.js';

const entry = 'build/html-preview/完整作品.html';
const skill = '$playable-workbench-dev';
const write = { mode: 'workspace-write', confirmWrite: true };

function fixture(t, { demo = false, cocosLocal = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'wb-dev-'));
  const root = join(home, '开发工程');
  const dataDir = join(home, 'data');
  let store,
    chat,
    emit,
    turn = 0;
  t.after(async () => {
    await chat?.close();
    store?.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 4 });
  });
  if (!demo) {
    const doc = project({ name: '开发工程', engine: 'cocos' });
    mkdirSync(join(root, '.workbench'), { recursive: true });
    if (cocosLocal) {
      doc.cocosLocal = localVersion;
      writeFileSync(join(root, 'CocosLocal.ps1'), launcher(doc.id));
    }
    writeFileSync(join(root, '.workbench/project.json'), JSON.stringify(doc));
    writeFileSync(join(root, 'build.json'), JSON.stringify({ entry: cocosLocal ? 'index.html' : entry }));
    mkdirSync(dirname(join(root, entry)), { recursive: true });
    writeFileSync(join(root, entry), '<html>旧版本</html>');
    writeFileSync(join(root, 'index.html'), '<html>其他入口</html>');
  }
  const target = createProject({ dataDir, project: demo ? undefined : root });
  store = new Store(target);
  if (demo) {
    const original = readFileSync(join(target.root, target.entry));
    const hash = sha(original);
    store.putBlob(hash, original);
    const entries = [{ name: target.entry, hash, working: hash }];
    const exporterSha256 = sha('test-exporter');
    saveSnapshot(
      store,
      { edition: 'full', entries, baseIndex: 0, exporterSha256 },
      { full: { hash: exporterSha256 } },
    );
  }
  const threads = [];
  chat = new Chat({
    store,
    setupCocos: async () => assert.ok(cocosLocal),
    notify() {},
    connection: { token: 'test-token' },
    cli: { version: 'fixture' },
    processFactory({ cwd, onEvent }) {
      emit = onEvent;
      return {
        async initialize() {},
        async close() {},
        async request(method, params) {
          if (method === 'account/read') return { requiresOpenaiAuth: false };
          if (method === 'thread/start' || method === 'thread/resume') {
            threads.push({ method, ...params });
            return {
              cwd,
              thread: { id: params.threadId || 'dev-thread' },
              sandbox: { type: params.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite' },
              approvalPolicy: 'on-request',
              approvalsReviewer: 'user',
            };
          }
          if (method === 'turn/steer') return { turnId: params.expectedTurnId };
          assert.equal(method, 'turn/start');
          assert.equal(params.cwd, cwd);
          assert.equal(params.sandboxPolicy.type, threads.at(-1).sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite');
          assert.equal(params.approvalsReviewer, 'user');
          assert.equal(params.approvalPolicy, 'on-request');
          return { turn: { id: 'turn-' + ++turn } };
        },
      };
    },
  });
  async function run(message, output, status = 'completed') {
    const { threadId, turnId } = await chat.send({ message });
    if (output) writeFileSync(join(root, output.path), output.data);
    emit('turn/completed', { threadId, turn: { id: turnId, status } });
    return chat.state().messages.filter((item) => item.type === 'preview');
  }
  async function start(message = '修改按钮') {
    const { threadId, turnId } = await chat.send({ message });
    const send = (method, data) => emit(method, { threadId, turnId, ...data });
    return {
      turnId,
      edit: () => send('item/completed', { item: {
        id: 'edit-' + turnId, type: 'fileChange', status: 'completed', changes: [{ path: 'src/main.ts' }],
      } }),
      reply: (text) => send('item/completed', { item: {
        id: 'reply-' + turnId, type: 'agentMessage', phase: 'final_answer', text,
      } }),
      finish: (status = 'completed') => send('turn/completed', { turn: { id: turnId, status } }),
    };
  }
  const submit = (args, internal = true) =>
    dispatchTool({ store, chat }, 'wb_preview_attach', args, undefined, internal);
  const cards = () => chat.state().messages.filter((m) => m.type === 'preview');
  return { root, chat, store, threads, run, start, submit, cards };
}

test('Windows expands 8.3 aliases only for the CLI and rejects a substituted directory link',
  { skip: process.platform !== 'win32' }, (t) => {
    const { root, chat } = fixture(t);
    const short = realpathSync(root);
    const native = realpathSync.native(root);
    assert.equal(codexWorkingDirectory(short), native);
    assert.equal(codexWorkingDirectory(native), native);
    assert.equal(chat.project.root, short);
    const link = join(dirname(root), 'DEV~1');
    symlinkSync(root, link, 'junction');
    assert.throws(() => codexWorkingDirectory(link), { code: 'UNBOUND_PROJECT' });
  });

test('Windows isolates the workspace-write child temp directory without changing other modes',
  { skip: process.platform !== 'win32' }, async (t) => {
    const { root } = fixture(t);
    const temp = process.env.TEMP, tmp = process.env.TMP;
    // Node stands in for the CLI, reading the actual spawned environment.
    writeFileSync(join(root, 'app-server'), `
      require('node:fs').writeFileSync('temp.json', JSON.stringify([process.env.TEMP, process.env.TMP]));
    `);
    for (const mode of ['workspace-write', 'read-only', 'danger-full-access']) {
      const child = new CodexProcess({
        binary: process.execPath, cwd: root, mode, connection: { endpoint: 'fixture', token: 'fixture' },
        onExit() {},
      });
      child.start();
      assert.equal((await once(child.proc, 'close'))[0], 0);
      const [a, b] = JSON.parse(readFileSync(join(root, 'temp.json')));
      if (mode === 'workspace-write') {
        assert.equal(a, b);
        assert.equal(dirname(a), realpathSync.native(tmpdir()));
        assert.match(basename(a), /^wb-codex-/);
        assert.equal(existsSync(a), false);
      } else assert.deepEqual([a, b], [temp, tmp]);
      assert.deepEqual([process.env.TEMP, process.env.TMP], [temp, tmp]);
    }
  });

test('a different process working directory cannot redirect a writable request', async (t) => {
  const { chat, threads } = fixture(t);
  chat.select(write);
  await chat.connect();
  chat.rpc.cwd = tmpdir();
  await assert.rejects(chat.send({ message: '修改按钮' }), { code: 'WRONG_PROJECT' });
  assert.equal(threads.length, 0);
});

test('managed development starts and resumes with the skill and configured HTML entry', async (t) => {
  const { chat, threads, run } = fixture(t);
  chat.select(write);
  await run('调整开局引导');
  chat.select({ ...write, threadId: chat.state().threadId });
  await run('继续调整');
  assert.deepEqual(
    threads.map((r) => r.method),
    ['thread/start', 'thread/resume'],
  );
  for (const { method, developerInstructions } of threads) {
    assert.match(developerInstructions, /本会话可读写源码/);
    assert.ok(developerInstructions.includes(entry), method + ' missing ' + entry);
    assert.ok(developerInstructions.includes(skill), method + ' missing ' + skill);
    assert.match(developerInstructions, /最初策划案.*实际输入.*playable-autoplay.*人工接管/);
    assert.match(developerInstructions, /不刷新.*当前阶段和最近未完成点/);
    assert.match(developerInstructions, /独立工作台预览副本.*正式构建与渠道包均不得包含托管脚本或钩子/);
    assert.match(developerInstructions, /最终回复前必须调用 wb_preview_attach/);
  }
});

test('local Cocos keeps autoplay out of game TS, the generated entry and Web Mobile ZIP', async (t) => {
  const { chat, threads, run } = fixture(t, { cocosLocal: true });
  chat.select(write);
  await run('按策划案开发并验证托管');
  const { developerInstructions } = threads[0];
  assert.match(developerInstructions, /CocosLocal\.ps1/);
  assert.match(developerInstructions, /严禁直接改写入口/);
  assert.match(developerInstructions, /最初策划案.*playable-autoplay.*autoplay_preview\.py/);
  assert.match(developerInstructions, /不得改写根入口和 Web Mobile ZIP/);
  assert.doesNotMatch(developerInstructions, /__WB_AUTOPLAY__|从头托管/);
  assert.match(developerInstructions, /wb_preview_attach/);
});

function previewFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'wb-preview-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  const tool = fileURLToPath(new URL('../../src/skills/playable-workbench-dev/scripts/autoplay_preview.py', import.meta.url));
  const guide = readFileSync(new URL('../../src/skills/playable-workbench-dev/SKILL.md', import.meta.url), 'utf8');
  const source = join(root, '正式.html');
  const output = join(root, '托管预览.html');
  const manifest = join(root, 'plan.json');
  const probe = join(root, 'state.js');
  const original = '\uFEFF<!DOCTYPE html>\r\n<!-- <head> -->\r\n<html><HEAD>\r\n<meta charset="utf-8"><title>原件</title></HEAD><body>游戏</body></html>\r\n';
  writeFileSync(source, original);
  writeFileSync(manifest, guide.match(/```json\s+([\s\S]*?)\s+```/)[1]);
  writeFileSync(probe, guide.match(/```js\s+([\s\S]*?)\s+```/)[1]);
  function run(path = output, withProbe = true) {
    const args = ['-B', '-X', 'utf8', tool, '--source', source, '--manifest', manifest, '--output', path];
    if (withProbe) args.push('--probe', probe);
    return spawnSync('python', args, { encoding: 'utf8', timeout: 10000 });
  }
  return {run, original, source, output, manifest, probe};
}

test('offline preview CLI injects only the skill example and strips back to identical source bytes', (t) => {
  const {run, original, source, output} = previewFixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const html = readFileSync(output, 'utf8');
  assert.match(html, /<meta charset="utf-8"><!--wb-autoplay:start-->/);
  assert.match(html, /<script id="playable-autoplay-probe">window\.__WB_AUTOPLAY_STATE__/);
  assert.equal(stripAutoplayPreview(html), original);
  assert.equal(readFileSync(source, 'utf8'), original);
  assert.deepEqual(JSON.parse(result.stdout), {
    output, sourceSha256: sha(original), previewSha256: sha(html),
  });
  const { plan, warning } = parseAutoplay(html);
  assert.ok(plan, warning);
  assert.equal(plan.steps[0].from, '$from');
  assert.deepEqual(plan.steps.map((step) => step.checkpoint.point), ['合成', '交付']);
  assert.equal(run().status, 0);
  assert.match(run(source).stderr, /分开保存/);
  assert.match(run(output, false).stderr, /已有不同内容/);
  assert.equal(readFileSync(output, 'utf8'), html);
  assert.equal(readFileSync(source, 'utf8'), original);
});

test('CLI safely escapes JSON in an implicit head, with no probe or game hook', (t) => {
  const {run, source, output, manifest} = previewFixture(t);
  const game = '<!doctype html><html><body><button>领取</button></body></html>';
  writeFileSync(source, game);
  const goal = '领取</script><script>0</script>';
  writeFileSync(manifest, JSON.stringify({version: 1, plans: [
    {name: '领取', goal, steps: [{action: 'tap', target: 'button'}]},
  ]}));
  const result = run(output, false);
  assert.equal(result.status, 0, result.stderr);
  const html = readFileSync(output, 'utf8');
  assert.equal(parseAutoplay(html).plan.goal, goal);
  assert.doesNotMatch(html, /playable-autoplay-probe|__WB_AUTOPLAY|<script>0/);
  assert.equal(stripAutoplayPreview(html), game);
});

test('offline CLI refuses unsafe probe markup, invalid plans, excessive head size and decorated sources', (t) => {
  const {run, source, output, manifest, probe} = previewFixture(t);
  writeFileSync(probe, '</SCRIPT><script>alert(1)');
  assert.match(run().stderr, /探针/);
  writeFileSync(probe, 'a'.repeat(131072));
  assert.match(run().stderr, /128 KiB/);
  writeFileSync(manifest, '{"version":1,"plans":[{"name":"bad","goal":"bad","steps":[{"action":"eval"}]}]}');
  assert.match(run().stderr, /第 1 步/);
  writeFileSync(manifest, '{"version":1,"plans":[{"name":"bad","goal":"bad","steps":[{"action":"tap","target":"$from"}]}]}');
  assert.match(run().stderr, /动态目标需要检查点/);
  writeFileSync(source, '<head><script>window.__WB_AUTOPLAY_STATE__ = () => ({})</script></head>');
  assert.match(run().stderr, /纯净构建/);
  assert.equal(existsSync(output), false);
});

test('read-only analysis and the writable demo keep their own instructions', async (t) => {
  const analysis = fixture(t);
  const external = { path: entry, data: '<html>同时进行的外部构建</html>' };
  assert.deepEqual(await analysis.run('分析批注', external), []);
  const demo = fixture(t, { demo: true });
  demo.chat.select(write);
  await demo.run('调整积分');
  for (const session of [analysis, demo]) {
    assert.equal(session.threads.length, 1);
    assert.ok(!session.threads[0].developerInstructions.includes(skill));
    assert.doesNotMatch(session.threads[0].developerInstructions, /playable-autoplay|__WB_AUTOPLAY__/);
  }
});

test('entry fallback ignores unrelated QA files, identical rebuilds and unsuccessful turns', async (t) => {
  const { root, chat, store, run } = fixture(t);
  chat.select(write);
  const qa = 'build/验收/v2/' + basename(entry);
  mkdirSync(dirname(join(root, qa)), { recursive: true });
  const data = Buffer.from('<html><button>新版开局</button></html>');
  assert.deepEqual(await run('仅生成验收包', { path: qa, data }), []);
  const cards = await run('同步预览', { path: entry, data });
  assert.equal(cards.length, 1);
  const [card] = cards;
  assert.equal(card.name, basename(entry));
  assert.equal(card.hash, sha(data));
  assert.equal(card.bytes, data.length);
  assert.deepEqual(await run('重复构建', { path: entry, data }), cards);
  const failed = { path: entry, data: '<html>构建失败</html>' };
  assert.deepEqual(await run('另一次构建', failed, 'failed'), cards);
  assert.deepEqual(store.preview(card.hash), data);
});

test('a single final attachment survives file replacement, duplicate completion, steering and long history', async (t) => {
  const { chat, root, start, submit, store, cards } = fixture(t);
  chat.select(write);
  const turn = await start();
  const path = 'build/验收/构建候选/试玩.html';
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), '<html>草案</html>');
  await submit({ path, expectedSha256: sha('<html>草案</html>') });
  await chat.send({ message: '再调一次', steer: true, turnId: turn.turnId });
  const bytes = Buffer.from('\uFEFF<html>确认版本</html>\r\n');
  writeFileSync(join(root, path), bytes);
  const hash = sha(bytes);
  const receipt = await submit({ path, expectedSha256: hash });
  assert.deepEqual(receipt, { state: 'pending', sha256: hash, name: '试玩.html', bytes: bytes.length });
  assert.deepEqual(await submit({ path, expectedSha256: hash }), receipt);
  writeFileSync(join(root, path), '<html>后来覆盖</html>');
  assert.deepEqual(cards(), []);
  turn.reply('按钮已调整。');
  turn.finish();
  const [card] = cards();
  assert.equal(card.hash, hash);
  assert.equal(card.summary, '按钮已调整。');
  assert.deepEqual(store.preview(hash), bytes);
  assert.equal(readFileSync(join(root, entry), 'utf8'), '<html>旧版本</html>');
  const next = await start('只检查');
  turn.finish();
  for (let n = 0; n < 118; n++)
    chat.save({ id: 'step-' + n, type: 'command', text: 'check', status: 'completed' });
  next.finish();
  assert.deepEqual(cards(), [card]);
  assert.deepEqual(chat.state().messages.slice(0, 2).map((item) => item.id), [card.replyId, card.id]);
  assert.deepEqual(store.previewMessage(chat.threadId, card.id), card);
  assert.equal(store.previewMessage('unrelated', card.id), null);
  assert.equal(store.previewMessage(chat.threadId, card.replyId), null);
});

test('only an active writable in-app turn can attach a matching, complete project HTML', async (t) => {
  const { chat, start, submit, root, cards } = fixture(t);
  const data = '<html>已验证</html>';
  const expectedSha256 = sha(data);
  const input = { path: 'candidate.html', expectedSha256 };
  writeFileSync(join(root, input.path), data);
  await assert.rejects(submit(input), /可写/);
  const analysis = await start('仅分析');
  await assert.rejects(submit(input), /可写/);
  analysis.finish();
  chat.select(write);
  const turn = await start();
  await assert.rejects(submit(input, false), /工作台内/);
  await assert.rejects(submit({ ...input, projectId: 'other' }), /跨工程/);
  await assert.rejects(submit({ ...input, path: '../other.html' }), /相对/);
  await assert.rejects(submit({ ...input, path: 'index.js' }), /相对/);
  await assert.rejects(submit({ ...input, expectedSha256: sha('wrong') }), /摘要/);
  await assert.rejects(submit({ expectedSha256: sha('<html>旧版本</html>') }), /相同/);
  for (const [path, content] of [
    ['one.stage.html', data],
    ['one.standalone.html', data],
    ['renamed.html', '<meta name="playable-stage-link" content="x">'],
    ['workbench.html', '<meta name="playable-review-version" content="2">'],
  ]) {
    writeFileSync(join(root, path), content);
    await assert.rejects(submit({ path, expectedSha256: sha(content) }), /完整作品/);
  }
  await submit(input);
  turn.finish('failed');
  const cancelled = await start();
  await submit(input);
  cancelled.finish('interrupted');
  const later = await start();
  later.finish();
  assert.deepEqual(cards(), []);
  await assert.rejects(submit(input), /可写/);
});

test('a rejected replacement cannot publish the prior attachment or the mismatched entry', async (t) => {
  const { chat, root, start, submit, cards } = fixture(t);
  chat.select(write);
  const turn = await start();
  const first = '<html>候选一</html>';
  writeFileSync(join(root, entry), first);
  await submit({ expectedSha256: sha(first) });
  writeFileSync(join(root, entry), '<html>候选二</html>');
  await assert.rejects(submit({ expectedSha256: sha(first) }), /摘要/);
  turn.finish();
  assert.deepEqual(cards(), []);
  assert.match(chat.state().messages.at(-1).text, /最后一次提交没有通过校验/);
});

test('missed MCP call recovers exactly one new hash-bound D2-style isolated build after an edit', async (t) => {
  const { chat, root, start, cards, store } = fixture(t);
  chat.select(write);
  function build(text, tag = sha(text).slice(0, 12)) {
    const folder = join(root, 'build/验收/炮塔复验-' + tag);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, basename(entry)), text);
  }
  const unrelated = await start('讨论方案');
  build('<html>外部生成</html>');
  unrelated.finish();
  const wrong = await start();
  wrong.edit();
  build('<html>不匹配</html>', '123456789abc');
  wrong.finish();
  const ambiguous = await start();
  ambiguous.edit();
  build('<html>一</html>');
  build('<html>二</html>');
  ambiguous.finish();
  assert.deepEqual(cards(), []);
  const edit = await start();
  edit.edit();
  const html = '<html>炮塔价格已改</html>';
  build(html);
  edit.reply('调整炮塔价格');
  edit.finish();
  const [card] = cards();
  assert.equal(card.hash, sha(html));
  assert.equal(store.preview(card.hash).toString(), html);
  const other = await start();
  other.edit();
  other.finish();
  assert.deepEqual(cards(), [card]);
  const invalid = await start();
  invalid.edit();
  writeFileSync(join(root, entry), '<meta name="playable-stage-link" content="x">');
  const next = '<html>又一版完整作品</html>';
  build(next);
  invalid.finish();
  assert.deepEqual(cards().map((m) => m.hash), [sha(html), sha(next)]);
});

test('a newly registered current original is checked against its manifest and never reused for later edits', async (t) => {
  const { chat, root, start, cards, store } = fixture(t);
  chat.select(write);
  const path = join(root, '.workbench/project.json');
  const doc = JSON.parse(readFileSync(path));
  const bytes = Buffer.from('<html>脚本登记</html>');
  const hash = sha(bytes);
  const turn = await start();
  turn.edit();
  mkdirSync(join(root, '.workbench/objects'));
  writeFileSync(join(root, '.workbench/objects', hash), bytes);
  addVersion(doc, { title: '新包', kind: 'script' }, [
    { name: '构建.html', sha256: hash, size: bytes.length },
  ]);
  writeFileSync(path, JSON.stringify(doc));
  turn.finish();
  const [card] = cards();
  assert.equal(card.name, '构建.html');
  assert.deepEqual(store.preview(hash), bytes);
  const later = await start();
  later.edit();
  later.finish();
  assert.deepEqual(cards(), [card]);
});
