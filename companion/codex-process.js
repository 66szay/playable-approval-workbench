import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { check, clip } from './common.js';
import release from '../src/release-config.json' with { type: 'json' };
export { codexBinary } from './codex-install.js';

// Windows can spell the same workspace as ADMINI~1 and Administrator.
// The restricted-token sandbox treats those as separate writable roots and
// rejects commands even after reporting workspaceWrite. Only expand 8.3 names
// at the CLI boundary. Leave the project's identity and storage path intact.
export function codexWorkingDirectory(root) {
  if (process.platform !== 'win32' || !/~\d+(?:\.[^\\/]*)?(?:[\\/]|$)/.test(root)) return root;
  check(realpathSync(root) === root, '工程目录已变化，请重新打开工程。', 'UNBOUND_PROJECT', 409);
  return realpathSync.native(root);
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
    '请在本机桌面 Codex 登录，然后点击「连接 Codex」。',
    'LOGIN_REQUIRED',
    401,
  );
  // An independent provider owns its model selection. Never replace it with
  // the ChatGPT catalogue or send an unsupported model on a custom endpoint.
  const openai = ['chatgpt', 'chatgptAuthTokens', 'apiKey'].includes(account.account?.type);
  if (!openai) return { models: [] };
  const config = await rpc
    .request('config/read', {})
    .then((r) => ({
      model: r?.config?.model,
      provider: r?.config?.model_provider,
      effort: r?.config?.model_reasoning_effort,
    }))
    .catch(() => ({}));
  if (config.provider && config.provider !== 'openai') return { models: [] };
  const seen = new Set(),
    choices = new Map();
  let cursor;
  do {
    const page = await rpc.request('model/list', {
      includeHidden: false,
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    for (const m of page.data) {
      if (m.hidden || typeof m.id !== 'string' || !m.id || choices.has(m.id)) continue;
      const efforts = [
        ...new Set(
          (m.supportedReasoningEfforts || [])
            .map((o) => o?.reasoningEffort)
            .filter((v) => typeof v === 'string' && v),
        ),
      ];
      const standard =
        efforts.length && !efforts.includes(m.defaultReasoningEffort) ? efforts[0] : m.defaultReasoningEffort;
      choices.set(m.id, {
        id: m.id,
        name: m.displayName || m.id,
        recommended: !!m.isDefault,
        efforts,
        effort: efforts.includes(config.effort) ? config.effort : standard,
        acceptsImages: !m.inputModalities || m.inputModalities.includes('image'),
      });
    }
    cursor = page.nextCursor;
    check(
      !cursor || (typeof cursor === 'string' && !seen.has(cursor) && seen.size < 50),
      'Codex 返回了无效的模型分页，请稍后重试。',
    );
    if (cursor) seen.add(cursor);
  } while (cursor);
  const models = [...choices.values()];
  check(models.length, 'Codex 暂无可用模型，请检查账号或刷新模型列表。');
  return { models, configured: choices.get(config.model)?.id };
}

// JSON-RPC over a private stdio pipe. The only endpoint available to the
// browser is the narrow workbench API, never this request function.
export class CodexProcess {
  constructor({ binary, cwd, mode, connection, onEvent, onRequest, onExit }) {
    this.binary = binary;
    this.cwd = cwd;
    this.mode = mode;
    this.connection = connection;
    this.onEvent = onEvent;
    this.onRequest = onRequest;
    this.onExit = onExit;
    this.seq = 0;
    this.pending = new Map();
  }
  start() {
    this.cwd = codexWorkingDirectory(this.cwd);
    const { args, env } = codexConnection(this.connection);
    // Avoid preparing the whole Windows temp tree as a writable sandbox root.
    // Restrict the change to this app-server's environment, never the parent.
    let scratch;
    if (process.platform === 'win32' && this.mode === 'workspace-write') {
      scratch = mkdtempSync(join(tmpdir(), 'wb-codex-'));
      env.TMP = env.TEMP = realpathSync.native(scratch);
    }
    const proc = spawn(this.binary, ['app-server', '--listen', 'stdio://', ...args], {
      env,
      cwd: this.cwd,
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = proc;
    if (scratch) proc.once('close', () => {
      // Build tools may have left files in use. Only remove an empty directory.
      try { rmdirSync(scratch); } catch {}
    });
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
      clientInfo: { name: 'playable_workbench', title: '试玩审批工作台', version: release.version },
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
