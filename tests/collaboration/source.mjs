import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync, readFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { startService } from '../../companion/service.js';
import { sha } from '../../companion/common.js';
import { CodexProcess } from '../../companion/codex-process.js';

const root = mkdtempSync(join(process.env.LOCALAPPDATA || tmpdir(), 'wb-source-'));
const project = join(root, 'sample'),
  profile = join(root, 'build.json'),
  entry = join(project, 'dist/index.html');
const demo = readFileSync('examples/approval-demo.html', 'utf8');
const out = resolve('evidence/collaboration');
mkdirSync(out, { recursive: true });
mkdirSync(join(project, 'dist'), { recursive: true });
writeFileSync(entry, demo);
writeFileSync(join(project, 'template.html'), demo);
writeFileSync(join(project, 'caption.txt'), '领取积分\n');
writeFileSync(
  join(project, 'build.mjs'),
  `import{readFileSync,writeFileSync}from 'node:fs';
const title=readFileSync('caption.txt','utf8').trim();
const html=readFileSync('template.html','utf8').replace('>领取积分</button>','>'+title+'</button>');
writeFileSync('dist/index.html',html);`,
);
writeFileSync(
  profile,
  JSON.stringify({
    entry: 'dist/index.html',
    build: { executable: 'node', args: ['build.mjs'] },
    checks: [
      { selector: '#collect', text: '领取奖励' },
      { click: '#collect' },
      { selector: '#score', text: '2' },
    ],
  }),
);
let step = 0;
const model = createServer(async (req, res) => {
  for await (const chunk of req) {
    /* Only loopback test requests reach this handler. */
  }
  if (!req.url.includes('/responses')) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const n = step++,
    responseId = 'resp_' + n;
  const send = (data) => res.write('data: ' + JSON.stringify(data) + '\n\n');
  send({ type: 'response.created', response: { id: responseId } });
  const answer = '已完成文案修改，请在工作台确认构建。';
  const patch = '*** Begin Patch\n*** Update File: caption.txt\n@@\n-领取积分\n+领取奖励\n*** End Patch\n';
  let item;
  if (n === 0)
    item = { type: 'custom_tool_call', id: 'ct_1', name: 'apply_patch', input: patch, call_id: 'call_1' };
  else
    item = {
      type: 'message',
      role: 'assistant',
      id: 'msg_' + n,
      content: [{ type: 'output_text', text: answer }],
    };
  send({ type: 'response.output_item.added', output_index: 0, item });
  send({ type: 'response.output_item.done', output_index: 0, item });
  send({ type: 'response.completed', response: { id: responseId, output: [item] } });
  res.end();
});
await new Promise((done) => model.listen(0, '127.0.0.1', done));
const url = 'http://127.0.0.1:' + model.address().port + '/v1';
const useConfiguredSandbox = process.argv.includes('--configured');
if (!useConfiguredSandbox) {
  for (const k of Object.keys(process.env)) if (/^OPENAI_|^CODEX_|PROXY/i.test(k)) delete process.env[k];
  process.env.CODEX_HOME = join(root, 'cli');
  mkdirSync(process.env.CODEX_HOME);
  process.env.OPENAI_BASE_URL = url;
  process.env.NO_PROXY = 'localhost,127.0.0.1';
  writeFileSync(
    join(process.env.CODEX_HOME, 'config.toml'),
    [
      'model="workbench-fixture"',
      'model_provider="offline"',
      'check_for_update_on_startup=false',
      '[model_providers.offline]',
      'name="Offline test"',
      'base_url="' + url + '"',
      'wire_api="responses"',
      'request_max_retries=0',
      'stream_max_retries=0',
      'supports_websockets=false',
      'requires_openai_auth=false',
      '[windows]',
      'sandbox="unelevated"',
    ].join('\n'),
  );
}
// Some Windows CLI versions require the machine's configured sandbox. Keep the
// normal sandbox for that case, but bind an ephemeral thread to our fixture.
// Abort BEFORE a turn if CLI policy ignores the loopback model provider.
class TestProcess extends CodexProcess {
  async request(method, params, timeout) {
    if (useConfiguredSandbox && method === 'thread/start') {
      // apply_patch is a custom tool only on models that support it. Use
      // the installed catalog's actual default with the loopback provider.
      const { data } = await super.request('model/list', { includeHidden: false, limit: 100 });
      this.fixtureModel = (data.find((m) => m.isDefault) || data[0]).id;
      const result = await super.request(
        method,
        {
          ...params,
          ephemeral: true,
          model: this.fixtureModel,
          modelProvider: 'workbench_fixture',
          config: {
            model_providers: {
              workbench_fixture: {
                name: 'Local fixture',
                base_url: url,
                wire_api: 'responses',
                request_max_retries: 0,
                stream_max_retries: 0,
                supports_websockets: false,
                requires_openai_auth: false,
              },
            },
            model_provider: 'workbench_fixture',
          },
        },
        timeout,
      );
      assert.equal(result.modelProvider, 'workbench_fixture');
      return result;
    }
    if (useConfiguredSandbox && method === 'turn/start') params = { ...params, model: this.fixtureModel };
    return super.request(method, params, timeout);
  }
}
const app = await startService({
  port: 0,
  project,
  profile,
  dataDir: join(root, 'state'),
  codex: process.argv.slice(2).find((arg) => !arg.startsWith('--')),
  processFactory: (cfg) =>
    new TestProcess({
      ...cfg,
      onEvent: (method, p) => {
        if (process.env.TRACE_TEST) console.log(method, p.item?.type, p.item?.status);
        cfg.onEvent(method, p);
      },
      onRequest: (m) => {
        if (process.env.TRACE_TEST) console.log('Request', m.method);
        cfg.onRequest(m);
      },
    }),
});
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('response', async (r) => {
  if (r.status() >= 400) errors.push(await r.text().catch(() => ''));
});
page.on('dialog', (d) => d.accept());
page.setDefaultTimeout(8000);
const $ = (s) => page.locator(s),
  click = (s) => $(s).click();
const wait = async (fn) => {
  for (let i = 0; i < 600; i++) {
    if (errors.length) throw Error(errors.join('\n').slice(0, 600));
    if (await fn()) return;
    await delay(90);
  }
  throw Error('验收超时 · ' + step + ' · ' + app.chat.error);
};
const action = (name) => $('#co-dialog').getByRole('button', { name, exact: true }).first().click();
try {
  await page.goto(app.link());
  await click('#co-entry');
  await wait(() => app.store.get('snapshot')?.packages[0]?.hash === sha(demo));
  await click('#co-sessions');
  await action('新建工程写入会话');
  await $('#co-dialog').waitFor({ state: 'hidden' });
  await wait(() => app.chat.mode === 'workspace-write');
  await $('#co-text').fill('将 caption.txt 里的按钮文案改为领取奖励。');
  await click('#co-send');
  await wait(async () => {
    if (app.chat.permissions.list().length) {
      const request = app.chat.permissions.list()[0];
      assert.equal(request.method, 'item/fileChange/requestApproval');
      await click('#co-attention button');
      await action('仅允许本次');
    }
    return step >= 2 && !app.chat.turnId && !app.chat.sending;
  });
  const history = app.chat.state().messages;
  assert.equal(readFileSync(join(project, 'caption.txt'), 'utf8').trim(), '领取奖励');
  assert.equal(readFileSync(entry, 'utf8'), demo, '构建尚未授权');
  assert(history.some((m) => m.type === 'file' || m.type === 'diff'));
  await page.screenshot({ path: join(out, 'source-edit.png') });
  await click('[data-co-view=jobs]');
  await click('#co-build');
  await action('确认构建工程');
  await wait(() => ['succeeded', 'failed', 'stale'].includes(app.store.jobs(1)[0]?.state));
  const job = app.store.jobs(1)[0];
  assert.equal(job.state, 'succeeded', job.error);
  assert.equal(job.artifacts[0].checks.length, 3);
  assert.notEqual(sha(readFileSync(entry)), sha(demo));
  await $('#co-task-list').getByText('查看产物', { exact: true }).click();
  await page.screenshot({ path: join(out, 'source-build.png') });
  await action('载入复验');
  await wait(() => app.store.get('snapshot')?.packages[0].hash === job.artifacts[0].sha256);
  const button = page.frameLocator('#game-frame').locator('#collect');
  assert.equal(await button.textContent(), '领取奖励');
  await button.click();
  assert.equal(await page.frameLocator('#game-frame').locator('#score').textContent(), '2');
  assert.deepEqual(errors, []);
  const result = {
    status: 'passed',
    cli: app.chat.cli.version,
    provider: 'scripted loopback Responses API',
    sandboxSetup: useConfiguredSandbox ? 'existing' : 'temporary',
    mode: app.chat.mode,
    original: sha(demo),
    changedFile: 'caption.txt',
    messageTypes: history.map((m) => m.type),
    artifact: job.artifacts[0],
    errors,
  };
  writeFileSync(
    join(out, 'build-' + app.chat.cli.version.split(' ').at(-1) + '.json'),
    JSON.stringify(result, null, 2),
  );
  console.log(result);
} catch (e) {
  console.log(
    errors,
    app.chat.state().messages.map((m) => [m.type, m.status, m.text?.slice(0, 100)]),
  );
  await page.screenshot({ path: join(out, 'source-error.png') });
  throw e;
} finally {
  await browser.close();
  await app.close();
  model.close();
  model.closeAllConnections();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
}
