import { Chat } from './chat.js';
import { check, id, sameToken, secret } from './common.js';

// A tab owns its app-server process for its whole lifetime. Codex only
// allocates a thread on first send, so threadId cannot identify an empty tab.
export class ChatTabs {
  constructor({ store, cli, endpoint, processFactory, notify, changed }) {
    this.options = { store, cli, processFactory, runs: [] };
    this.endpoint = endpoint;
    this.notify = notify;
    this.changed = changed;
    this.open = new Map();
    this.revision = 0;
    this.number = 0;
    this.last = this.create();
  }
  get defaultMode() {
    const { project } = this.options.store;
    return project.canEdit && !project.demo ? 'danger-full-access' : 'read-only';
  }
  create(selection) {
    const tabId = id('tab');
    const chat = new Chat({
      ...this.options,
      connection: { endpoint: this.endpoint, token: secret() },
      notify: (type, data) => {
        if (this.open.has(tabId)) this.notify(type, { ...data, tabId }, chat);
      },
      onChange: () => {
        if (this.open.has(tabId)) this.publish(chat);
      },
      onPreview: (preview) => {
        // Concurrent writes share the same checkout. Only an explicit
        // wb_preview_attach can identify which turn produced which bytes.
        for (const other of this.open.values()) {
          if (other !== chat && other.previewTurn)
            preview.concurrent = other.previewTurn.concurrent = true;
        }
      },
    });
    if (selection) chat.select(selection);
    else chat.mode = this.defaultMode;
    chat.tabId = tabId;
    chat.number = ++this.number;
    this.open.set(tabId, chat);
    return chat;
  }
  current(session) {
    return this.open.get(session?.tabId) || this.last;
  }
  get(tabId) {
    const chat = this.open.get(tabId);
    check(chat, '对话已关闭，请重新选择。', 'STALE_TAB', 409);
    return chat;
  }
  owner(token) {
    return [...this.open.values()].find((chat) => sameToken(token, chat.connection.token));
  }
  get busy() {
    return [...this.open.values()].some((c) => c.turnId || c.sending || c.connecting || c.refreshing);
  }
  summary() {
    const tabs = [...this.open.values()].map((c) => ({
      tabId: c.tabId,
      threadId: c.threadId,
      title: c.title || '新对话 ' + c.number,
      mode: c.mode,
      busy: !!(c.sending || c.turnId),
      pending: c.permissions.items.size > 0,
      error: !!c.error,
    }));
    return { tabs, revision: this.revision };
  }
  state(chat, summary = this.summary()) {
    return { ...chat.state(), tabId: chat.tabId, defaultMode: this.defaultMode, ...summary };
  }
  publish(chat) {
    this.revision++;
    this.changed(chat);
  }
  focus(session, chat) {
    session.tabId = chat.tabId;
    this.last = chat;
    this.publish(chat);
    return this.state(chat);
  }
  select(session, data) {
    const existing = data.threadId && [...this.open.values()].find((c) => c.threadId === data.threadId);
    const chat = existing || this.create(data.threadId || data.mode !== undefined ? data : undefined);
    return this.focus(session, chat);
  }
  async remove(chat, sessions) {
    check(!chat.sending && !chat.turnId && !chat.connecting && !chat.refreshing,
      '对话仍在运行，请等待完成或先停止该对话。', 'BUSY', 409);
    const index = [...this.open.keys()].indexOf(chat.tabId);
    this.open.delete(chat.tabId);
    const rest = [...this.open.values()];
    const next = rest[index] || rest.at(-1) || this.create();
    if (this.last === chat) this.last = next;
    for (const session of sessions) {
      if (session.tabId === chat.tabId) session.tabId = next.tabId;
      session.files?.delete(chat.tabId);
    }
    this.publish(next);
    await chat.close();
  }
  setAuto(chat, enabled) {
    // One subscriber per project, so a review can trigger only one analysis.
    if (enabled) check(chat.mode === 'read-only', '自动分析仅限只读会话');
    for (const other of this.open.values()) {
      if (other !== chat && other.auto && (enabled || !chat)) other.setAuto(false);
    }
    chat?.setAuto(enabled);
  }
  enqueue(events, session) {
    // A previous read-only tab can remain open in the background. It must
    // never consume a rejection submitted from a different development tab.
    if (!session) return;
    const chat = this.open.get(session.tabId);
    if (chat?.auto) chat.enqueue(events);
  }
  async close() {
    await Promise.allSettled([...this.open.values()].map((chat) => chat.close()));
    this.open.clear();
  }
}
