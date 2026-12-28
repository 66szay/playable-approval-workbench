// Real project files, browser and local service. Only the Codex process is simulated.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectBrowser } from './project-browser.mjs';
import { startService } from '../../companion/service.js';

const output = 'evidence/feedback';
mkdirSync(output, { recursive: true });
const demo = readFileSync('examples/approval-demo.html', 'utf8');
const name = '积分领取';
const comment = '放大底部按钮和文字，保留安全边距。';
const prompt = '请一并核对横屏下的间距。';
const summary = '已放大领取按钮和文字，并调整横屏下的间距。';

async function scenario(edition) {
  const { page, parent, dataDir, bindPicker, close } = await projectBrowser();
  const errors = [],
    calls = [];
  let failure = false,
    turnCount = 0;
  const $ = (s) => page.locator(s);
  const click = (s) => $(s).click();
  const snap = (label) =>
    page.screenshot({ path: join(output, label + '-' + edition + '.png'), animations: 'disabled' });
  const count = (n) =>
    page.waitForFunction(
      (n) =>
        +document.getElementById('co-pending').textContent === n &&
        document.getElementById('co-ref-hint').hidden,
      n,
    );
  const send = async (text) => {
    await $('#co-send:enabled:not([aria-busy])').waitFor();
    await $('#co-text').fill(text);
    await click('#co-send');
    await $('#co-send:not([aria-busy])').waitFor();
  };
  const note = async (text) => {
    await click(edition === 'full' ? '[data-work=review]' : '#brush-button');
    await $('#note-text').fill(text);
    await click('#add-note');
    if (edition === 'lite') await click('#close-note');
  };
  const app = await startService({
    port: 0,
    dataDir,
    projectParents: [parent],
    cli: { version: 'mock' },
    processFactory: ({ cwd, onEvent }) => ({
      async initialize() {},
      async close() {},
      async request(method, params) {
        if (method === 'account/read') return { requiresOpenaiAuth: false };
        if (method === 'thread/start' || method === 'thread/resume')
          return {
            cwd,
            sandbox: { type: 'workspaceWrite' },
            approvalsReviewer: 'user',
            approvalPolicy: 'on-request',
            thread: { id: 'feedback-test' },
            model: 'fixture',
          };
        if (method !== 'turn/start') throw Error(method);
        if (failure) throw Error('模拟本轮失败');
        calls.push(params.input);
        const turn = { id: 'turn' + ++turnCount, status: 'completed' };
        const threadId = params.threadId;
        onEvent('turn/started', { turn, threadId });
        if (turnCount <= 2) {
          for (let i = 0; i < 3; i++) {
            onEvent('item/completed', {
              threadId,
              turnId: turn.id,
              item: {
                type: 'mcpToolCall',
                id: 'tool' + turn.id + i,
                tool: 'wb_context_get',
                server: 'playable_workbench',
                status: 'completed',
              },
            });
          }
          writeFileSync(
            join(cwd, 'index.html'),
            turnCount === 1
              ? demo
              : demo.replace('font-size:18px', 'font-size:23px').replace('12px 32px', '16px 44px'),
          );
          onEvent('item/completed', {
            threadId,
            turnId: turn.id,
            item: {
              type: 'agentMessage',
              id: 'msg' + turn.id,
              text: turnCount === 1 ? '已创建积分领取试玩。' : summary,
            },
          });
        }
        onEvent('turn/completed', { turn, threadId });
        return { turn };
      },
    }),
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
  try {
    await page.route('https://**/*', (route) => route.abort());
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
    await click('.co-choice[data-mode=workspace-write]');
    await $('#co-dialog').waitFor({ state: 'hidden' });
    await $('#codex-pane[data-mode=write]').waitFor();
    await send('创建一个点击按钮领取积分的试玩。');
    await page.frameLocator('#game-frame').locator('#collect').waitFor();
    await click('#co-tab');
    await $('.co-package[data-playing=true] img').waitFor();
    await page.evaluate(() => (document.documentElement.dataset.theme = 'paper'));
    await $('#co-text').fill(prompt);
    await note('开场提示保持简短。');
    await note('待移除意见');
    await count(2);
    await click('#co-tab');
    await click('.co-feedback-chip[data-scope=general] .co-chip-view');
    await $('.co-review-item').filter({ hasText: '待移除意见' }).getByText('移除', { exact: true }).click();
    await click('#co-close');
    await count(1);
    if (edition === 'full') {
      await click('[data-work=review]');
      await $('#tree-list .tree-item').filter({ hasText: '当前积分' }).click();
      await $('#tree-list .tree-item')
        .filter({ hasText: '积分领取按钮' })
        .click({ modifiers: ['Control'] });
      await click('#object-note-button');
      await $('#object-note-text').fill(comment);
      await click('#object-note-save');
    }
    await click('[data-work=packages]');
    await click('#pkg-check');
    await $('#pkg-scene-note').fill('按钮位置需要微调。');
    await $('#pkg-param-note').fill('奖励维持每次 2 分。');
    await $('#pkg-reviewer').fill('体验组');
    await Promise.all([page.waitForEvent('download'), click('#pkg-approval [value=changes]')]);
    await click('#co-tab');
    const n = edition === 'full' ? 3 : 2;
    await count(n);
    assert.equal(await $('#co-text').inputValue(), prompt);
    assert.equal(await $('.co-chip-view').count(), edition === 'full' ? 2 : 1);
    assert.match(await $('.co-feedback-chip[data-scope=general]').innerText(), /2 条评论/);
    assert.equal(calls.length, 1);
    if (edition === 'full') {
      await click('.co-feedback-chip[data-scope=object] .co-chip-view');
      assert.match(await $('#co-dialog-body').innerText(), /积分领取按钮/);
      await $('#co-dialog .co-feedback-image img[src]').waitFor();
      assert.deepEqual(await $('#co-dialog .co-feedback-no').allTextContents(), ['2', '3']);
      await snap('inspect');
      await click('#co-close');
    }
    await snap('draft');
    failure = true;
    await send(prompt);
    await count(n);
    assert.equal(await $('#co-records [data-group=read] [data-event]').count(), 0,
      'a failed send leaves all reviews editable');
    assert.equal(await $('#co-text').inputValue(), prompt);
    assert.equal(await $('.co-msg[data-feedback]').count(), 0);
    failure = false;
    await send(prompt);
    await count(0);
    await $('#co-records [data-group=read] [data-event]').nth(n - 1).waitFor({ state: 'attached' });
    assert.equal(await $('#co-records [data-group=read] [data-event]').count(), n,
      'only accepted citations enter read history');
    const input = calls[1];
    assert.equal(input[0].text.split('\n')[0], prompt);
    assert.equal(input.length, 1 + n, 'every review screenshot should reach the Agent automatically');
    assert(input.slice(1).every((part) => part.type === 'image' && part.url.startsWith('data:image/')));
    const refs = JSON.parse(input[0].text.split('\n').at(-1));
    assert.equal(refs.reviews.length, n);
    assert.deepEqual(
      refs.reviews.map((r) => r.imageIndex),
      Array.from({ length: n }, (_, i) => i + 1),
    );
    assert(!input[0].text.includes('待移除意见'));
    assert(!input[0].text.includes('data:image'));
    assert(refs.reviews.every((r) => refs.context.reviewVersions[r.id] === 'v2'));
    assert(refs.reviews.some((r) => r.content.scene_note === '按钮位置需要微调。'));
    if (edition === 'full') {
      const obj = refs.reviews.find((r) => r.content.target);
      assert.equal(obj.content.target.name, '积分领取按钮');
      assert.equal(obj.content.text, comment);
      assert.match(obj.content.target.path, /互动区/);
      assert.deepEqual(obj.boxed, [2, 3]);
      assert.deepEqual(obj.numbers, [2, 3]);
      const picture = input[obj.imageIndex].url;
      writeFileSync(join(output, 'Agent收到的对象标注.jpg'), Buffer.from(picture.split(',')[1], 'base64'));
      // History images load on intersection. A fast reply can already have
      // scrolled the original message above the conversation viewport.
      const sent = $('.co-msg[data-feedback] .co-feedback[data-scope=object] img');
      await sent.scrollIntoViewIfNeeded();
      await $('.co-msg[data-feedback] .co-feedback[data-scope=object] img[src]').waitFor();
      await sent.waitFor();
      assert.equal(await sent.getAttribute('src'), picture);
      assert.deepEqual(
        await $('.co-msg[data-feedback] .co-feedback[data-scope=object] .co-feedback-no').allTextContents(),
        ['2', '3'],
      );
    }
    await click('#co-tab');
    await $('#pj-update').waitFor();
    assert.match(await $('.co-package[data-playing=true]').innerText(), /v2/);
    await click('#pj-update');
    await click('#co-tab');
    await $('.co-package[data-playing=true]').filter({ hasText: 'v3' }).locator('img').waitFor();
    assert.match(await $('.co-package').last().innerText(), /横屏/);
    await page.setViewportSize({ width: 1440, height: 1480 });
    await $('#co-stream').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    assert.match(await $('.co-operations').last().innerText(), /已完成 3 项操作/);
    await snap('chat');
    await page.setViewportSize({ width: 1440, height: 900 });
    await $('.co-msg[data-feedback] .co-feedback-view').last().click();
    await $('#co-dialog-actions').getByText('引用到对话').click();
    await count(1);
    await click('.co-chip-remove');
    await count(0);
    await click('#pj-switch');
    await $('.pj-version-actions').waitFor();
    await snap('project');
    await click('#pj-close');
    await click('#co-tab');
    await click('#co-agent');
    await click('.co-choice[data-mode=read-only]');
    await $('#co-messages .co-msg').first().waitFor({ state: 'hidden' });
    await click('#co-sessions');
    await $('#co-dialog').getByText('继续会话', { exact: true }).first().click();
    await $('#co-messages .co-feedback').first().waitFor();
    assert.equal(await $('#co-messages .co-feedback-line').count(), n + (edition === 'full' ? 1 : 0));
    assert.equal(await $('#co-refs button').count(), 0);
    for (let i = 1; i <= 7; i++) await note('分批验证 ' + i);
    await click('#co-tab');
    await page.waitForFunction(() => document.getElementById('co-ref-hint').textContent.includes('另 1 条'));
    await send('');
    await count(1);
    assert.match(calls[2][0].text.split('\n')[0], /实际修改并复验/);
    assert.equal(JSON.parse(calls[2][0].text.split('\n').at(-1)).reviews.length, 6);
    assert(!calls[2][0].text.includes('分批验证 7'));
    await send('检查剩余批注');
    await count(0);
    assert.match(calls[3][0].text, /分批验证 7/);
    assert.equal(JSON.parse(calls[3][0].text.split('\n').at(-1)).reviews.length, 1);
    assert.deepEqual(errors, []);
    return {
      edition,
      provider: 'controlled RPC fixture',
      reviewCount: n,
      scoped: true,
      version: 'v2',
      removedExcluded: true,
      retry: true,
      history: true,
      overflow: [6, 1],
      automaticImages: n,
      errors,
    };
  } catch (error) {
    console.log(edition, errors, await $('#co-notice').textContent(), await $('#co-ref-hint').textContent());
    await snap('error');
    throw error;
  } finally {
    await app.close();
    await close();
  }
}

const checks = [];
for (const edition of ['full', 'lite']) {
  checks.push(await scenario(edition));
  console.log(checks.at(-1));
}
writeFileSync(join(output, 'feedback.json'), JSON.stringify(checks, null, 2));
