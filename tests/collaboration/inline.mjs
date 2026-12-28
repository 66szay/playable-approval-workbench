// Exercise file:// against real loopback HTTP and WebSocket services. Replace
// only the external Windows confirmation and the fixed port in the fixture.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { projectBrowser } from './project-browser.mjs';

const out = resolve('evidence/inline-connection');
mkdirSync(out, { recursive:true });
const files = resolve(process.env.WB_TEST_HTML || 'distribution');
const app = process.env.WB_TEST_HTML ? join(files, 'app') : process.cwd();
const runtime = process.env.WB_TEST_HTML ? join(app, 'node.exe') : process.execPath;
const load = (path) => import(pathToFileURL(join(app, 'companion', path)));
const { startService } = await load('service.js');
const { launchOptions } = await load('browser-protocol.js');
async function scenario(edition) {
  const { page, ctx, parent, dataDir, bindPicker, close } = await projectBrowser();
  const name = '本页协同 ' + edition + ' 甲 & 乙';
  const root = join(parent, name);
  const file = 'playable-workbench' + (edition === 'lite' ? '-lite' : '') + '.html';
  const source = readFileSync(join(files, file), 'utf8');
  const reserve = createServer().listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const port = reserve.address().port;
  const origin = 'http://127.0.0.1:' + port;
  await new Promise((done) => reserve.close(done));
  const entry = join(parent, file);
  writeFileSync(entry, source.replaceAll('http://127.0.0.1:43127', origin));
  const url = pathToFileURL(entry).href;
  const errors = [], opened = [], protocols = new Set();
  let service, nativePickers = 0, extraPages = 0;
  const start = (challenge) => startService({
    port, challenge, browser:true, dataDir, cli:{ error:'No live model in this test' },
    projectParents: process.platform === 'win32' ? [] : [parent],
    pickProject() { nativePickers++; throw Error('Unexpected directory picker'); },
    openFolder(folder) { opened.push(folder); },
  });
  async function command(options) {
    const { stdout } = await promisify(execFile)(runtime, [
      join(app, 'companion/start.js'), ...options, '--data-dir', dataDir,
    ], {cwd:app, windowsHide:true, timeout:12000});
    assert(!stdout.includes('#pair='));
    return stdout;
  }
  const active = () => page.waitForFunction((path) => document.getElementById('co-root').title === path &&
    !document.getElementById('co-online').hidden, root);
  const button = page.locator('#co-offline .co-local-open');
  const phase = (name) => page.locator('#co-offline .co-local[data-phase=' + name + ']').waitFor();
  const reference = Buffer.from('<meta charset="windows-1252"><button onclick="this.textContent=42">Caf\xe9</button>', 'latin1');
  let referencePath;
  const check = async () => {
    await active();
    assert.equal(page.url(), url);
    assert.equal(extraPages, 0);
    assert.equal(nativePickers, 0);
    assert.deepEqual(errors, []);
    assert.equal(await page.locator('#pj-current').textContent(), name);
    assert(await page.evaluate(() => window.originalFrame === document.getElementById('game-frame') &&
      window.pickerCalls === 0 && document.getElementById('co-text').value === '协同草稿保留' &&
      document.getElementById('note-text').value === '未提交的意见' &&
      document.getElementById('game-frame').inert === window.priorPlayback &&
      !sessionStorage.getItem('workbench.v2.session')));
    assert.equal(await page.frameLocator('#game-frame').locator('.brand-mark').textContent(), '已完成第 7 步');
    assert(!readdirSync(join(root, '.workbench')).some((f) => f.endsWith('.request')));
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/api/project/open-folder')),
      page.click('#pj-open-folder'),
    ]);
    assert.deepEqual(await resp.json(), {ok:true});
    assert.equal(opened.at(-1), root);
    // The file:// page must reach the child service with its project token.
    // References are available before the model connects and survive restarts.
    await page.click('#co-references');
    await page.waitForSelector('#co-reference-library:not([inert])');
    await page.locator('.co-reference-item').filter({hasText:'离线保存.html'}).waitFor();
    await page.click('#co-reference-switch');
    await page.waitForSelector('#co-reference-library:not([inert])');
    await page.locator('#co-reference-open').waitFor();
    if (!referencePath) {
      assert.equal(await page.locator('.co-reference-item').count(), 0);
      await page.setInputFiles('#co-reference-files', {
        name: '原页参考.html', mimeType: 'text/html', buffer: reference,
      });
    }
    const location = page.locator('.co-reference-item .co-reference-info > small');
    const path = await location.textContent();
    referencePath ??= path;
    assert.equal(path, referencePath);
    assert.deepEqual(readFileSync(path), reference);
    const thumb = page.locator('.co-reference-cover img');
    await thumb.waitFor({timeout:35000});
    assert(await thumb.evaluate(async (image) => { await image.decode(); return image.naturalWidth > 0; }));
    await page.click('.co-reference-preview');
    const preview = page.frameLocator('#co-reference-viewer iframe').locator('button');
    assert.equal(await preview.textContent(), 'Café');
    // Wait for the host dialog to stop translating. Playwright checks the
    // inner button's layout but not the moving document that contains it.
    await page.locator('#co-reference-viewer').evaluate((d) =>
      Promise.allSettled(d.getAnimations().map((animation) => animation.finished)));
    await preview.click();
    assert.equal(await preview.textContent(), '42');
    await page.click('#co-reference-back');
    await page.click('#co-close');
    assert.equal(await page.inputValue('#co-text'), '协同草稿保留');
    assert(await page.evaluate(() => window.originalFrame === document.getElementById('game-frame')));
    assert.equal(await page.frameLocator('#game-frame').locator('.brand-mark').textContent(), '已完成第 7 步');
  };
  try {
    ctx.on('page', () => { extraPages++; });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => { errors.push(d.type()); return d.dismiss(); });
    await page.exposeFunction('allowLauncher', async (uri) => {
      try {
        assert.match(uri, /^playable-workbench:\/\/(?:(?:connect|restart)\/[a-f0-9]{64}|stop\/service)$/);
        assert(!protocols.has(uri));
        protocols.add(uri);
        // Simulate accepting the native confirmation. Only the isolated test
        // instance is stopped, including its project sockets and runtime lock.
        if (!uri.includes('://connect/')) {
          await service.close();
          service = null;
          if (uri === 'playable-workbench://stop/service') return;
        }
        const options = launchOptions(['protocol', uri.replace('://restart/', '://connect/')], {dataDir});
        assert(!options.includes('--open'));
        options[options.indexOf('--port') + 1] = String(port);
        if (service) await command(options);
        else service = await start(options[options.indexOf('--challenge') + 1]);
      } catch (error) {
        errors.push(error.message);
      }
    });
    await page.addInitScript(() => {
      window.navigation.addEventListener('navigate', (e) => {
        if (!e.destination.url.startsWith('playable-workbench:')) return;
        e.preventDefault();
        window.lastLaunch = window.allowLauncher(e.destination.url);
      });
    });
    if (edition === 'lite') service = await start();
    await page.goto(url);
    await bindPicker();
    await page.click('#project-new');
    await page.fill('#pj-name', name);
    await page.click('[data-pj="create"]:visible');
    const brand = page.frameLocator('#game-frame').locator('.brand-mark');
    await brand.waitFor();
    if (edition === 'lite') await page.click('#brush-button');
    await page.fill('#note-text', '本页连接前的已记批注');
    await page.click('#add-note');
    await page.fill('#note-text', '只存本机的意见');
    await page.click('#draft-note');
    await page.locator('#pkg-drafts').waitFor({ state: 'attached' });
    await page.waitForFunction(() => !document.getElementById('pkg-drafts').hidden);
    if (edition === 'lite') await page.click('#close-note');
    await page.click('#co-tab');
    await phase(service ? 'running' : 'offline');
    await brand.evaluate((el) => { el.textContent = '已完成第 7 步'; });
    await page.evaluate(() => {
      window.originalFrame = document.getElementById('game-frame');
      window.priorPlayback = window.originalFrame.inert;
      window.pickerCalls = 0;
      window.showDirectoryPicker = () => { window.pickerCalls++; throw Error('Unexpected picker'); };
      document.getElementById('co-text').value = '协同草稿保留';
      document.getElementById('note-text').value = '未提交的意见';
    });
    // Project references never need a service, even when a launcher is running.
    await page.click('[data-work=params]');
    await page.click('#pj-resource-tools #co-references');
    await page.locator('#co-reference-library:not([inert])').waitFor();
    assert.equal(await page.locator('#co-dialog .co-local-open').count(), 0);
    await page.setInputFiles('#co-reference-files', {
      name: '离线保存.html', mimeType: 'text/html', buffer: reference,
    });
    await page.locator('.co-reference-item').filter({hasText:'离线保存.html'}).waitFor();
    assert.equal(protocols.size, 0);
    assert.equal(await page.locator('body').getAttribute('data-workspace'), 'params');
    await page.click('#co-close');
    await page.click('#co-tab');
    await button.click();
    await check();
    await page.waitForFunction(() => document.getElementById('co-records').textContent.includes('本页连接前的已记批注'));
    assert.equal(await page.locator('#co-records [data-group=draft] [data-local-draft]').count(), 1);
    assert.equal(await page.locator('#co-records [data-event]').count(), 1);
    assert.doesNotMatch(await page.locator('#co-records [data-event]').innerText(), /只存本机的意见/);
    const projectPath = join(parent, name, '.workbench');
    const records = JSON.parse(readFileSync(join(projectPath, 'project.json'), 'utf8')).records;
    for (const record of records.filter((r) => r.kind === 'session'))
      assert.doesNotMatch(readFileSync(join(projectPath, 'objects', record.sha256), 'utf8'), /只存本机的意见/);
    assert.equal(await page.locator('#pj-state[data-error]').count(), 0);
    await page.screenshot({ path:join(out, edition + '-connected.png') });
    await page.locator('#co-text').press('Control+Alt+x');
    await page.click('#co-service');
    const dialog = page.locator('#co-dialog');
    await dialog.locator('.co-local-stop').waitFor();
    await dialog.locator('.co-local-restart').waitFor();
    await page.keyboard.press('Control+Alt+r');
    await page.click('#co-close');
    await page.locator('#co-service').focus();
    for (const flag of ['repeat', 'isComposing'])
      await page.dispatchEvent('#co-service', 'keydown', {
        key:'x', code:'KeyX', ctrlKey:true, altKey:true, [flag]:true,
      });
    assert.equal(protocols.size, 1, 'editing, modal, repeated and composing keys must be ignored');

    // Exercise the shortcuts and the same actions from the online service menu.
    async function control(action, key) {
      if (edition === 'full') {
        await page.locator('#co-service').press('Control+Alt+' + key);
      } else {
        await page.click('#co-service');
        await dialog.locator('.co-local-' + action).click();
      }
    }
    const prior = service;
    await Promise.all([
      page.waitForResponse((r) => r.url() === origin + '/api/pair' && r.request().method() === 'POST' && r.ok()),
      control('restart', 'r'),
    ]);
    assert.notEqual(service, prior);
    assert.match([...protocols].at(-1), /^playable-workbench:\/\/restart\/[a-f0-9]{64}$/);
    await check();
    await control('stop', 'x');
    await phase('offline');
    await page.evaluate(() => window.lastLaunch);
    assert.equal(service, null);
    assert.equal([...protocols].at(-1), 'playable-workbench://stop/service');
    await button.click();
    await check();
    assert.equal(protocols.size,4);
    // Breaking the service connection must not interrupt a local preview.
    await page.click('#co-references');
    await page.locator('.co-reference-item').filter({hasText:'离线保存.html'}).locator('.co-reference-preview').click();
    const independent = page.frameLocator('#co-reference-viewer iframe').locator('button');
    assert.equal(await independent.textContent(), 'Café');
    await service.close();
    await page.locator('#co-reference-switch').waitFor({state:'hidden'});
    assert.equal(await independent.textContent(), 'Café');
    await page.click('#co-reference-back');
    await page.locator('#co-reference-library:not([inert])').waitFor();
    assert.equal(await page.locator('#co-reference-apply').isVisible(), false);
    await page.click('#co-close');
    service = await start();
    const code = (await command(['--browser', '--port', String(port)])).match(/^[a-f0-9]{64}$/m)?.[0];
    assert(code);
    await page.locator('#co-offline .co-local-help').click();
    await page.getByLabel('一次性连接码').fill(code);
    await page.getByRole('button', {name:'用连接码连接'}).click();
    await check();
    assert.equal(opened.length, 4);
    return {edition, browser:ctx.browser()?.version(), start:edition==='lite'?'warm':'cold',
      filePage:true, sameFrame:true, draftsRetained:true, offlineNote:true, extraPages, nativePickers,
      pickerCalls:0, reconnect:true, manualCode:true, folderOpens:opened.length, referencesRetained:true,
      stopAndRestart:edition==='full'?'shortcuts':'service menu', errors};
  } catch (e) {
    console.error(edition,errors,await page.locator('#pj-state').textContent(),
      await page.locator('#co-records').textContent(),await page.locator('#co-binding-help').textContent(),
      await page.locator('#co-offline .co-local-hint').textContent(),await page.locator('#co-notice').textContent());
    await page.screenshot({path:join(out,edition+'-error.png')});
    throw e;
  } finally {
    await service?.close();
    await close();
  }
}
const results = [];
for (const edition of ['full','lite']) {
  results.push(await scenario(edition));
  console.log(results.at(-1));
}
writeFileSync(join(out,'inline.json'), JSON.stringify(results,null,2));
