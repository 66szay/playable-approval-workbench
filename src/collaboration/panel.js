import { $ } from '../ui/dom.js';
import { controls } from './elements.js';
import { createReferences } from './references.js';
import { createClient, desktop, filePage } from './client.js';
import { mountDesktop } from './desktop.js';
import { mountBrowser } from './browser.js';
import { createSync } from './sync.js';
import { createContext } from './context.js';
import { createJobsView } from './jobs-view.js';
import { conversation } from './conversation.js';
import { showModels } from './models.js';

export function mountCollaboration(host) {
  let data = null,
    view = 'chat',
    revision = 0,
    noticeTimer,
    refreshTimer,
    start,
    shell,
    browser,
    fileProject,
    projectSession,
    // undefined = standalone session, null = no project selected.
    target;
  function notice(message, persist = false) {
    clearTimeout(noticeTimer);
    $('co-notice').hidden = !message;
    $('co-notice').textContent = message;
    if (!persist) noticeTimer = setTimeout(() => ($('co-notice').hidden = true), 6000);
  }
  const ui = controls(notice);
  const client = createClient({ event, connected, offline });
  function api(action, payload, ...args) {
    if (!data) throw Error('请先关联当前工程。');
    if (data.chat.tabId && (action === 'preview' || action.startsWith('chat/')) && !(payload instanceof Blob))
      payload = { tabId: data.chat.tabId, ...payload };
    return client.request(action, payload, ...args);
  }
  const sync = createSync({
    client,
    capture: host.capture,
    current: host.current,
    notice,
    refresh: schedule,
    submitted: (report) => context.submitted(report),
    received: (report, receipt) => context.received(report, receipt),
  });
  const common = { ...host, api, ui, state: () => data, notice, sync, switchView, refresh };
  const context = createContext(common);
  const jobs = createJobsView(common);
  const references = createReferences({ ...common, openChat });
  ui.wire($('co-references'), () => references.open());
  const chat = conversation({ ...common, context, references });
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
  // The launcher can pair a folder, but only a live, verified project session
  // can issue Git operations. Never keep a handle across a reconnect.
  function endSession() {
    if (!projectSession) return;
    const { ref } = projectSession;
    projectSession = null;
    host.projectSession(ref, null);
  }
  window.addEventListener('pagehide', endSession);
  function hideService() {
    endSession();
    revision++;
    clearTimeout(refreshTimer);
    data = null;
    if (!references.keepLocalOpen()) ui.close();
    for (const name of ['online', 'project', 'sessions', 'new', 'unread', 'binding', 'offline'])
      $('co-' + name).hidden = true;
  }
  function resetProject() {
    hideService();
    context.clear();
    chat.clear();
    showModels(null);
    notice('');
    $('co-text').value = '';
    $('co-root').textContent = $('co-root').title = '';
    for (const name of ['record-count', 'job-count', 'records', 'task-list', 'attention'])
      $('co-' + name).replaceChildren();
    switchView('chat');
  }
  function binding(message, action = '') {
    const ref = target?.ref;
    $('co-offline').hidden = true;
    $('co-binding').hidden = false;
    $('co-connection').textContent = ref ? '待关联' : '待选择工程';
    $('co-connection').dataset.ok = 'false';
    $('co-binding-name').textContent = ref?.doc.name || '选择协同工程';
    $('co-binding-help').textContent = message || '新建或打开工程后，在同一目录开发、预览和审批。';
    $('co-bind').textContent = action;
    $('co-bind').hidden = !action;
    $('co-create-project').hidden = $('co-open-project').hidden = !!ref;
  }
  $('co-create-project').onclick = () => $('project-new').click();
  $('co-open-project').onclick = () => $('project-open').click();
  $('co-bind').onclick = () => associate(target, true);
  // Pair the live directory handle without activating a project again. In
  // particular, don't clear the editor, re-import a playable or reset its frame.
  function connectFile(token) {
    endSession();
    client.attachFile(token);
    start = Promise.resolve();
    if (!fileProject?.folder) {
      target = null;
      binding(fileProject ? '请先将当前工程保存到本机目录，再进行协同。' : '');
      return;
    }
    if (target?.ref !== fileProject) sync.changeProject(true);
    target = { ref: fileProject, confirmed: false };
    associate(target);
  }
  function bindDevelopment(ref) {
    references.bind(ref);
    if (filePage) fileProject = ref;
    if (!desktop && !start) return false;
    const pairing = desktop ? client.online : client.launcher;
    sync.changeProject(!!ref);
    target = ref ? { ref, confirmed: false } : null;
    // Ask the native host about in-flight work before clearing the old view.
    const proceed = !desktop || !ref?.folder?.nativeKey || shell.bindProject(ref.folder.nativeKey);
    resetProject();
    if (target) {
      if (filePage && !ref.folder) return binding('请将当前工程保存到本机目录，再进行协同。');
      if (!proceed) return binding('协同已暂停，当前预览和批注仍保存在本工程。', '重新关联');
      if (desktop && ref.folder?.nativeKey) binding('正在关联本机开发目录…');
      else associate(target);
      return pairing;
    } else if (desktop || client.launcher) {
      if (!desktop) client.reset();
      binding();
    } else $('co-offline').hidden = false;
  }
  function associate(next, manual = false) {
    if (!next || next !== target) return;
    // A toolbar click can arrive while initial binding or a directory picker is in flight.
    next.linking ??= linkProject(next, !!(manual && next.pick)).finally(() => {
      next.linking = null;
    });
    return next.linking;
  }
  async function linkProject(next, pick) {
    const { ref } = next;
    if (desktop) {
      if (!ref.folder?.nativeKey) return binding('请从「打开工程」重新选择工程根目录。');
      if (shell.bindProject(ref.folder.nativeKey)) binding('正在关联本机开发目录…');
      return;
    }
    await start;
    if (next !== target) return;
    if (!client.launcher) {
      $('co-binding').hidden = true;
      $('co-offline').hidden = false;
      return;
    }
    binding('正在核对工程目录…');
    try {
      next.pick = false;
      next.failure = '';
      next.confirmed = true;
      await client.bindProject(ref, pick);
    } catch (error) {
      if (next !== target) return;
      next.confirmed = false;
      next.failure = error.message;
      if (filePage && (!client.launcher || error instanceof TypeError)) {
        offline('本机服务已断开，请在此页重新连接。');
        return;
      }
      next.pick = !filePage && ['PICK_REQUIRED', 'PICK_CANCELLED', 'PICK_MISMATCH'].includes(error.code);
      binding(
        next.pick
          ? (error.code === 'PICK_REQUIRED' ? '' : error.message + ' ') +
            '请在系统窗口选择当前工程文件夹「' + ref.folder.name + '」。核对成功后，协同会直接读写该目录。'
          : '尚未关联工程，已暂停同步。' + error.message,
        next.pick ? '确认工程目录' : '重试关联',
      );
    }
  }
  async function openProjectFolder(ref) {
    if (!start || (filePage && !client.launcher)) throw Error('请在「协同」中连接本机服务，再打开工程文件夹。');
    const next = target;
    if (!ref?.folder || next?.ref !== ref) throw Error('请重新打开当前工程。');
    await next.linking;
    if (!client.launcher) throw Error('请通过本机协同服务重新配对，再打开工程。');
    if (next.pick) await associate(next, true);
    if (next !== target) throw Error('工程已切换，请重新点击文件夹图标。');
    if (!next.confirmed || !client.paired)
      throw Error(next.failure || '请在「协同」中重新关联当前工程。');
    try {
      await client.request('project/open-folder', { id: ref.doc.id });
    } catch (error) {
      if (error.status === 404) throw Error('请重启新版协同服务，再打开工程文件夹。');
      if (error instanceof TypeError) throw Error('无法连接本机协同服务，请检查服务是否正在运行。');
      throw error;
    }
  }
  function projectApplied(key) {
    if (!target || target.ref.folder?.nativeKey !== key) return;
    target.confirmed = true;
    if (client.online) connected();
    else if ($('ds-bar').dataset.status === 'stopped') offline('');
  }
  function projectChanged() {
    sync.changeProject();
    resetProject();
    if (target) {
      target.confirmed = false;
      binding('开发目录已调整。请重新关联当前工程再同步。', '重新关联');
    } else target = undefined;
  }
  function offline(message) {
    hideService();
    sync.detach();
    shell?.offline(message);
    notice('');
    if (target === null && !filePage) return binding();
    if (target && !target.confirmed && desktop) return binding('协同已暂停，请关联当前工程。', '重新关联');
    $('co-offline').hidden = false;
    $('co-connection').textContent = '已离线';
    $('co-connection').dataset.ok = 'false';
    browser?.offline();
    if (message) notice(message, true);
  }
  function schedule() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refresh().catch((e) => notice(e.message)), 120);
  }
  function render(state) {
    if (target) state.project.name = target.ref.doc.name;
    if (data && state.chat.revision < data.chat.revision) state.chat = data.chat;
    data = state;
    context.render();
    context.reloadHistory();
    jobs.render();
    chat.render();
    shell?.chat();
    if (data.chat.error && data.chat.threadId) notice(data.chat.error);
  }
  async function refresh() {
    if (!client.online || !data) return;
    const version = ++revision;
    const state = await api('state');
    if (version !== revision) return;
    if (state.project.id !== data.project.id || (target && state.project.workbenchId !== target.ref.doc.id)) {
      sync.changeProject(!!target);
      resetProject();
      return binding('工程目录已变化，已暂停同步。请重新打开工程。');
    }
    render(state);
  }
  async function connected(projectId) {
    if (target === null || (target && !target.confirmed)) return;
    const next = target;
    const version = ++revision;
    try {
      notice('');
      const state = await client.request('state');
      if (version !== revision || next !== target) return;
      if ((projectId && projectId !== state.project.id) ||
          (target && state.project.workbenchId !== target.ref.doc.id)) {
        endSession();
        binding('协同目录与当前工程不一致，已暂停同步。', '重新关联');
        return;
      }
      shell?.online();
      browser?.online();
      if (!target && state.browserLauncher && state.project.demo) {
        sync.changeProject();
        target = null;
        binding();
        const resume = client.resumeProject;
        if (resume) {
          if (await host.resumeAuthorized(resume)) openChat();
          else if (!target) host.toast('请在最近工程中打开「' + resume.name + '」并授权访问目录。');
        }
        return;
      }
      await sync.bind(state);
      if (!client.online || next !== target || version !== revision) return;
      chat.reconnect(state.chat);
      render(state);
      if (target?.ref) {
        host.coversReady();
        if (target.ref.folder && target.confirmed && state.project.gitManagement) {
          const ref = target.ref;
          const session = {
            ref,
            firstVersion: state.project.versionCount,
            active: () => projectSession === session && client.online && next === target && next.confirmed &&
              data?.project.id === state.project.id && data.project.workbenchId === ref.doc.id,
            request(action, payload) {
              if (!session.active()) throw Error('当前工程的协同连接已断开');
              return api('project/git' + action, { id: ref.doc.id, ...payload }, action === '-preview');
            },
          };
          projectSession = session;
          host.projectSession(ref, session);
        }
      }
      $('co-offline').hidden = $('co-binding').hidden = true;
      for (const name of ['online', 'project', 'sessions', 'new']) $('co-' + name).hidden = false;
      if (!desktop && !target && document.body.hasAttribute('data-launch')) {
        openChat();
        if (data.project.demo && !data.snapshot && !host.current() && data.project.entryStatus?.hash)
          await chat.openEntry();
      }
      if ((desktop || data?.browserLauncher) && data?.chat.status === 'offline' && data.chat.binary) {
        await api('chat/connect');
        await refresh();
      }
    } catch (e) {
      if (next === target) notice(e.message, true);
    }
  }
  function event(type, value) {
    if (!data) return;
    if (type === 'tabs') {
      if (value.revision < data.chat.revision) return;
      Object.assign(data.chat, value);
      chat.renderTabs();
      return;
    }
    if (type === 'chat') {
      if (value.revision < data.chat.revision) return;
      if (data.chat.error && !value.error && $('co-notice').textContent === data.chat.error) notice('');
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
      if (value.some((v) => v.kind === 'review.changes' && v.source === 'inbox')) {
        notice('收到新的退回记录 · 可在「审批与批注」里查看');
        if (document.body.dataset.workspace !== 'codex') host.toast('收到新的退回记录 · 可在 Codex 协同里查看');
      }
    }
    if (type === 'jobs' && value?.state === 'succeeded') notice('候选包已通过检查，可在「候选导出」复验。');
    if (type === 'warning') notice(value.at(-1));
    schedule();
  }
  if (desktop) shell = mountDesktop({ ...common, client, offline, openChat, projectChanged, projectApplied, hasDraft: chat.hasDraft });
  else {
    browser = mountBrowser({ client, ui, openChat, connectFile, toast: host.toast });
    if (location.protocol === 'http:' && location.hostname === '127.0.0.1') start = client.start();
  }
  if (browser || shell) window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.repeat || event.isComposing || !event.ctrlKey || !event.altKey ||
      event.shiftKey || event.metaKey || event.target.isContentEditable ||
      event.target.closest?.('input, textarea, select') || document.querySelector('dialog[open]')) return;
    const action = { KeyX: 'stop', KeyR: 'restart' }[event.code];
    if (!action) return;
    event.preventDefault();
    (browser || shell).control(action);
  });
  return {
    ...sync,
    authorAutoplay() {
      openChat();
      if (!client.online || !data) return host.toast('请先连接当前工程的协同服务，再点「协同编写」');
      if (!data.project.canEdit || data.chat.mode === 'read-only')
        return host.toast('请在绑定工程的可写对话中编写托管脚本');
      const input = $('co-text');
      if (input.value.trim()) return host.toast('已保留当前草稿，请在空白对话中使用「协同编写」');
      input.value = '请根据本工程最初的策划案、已确认的改动和当前玩法实现，为独立预览包编写或更新自动托管脚本。' +
        '只在预览副本中加入托管数据和只读进度接口，保持正式构建与渠道包不变。' +
        '按当前阶段与最近未完成点位接管，允许玩家打断后原地续玩。请在工作台核实中途接管、再次接管和实际结局，不点击下载入口。';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    },
    showDrafts: context.showDrafts,
    openRecord: (sessionId, row) => context.openRecord(sessionId, row).catch((e) => host.toast(e.message)),
    renderDrafts: () => data && context.render(),
    bindDevelopment,
    versionCover(ref, hash, signal) {
      if (!client.online || !ref.folder || target?.ref !== ref || data?.project.workbenchId !== ref.doc.id)
        return null;
      return api('project/thumbnail', { id: ref.doc.id, hash }, true, signal);
    },
    openProjectFolder,
    show() {
      if (context.takeFocus()) switchView('chat');
      if (client.online) schedule();
      else browser?.revisit();
    },
  };
}
