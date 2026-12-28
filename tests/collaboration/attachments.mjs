// Chrome supplies the real PNG and video. Only the Codex RPC is simulated.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startService } from '../../companion/service.js';
import { sha } from '../../companion/common.js';

const out = 'evidence/feedback';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function fixture(page) {
  return page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 448;
    canvas.height = 252;
    const g = canvas.getContext('2d');
    function draw(i) {
      g.fillStyle = '#e1f4f0';
      g.fillRect(0, 0, 448, 252);
      g.fillStyle = '#173d4a';
      g.font = 'bold 28px sans-serif';
      g.textAlign = 'center';
      g.fillText('本轮积分  ' + 2 * i, 224, 70);
      g.fillStyle = '#b5ddd8';
      g.fillRect(72, 107, 304, 12);
      g.fillStyle = '#02796e';
      g.fillRect(72, 107, Math.ceil(((i + 1) * 304) / 24), 12);
      g.beginPath();
      g.roundRect(130, 158, 188, 57, 12);
      g.fill();
      g.font = 'bold 22px sans-serif';
      g.fillStyle = 'white';
      g.fillText('领取积分', 224, 194);
    }
    draw(9);
    const png = canvas.toDataURL();
    const stream = canvas.captureStream(15);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    const chunks = [];
    recorder.ondataavailable = (e) => chunks.push(e.data);
    const stopped = new Promise((resolve) => {
      recorder.onstop = resolve;
    });
    recorder.start();
    for (let i = 0; i < 24; i++) {
      draw(i);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    const webm = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(new Blob(chunks, { type: 'video/webm' }));
    });
    return { png, webm };
  });
}

async function scenario(edition) {
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-media-'));
  const errors = [],
    turns = [],
    uploads = [];
  const service = await startService({
    port: 0,
    dataDir,
    cli: { version: 'fixture' },
    processFactory: ({ cwd, onEvent }) => ({
      async initialize() {},
      async close() {},
      async request(method, params) {
        if (method === 'account/read') return { requiresOpenaiAuth: false };
        if (method === 'thread/start' || method === 'thread/resume')
          return {
            cwd,
            sandbox: { type: 'readOnly' },
            approvalPolicy: 'on-request',
            approvalsReviewer: 'user',
            thread: { id: 'ref-test' },
            model: 'test',
          };
        if (method === 'turn/start') {
          turns.push(params.input);
          const turn = { id: 'turn' + turns.length, status: 'completed' };
          onEvent('turn/completed', { threadId: params.threadId, turn });
          return { turn };
        }
        throw Error(method);
      },
    }),
  });
  const p = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  p.setDefaultTimeout(13000);
  const $ = (s) => p.locator(s),
    click = (s) => $(s).click();
  const snap = (tag) =>
    p.screenshot({ path: join(out, tag + '-' + edition + '.png'), animations: 'disabled' });
  p.on('pageerror', (err) => errors.push(err.message));
  p.on('request', (r) => {
    if (r.url().includes('/api/chat/upload/')) uploads.push(new URL(r.url()));
  });
  try {
    await p.route('https://**/*', (route) => route.abort());
    await p.goto(service.link(edition));
    await $('#co-online').waitFor();
    await p.frameLocator('#game-frame').locator('#collect').waitFor();
    await p.evaluate(() => (document.documentElement.dataset.theme = 'paper'));
    const { png, webm } = await fixture(p);
    const html =
      '<!doctype html><title>积分示例</title><button>领取积分</button><script>window.__shouldNotRun = true;</script>';
    const files = [
      Buffer.from(png.split(',')[1], 'base64'),
      Buffer.from(html),
      Buffer.from(webm.split(',')[1], 'base64'),
    ];
    await p.evaluate(
      async ({ png, html }) => {
        const input = document.querySelector('#co-text');
        const clipboardData = new DataTransfer();
        clipboardData.items.add(
          new File([await (await fetch(png)).blob()], '按钮参考.png', { type: 'image/png' }),
        );
        input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([html], '积分示例.html', { type: 'text/html' }));
        input.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
      },
      { png, html },
    );
    const [picker] = await Promise.all([p.waitForEvent('filechooser'), click('#co-attach')]);
    await picker.setFiles({ name: '领取演示.webm', mimeType: 'video/webm', buffer: files[2] });
    await $('#co-attachments [data-kind=video] img').waitFor();
    assert.equal(await $('#co-attachments .co-attachment').count(), 3);
    assert.equal(uploads.length, 0);
    await click('#co-attachments [data-kind=html] .co-attachment-open');
    assert.equal(await $('.co-attachment-preview pre').innerText(), html);
    assert(!(await p.evaluate(() => window.__shouldNotRun)));
    await click('#co-close');
    assert.equal(await p.frameLocator('#game-frame').locator('#score').textContent(), '0');
    await click(edition === 'full' ? '[data-work=review]' : '#brush-button');
    await $('#note-text').fill('保留计分，参考附件优化布局。');
    await click('#add-note');
    if (edition === 'lite') await click('#close-note');
    await click('#co-tab');
    await $('#co-images-hint').waitFor();
    await $('#co-text').fill('参考图片、HTML 和视频里的领取动效，给出修改建议。');
    await snap('files-draft');
    await click('#co-send');
    await $('.co-attachment-history').waitFor();
    assert.deepEqual(uploads.map((url) => url.pathname.split('/').pop()), ['image', 'html', 'video']);
    const tabId = uploads[0].searchParams.get('tabId');
    assert(tabId && uploads.every((url) => url.searchParams.get('tabId') === tabId));
    assert.equal(turns.length, 1);
    const parts = turns[0],
      refs = JSON.parse(parts[0].text.split('\n').at(-1));
    assert.equal(parts.length, 4);
    assert.equal(refs.reviews[0].imageIndex, 1);
    assert.deepEqual(
      refs.files.map((f) => f.imageIndex),
      [2, undefined, 3],
    );
    assert.deepEqual(
      refs.files.map((f) => sha(readFileSync(f.path))),
      files.map(sha),
    );
    assert(!parts[0].text.includes('data:image/'));
    assert(parts.slice(1).every((p) => p.type === 'image'));
    writeFileSync(
      join(out, '视频时间点预览-' + edition + '.jpg'),
      Buffer.from(parts[3].url.split(',')[1], 'base64'),
    );
    assert(!JSON.stringify(service.chat.state().messages).includes('base64,'));
    await $('#co-attachments').waitFor({ state: 'hidden' });
    await $('#co-messages .co-feedback-image img[src]').waitFor();
    await $('.co-attachment-history [data-kind=video] img').waitFor();
    await $('.co-attachment-history [data-kind=image] img').waitFor();
    assert.equal(await $('.co-attachment-history [data-kind=html] img').count(), 0);
    await p.setViewportSize({ width: 1440, height: 1160 });
    await p.evaluate(() =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    await p.waitForTimeout(250);
    await p.evaluate(() => {
      const el = document.getElementById('co-stream');
      el.scrollTop = el.scrollHeight;
    });
    await snap('files-sent');
    for (const [i, type] of ['image', 'html', 'video'].entries()) {
      await click('.co-attachment-history [data-kind=' + type + '] .co-attachment-open');
      const item = $('.co-attachment-preview ' + ['img', 'pre', 'video'][i]);
      await item.waitFor();
      if (type === 'video') {
        await p.waitForFunction(
          () => document.querySelector('.co-attachment-preview video').videoWidth === 448,
        );
        await snap('video');
      }
      if (type === 'html') assert.equal(await item.innerText(), html);
      const [download] = await Promise.all([p.waitForEvent('download'), click('.co-attachment-download')]);
      assert.deepEqual(readFileSync(await download.path()), files[i]);
      await click('#co-close');
    }
    await $('#co-files').setInputFiles({ name: '仅参考.html', mimeType: 'text/html', buffer: files[1] });
    await click('#co-send');
    await p.waitForFunction(() => document.querySelectorAll('.co-attachment-history').length === 2);
    assert.equal(turns[1].length, 1);
    assert.equal(JSON.parse(turns[1][0].text.split('\n').at(-1)).files[0].name, '仅参考.html');
    assert.deepEqual(errors, []);
    return {
      edition,
      imports: ['paste', 'drop', 'picker'],
      originals: files.map(sha),
      mixedImageCount: 3,
      htmlAsSource: true,
      downloads: 3,
      errors,
    };
  } catch (e) {
    console.log(
      edition,
      errors,
      await $('#co-notice').textContent(),
      await $('#co-dialog-error').textContent(),
    );
    await snap('files-failure');
    throw e;
  } finally {
    await p.close();
    await service.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
}
try {
  const results = [];
  for (const edition of ['full', 'lite']) {
    results.push(await scenario(edition));
    console.log(edition, 'attachments passed');
  }
  writeFileSync(join(out, 'attachments.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}
