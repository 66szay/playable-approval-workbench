import { $ } from '../ui/dom.js';
import { controls } from './elements.js';
import { createClient } from './client.js';
import { createSync } from './sync.js';
import { createContext } from './context.js';
import { createJobsView } from './jobs-view.js';
import { conversation } from './conversation.js';

export function mountCollaboration(host) {
  let data = null,
    view = 'chat',
    revision = 0,
    noticeTimer,
    refreshTimer,
    started = false;
  function notice(message, persist = false) {
    clearTimeout(noticeTimer);
    $('co-notice').hidden = !message;
    $('co-notice').textContent = message;
    if (!persist) noticeTimer = setTimeout(() => ($('co-notice').hidden = true), 6000);
  }
  const ui = controls(notice);
  const client = createClient({ event, connected, offline });
  const api = client.request;
  const sync = createSync({
    client,
    capture: host.capture,
    current: host.current,
    notice,
    refresh: schedule,
  });
  const common = { ...host, api, ui, state: () => data, notice, sync, switchView, refresh };
  const context = createContext(common);
  const jobs = createJobsView(common);
  const chat = conversation({ ...common, context });
  function switchView(next) {
    view = next;
    for (const b of document.querySelectorAll('[data-co-view]')) {
      const chosen = b.dataset.coView === view;
      b.setAttribute('aria-pressed', String(chosen));
      $('co-' + b.dataset.coView).hidden = !chosen;
    }
    if (next === 'chat') chat.render();
  }
  for (const b of document.querySelectorAll('[data-co-view]')) b.onclick = () => switchView(b.dataset.coView);
  function offline(message) {
    $('co-connection').textContent = '已离线';
    $('co-connection').dataset.ok = 'false';
    if (message) notice(message, true);
  }
  function schedule() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refresh().catch((e) => notice(e.message)), 120);
  }
  async function refresh() {
    if (!client.online) return;
    const version = ++revision;
    const state = await api('state');
    if (version !== revision) return;
    data = state;
    context.render();
    jobs.render();
    chat.render();
    if (data.chat.error && data.chat.threadId) notice(data.chat.error);
  }
  async function connected(projectId) {
    try {
      notice('');
      await refresh();
      if (!data || projectId !== data.project.id) throw Error('本机工程不一致，请重新配对。');
      await sync.bind(data);
      $('co-offline').hidden = true;
      for (const name of ['online', 'project', 'sessions', 'new']) $('co-' + name).hidden = false;
      if (!started) {
        started = true;
        host.setPane('codex');
        if (data.project.demo && !data.snapshot && !host.current() && data.project.entryStatus?.hash)
          await chat.openEntry();
      }
    } catch (e) {
      notice(e.message, true);
    }
  }
  function event(type, value) {
    if (!data) return;
    if (type === 'chat') {
      data.chat = value;
      chat.render();
      if (value.error) notice(value.error);
      return;
    }
    if (type === 'delta' || type === 'message') {
      chat.event(type, value);
      return;
    }
    if (type === 'events' && value.some((v) => v.kind === 'review.changes')) {
      notice('有新的退回记录 · 可在「审批与批注」里查看');
      if (document.body.dataset.workspace !== 'codex') host.toast('收到新的退回记录 · 可在 Codex 协同里查看');
    }
    if (type === 'jobs' && value?.state === 'succeeded') notice('候选包已通过检查，可在「候选导出」复验。');
    if (type === 'warning') notice(value.at(-1));
    schedule();
  }
  client.start();
  return {
    ...sync,
    show() {
      if (client.online) schedule();
    },
  };
}
