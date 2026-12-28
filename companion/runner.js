import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { setTimeout as delay } from 'node:timers/promises';
import { check, clip } from './common.js';

function limited(promise, ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('验收等待超时，请检查启动脚本')), ms);
    const stop = () => reject(signal.reason || Error('已取消'));
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    promise.then(resolve, reject).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    });
  });
}

export async function launchIsolatedBrowser(signal) {
  let browser;
  const launch = {
    headless: true,
    args: ['--mute-audio'],
    chromiumSandbox: true,
    timeout: 15000,
    env: Object.fromEntries(
      Object.entries(process.env).filter(
        ([k]) => !/^(?:OPENAI_|CODEX_|WB_|WORKBENCH_|.*(?:TOKEN|SECRET|API_KEY)$)/i.test(k),
      ),
    ),
  };
  for (const channel of ['chrome', 'msedge', undefined]) {
    signal.throwIfAborted();
    try {
      browser = await chromium.launch({ ...launch, channel });
      break;
    } catch (error) {
      if (!channel) throw Error('无法启动 Chrome 或 Edge 进行隔离验收 · ' + clip(error.message, 200));
    }
  }
  return browser;
}

export async function openVerifier(release, signal) {
  const browser = await launchIsolatedBrowser(signal);
  const stop = () => browser.close().catch(() => {});
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) await stop();
  return {
    async check(input, steps = []) {
      signal.throwIfAborted();
      const ctx = await browser.newContext({
        viewport: { width: 1100, height: 900 },
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      const errors = [];
      try {
        const url = 'https://worker.playable.invalid/';
        const page = await ctx.newPage();
        page.on('pageerror', (e) => errors.push(clip(e.message, 200)));
        page.on('dialog', (d) => d.dismiss().catch(() => {}));
        await ctx.route('**/*', (route) => {
          if (route.request().url() === url && route.request().frame() === page.mainFrame())
            return route.fulfill({
              status: 200,
              contentType: 'text/html;charset=utf-8',
              body: release.bytes,
            });
          return route.abort();
        });
        await ctx.routeWebSocket('**/*', (ws) => ws.close());
        page.setDefaultTimeout(6000);
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        const result = await limited(
          page.evaluate((data) => window.workbenchPrepareCandidate(data), input),
          22000,
          signal,
        );
        const frame = page.frameLocator('#candidate-preview');
        await frame.locator('body').waitFor({ state: 'attached' });
        await delay(180, undefined, { signal });
        const evidence = [];
        // Only trusted launch profiles can define browser checks.
        for (const step of steps) {
          signal.throwIfAborted();
          if (step.click) {
            await frame.locator(step.click).click();
            evidence.push({ clicked: step.click });
          } else {
            const actual = await frame.locator(step.selector).innerText();
            if (actual.trim() !== step.text.trim()) {
              await frame
                .locator(step.selector)
                .filter({ hasText: step.text })
                .first()
                .waitFor({ state: 'attached' });
            }
            check(
              (await frame.locator(step.selector).innerText()).trim() === step.text.trim(),
              '验收文本不匹配 · ' + step.selector,
            );
            evidence.push({ selector: step.selector, text: step.text });
          }
        }
        if (
          !steps.length &&
          result.includes('data-workbench-example') &&
          (await frame.locator('main[data-workbench-example] #collect').count()) &&
          Number.isInteger(input.values['reward.points'])
        ) {
          const score = frame.locator('#score');
          const before = Number(await score.textContent());
          await frame.locator('#collect').click();
          const after = Number(await score.textContent());
          check(
            Number.isFinite(before) && after - before === input.values['reward.points'],
            '领取后的实际积分未按计划变化',
          );
          evidence.push({ action: '领取积分', before, after });
        }
        check(!errors.length, '启动异常 · ' + errors[0]);
        return {
          html: result,
          evidence,
          verified: Object.keys(input.values).length ? 'startup-values' : 'smoke',
        };
      } finally {
        await ctx.close().catch(() => {});
      }
    },
    async close() {
      signal.removeEventListener('abort', stop);
      await stop();
    },
  };
}

// This command and its arguments are loaded by the launcher, never by MCP.
export async function runBuild(project, signal) {
  signal.throwIfAborted();
  const { executable, args, timeoutMs } = project.build;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(?:OPENAI_|CODEX_|WB_|WORKBENCH_|.*(?:TOKEN|SECRET|API_KEY)$)/i.test(key),
    ),
  );
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: project.root,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let tail = '',
      cancelled = false;
    const capture = (chunk) => {
      tail = (tail + chunk.toString()).slice(-1600);
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    const stop = () => {
      if (cancelled || !child.pid) return;
      cancelled = true;
      if (process.platform === 'win32') {
        const killer = spawn(
          join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
          ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, stdio: 'ignore' },
        );
        killer.on('error', () => child.kill());
      } else child.kill('SIGKILL');
    };
    const timer = setTimeout(stop, timeoutMs);
    signal.addEventListener('abort', stop, { once: true });
    child.on('error', reject);
    child.once('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (signal.aborted || cancelled) return reject(Error(signal.aborted ? '构建已取消' : '构建已超时'));
      if (code !== 0) return reject(Error('构建失败 (' + code + ') · ' + tail.trim()));
      resolve();
    });
  });
}
