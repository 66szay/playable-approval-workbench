import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

// Headless Chrome 159 keeps asking for write permission. Prefer Playwright's
// Chromium, including an existing browser from the Python test suite's cache.
function testBrowser() {
  if (process.env.WORKBENCH_FILE_TEST_BROWSER) return process.env.WORKBENCH_FILE_TEST_BROWSER;
  const preferred = chromium.executablePath();
  if (existsSync(preferred)) return preferred;
  const cache = preferred.match(/^(.+[\\/])chromium-\d+([\\/].*)$/);
  if (!cache || !existsSync(cache[1])) return;
  return readdirSync(cache[1], { withFileTypes: true })
    .filter((dir) => dir.isDirectory() && /^chromium-\d+$/.test(dir.name))
    .map((dir) => dir.name)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map((dir) => join(cache[1], dir, cache[2]))
    .find(existsSync);
}

// Chrome blocks File System Access in the Windows temp directory. Keep the
// disposable browser profile, service data and test projects in sibling folders.
export async function projectBrowser() {
  const root = realpathSync(mkdtempSync(join(homedir(), 'wb-project-test-')));
  const parent = join(root, 'projects');
  const profile = join(root, 'profile');
  const dataDir = join(root, 'service');
  let ctx;
  async function close() {
    await ctx?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  try {
    mkdirSync(parent);
    mkdirSync(join(profile, 'Default'), { recursive: true });
    writeFileSync(
      join(profile, 'Default', 'Preferences'),
      JSON.stringify({ profile: { default_content_setting_values: { file_system_write_guard: 1 } } }),
    );
    const executablePath = testBrowser();
    ctx = await chromium.launchPersistentContext(profile, {
      ...(executablePath ? { executablePath } : { channel: 'chrome' }),
      headless: true,
      acceptDownloads: true,
      serviceWorkers: 'block',
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(13000);
    // As in tests/browser/verify_projects.py, drag a real directory into a
    // capture handler. Only the OS picker is replaced, all I/O uses native handles.
    await page.addInitScript(() => {
      for (const type of ['dragenter', 'dragover', 'drop']) {
        window.addEventListener(type, async (event) => {
          if (!window.awaitingDirectory) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          if (type === 'drop') window.directory = await event.dataTransfer.items[0].getAsFileSystemHandle();
        }, true);
      }
      window.showDirectoryPicker = async () => window.directory;
    });
    async function bindPicker(folder = parent) {
      await page.evaluate(() => {
        window.directory = null;
        window.awaitingDirectory = true;
      });
      const cdp = await ctx.newCDPSession(page);
      try {
        const data = { items: [], files: [folder], dragOperationsMask: 1 };
        for (const type of ['dragEnter', 'dragOver', 'drop'])
          await cdp.send('Input.dispatchDragEvent', { type, data, x: 12, y: 12 });
        await page.waitForFunction(
          (name) => window.directory?.kind === 'directory' && window.directory.name === name,
          basename(folder),
        );
        const access = await page.evaluate(() => window.directory.queryPermission({ mode: 'readwrite' }));
        assert.equal(access, 'granted', '请按 tests/browser/README.md 设置 WORKBENCH_FILE_TEST_BROWSER');
      } finally {
        await cdp.detach();
        await page.evaluate(() => { window.awaitingDirectory = false; });
      }
    }
    return { ctx, page, parent, dataDir, close, bindPicker };
  } catch (error) {
    await close();
    throw error;
  }
}
