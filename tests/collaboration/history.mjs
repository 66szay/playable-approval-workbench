// Ensure the screenshot is the selected cached picture (not a live capture).
// This synthetic canvas exceeds the command budget so it uses a compressed frame.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { startService } from '../../companion/service.js';
import { dispatchTool } from '../../companion/mcp.js';
import { sha } from '../../companion/common.js';

const demo = `<!doctype html><style>*{margin:0}canvas{width:100vw;height:100vh}</style>
<canvas width="320" height="480"></canvas><script>
const ctx=document.querySelector('canvas').getContext('2d');
let state=0;
function draw(){
 ctx.clearRect(0,0,320,480);
 ctx.fillStyle=state?'#eeaa22':'#2551e0';ctx.fillRect(0,0,320,480);
 for(let i=0;i<625;i++){
   ctx.fillStyle=i%2?'white':'#334457';ctx.fillRect(i%25*12,Math.floor(i/25)*5,8,3)
 }
 ctx.fillStyle='white';ctx.font='22px sans-serif';ctx.fillText('FRAME '+state,86,260);
}
addEventListener('click',()=>{state++;draw()});draw();
</script>`;
const out = 'evidence/collaboration';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
async function check(edition) {
  const home = mkdtempSync(join(tmpdir(), 'history-collab-'));
  const project = join(home, 'synthetic');
  mkdirSync(project);
  writeFileSync(join(project, 'index.html'), demo);
  let turn;
  let requests = 0;
  const service = await startService({
    project,
    port: 0,
    dataDir: join(home, 'db'),
    cli: { version: 'mock' },
    processFactory: (cfg) => ({
      initialize: async () => {},
      close: async () => {},
      send() {},
      async request(method, p) {
        if (method === 'account/read') return { account: null, requiresOpenaiAuth: false };
        if (method === 'thread/start')
          return {
            cwd: project,
            model: 'fixture',
            thread: { id: 'test' },
            approvalPolicy: 'on-request',
            sandbox: { type: 'readOnly' },
            approvalsReviewer: 'user',
          };
        if (method === 'turn/start') {
          turn = p;
          const result = { id: 'turn-' + ++requests, status: 'completed' };
          cfg.onEvent('turn/completed', { threadId: 'test', turn: result });
          return { turn: result };
        }
        throw Error(method);
      },
    }),
  });
  const page = await browser.newPage({ viewport: { width: 1366, height: 890 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(12500);
  const $ = (s) => page.locator(s);
  const click = (s) => $(s).click();
  const button = (name) => $('#co-dialog').getByRole('button', { name, exact: true }).first().click();
  try {
    await page.route('https://**/*', (r) => r.abort());
    await page.goto(service.link(edition));
    await page.evaluate(() => {
      window.samples = [];
      addEventListener('message', (e) => {
        if (
          e.source === document.querySelector('#game-frame')?.contentWindow &&
          e.data?.type === 'recordedFrame'
        ) {
          const { serial, metrics, stateOnly, stop } = e.data.payload;
          samples.push({ serial, ms: metrics.elapsedMs, stateOnly, stop });
        }
      });
    });
    await click('#co-agent');
    await click('.co-choice[data-mode=read-only]');
    await $('#codex-pane[data-mode=read]').waitFor();
    await click('#co-entry');
    await page.waitForFunction(() => samples.length > 2 && !document.querySelector('#pause-button').disabled);
    await click('#pause-button');
    await page.waitForFunction(() => samples.some((p) => p.stop));
    const first = await page.evaluate(() => samples.filter((s) => s.stop).at(-1));
    assert(first.stateOnly);
    await click('#pause-button');
    await page.frameLocator('#game-frame').locator('canvas').first().click();
    await page.waitForFunction((t) => samples.at(-1).ms >= t + 500, first.ms);
    await click('#pause-button');
    await page.waitForFunction(() => samples.filter((p) => p.stop).length >= 2);
    await $('#timeline-seek').evaluate((input, t) => {
      input.value = t;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, first.ms);
    await page.waitForFunction((id) => {
      const ds = document.querySelector('#timeline-screen').dataset;
      return +ds.rendered === id && ds.picture === 'true';
    }, first.serial);
    await click('#co-tab');
    await click('#co-add');
    await button('预览截图');
    await $('#co-dialog img').waitFor();
    const preview = await $('#co-dialog img').getAttribute('src');
    assert.match(preview, /^data:image\/jpeg;base64,/);
    assert((await $('#co-dialog-body').innerText()).includes('#' + first.serial));
    const pixel = await $('#co-dialog img').evaluate(async (img) => {
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 50;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, 50, 50);
      return [...ctx.getImageData(25, 40, 1, 1).data];
    });
    assert(pixel[2] > pixel[0] + 100, 'expected the previous blue frame, got ' + pixel);
    await page.screenshot({ path: join(out, 'history-' + edition + '.png') });
    await button('附上这张截图');
    await $('#co-text').fill('检查这一帧');
    await click('#co-send');
    for (let i = 0; i < 70 && !turn; i++) await delay(120);
    assert(turn, 'no message received by local fixture');
    assert.equal(turn.input.find((x) => x.type === 'image').url, preview);
    assert(turn.input[0].text.includes('"recordedFrame":' + first.serial));
    // A fast send must wait for the actual picture, even on a slow connection.
    let release;
    const hold = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/report', async (route) => {
      if (route.request().postDataJSON()?.row?.screenshot) await hold;
      await route.continue();
    });
    if (edition === 'full') await click('[data-work=review]');
    else await click('#brush-button');
    await $('#note-text').fill('历史帧截图测试');
    await click('#add-note');
    if (edition === 'lite') await click('#close-note');
    await click('#co-tab');
    await $('.co-chip-view').waitFor();
    await $('#co-ref-hint').waitFor();
    try {
      await click('#co-send');
      await delay(320);
      assert.equal(requests, 1);
    } finally {
      release();
    }
    await $('.co-msg[data-feedback] .co-feedback-copy').waitFor();
    assert.equal(requests, 2);
    assert.equal(turn.input.length, 2);
    assert.equal(turn.input[1].url, preview);
    assert.match(turn.input[0].text, /历史帧截图测试/);
    let detail;
    for (let i = 0; i < 90; i++) {
      const events = service.store.list({ kinds: ['review.annotation'] }).events;
      if (events.length) {
        detail = await dispatchTool(service, 'wb_review_get', {
          reportId: events[0].id,
          expectedSha256: sha(demo),
        });
        if (detail.hasImage) break;
      }
      await delay(120);
    }
    assert(detail?.bound && detail.hasImage);
    await $('.co-feedback-image img[src]').waitFor();
    assert.equal(await $('.co-feedback-image img').getAttribute('src'), preview);
    assert.equal(await $('.co-chip-view').count(), 0);
    assert.equal(await $('.co-feedback-line').count(), 1);
    await page.screenshot({ path: join(out, 'feedback-late-' + edition + '.png') });
    assert.deepEqual(errors, []);
    return {
      edition,
      cache: true,
      frame: first.serial,
      ms: first.ms,
      pixel,
      matchedAttachment: true,
      bound: detail.bound,
      receivedImage: detail.hasImage,
      lateScreenshot: true,
      provider: 'in-process test double',
    };
  } catch (e) {
    console.log(
      await page.evaluate(() => [
        window.samples?.slice(-4),
        { ...document.querySelector('#timeline-screen')?.dataset },
        document.querySelector('#co-notice')?.textContent,
      ]),
    );
    await page.screenshot({ path: join(out, 'history-error.png') });
    throw e;
  } finally {
    await page.close();
    await service.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
try {
  const checks = [];
  for (const edition of ['full', 'lite']) checks.push(await check(edition));
  console.log(checks);
  writeFileSync(join(out, 'history.json'), JSON.stringify(checks, null, 2));
} finally {
  await browser.close();
}
