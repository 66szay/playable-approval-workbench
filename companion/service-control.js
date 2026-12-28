import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { check, digest } from './common.js';
import { defaultData } from './project.js';
import { stopLegacy, verifyListener } from './windows-service.js';

// A protocol link cannot supply a PID, port, path, or confirmation.
export function controlRequest(args) {
  const [action, url] = args;
  if (args.length === 1 && (action === 'stop' || action === 'restart')) return { action };
  if (action !== 'protocol' || args.length !== 2 || typeof url !== 'string') return null;
  if (url === 'playable-workbench://stop/service') return { action: 'stop' };
  const prefix = 'playable-workbench://restart/';
  if (!url.startsWith(prefix)) return null;
  const challenge = url.slice(prefix.length);
  check(digest(challenge), '工作台刷新链接无效。');
  return { action: 'restart', challenge };
}

// The configured project may have changed since launch. Match the live root
// listener, never a project child, a stale lock or just a process name.
function runtimeAt(dataDir, origin) {
  const root = join(dataDir, 'projects');
  const matches = [];
  if (existsSync(root)) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{20}$/.test(entry.name)) continue;
      const lock = join(root, entry.name, 'runtime.json');
      if (!existsSync(lock)) continue;
      try {
        const info = JSON.parse(readFileSync(lock, 'utf8'));
        if (info.origin !== origin || info.projectId !== entry.name || !Number.isSafeInteger(info.pid) ||
          info.pid <= 0 || !/^[\w-]{43}$/.test(info.uiAdmin)) continue;
        process.kill(info.pid, 0);
        matches.push({ ...info, lock });
      } catch {
        // A service may exit or retire a child during discovery.
      }
    }
  }
  check(matches.length === 1, '无法唯一核对当前用户的协同服务，未关闭任何进程。');
  return matches[0];
}

async function discover(origin) {
  try {
    const res = await fetch(origin + '/launcher/status', {
      redirect: 'error', signal: AbortSignal.timeout(4000), headers: { Connection: 'close' },
    });
    const info = res.ok && await res.json();
    check(info?.service === 'playable-workbench' && info.protocol === 1, '无效的服务标识');
    return true;
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return false;
    throw Error('无法确认端口上的程序是试玩工作台，请重新检测。');
  }
}

export async function stopBrowserService(action, {
  confirm, dataDir = defaultData, port = 43127, verify = verifyListener, legacy = stopLegacy,
}) {
  const origin = 'http://127.0.0.1:' + port;
  if (!await discover(origin)) return true;
  const info = runtimeAt(dataDir, origin);
  await verify(info.pid, port);
  // A web page can invoke the registered protocol. Confirmation must come
  // from Windows, after identifying the service, and default to cancel.
  if (!await confirm(action, info.pid, info.launcherStop !== true)) return false;
  const current = runtimeAt(dataDir, origin);
  check(current.pid === info.pid && current.uiAdmin === info.uiAdmin, '协同服务已更换，请重新检测。');
  if (info.launcherStop !== true) {
    await legacy(info.pid, port);
  } else {
    await verify(info.pid, port);
    const res = await fetch(origin + '/launcher/stop', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { Authorization: 'Bearer ' + info.uiAdmin, 'Content-Type': 'application/json' },
      body: '{}',
    });
    const result = await res.json();
    check(res.ok && result.ok === true, result.error === 'BUSY'
      ? '协同对话或候选任务仍在运行，请等任务结束后重试。'
      : '协同服务未接受关闭请求，请重新检测。');
    // The server releases its port before its children, jobs and SQLite
    // handles. Wait for the root lock to go away before starting a new copy.
    const deadline = Date.now() + 15000;
    while (existsSync(info.lock) && Date.now() < deadline) await delay(100);
    check(!existsSync(info.lock), '协同服务仍在清理任务，请稍后重新检测。');
  }
  check(!await discover(origin), '端口上已有其他工作台实例，请重新检测。');
  return true;
}
