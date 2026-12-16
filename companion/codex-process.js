import { spawn, spawnSync } from 'node:child_process';
import { join, delimiter, resolve, isAbsolute } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { check, clip } from './common.js';

export function codexBinary(preference) {
  const win = process.platform === 'win32';
  const name = win ? 'codex.exe' : 'codex';
  const candidates = [];
  if (preference) {
    check(isAbsolute(preference), '请提供 Codex 程序的绝对路径');
    candidates.push(preference);
  } else {
    const nodeBinaries = [];
    for (const folder of (process.env.PATH || '').split(delimiter)) {
      if (!isAbsolute(folder)) continue;
      if (win) {
        const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
        const base = join(
          folder,
          'node_modules',
          '@openai',
          'codex',
          'node_modules',
          '@openai',
          'codex-win32-' + process.arch,
          'vendor',
          arch + '-pc-windows-msvc',
        );
        nodeBinaries.push(join(base, 'bin', name), join(base, 'codex', name));
      }
      candidates.push(join(folder, name));
    }
    // Prefer the CLI executable explicitly on PATH (including Codex Desktop)
    // over a possibly stale npm shim sharing the same account and config.
    candidates.push(...nodeBinaries);
  }
  const binary = candidates.find((path) => existsSync(path) && statSync(path).isFile());
  if (!binary)
    return { error: '未找到 Codex CLI。安装 Codex 并执行 codex login，或通过 --codex 指定可执行文件。' };
  const info = spawnSync(binary, ['--version'], { windowsHide: true, encoding: 'utf8', timeout: 6000 });
  if (info.status !== 0 || !info.stdout?.includes('codex')) return { error: '无法读取 Codex CLI 版本' };
  return { binary: resolve(binary), version: info.stdout.trim() };
}

export function codexConnection({ endpoint, token }, managed = true) {
  const env = { ...process.env, WORKBENCH_MCP_TOKEN: token };
  // This is an independent client, never inherit an enclosing agent's turn.
  for (const key of Object.keys(env)) {
    if (
      /^CODEX_(?:THREAD_ID|TURN_ID|INTERNAL_ORIGINATOR_OVERRIDE|SHELL|MANAGED_BY_NPM|SANDBOX|CI|APP_SERVER_)/i.test(
        key,
      )
    )
      delete env[key];
  }
  const config = {
    'mcp_servers.playable_workbench.url': endpoint,
    'mcp_servers.playable_workbench.bearer_token_env_var': 'WORKBENCH_MCP_TOKEN',
    'mcp_servers.playable_workbench.tool_timeout_sec': 30,
    'features.computer_use': false,
  };
  if (managed)
    Object.assign(config, {
      'features.apps': false,
      'features.plugins': false,
      'features.multi_agent': false,
      'shell_environment_policy.exclude': ['WORKBENCH_MCP_TOKEN', 'OPENAI_API_KEY', 'CODEX_ACCESS_TOKEN'],
    });
  const args = Object.entries(config).flatMap(([k, v]) => ['-c', k + '=' + JSON.stringify(v)]);
  return { args, env };
}

// Desktop and npm installations may share a login/config but expose different
// model catalogues. For ChatGPT, use the current client's actual picker.
export async function accountModels(rpc) {
  const account = await rpc.request('account/read', { refreshToken: false });
  check(
    !account.requiresOpenaiAuth || account.account,
    'Codex 尚未登录。请在本机运行 codex login 后重新连接。',
    'LOGIN_REQUIRED',
    401,
  );
  if (!['chatgpt', 'chatgptAuthTokens'].includes(account.account?.type)) return [];
  const result = await rpc.request('model/list', { includeHidden: false, limit: 100 });
  return result.data
    .filter((m) => !m.hidden && typeof m.id === 'string')
    .map((m) => ({
      id: m.id,
      name: m.displayName || m.id,
      recommended: !!m.isDefault,
      effort: m.defaultReasoningEffort,
      acceptsImages: !m.inputModalities || m.inputModalities.includes('image'),
    }));
}

// JSON-RPC over a private stdio pipe. The only endpoint available to the
// browser is the narrow workbench API, never this request function.
export class CodexProcess {
  constructor({ binary, cwd, connection, onEvent, onRequest, onExit }) {
    this.binary = binary;
    this.cwd = cwd;
    this.connection = connection;
    this.onEvent = onEvent;
    this.onRequest = onRequest;
    this.onExit = onExit;
    this.seq = 0;
    this.pending = new Map();
  }
  start() {
    const { args, env } = codexConnection(this.connection);
    const proc = spawn(this.binary, ['app-server', '--listen', 'stdio://', ...args], {
      env,
      cwd: this.cwd,
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = proc;
    proc.once('error', (e) => this.ended(e));
    proc.once('exit', () => this.ended(Error('Codex 进程已退出，请重新连接')));
    proc.stdin.on('error', (e) => this.ended(e));
    proc.stderr.resume();
    const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      if (!line) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.method) {
        if (msg.id != null) this.onRequest(msg);
        else this.onEvent(msg.method, msg.params || {});
      } else {
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        clearTimeout(waiter.timer);
        if (msg.error) waiter.reject(Error(this.redact(msg.error.message || 'Codex 请求失败')));
        else waiter.resolve(msg.result);
      }
    });
  }
  redact(s) {
    return clip(s, 800).replaceAll(this.connection.token, '[已隐藏]');
  }
  send(message) {
    check(this.proc && !this.proc.stdin.destroyed, 'Codex 未连接', 'DISCONNECTED', 503);
    this.proc.stdin.write(JSON.stringify(message) + '\n');
  }
  request(method, params = {}, timeout = 35000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error('Codex 响应超时 · ' + method));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ id, method, params });
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }
  async initialize() {
    this.start();
    const hello = await this.request('initialize', {
      clientInfo: { name: 'playable_workbench', title: '试玩审批工作台', version: '2.0.0' },
    });
    this.send({ method: 'initialized' });
    return hello;
  }
  ended(error) {
    if (!this.proc) return;
    const proc = this.proc;
    this.proc = null;
    if (proc.exitCode === null && !proc.killed) proc.kill();
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    this.pending.clear();
    this.onExit(error);
  }
  async close() {
    const child = this.proc;
    if (!child) return;
    child.stdin.end();
    await new Promise((done) => {
      const timer = setTimeout(() => {
        if (process.platform === 'win32' && child.pid && child.exitCode === null) {
          // Only the app server we launched, never a desktop or terminal session.
          const killer = spawn(
            join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
            ['/PID', String(child.pid), '/T', '/F'],
            { stdio: 'ignore', shell: false, windowsHide: true },
          );
          killer.once('error', () => child.kill());
          killer.once('exit', (code) => {
            if (code && child.exitCode === null) child.kill();
          });
        } else child.kill();
      }, 3000);
      timer.unref();
      child.once('exit', () => {
        clearTimeout(timer);
        done();
      });
    });
  }
}
