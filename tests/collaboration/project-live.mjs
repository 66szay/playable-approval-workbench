// Optional real-model check. Only disposable, synthetic projects are opened.
// The random value must travel from the file to the new HTML through Codex.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startService } from '../../companion/service.js';
import { CodexProcess } from '../../companion/codex-process.js';
import { sha } from '../../companion/common.js';
import { projectBrowser } from './project-browser.mjs';

assert(process.argv.includes('--live'), '真实模型测试会使用本机额度。需要显式传入 --live');
const out = 'evidence/project-binding';
mkdirSync(out, { recursive: true });
const { page, parent, dataDir, bindPicker, close } = await projectBrowser();
const name = '协同读写验收';
const first = join(parent, name);
const current = join(parent, name + ' (1)');
const entry = join(current, 'index.html');
const starter = readFileSync('distribution/blank-project.html');
const nonce = 'WB-' + randomUUID();
const report = {};
let app, finished;
class Probe extends CodexProcess {
  async request(method, params, timeout) {
    if (method === 'thread/start') {
      assert.equal(this.cwd, current);
      assert.equal(params.cwd, current);
      assert.equal(params.sandbox, 'workspace-write');
      params = { ...params, ephemeral: true };
    }
    if (method === 'turn/start') assert.equal(this.cwd, current);
    const result = await super.request(method, params, timeout);
    if (method === 'thread/start') {
      assert.equal(result.cwd, current);
      assert.equal(result.sandbox.type, 'workspaceWrite');
      Object.assign(report, { actualCwd: result.cwd, model: result.model, sandbox: result.sandbox.type });
    }
    return result;
  }
}
try {
  app = await startService({
    browser: true, dataDir, projectParents: [parent], port: 0,
    processFactory: (cfg) => new Probe({
      ...cfg, onEvent(method, data) {
        if (method === 'turn/completed') finished = data.turn.status;
        cfg.onEvent(method, data);
      },
    }),
  });
  const sample = join(app.project.root, 'approval-demo.html');
  const originalDemo = sha(readFileSync(sample));
  const click = (s) => page.locator(s).click();
  page.on('dialog', (d) => d.message().includes(current) ? d.accept() : d.dismiss());
  await page.goto(app.link());
  await bindPicker();
  for (const root of [first, current]) {
    await click('#project-new');
    await page.fill('#pj-name', name);
    await click('[data-pj=create]');
    await page.frameLocator('#game-frame').locator('.brand-mark').waitFor();
    await click('#co-tab');
    await page.locator('#co-develop').waitFor();
    assert.equal(await page.locator('#co-root').getAttribute('title'), root);
    assert.deepEqual(readFileSync(join(root, 'index.html')), starter);
    writeFileSync(join(root, 'probe.txt'), root === first ? 'other' : nonce, { flag: 'wx' });
    if (root === first) {
      await click('#pj-switch');
      await click('#pj-dialog [data-pj=settings]');
      await click('#pj-dialog [data-pj=leave]');
    }
  }
  await page.locator('#co-connection[data-ok=true]').waitFor({ timeout: 35000 });
  await click('#co-agent');
  await click('.co-choice[data-mode=workspace-write]');
  await page.locator('#co-dialog').waitFor({ state: 'hidden' });
  await page.locator('#codex-pane[data-mode=write]').waitFor();
  await page.fill('#co-text', '这是一次临时空工程读写验收。只在当前工作目录里操作。用脚本读取 probe.txt 的一行纯文本，然后把 index.html 内 h1 的文字替换为这行原文，其他内容保持不变。请实际写入文件，勿联网、勿启动浏览器、勿使用 computer-use、勿修改其他文件。完成后简短确认。');
  await click('#co-send');
  const deadline = Date.now() + 150000;
  while (!finished && Date.now() < deadline) {
    if (await page.locator('#co-attention').isVisible()) throw Error('需要额外权限，停止测试');
    if (await page.locator('#co-notice:visible').count()) console.log(await page.locator('#co-notice').innerText());
    await page.waitForTimeout(1000);
  }
  assert.equal(finished, 'completed');
  const html = readFileSync(entry, 'utf8');
  assert(html.includes(nonce));
  assert.deepEqual(readFileSync(join(first, 'index.html')), starter);
  assert.equal(sha(readFileSync(sample)), originalDemo);
  await page.frameLocator('#game-frame').locator('h1').filter({ hasText: nonce }).waitFor();
  const doc = JSON.parse(readFileSync(join(current, '.workbench/project.json')));
  assert.equal(doc.versions.length, 2);
  assert.equal(doc.versions[1].packages[0].sha256, sha(html));
  await page.waitForTimeout(2000);
  await page.screenshot({ path: join(out, 'codex-write.png') });
  Object.assign(report, {
    status: 'passed', cli: app.chat.cli.version, live: true, temporaryProject: true,
    readVerified: true, previewVerified: true, sameNameSiblingUnchanged: true,
    demoUnchanged: true, versions: doc.versions.length, entrySha256: sha(html),
  });
  writeFileSync(join(out, 'codex-write.json'), JSON.stringify(report, null, 2));
  console.log(report);
} catch (error) {
  console.log(report, await page.locator('#co-help').textContent(), await page.locator('#co-messages').innerText());
  await page.screenshot({ path: join(out, 'codex-write-error.png') });
  throw error;
} finally {
  await app?.close();
  await close();
}
