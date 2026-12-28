import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { stopLegacy, verifyListener } from '../../companion/windows-service.js';

const windows = { skip: process.platform !== 'win32' };
const noPrompt = { allowForcePrompt: false };

// All targets are disposable children on ephemeral loopback ports. No real
// workbench, registered protocol, system dialog or account data is involved.
async function listener(t, script, args, { absolute = false, shared = false } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'wb 服务 & '));
  mkdirSync(join(cwd, 'companion'));
  const path = join(cwd, script);
  writeFileSync(path, `
    const server = require('node:net').createServer();
    process.on('SIGINT', () => {
      require('node:fs').writeFileSync('interrupted', 'ok');
      process.exit(0);
    });
    if (process.env.WB_TEST_SHARED === '1') {
      // Inherit the console and exit on EOF when the fixture goes away.
      require('node:child_process').spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
        stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true,
      });
    }
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));
  `);
  const child = spawn(process.execPath, [absolute ? path : script, ...args], {
    cwd,
    windowsHide: true,
    env: { ...process.env, WB_TEST_SHARED: shared ? '1' : '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null) child.kill();
    await closed;
    rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
  });
  const port = Number((await once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) }))[0]);
  assert(port > 0 && port !== 43127);
  return { child, port, closed, interrupted: () => existsSync(join(cwd, 'interrupted')) };
}

test('listener IDs must be positive integers before starting the native helper', async () => {
  for (const [pid, port] of [[0, 1234], [-1, 1234], ['1', 1234], [1, 0], [1, 65536], [1, '1234']]) {
    await assert.rejects(verifyListener(pid, port), /无效/);
  }
});

test('a private legacy service receives Ctrl+C only on its own port', windows, async (t) => {
  const service = await listener(t, 'companion/start.js', ['--browser', '--port', '0']);
  const other = await listener(t, 'other.js', ['companion/start.js', '--browser']);
  await assert.rejects(stopLegacy(service.child.pid, other.port, noPrompt), /不匹配/);
  await assert.rejects(stopLegacy(other.child.pid, other.port, noPrompt), /不匹配/);
  assert(!service.interrupted() && !other.interrupted());
  await stopLegacy(service.child.pid, service.port, noPrompt);
  assert.deepEqual(await service.closed, [0, null]);
  assert(service.interrupted());
  assert.equal(other.child.exitCode, null);
});

test('a quoted old protocol launcher in a shared console cannot interrupt its peers', windows, async (t) => {
  const service = await listener(t, 'companion/browser-protocol.js',
    ['protocol', 'playable-workbench://open/full'], { absolute: true, shared: true });
  await verifyListener(service.child.pid, service.port);
  await assert.rejects(stopLegacy(service.child.pid, service.port, noPrompt), /Ctrl\+C/);
  assert.equal(service.child.exitCode, null);
  assert(!service.interrupted());
});
