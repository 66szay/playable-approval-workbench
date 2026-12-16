import { $ } from '../ui/dom.js';
import { controls } from './elements.js';
import { createClient, desktop } from './client.js';
import { mountDesktop } from './desktop.js';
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
    started = false,
    shell,
    lastProject;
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
    if (next === 'chat' && data) chat.render();
  }
  for (const b of document.querySelectorAll('[data-co-view]')) b.onclick = () => switchView(b.dataset.coView);
  function openChat() {
    document.body.removeAttribute('data-launch');
    host.setPane('codex');
    switchView('chat');
    if (client.online) $('co-text').focus();
  }
  function projectChanged() {
    context.clear();
    $('co-text').value = '';
    switchView('chat');
  }
  function offline(message) {
    if (desktop) {
      revision++;
      clearTimeout(refreshTimer);
      data = null;
      sync.detach();
      ui.close();
      $('co-offline').hidden = false;
      for (const name of ['online', 'project', 'sessions', 'new', 'unread']) $('co-' + name).hidden = true;
      shell?.offline(message);
      notice('');
    }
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
    shell?.chat();
    if (data.chat.error && data.chat.threadId) notice(data.chat.error);
  }
  async function connected(projectId) {
    try {
      notice('');
      await refresh();
      if (!data || projectId !== data.project.id) throw Error('本机工程不一致，请重新配对。');
      if (desktop && lastProject && lastProject !== projectId) {
        projectChanged();
      }
      lastProject = projectId;
      await sync.bind(data);
      if (!client.online || projectId !== data?.project.id) return;
      shell?.online();
      $('co-offline').hidden = true;
      for (const name of ['online', 'project', 'sessions', 'new']) $('co-' + name).hidden = false;
      if (desktop) {
        if (data.chat.status === 'offline' && data.chat.binary) {
          await api('chat/connect');
          await refresh();
        }
      } else if (!started) {
        started = true;
        openChat();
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
      shell?.chat();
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
  if (desktop) shell = mountDesktop({ ...common, client, offline, openChat, projectChanged });
  else client.start();
  return {
    ...sync,
    show() {
      if (client.online) schedule();
    },
  };
}
