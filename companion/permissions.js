import { check, clip, id, inside } from './common.js';

const approval = {
  'item/commandExecution/requestApproval': '命令执行授权',
  'item/fileChange/requestApproval': '文件变更授权',
  'item/permissions/requestApproval': '额外权限请求',
  'item/tool/requestUserInput': 'Codex 需要补充信息',
  'mcpServer/elicitation/request': 'MCP 确认',
};

export class Permissions {
  constructor(chat) {
    this.chat = chat;
    this.items = new Map();
  }
  list() {
    return [...this.items.values()].map((v) => v.prompt);
  }
  open({ id: rpcId, method, params: p = {} }) {
    const chat = this.chat,
      rpc = chat.rpc;
    if (!rpc) return;
    const root = chat.turnPolicy?.cwd ?? chat.project.root;
    if (!Object.hasOwn(approval, method)) {
      rpc.send({ id: rpcId, error: { code: -32601, message: 'Unsupported client request' } });
      return;
    }
    const key = id('permission');
    const prompt = {
      key,
      method,
      title: approval[method],
      reason: clip(p.reason || p.message, 2400),
      details: '',
      allow: false,
    };
    let deny = { decision: 'decline' },
      accept = { decision: 'accept' };
    if (method === 'item/commandExecution/requestApproval') {
      prompt.details = [
        p.cwd,
        p.command,
        p.networkApprovalContext ? JSON.stringify(p.networkApprovalContext) : '',
      ]
        .filter(Boolean)
        .join('\n');
      prompt.allow =
        chat.mode === 'workspace-write' &&
        !!p.command &&
        inside(root, p.cwd || root) &&
        prompt.details.length <= 12000;
    } else if (method === 'item/fileChange/requestApproval') {
      prompt.details = p.grantRoot || p.cwd || root;
      prompt.allow = chat.mode === 'workspace-write' && inside(root, prompt.details);
    } else if (method === 'item/permissions/requestApproval') {
      // A paired session never expands its filesystem or network roots.
      prompt.details = JSON.stringify(p.permissions, null, 2);
      deny = { permissions: {}, scope: 'turn' };
    } else if (method === 'mcpServer/elicitation/request') {
      deny = { action: 'decline', content: null };
      accept = { action: 'accept', content: {} };
      prompt.details = clip(p.serverName, 160);
      prompt.allow =
        p.serverName === 'playable_workbench' &&
        p.mode === 'form' &&
        !Object.keys(p.requestedSchema?.properties || {}).length;
    } else {
      prompt.questions = (p.questions || []).map((q) => ({
        id: q.id,
        question: clip(q.question, 1600),
        options: q.options?.map((o) => clip(o.label, 200)) || [],
      }));
      prompt.allow = !!prompt.questions.length && !p.questions.some((q) => q.isSecret);
      deny = { answers: {} };
    }
    if (p.threadId !== chat.threadId || !prompt.allow || chat.automaticTurn) {
      rpc.send({ id: rpcId, result: deny });
      chat.note(prompt.title + '已拒绝。当前模式、项目范围或请求类型不允许此操作。');
      return;
    }
    const timer = setTimeout(() => this.resolve(key, false), 180000);
    timer.unref();
    this.items.set(key, { rpcId, rpc, prompt, deny, accept, timer });
    chat.publish();
  }
  resolve(key, allow, answers = {}) {
    const entry = this.items.get(key);
    check(entry, '授权请求已过期', 'EXPIRED', 409);
    const { prompt, rpc, deny, accept, rpcId, timer } = entry;
    let result = deny;
    if (allow === true && prompt.allow) {
      result = accept;
      if (prompt.questions) {
        result = { answers: Object.create(null) };
        for (const q of prompt.questions) {
          const answer = clip(answers[q.id], 2000).trim();
          check(answer, '请填写全部问题');
          result.answers[q.id] = { answers: [answer] };
        }
      }
    }
    clearTimeout(timer);
    this.items.delete(key);
    if (rpc === this.chat.rpc) rpc.send({ id: rpcId, result });
    this.chat.publish();
  }
  forget(rpcId) {
    for (const [k, item] of this.items) {
      if (rpcId == null || item.rpcId === rpcId) {
        clearTimeout(item.timer);
        this.items.delete(k);
      }
    }
  }
  declineAll() {
    for (const key of [...this.items.keys()]) this.resolve(key, false);
  }
}
