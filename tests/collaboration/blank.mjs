import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { startService } from '../../companion/service.js';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
mkdirSync('evidence/collaboration', { recursive: true });
try {
  for (const full of [false, true]) for (const edition of ['full', 'lite']) {
    const mode = full ? 'danger-full-access' : 'workspace-write';
    const policy = full ? 'never' : 'on-request';
    const dataDir = mkdtempSync(join(tmpdir(), 'wb-empty-'));
    const project = join(dataDir, 'empty');
    let turns = 0;
    mkdirSync(join(project, '.workbench'), {recursive:true});
    writeFileSync(join(project, '.workbench', 'project.json'), '{}');
    if (edition === 'lite') writeFileSync(join(project, 'index.html'), '<html>blank</html>');
    const app = await startService({ port: 0, dataDir, project, cli: { version: 'fixture' },
      processFactory: cfg => ({
        initialize: async () => ({}), close: async () => {},
        async request(method, params) {
          if (method === 'account/read') return { requiresOpenaiAuth:false };
          if (method === 'thread/start') {
            assert.equal(params.cwd, project);
            assert.equal(params.sandbox, mode);
            assert.equal(params.approvalPolicy, policy);
            assert.match(params.developerInstructions, /index.html/);
            return {cwd:project, sandbox:{type:full ? 'dangerFullAccess' : 'workspaceWrite'}, approvalsReviewer:'user',
              approvalPolicy:policy, thread:{id:'empty-thread'}, model:'fixture'};
          }
          if (method === 'turn/start') {
            assert.equal(params.approvalPolicy, policy);
            const name = ++turns === 1 ? 'First' : 'Second';
            writeFileSync(join(project, 'index.html'), '<html><body>' + name + ' HTML</body></html>');
            const turn = {id:name.toLowerCase(), status:'completed'};
            cfg.onEvent('turn/completed', {turn,threadId:'empty-thread'});
            return {turn};
          }
          throw Error(method);
        }
      }) });
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    page.setDefaultTimeout(6000);
    const prompts = [];
    page.on('dialog', d => { prompts.push(d.message()); return d.accept(); });
    try {
      await page.addInitScript(() => { window.showDirectoryPicker = () => navigator.storage.getDirectory(); });
      await page.goto(app.link(edition));
      await page.click('#co-tab');
      await page.click('#co-agent');
      await page.waitForSelector('.co-choice');
      await page.screenshot({path:'evidence/collaboration/new-'+edition+'.png'});
      assert.throws(() => app.chat.select({mode:'workspace-write'}));
      assert.throws(() => app.chat.select({mode:'danger-full-access',confirmWrite:true}));
      assert.ok(await page.isVisible('#co-dialog #co-model'));
      await page.click(`.co-choice[data-mode="${mode}"]`);
      await page.waitForSelector('#co-dialog', { state: 'hidden' });
      await page.waitForSelector('#codex-pane[data-mode=write]');
      assert.equal(app.chat.mode, mode);
      if (!full) assert(prompts.some((text) => text.includes(project)));
      assert.ok(!app.store.get('snapshot'));
      assert.ok(app.chat.mayEdit());
      await page.screenshot({path:'evidence/collaboration/write-'+edition+'.png'});
      await page.fill('#co-text','创建一个 HTML 试玩');
      await page.click('#co-send');
      await page.waitForSelector('#co-messages .co-msg');
      await page.waitForSelector('.co-package button:enabled');
      await page.frameLocator('#game-frame').getByText('First HTML').waitFor();
      await page.click('#co-tab');
      // Only an empty standalone workspace follows a new AI card. A running
      // game remains at its current state until the reviewer asks to switch.
      const firstFrame = await page.locator('#game-frame').elementHandle();
      await page.frameLocator('#game-frame').locator('body').evaluate(el => el.textContent = 'In review');
      let autoLoads = 0;
      page.on('request', r => { if (r.url().endsWith('/api/preview')) autoLoads++; });
      await page.fill('#co-text','再生成一个版本');
      await page.click('#co-send');
      await page.locator('.co-package button:enabled').nth(1).waitFor();
      assert.equal(autoLoads, 0);
      assert(await firstFrame.evaluate(el => el === document.getElementById('game-frame')));
      await page.frameLocator('#game-frame').getByText('In review').waitFor();
      await page.click('#co-entry');
      await page.frameLocator('#game-frame').getByText('Second HTML').waitFor();
      // Standalone preview cards can still replay the original output twice.
      await page.click('#co-tab');
      await page.click('.co-package button');
      await page.frameLocator('#game-frame').getByText('First HTML').waitFor();
      assert.equal(await page.isVisible('#pj-dialog'), false);
      await page.frameLocator('#game-frame').locator('body').evaluate(el => el.textContent = 'Played');
      await page.click('#co-tab');
      await page.click('.co-package button');
      await page.frameLocator('#game-frame').getByText('First HTML').waitFor();
      assert.equal(await page.isVisible('#pj-dialog'), false);
      await page.click('#co-tab');
      await page.click('#co-agent');
      await page.click('.co-choice[data-mode=read-only]');
      await page.waitForSelector('#codex-pane[data-mode=read]');
      assert.equal(app.chat.mode, 'read-only');
      // OPFS cannot prove that it is the folder served above. Keep its local
      // preview but drop the other project's cards, permissions and history.
      await page.click('#project-menu');
      await page.click('[data-pj=convert]');
      await page.fill('#pj-name','卡片直达');
      await page.click('[data-pj=create]');
      await page.waitForSelector('#pj-dialog', {state:'hidden'});
      await page.click('#co-tab');
      await page.waitForSelector('#co-bind');
      assert.equal(await page.textContent('#co-binding-name'), '卡片直达');
      assert.equal(await page.isVisible('#co-online'), false);
      assert.equal(await page.locator('.co-package').count(), 0);
      assert.equal(await page.textContent('#co-root'), '');
      await page.frameLocator('#game-frame').getByText('First HTML').waitFor();
      console.log(edition,mode,'passed');
    } finally {
      await page.close();
      await app.close();
      rmSync(dataDir,{recursive:true,force:true,maxRetries:5});
    }
  }
} finally { await browser.close(); }
