// Use real project handles, the companion and its internal MCP connection.
// Only the Codex RPC is simulated. No credentials or user projects are needed.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { sha } from '../../companion/common.js';
import { startService } from '../../companion/service.js';
import { projectBrowser } from './project-browser.mjs';

const name = '森林补给站';
const original = readFileSync('src/skills/playable-parameter-shell/assets/supply.html', 'utf8');
const alternate = original.replace('default: 2,', 'default: 5,')
  .replace('#edf4ec', '#fff2dc').replace('#215947', '#b45426');
const candidate = 'build/验收/' + sha(alternate).slice(0, 12) + '/index.html';
const replies = ['补给站已做好，每次领取 2 份。', '橙色按钮每次领取 5 份，原版保持不变。'];

async function attach(connection) {
  const client = new Client({ name: 'turn-preview-test', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(connection.endpoint), {
      requestInit: { headers: { Authorization: 'Bearer ' + connection.token } },
    }));
    const { tools } = await client.listTools();
    assert.ok(tools.some((tool) => tool.name === 'wb_preview_attach'));
    const result = await client.callTool({
      name: 'wb_preview_attach',
      arguments: { path: candidate, expectedSha256: sha(alternate) },
    });
    assert.ok(!result.isError, JSON.stringify(result.structuredContent));
    assert.equal(result.structuredContent.state, 'pending');
  } finally {
    await client.close();
  }
}

async function verify(edition) {
  const { page, parent, dataDir, bindPicker, close } = await projectBrowser();
  const root = join(parent, name);
  const entry = join(root, 'index.html');
  const fullAccess = edition === 'full';
  const mode = fullAccess ? 'danger-full-access' : 'workspace-write';
  const errors = [];
  const $ = (s) => page.locator(s);
  const click = (s) => $(s).click();
  const cards = $('#co-messages .co-package');
  const frame = page.frameLocator('#game-frame');
  let app, round = 0;
  function processFactory({ cwd, connection, onEvent }) {
    return {
      async initialize() {},
      async close() {},
      async request(method, params) {
        if (method === 'account/read') return { requiresOpenaiAuth: false };
        assert.equal(cwd, root);
        if (method === 'thread/start' || method === 'thread/resume') {
          assert.equal(params.sandbox, mode);
          return {
            cwd, thread: { id: 'supplies' }, model: 'fixture', approvalsReviewer: 'user',
            approvalPolicy: fullAccess ? 'never' : 'on-request',
            sandbox: { type: fullAccess ? 'dangerFullAccess' : 'workspaceWrite' },
          };
        }
        assert.equal(method, 'turn/start');
        const { threadId } = params;
        const id = 'round-' + ++round;
        onEvent('turn/started', { threadId, turn: { id, status: 'inProgress' } });
        if (round === 1) {
          writeFileSync(entry, original);
        } else {
          assert.equal(round, 2);
          const path = join(root, candidate);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, alternate);
          await attach(connection);
          onEvent('item/completed', { threadId, turnId: id, item: {
            id: 'attach', type: 'mcpToolCall', server: 'playable_workbench',
            tool: 'wb_preview_attach', status: 'completed',
          } });
          // Wait for the event after the MCP response. The card must still be private to this turn.
          await $('#co-messages [data-type=tool]').waitFor({ state: 'attached' });
          assert.equal(await cards.count(), 1);
        }
        onEvent('item/completed', { threadId, turnId: id, item: {
          id: 'reply-' + round, type: 'agentMessage', phase: 'final_answer', text: replies[round - 1],
        } });
        const turn = { id, status: 'completed' };
        onEvent('turn/completed', { threadId, turn });
        return { turn };
      },
    };
  }
  async function send(text, count) {
    await click('#co-tab');
    await $('#co-text').fill(text);
    await click('#co-send');
    await $('#co-send:not([aria-busy])').waitFor();
    await cards.nth(count - 1).locator('button:enabled').waitFor();
    assert.equal(await cards.count(), count);
  }
  async function checkReplies() {
    assert.equal(await $('#co-latest, #co-play-latest').count(), 0);
    assert.equal(await page.getByText('试玩最新版', { exact: true }).count(), 0);
    assert.equal(await cards.count(), 2);
    assert.deepEqual(await $('#co-messages [data-type=assistant]').allTextContents(), replies);
    const following = $('#co-messages [data-type=assistant] + [data-type=preview] .co-package');
    assert.equal(await following.count(), 2);
    for (const [i, html] of [original, alternate].entries()) {
      assert.ok((await following.nth(i).getAttribute('title')).includes(sha(html).slice(0, 12)));
      assert.equal(await following.nth(i).locator('p').textContent(), replies[i]);
    }
  }
  async function play(index) {
    await click('#co-tab');
    const prior = await $('#game-frame').elementHandle();
    await cards.nth(index).locator('button:enabled').click();
    await prior.waitForElementState('hidden');
    await frame.locator('#total').filter({ hasText: /^0$/ }).waitFor();
    await frame.locator('#collect').click();
    assert.equal(await frame.locator('#total').textContent(), index ? '5' : '2');
    assert.equal(readFileSync(entry, 'utf8'), original);
  }
  try {
    app = await startService({ port: 0, dataDir, projectParents: [parent], cli: { version: 'mock' }, processFactory });
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => dialog.accept());
    await page.route('https://**/*', (route) => route.abort());
    await page.setViewportSize({ width: 1440, height: 1190 });
    await page.goto(app.link(edition));
    await $('#co-online').waitFor();
    await bindPicker();
    await click('#project-menu');
    await click('[data-pj=new]:visible');
    await $('#pj-name').fill(name);
    await click('[data-pj=create]');
    await $('#pj-dialog').waitFor({ state: 'hidden' });
    await click('#co-tab');
    await $('#co-develop').waitFor();
    await click('#co-agent');
    await click('.co-choice[data-mode="' + mode + '"]');
    await $('#co-dialog').waitFor({ state: 'hidden' });
    await $('#codex-pane[data-mode=write]').waitFor();
    await send('做一个补给站，点击按钮领取 2 份补给。', 1);
    await frame.locator('#collect').waitFor();
    await click('#co-tab');
    await $('.co-package[data-playing=true] img').waitFor();
    await send('再给我试试橙色按钮、每次领 5 份的版本，保留原版。', 2);
    await checkReplies();
    assert.equal(readFileSync(entry, 'utf8'), original);

    // Recover both messages from history before playing the isolated output.
    // Replacing its source proves that the card kept the exact submitted bytes.
    writeFileSync(join(root, candidate), original);
    await click('#co-agent');
    await click('.co-choice[data-mode=read-only]');
    await $('#codex-pane[data-mode=read]').waitFor();
    assert.equal(await cards.count(), 0);
    await click('#co-sessions');
    await $('#co-dialog').getByText('继续会话', { exact: true }).click();
    await cards.nth(1).locator('button:enabled').waitFor();
    await checkReplies();
    await play(1);
    await click('#co-tab');
    await cards.nth(1).locator('img').waitFor();
    for (const index of [1, 0, 0]) await play(index);
    await click('#co-tab');
    await checkReplies();
    assert.equal(round, 2);
    assert.deepEqual(errors, []);
    if (edition === 'full') {
      mkdirSync('evidence/turn-preview', { recursive: true });
      await $('#co-notice').waitFor({ state: 'hidden' });
      await $('#co-sync').filter({ hasText: /^同步$/ }).waitFor();
      await $('#codex-pane').screenshot({ path: 'evidence/turn-preview/conversation.png', animations: 'disabled' });
    }
    console.log(edition, mode, 'passed · two replies, two cards, history, replay, unchanged entry');
  } catch (error) {
    console.error(edition, errors, await $('#co-notice').textContent({ timeout: 1000 }).catch(() => ''));
    throw error;
  } finally {
    await app?.close();
    await close();
  }
}
for (const edition of ['full', 'lite']) await verify(edition);
