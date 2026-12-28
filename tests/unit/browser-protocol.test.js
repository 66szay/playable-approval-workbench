import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { launchOptions, protocolCommand } from '../../companion/browser-protocol.js';
import { controlRequest, stopBrowserService } from '../../companion/service-control.js';
import { sha } from '../../companion/common.js';
import { createProject } from '../../companion/project.js';
import { locateService, startService } from '../../companion/service.js';

const defaults = ['--port', '43127', '--browser'];
const legacy = ['--open', ...defaults];
const full = 'playable-workbench://open/full';
const lite = 'playable-workbench://open/lite';
const challenge = 'ab12'.repeat(16);
const connect = 'playable-workbench://connect/' + challenge;

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'wb-protocol-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return {
    root,
    dataDir: join(root, 'local'),
    register: () => assert.fail('unexpected registration'),
    pick: () => assert.fail('unexpected directory picker'),
  };
}

test('the handler invokes Node directly with a fixed action before a single quoted URL', () => {
  const node = 'D:\\试玩 & 协同\\app\\node.exe';
  const script = 'D:\\试玩 & 协同\\app\\companion\\browser-protocol.js';
  assert.equal(protocolCommand(node, script), '"' + node + '" "' + script + '" protocol "%1"');
  for (const bad of ['node.exe', 'C:\\%1\\app.js', 'C:\\hello" "x.js', '\\\\share\\app.js']) {
    assert.throws(() => protocolCommand(bad, script));
    assert.throws(() => protocolCommand(node, bad));
  }
});

test('the inline protocol accepts only a challenge and never asks the OS to open a new page', (t) => {
  const options = scratch(t);
  assert.deepEqual(launchOptions(['protocol', connect], options), [...defaults, '--challenge', challenge]);
  assert.deepEqual(launchOptions(['protocol', full], options), legacy);
  assert.deepEqual(launchOptions(['protocol', lite], options), [...legacy, '--lite']);
  for (const args of [
    ['protocol'],
    ['protocol', connect, '--open'],
    ['protocol', connect, '--project', options.root],
    ['protocol', connect.slice(0, -1)],
    ['protocol', connect + 'a'],
    ['protocol', connect.replace(challenge, challenge.toUpperCase())],
    ['protocol', connect + '?project=foo'],
    ['protocol', connect + '#full'],
    ['protocol', connect + '\n'],
    ['protocol', connect + '%22%20--open'],
    ['protocol', connect + '/'],
    ['protocol', 'playable-workbench://connect/'],
    ['protocol', full, '--project', options.root],
    ['protocol', full, 'remove'],
    ['protocol', full + '?project=x'],
    ['protocol', full + '#foo'],
    ['protocol', full + '/..'],
    ['protocol', full + '\n'],
    ['protocol', lite + '%22%20--project'],
    ['protocol', 'playable-workbench://open/enable'],
    ['protocol', '--open'],
    ['enable', 'extra'],
    ['remove', 'extra'],
    ['bind', 'extra'],
    ['start', 'directory', 'extra'],
  ])
    assert.throws(() => launchOptions(args, options), /无效/);
});

test('enable and remove only register the handler, manual startup stays on the original page', (t) => {
  const options = scratch(t);
  const actions = [];
  options.register = (action) => actions.push(action);
  assert.deepEqual(launchOptions(['start', ''], options), defaults);
  assert.equal(launchOptions(['enable'], options), undefined);
  assert.equal(launchOptions(['remove'], options), undefined);
  assert.deepEqual(actions, ['enable', 'remove']);
});

test('service control URLs carry a fixed action, never a target or a confirmation', (t) => {
  const options = scratch(t);
  const stop = 'playable-workbench://stop/service';
  const restart = 'playable-workbench://restart/' + challenge;
  assert.deepEqual(controlRequest(['protocol', stop]), { action: 'stop' });
  assert.deepEqual(controlRequest(['protocol', restart]), { action: 'restart', challenge });
  for (const action of ['stop', 'restart']) assert.deepEqual(controlRequest([action]), { action });
  for (const args of [
    ['protocol', stop, '--yes'], ['protocol', stop + '?pid=123'], ['protocol', stop + '/'],
    ['protocol', restart, '--project', options.root], ['protocol', restart + '?port=43127'],
    ['protocol', restart.slice(0, -1)], ['protocol', restart + '\n'], ['restart', 'yes'], ['stop', '--force'],
  ]) assert.throws(() => controlRequest(args) || launchOptions(args, options), /无效/);
});

test('launcher checks process ownership, respects cancellation and never force-stops a busy service', async (t) => {
  const { dataDir } = scratch(t);
  const service = await startService({ browser: true, dataDir, port: 0, cli: { error: 'fixture' } });
  const { origin } = service, port = Number(new URL(origin).port);
  const config = {
    dataDir, port,
    confirm: () => assert.fail('unexpected confirmation'),
    verify: () => { throw Error('wrong process'); },
    legacy: () => assert.fail('unexpected fallback'),
  };
  try {
    await assert.rejects(stopBrowserService('stop', config), /wrong process/);
    config.verify = (pid, target) => assert.deepEqual([pid, target], [process.pid, port]);
    config.confirm = (...args) => {
      assert.deepEqual(args, ['restart', process.pid, false]);
      return false;
    };
    assert.equal(await stopBrowserService('restart', config), false);
    config.confirm = () => true;
    service.jobs.waiting.push({});
    try {
      await assert.rejects(stopBrowserService('stop', config), /仍在运行/);
    } finally {
      service.jobs.waiting.pop();
    }
    assert.equal(service.server.listening, true);
    assert.equal(await stopBrowserService('stop', config), true);
    assert.equal(service.server.listening, false);
    assert.throws(() => locateService(service.project), /请先/);
  } finally {
    await service.close();
  }
});

test('binding persists one local directory, handles cancellation, one-time overrides and reset', (t) => {
  const options = scratch(t);
  const dir = join(options.root, '目录 a & b');
  mkdirSync(dir);
  const project = realpathSync(dir);
  const bind = (choice) => launchOptions(['bind'], { ...options, pick: () => choice });
  bind(dir);
  bind('');
  assert.deepEqual(launchOptions(['start', options.root], options), [
    ...defaults,
    '--project',
    realpathSync(options.root),
  ]);
  assert.deepEqual(launchOptions(['protocol', lite], options), [...legacy, '--lite', '--project', project]);
  assert.deepEqual(launchOptions(['protocol', connect], options), [
    ...defaults,
    '--challenge',
    challenge,
    '--project',
    project,
  ]);
  assert.throws(() => bind('relative'));
  assert.throws(() => bind(join(dir, 'missing')));
  assert.deepEqual(launchOptions(['start'], options), [...defaults, '--project', project]);
  bind('demo');
  assert.deepEqual(launchOptions(['protocol', full], options), legacy);
  writeFileSync(join(options.dataDir, 'browser-project.json'), '{"project":"--open"}');
  assert.throws(() => launchOptions(['protocol', full], options), /选择本机开发目录/);
});

test('cold start and reuse authorize the original file page without printing a browser URL', async (t) => {
  const { dataDir } = scratch(t);
  const base = [
    join(import.meta.dirname, '../../companion/start.js'),
    '--browser', '--data-dir', dataDir,
    '--codex', join(dataDir, 'no-codex'),
  ];
  const first = 'a'.repeat(64);
  const server = spawn(process.execPath, [...base, '--port', '0', '--challenge', sha(first)], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'], timeout: 45000,
  });
  const closed = once(server, 'close');
  try {
    const lines = createInterface({ input: server.stdout });
    let output = '';
    for await (const line of lines) {
      output += line;
      if (line.includes('Ctrl+C')) break;
    }
    assert.match(output, /Ctrl\+C/);
    assert.doesNotMatch(output, /#pair=|[0-9a-f]{64}/);
    const { origin, pid } = locateService(createProject({ dataDir }));
    assert.equal(pid, server.pid);
    async function redeem(verifier) {
      const result = await fetch(origin + '/api/pair', {
        method: 'POST',
        headers: { Origin: 'null', 'Content-Type': 'application/json' },
        body: JSON.stringify({ verifier }),
      });
      await result.arrayBuffer();
      return result.status;
    }
    assert.equal(await redeem(first), 200);
    assert.equal(await redeem(first), 401);
    const again = async (...args) => {
      const command = [...base, '--port', new URL(origin).port, ...args];
      const { stdout } = await promisify(execFile)(process.execPath, command, { windowsHide: true, timeout: 15000 });
      assert.doesNotMatch(stdout, /#pair=/);
      return stdout;
    };
    const second = 'b'.repeat(64);
    assert.doesNotMatch(await again('--challenge', sha(second)), /[0-9a-f]{64}/);
    assert.equal(await redeem(second), 200);
    const manual = (await again()).match(/^[0-9a-f]{64}$/m);
    assert(manual);
    assert.equal(await redeem(manual[0]), 200);
    assert.equal(await redeem(manual[0]), 401);
  } finally {
    server.kill();
    await closed;
  }
});
