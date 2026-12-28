// The UI, real filesystem handles and MCP share a project. Stub Codex RPC
// and the final Explorer launch to keep the test local and headless.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startService, locateService } from '../../companion/service.js';
import { createProject } from '../../companion/project.js';
import { sha } from '../../companion/common.js';
import { projectBrowser } from './project-browser.mjs';

const output = 'evidence/collaboration';
mkdirSync(output, { recursive: true });
const starter = readFileSync('distribution/blank-project.html');
const demo = readFileSync('examples/approval-demo.html');
const generated = Buffer.from(demo.toString().replaceAll('积分', '金币'));
const name = 'YC-破门换枪';
const readJSON = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const manifest = (root) => readJSON(join(root, '.workbench', 'project.json'));

function developer(root) {
  return ({ cwd, onEvent }) => ({
    async initialize() {},
    async close() {},
    async request(method, params) {
      if (method === 'account/read') return { requiresOpenaiAuth: false };
      assert.equal(cwd, root);
      if (method === 'thread/start') {
        assert.equal(params.cwd, root);
        assert.equal(params.sandbox, 'danger-full-access');
        assert.equal(params.approvalPolicy, 'never');
        assert.match(params.developerInstructions, /index\.html/);
        assert.doesNotMatch(params.developerInstructions, /approval-demo\.html/);
        return {
          cwd, sandbox: { type: 'dangerFullAccess' }, approvalsReviewer: 'user',
          approvalPolicy: 'never', thread: { id: 'dev' }, model: 'fixture',
        };
      }
      assert.equal(method, 'turn/start');
      assert.equal(params.threadId, 'dev');
      assert.equal(params.approvalPolicy, 'never');
      assert.match(params.input[0].text, /领取金币/);
      const entry = join(cwd, 'index.html');
      assert.deepEqual(readFileSync(entry), starter);
      writeFileSync(entry, generated);
      const turn = { id: 'build', status: 'completed' };
      onEvent('turn/completed', { turn, threadId: params.threadId });
      return { turn };
    },
  });
}

async function verifyMcp(root, dataDir, report) {
  const project = createProject({ project: root, dataDir });
  const { origin, cliToken } = locateService(project);
  const client = new Client({ name: 'project-browser-test', version: '1' });
  async function call(name, args = {}) {
    const result = await client.callTool({ name, arguments: args });
    assert(!result.isError, JSON.stringify(result.structuredContent));
    return result.structuredContent;
  }
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      requestInit: { headers: { Authorization: 'Bearer ' + cliToken } },
    }));
    const state = await call('wb_context_get');
    assert.equal(state.projectName, name);
    assert.equal(state.projectId, project.id);
    assert.equal(state.snapshot.packages[0].hash, report.html_sha256);
    const { events } = await call('wb_events_list', { kinds: ['review.changes'] });
    assert.equal(events.length, 1);
    const record = await call('wb_review_get', {
      reportId: events[0].id,
      expectedSha256: report.html_sha256,
    });
    assert.equal(record.bound, true);
    assert.equal(record.content.param_note, report.param_note);
  } finally {
    await client.close();
  }
}

async function scenario(edition) {
  const { ctx, page: p, dataDir, parent, bindPicker, close } = await projectBrowser();
  const root = join(parent, name);
  const other = join(parent, name + ' (1)');
  const errors = [], uploads = [], dialogs = [], opened = [];
  let app;
  const $ = (selector) => p.locator(selector);
  const click = (selector) => $(selector).click();
  const frame = p.frameLocator('#game-frame');
  async function checkToolbar(project) {
    const rail = project ? '#pj-bar-actions #pj-tool-options' : '.header-actions #pj-tool-options';
    assert.equal(await $('#co-references').count(), 1);
    assert.equal(await $('#co-input #co-references').count(), 0);
    assert(await $(rail + ' #co-references').isVisible());
    assert.equal(await $(rail + ' button:visible').count(), project ? 9 : 6);
    assert(await $(rail + ' button:visible').evaluateAll((controls) => controls.every(
      (button) => button.getAttribute('aria-label') && button.querySelector('svg.ui-icon'),
    )));
  }
  const brand = frame.getByText('试玩审批工作台', { exact: true });
  const button = frame.getByText('领取金币', { exact: true });
  const pj = async (id, value) => {
    const scope = await $('#pj-dialog').isVisible() ? '#pj-dialog ' : '';
    const extra = value ? '[data-value="' + value + '"]' : '';
    await $(scope + '[data-pj="' + id + '"]' + extra + ':visible').first().click();
    await p.waitForFunction(() => !document.getElementById('pj-dialog').hasAttribute('aria-busy'));
  };
  async function recent() {
    await click('#pj-project-tools [data-pj="recent"]');
    await $('#pj-dialog').waitFor();
  }
  async function bound(folder, count) {
    await checkToolbar(true);
    await click('#co-tab');
    await $('#co-online').waitFor();
    await p.waitForFunction((path) => document.getElementById('co-root').title === path, folder);
    assert.equal(await $('#pj-current').textContent(), name);
    assert((await $('#co-root').textContent()).startsWith(name));
    assert.equal(Number(await $('#co-record-count').textContent()), count);
    assert.equal(await $('#co-refs button').count(), 0);
    assert.equal(readdirSync(join(folder, '.workbench')).some((f) => f.startsWith('bind-')), false);
    // The same button must follow the binding across identically named projects.
    const prompts = dialogs.length;
    const [response] = await Promise.all([
      p.waitForResponse((r) => r.url().endsWith('/api/project/open-folder') && r.request().method() === 'POST'),
      click('#pj-open-folder'),
    ]);
    assert.deepEqual(response.request().postDataJSON(), { id: manifest(folder).id });
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(opened.at(-1), folder);
    assert.equal(dialogs.length, prompts);
    assert.equal(await $('#pj-dialog').isVisible(), false);
  }
  async function create(folder) {
    await pj('new');
    await $('#pj-name').fill(name);
    await pj('create');
    await brand.waitFor();
    await bound(folder, 0);
    await $('#co-develop').waitFor();
    assert.equal(await $('#codex-pane').getAttribute('data-mode'), 'write');
    assert.equal(await $('#co-mode').textContent(), '完全访问');
    assert.equal(await $('#co-messages .co-msg').count(), 0);
    assert.equal(await $('#co-records [data-event]').count(), 0);
    assert.deepEqual(readFileSync(join(folder, 'index.html')), starter);
    assert.equal(manifest(folder).versions[0].kind, 'starter');
    assert.equal(manifest(folder).versions[0].packages[0].sha256, sha(starter));
  }
  try {
    app = await startService({
      port: 0, dataDir, projectParents: [parent],
      openFolder: (folder) => { opened.push(folder); },
      cli: { version: 'fixture' }, processFactory: developer(root),
    });
    const old = app.store.event({ kind: 'review.changes', title: '示例旧记录', hash: sha(demo) });
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('dialog', (d) => { dialogs.push(d.message()); return d.accept(); });
    await ctx.route('https://**/*', (route) => {
      if (route.request().method() === 'POST') uploads.push('unexpected POST');
      return route.abort();
    });
    await p.goto(app.link(edition));
    await bindPicker();
    await p.waitForFunction(() => document.getElementById('co-root').textContent.includes('1 包'));
    await checkToolbar(false);
    assert.equal(await $('#co-record-count').textContent(), '1');
    await click('#project-menu');
    await create(root);
    await p.waitForFunction((title) => document.getElementById('co-root').textContent === title, name + ' · 开发中');
    await brand.evaluate((el) => Promise.all(el.ownerDocument.getAnimations().map((a) => a.finished)));
    await p.screenshot({ path: join(output, 'project-starter-' + edition + '.png') });
    await brand.evaluate((el) => { el.textContent = '已预览'; });
    await click('#co-entry');
    await brand.waitFor();
    assert.equal(await $('#pj-dialog').isVisible(), false);
    assert.equal(manifest(root).versions.length, 1);

    await click('#co-tab');
    const prompts = dialogs.length;
    await click('#co-develop');
    await $('#codex-pane[data-mode=write]').waitFor();
    assert.equal(await $('#co-text').evaluate((input) => input === document.activeElement), true);
    await $('#co-text').fill('创建一个领取金币的试玩');
    await click('#co-send');
    const card = $('#co-messages .co-msg[data-type=preview] .co-package');
    await card.locator('button:enabled').waitFor();
    assert.equal(dialogs.length, prompts);
    await button.waitFor();
    await card.getByText('v2', { exact: true }).waitFor();
    assert.equal(await card.count(), 1);
    assert.equal(await $('#co-latest, #co-play-latest, .co-head .co-package').count(), 0);
    assert.equal(await card.locator('button').textContent(), '▶ 重新试玩');
    assert.deepEqual(readFileSync(join(root, 'index.html')), generated);
    const doc = manifest(root);
    assert.equal(doc.versions.length, 2);
    const [first, build] = doc.versions;
    assert.equal(build.kind, 'detected');
    assert.equal(build.packages[0].sha256, sha(generated));
    assert.deepEqual(readFileSync(join(root, '.workbench', 'objects', first.packages[0].sha256)), starter);

    // Replaying the generated card first selects the recorded build, then
    // restarts that very same version instead of importing another copy.
    await click('#pj-switch');
    await pj('select', first.id);
    await pj('preview', first.packages[0].id);
    await brand.waitFor();
    for (const label of ['▶ 试玩', '▶ 重新试玩']) {
      await click('#co-tab');
      await card.getByRole('button', { name: label, exact: true }).click();
      await button.waitFor();
      assert.equal(await $('#pj-dialog').isVisible(), false);
      if (label === '▶ 试玩') await button.evaluate((el) => { el.textContent = '已试玩'; });
    }
    assert.equal(await card.count(), 1);
    assert.equal(manifest(root).versions.length, 2);

    await click('[data-work=packages]');
    await click('#ch-open');
    await $('#ch-dialog').waitFor();
    await click('#ch-close');
    await click('#pkg-check');
    await $('#pkg-scene-note').fill('点击领取，保留布局。');
    await $('#pkg-param-note').fill('请调整领取金币');
    await $('#pkg-reviewer').fill('离线联调');
    const [download] = await Promise.all([
      p.waitForEvent('download'),
      click('#pkg-approval [value=changes]'),
    ]);
    const report = readJSON(await download.path());
    assert.equal(report.html_sha256, sha(generated));
    await click('#co-tab');
    await click('#co-sync');
    await $('#co-sync[aria-busy]').waitFor({ state: 'hidden' });
    await click('[data-co-view=reviews]');
    await $('#co-records').getByText(report.param_note, { exact: false }).first().waitFor();
    await verifyMcp(root, dataDir, report);
    await p.screenshot({ path: join(output, 'project-' + edition + '.png') });
    await click('#pj-switch');
    await pj('activity');
    await $('#pj-page').getByText(report.param_note, { exact: false }).first().waitFor();
    await click('#pj-close');
    assert.deepEqual(readJSON(join(root, 'inbox', 'workbench.changes.json')), report);
    const [record] = manifest(root).records.filter((r) => r.kind === 'changes');
    assert.equal(record.packageId, build.packages[0].id);
    assert.equal(record.subject, sha(generated));
    assert.deepEqual(readJSON(join(root, '.workbench', 'objects', record.sha256)), report);

    // Identical project names and identical starter hashes must still isolate
    // cards, citations, permissions, annotations and approval records.
    await $('#co-records').getByRole('button', { name: '引用到对话' }).click();
    await $('#co-refs .co-feedback-chip').waitFor();
    await recent();
    await create(other);
    assert.notEqual(manifest(other).id, doc.id);
    assert.equal(await card.count(), 0);
    const note = '仅第二工程的批注';
    await click(edition === 'full' ? '[data-work=review]' : '#brush-button');
    await $('#note-text').fill(note);
    await click('#add-note');
    if (edition === 'lite') await click('#close-note');
    await click('#co-tab');
    await click('[data-co-view=reviews]');
    await $('#co-records').getByText(note, { exact: false }).first().waitFor();
    assert.equal(await $('#co-records [data-event]').count(), 1);
    await recent();
    await pj('resume', 'disk:' + doc.id);
    await button.waitFor();
    await bound(root, 1);
    assert.equal(await $('#co-mode').textContent(), '完全访问');
    await card.getByText('v2', { exact: true }).waitFor();
    await click('[data-co-view=reviews]');
    await $('#co-records').getByText(report.param_note, { exact: false }).first().waitFor();
    assert.equal(await $('#co-records').getByText(note, { exact: false }).count(), 0);
    assert.equal(manifest(other).records.some((r) => r.label === note), true);
    assert.deepEqual(readFileSync(join(other, 'index.html')), starter);
    assert.deepEqual(readFileSync(join(app.project.root, 'approval-demo.html')), demo);
    assert.deepEqual(app.store.list({ kinds: ['review.changes', 'review.annotation'] }).events.map((r) => r.id), [old.id]);
    assert.equal(app.store.threads().length, 0);
    assert.equal(app.store.hasBlob(sha(starter)), false);
    assert.equal(app.store.hasBlob(sha(generated)), false);
    assert.deepEqual(opened, [root, other, root]);
    assert.deepEqual(uploads, []);
    assert.deepEqual(errors, []);
    return {
      edition, browser: ctx.browser().version(), provider: 'controlled RPC fixture',
      project: true, isolatedProjects: 2, folderOpens: opened.length, versions: doc.versions.length,
      approvalSha256: report.html_sha256, recordBound: true, remotePosts: uploads.length,
    };
  } catch (error) {
    console.log(edition, errors, await $('#co-notice').textContent(), await $('#co-binding-help').textContent());
    await p.screenshot({ path: join(output, 'project-error-' + edition + '.png') });
    throw error;
  } finally {
    await app?.close();
    await close();
  }
}

const checks = [];
for (const edition of ['full', 'lite']) checks.push(await scenario(edition));
writeFileSync(join(output, 'projects.json'), JSON.stringify(checks, null, 2));
console.log(checks);
