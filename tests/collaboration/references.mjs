// Optional CLI arguments add HTML fixtures. Keep their source out of the evidence.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { chromium } from 'playwright-core';
import { sha } from '../../companion/common.js';
import { startService } from '../../companion/service.js';

const out = 'evidence/references';
mkdirSync(out, { recursive: true });
const html = [
  {
    name: '积分挑战.html',
    mimeType: 'text/html',
    buffer: Buffer.from(
      '<!doctype html><meta charset="windows-1252"><title>Café</title><script>window.__referenceRan = true</script>',
      'latin1',
    ),
  },
  ...process.argv.slice(2).map((path) => ({
    name: basename(path),
    mimeType: 'text/html',
    buffer: readFileSync(path),
  })),
];
const image = {
  name: '道具.png',
  mimeType: 'image/png',
  buffer: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
};
const digest = (path) => sha(readFileSync(path));
const originals = html.map((file) => sha(file.buffer));
const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function scenario(edition) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'wb-references-')));
  const parent = join(root, '本地作品');
  mkdirSync(parent);
  const errors = [],
    turns = [];
  let opened,
    uploads = 0;
  const service = await startService({
    port: 0,
    dataDir: join(root, 'service'),
    pickReferenceDirectory: async () => parent,
    openFolder: async (folder) => { opened = folder; },
    cli: { version: 'fixture' },
    processFactory: ({ cwd, onEvent }) => ({
      async initialize() {},
      async close() {},
      async request(method, params) {
        if (method === 'account/read') return { requiresOpenaiAuth: false };
        if (method === 'thread/start')
          return {
            cwd,
            sandbox: { type: 'readOnly' },
            approvalPolicy: 'on-request',
            approvalsReviewer: 'user',
            thread: { id: 'references-test' },
            model: 'test',
          };
        if (method !== 'turn/start') throw Error(method);
        turns.push(params.input);
        const turn = { id: 'turn' + turns.length, status: 'completed' };
        onEvent('turn/completed', { threadId: params.threadId, turn });
        return { turn };
      },
    }),
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(15000);
  const $ = (s) => page.locator(s);
  const rows = $('#co-reference-list .co-reference-item');
  const row = (file) => rows.filter({ hasText: file.name });
  const screenshot = (key) =>
    page.screenshot({ path: join(out, key + '-' + edition + '.png'), animations: 'disabled' });
  async function send(text = '') {
    await $('#co-text').fill(text);
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.url().endsWith('/api/chat/send')),
      $('#co-send').click(),
    ]);
    assert.equal(response.status(), 200);
    await $('#co-send:not([aria-busy])').waitFor();
    return response.request().postDataJSON();
  }
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (r.url().includes('/api/references/upload')) uploads++;
  });
  try {
    await page.route('https://**/*', (route) => route.abort());
    await page.goto(service.link(edition));
    await $('#co-online').waitFor();
    await page.frameLocator('#game-frame').locator('#collect').waitFor();
    await $('#co-files').setInputFiles(html);
    await $('#co-attachments .co-attachment-open').first().click();
    const source = $('.co-attachment-preview pre');
    assert.equal(await source.textContent(), html[0].buffer.toString('latin1'));
    await $('#co-close').click();
    await send('对比 HTML 里的引导。');
    const attachments = JSON.parse(turns[0][0].text.split('\n').at(-1)).files;
    assert.deepEqual(attachments.map((file) => digest(file.path)), originals);
    const encodings = [];
    for (const [i, file] of html.entries()) {
      await $('.co-attachment-history .co-attachment-open').nth(i).click();
      await source.waitFor();
      assert.equal(await source.locator('*').count(), 0);
      encodings.push((await $('.co-attachment-preview small').textContent()).split(' · ')[1]);
      if (!i) assert.equal(await source.textContent(), file.buffer.toString('latin1'));
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        $('.co-attachment-download').click(),
      ]);
      assert.equal(digest(await download.path()), originals[i]);
      await $('#co-close').click();
    }
    assert.equal(encodings[0].toLowerCase(), 'windows-1252');
    assert.equal(await page.evaluate(() => window.__referenceRan), undefined);

    // Save originals through the service, then explicitly leave the PNG out of this turn.
    await $('#co-references').click();
    await $('#co-reference-pick').click();
    const directory = $('#co-reference-directory').filter({ hasText: parent });
    await directory.waitFor();
    await $('#co-reference-open').click();
    await $('#co-reference-open:not([aria-busy])').waitFor();
    assert.equal(dirname(opened), parent);
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), $('#co-reference-upload').click()]);
    await picker.setFiles([...html, image]);
    await rows.nth(html.length).waitFor();
    assert.equal(await rows.locator('input:checked').count(), html.length + 1);
    await row(image).getByRole('checkbox').uncheck();
    await screenshot('library');
    await $('#co-reference-apply').click();
    await $('#co-reference-draft').waitFor();
    const body = await send('请参考所选作品。');
    assert.equal(body.referenceIds.length, html.length);
    assert(!body.referencePaths && !body.files?.length);
    await $('#co-reference-draft').waitFor({ state: 'hidden' });
    const history = $('#co-messages .co-reference-history');
    await history.locator('summary').click();
    assert.equal(turns[1].length, 1);
    const paths = JSON.parse(turns[1][0].text.split('\n').at(-1)).referencePaths;
    assert.deepEqual(paths.map(digest).sort(), [...originals].sort());
    assert(paths.every((path) => dirname(path) === opened));
    assert.deepEqual(service.chat.state().messages.find((m) => m.referencePaths?.length).referencePaths, paths);
    assert.equal(await history.locator('pre').innerText(), paths.join('\n'));
    await page.frameLocator('#game-frame').locator('#collect').waitFor();
    await history.scrollIntoViewIfNeeded();
    await screenshot('sent');

    // The workspace captures drops before the dialog. A mixed batch must reach the library
    // without loading a different playable, and a rejected member must not abort the batch.
    await $('#co-references').click();
    await directory.waitFor();
    await $('#co-reference-upload').evaluate((target) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['<title>参考场景</title>'], '场景.html', { type: 'text/html' }));
      dataTransfer.items.add(new File(['ignored'], '跳过.tmp'));
      dataTransfer.items.add(new File(['{"fps":30}'], '角色动作.json', { type: 'application/json' }));
      for (const type of ['dragover', 'drop'])
        target.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    });
    await $('#co-dialog-error').filter({ hasText: '跳过.tmp' }).waitFor();
    const count = html.length + 3;
    assert.equal(await rows.count(), count);
    assert.equal(readFileSync(join(opened, '场景.html'), 'utf8'), '<title>参考场景</title>');
    assert.equal(readFileSync(join(opened, '角色动作.json'), 'utf8'), '{"fps":30}');
    assert(!existsSync(join(opened, '跳过.tmp')));
    await screenshot('drop');
    await $('#co-close').click();
    await $('#co-reference-draft').waitFor({ state: 'hidden' });
    await page.frameLocator('#game-frame').locator('#collect').waitFor();

    // New page, same project. Reuse only the PNG without resending its bytes or typing text.
    await page.reload();
    await $('#co-references').click();
    await directory.waitFor();
    await rows.nth(count - 1).waitFor();
    assert.equal(await rows.locator('input:checked').count(), 0);
    await $('#co-reference-search').fill(image.name);
    await row(html[0]).waitFor({ state: 'hidden' });
    await row(image).getByRole('checkbox').check();
    await $('#co-reference-apply').click();
    await send();
    const reused = JSON.parse(turns[2][0].text.split('\n').at(-1)).referencePaths;
    assert.deepEqual(reused.map(digest), [sha(image.buffer)]);
    assert.equal(turns[2].length, 1);
    assert.equal(uploads, count);
    await send('下一条不附参考。');
    assert(!turns[3][0].text.includes('referencePaths'));
    assert.doesNotMatch(JSON.stringify([turns, service.chat.state().messages]), /__referenceRan|iVBORw0KGgo/);

    await $('#co-references').click();
    page.once('dialog', (dialog) => dialog.accept());
    await row(image).locator('.co-reference-remove').click();
    await row(image).waitFor({ state: 'detached' });
    assert.equal(await rows.count(), count - 1);
    assert.equal(digest(reused[0]), sha(image.buffer));

    // Mixing a legacy path and a browser original should require no file
    // transfer until send, and the service must receive only its own IDs.
    await row(html[0]).getByRole('checkbox').check();
    await $('#co-reference-switch').click();
    await $('#co-reference-library:not([inert])').waitFor();
    assert.equal(await rows.count(), 0);
    await $('#co-reference-files').setInputFiles(image);
    await row(image).waitFor();
    await $('#co-reference-apply').click();
    await $('#co-reference-draft').waitFor();
    assert.equal(uploads, count);
    const mixed = await send('对照本地图片和已存试玩。');
    assert.equal(uploads, count + 1);
    assert.equal(mixed.referenceIds.length, 2);
    assert(!mixed.referenceIds.some((id) => id.startsWith('local-')));
    const sent = JSON.parse(turns[4][0].text.split('\n').at(-1)).referencePaths;
    assert.deepEqual(sent.map(digest), [originals[0], sha(image.buffer)]);
    assert.deepEqual(errors, []);
    return { edition, originals, encodings, uploads, reused: reused.length, errors };
  } finally {
    await page.close();
    await service.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

try {
  const results = [];
  for (const edition of ['full', 'lite']) {
    results.push(await scenario(edition));
    console.log(edition, 'chat HTML and references passed');
  }
  writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}
