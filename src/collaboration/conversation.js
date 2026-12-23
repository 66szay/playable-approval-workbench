import { showModels, wireModels } from './models.js';
import { $ } from '../ui/dom.js';
import { formattedMessage, diffView, toolLabel } from './message.js';
import { el, box, toggle, field, short, time } from './elements.js';

const statusLabels = {
  completed: '已完成',
  failed: '失败',
  inProgress: '执行中',
  interrupted: '已中断',
  declined: '未授权',
};
export function conversation({
  toast,
  ui,
  api,
  state,
  context,
  refresh,
  notice,
  sync,
  current,
  switchView,
  managedProject,
  playCard,
  load,
}) {
  const { btn, wire, open, close } = ui;
  const stream = $('co-stream'),
    messages = $('co-messages'),
    input = $('co-text');
  let scrolled = true,
    thread = null,
    permissionsKey = null;
  const views = new Map();
  const bottom = () => {
    if (scrolled) stream.scrollTop = stream.scrollHeight;
  };
  stream.addEventListener('scroll', () => {
    scrolled = stream.scrollHeight - stream.clientHeight - stream.scrollTop < 40;
  });
  function message(item) {
    let view = views.get(item.id);
    if (!view) {
      view = box('co-msg');
      view.dataset.type = item.type;
      views.set(item.id, view);
      messages.append(view);
    }
    if (item.type === 'preview') {
      const play = btn('▶ 试玩', async () => {
        await playCard(item, () => api('preview', { id: item.id }, true));
      }, 'accent');
      play.disabled = !!state().chat.busy;
      view.replaceChildren(box('co-package',
        box('co-package-info', el('strong', item.name),
          el('small', time(item.at) + ' · ' + short(item.hash) + ' · ' + Math.ceil(item.bytes / 1024) + ' KB')), play));
    } else if (item.type === 'user' || item.type === 'notice' || item.type === 'assistant') {
      if (item.type === 'assistant' && item.status === 'completed')
        view.replaceChildren(formattedMessage(item.text));
      else view.textContent = item.text;
      if (item.image || item.refs?.length)
        view.append(el('small', [...(item.refs || []), ...(item.image ? ['附有截图'] : [])].join(' · ')));
    } else {
      const heading = { command: '命令', tool: '工具', file: '文件修改', diff: '代码差异' }[item.type];
      const more = el('details');
      more.open = view.querySelector('details')?.open || false;
      const name = item.type === 'tool' ? ' · ' + toolLabel(item.text) : '';
      more.append(
        el('summary', [heading + name, statusLabels[item.status]].filter(Boolean).join(' · ')),
        item.type === 'diff'
          ? diffView(item.text)
          : el('pre', [item.text, item.detail].filter(Boolean).join('\n')),
      );
      view.replaceChildren(more);
    }
    $('co-welcome').hidden = true;
    bottom();
  }
  function event(type, data) {
    if (data.threadId !== thread) return;
    if (type === 'message') {
      message(data.item);
      // Directory projects use the build watcher. Only follow live AI output in standalone sessions.
      if (data.item.type === 'preview' && !managedProject()) {
        const projectId = state().project.id;
        const prior = current();
        api('preview', { id: data.item.id }, true).then(content => {
          if (managedProject() || current() !== prior || state()?.project.id !== projectId ||
              thread !== data.threadId || document.querySelector('dialog[open]')) return;
          return load(new File([content], data.item.name, { type: 'text/html' }));
        }).catch(e => notice(e.message));
      }
    }
    if (type === 'delta') {
      let node = views.get(data.id);
      if (!node) {
        message({ id: data.id, text: '', type: 'assistant' });
        node = views.get(data.id);
      }
      if (!node.firstChild) node.append(document.createTextNode(''));
      if (node.firstChild.nodeType === Node.TEXT_NODE) node.firstChild.appendData(data.delta);
      bottom();
    }
  }
  function render() {
    const { project, snapshot, chat, dirty } = state();
    const ready = chat.status === 'connected';
    const busy = chat.busy;
    const connection = $('co-connection');
    connection.textContent = ready ? '已连接' : chat.status === 'connecting' ? '连接中' : '服务在线';
    connection.dataset.ok = String(ready);
    const write = chat.mode !== 'read-only';
    const full = chat.mode === 'danger-full-access';
    const empty = !snapshot && !current()?.ready;
    $('codex-pane').dataset.mode = write ? 'write' : 'read';
    $('co-mode').textContent = full ? '完全访问' : write ? '可写入源码' : '只读';
    $('co-kind').textContent = full ? '完全访问' : write ? '工程开发' : '只读分析';
    $('co-welcome').querySelector('h3').textContent = write
      ? empty ? '想做一款什么试玩？' : '想修改哪些内容？'
      : empty ? '想聊聊什么玩法？' : '想了解哪部分？';
    $('co-switch').hidden = !write && !project.canEdit;
    $('co-mode').classList.toggle('co-full', full);
    $('co-switch').disabled = !!busy;
    $('co-welcome').querySelector('.co-prompts').hidden = empty || write;
    input.placeholder = write ? '描述玩法或修改要求，Enter 发送…' : '提问或讨论方案，不会修改文件…';
    $('co-root').textContent = project.name + (snapshot ? ' · ' + snapshot.packages.length + ' 包' : '');
    $('co-sync').hidden = !current()?.ready;
    $('co-root').title = project.root;
    $('co-sync').textContent = dirty ? '待同步' : '同步';
    $('co-sync').disabled = !current()?.ready;
    $('co-entry').disabled = !!busy;
    $('co-entry').hidden = !project.entry;
    $('co-entry').textContent = '刷新预览';
    $('co-entry').title = '重新读取工程入口 ' + project.entry;
    $('co-connect').hidden = ready;
    $('co-connect').disabled = chat.status === 'connecting';
    $('co-help').textContent =
      chat.cocosPreparing ? '正在准备 Cocos 3.8.8 · 检查本机工具并下载缺少的依赖，首次可能需要数分钟。' : chat.error ||
      (write
        ? '可直接创建或修改文件。' + (project.entry ? '入口 ' + project.entry : '')
        : project.canEdit ? '如需改动文件，请新建工程写入会话。' : '在设置中绑定工程后可开启写入。');
    showModels(chat);
    $('co-new').disabled = !!busy;
    $('co-send').textContent = busy ? '补充 ↑' : '发送 ↑';
    $('co-send').disabled = busy && !chat.turnId;
    $('co-stop').hidden = !chat.turnId;
    $('co-progress').hidden = !busy;
    if (thread !== chat.threadId) {
      thread = chat.threadId;
      views.clear();
      messages.replaceChildren();
      scrolled = true;
    }
    $('co-welcome').hidden = chat.messages.length > 0 || !!busy;
    for (const m of chat.messages) {
      if (views.has(m.id) && m.type === 'assistant' && m.status === 'inProgress' && busy) continue;
      message(m);
    }
    attention();
    if (permissionsKey && !chat.permissions.some((p) => p.key === permissionsKey)) {
      if (ui.dialog.open && ui.body.querySelector('[data-permission]')) close();
      permissionsKey = null;
    }
  }
  function attention() {
    const chat = state().chat;
    const pending = chat.permissions[0];
    const waiting = state().jobs.filter((j) => j.state === 'waiting').length;
    const alert = $('co-attention');
    alert.hidden = !pending && !waiting;
    if (pending)
      alert.replaceChildren(
        el('strong', pending.title),
        btn('查看请求', () => approval(pending)),
      );
    else if (waiting)
      alert.replaceChildren(
        el('span', waiting + ' 个导出计划等待确认'),
        btn('查看', () => switchView('jobs')),
      );
    $('co-unread').hidden = !pending && !waiting;
  }
  function approval(p) {
    permissionsKey = p.key;
    const info = el('div', p.reason);
    info.dataset.permission = p.key;
    const list = [info],
      questions = [];
    if (p.details) list.push(el('pre', p.details));
    if (p.method.includes('commandExecution'))
      list.push(el('p', '这可能在沙箱之外执行命令。请核对完整命令、工作目录与影响范围。', 'co-warn'));
    for (const q of p.questions || []) {
      const entry = field(q.question);
      questions.push({ id: q.id, entry });
      list.push(entry.label);
      if (q.options.length)
        list.push(box('co-actions', ...q.options.map((opt) => btn(opt, () => (entry.control.value = opt)))));
    }
    const answer = async (allow) => {
      const answers = Object.fromEntries(questions.map(({ id, entry }) => [id, entry.control.value]));
      await api('chat/permission', { key: p.key, allow, answers });
      close();
      await refresh();
    };
    open(p.title, list, [
      btn('拒绝', () => answer(false)),
      btn(questions.length ? '提交回答' : '仅允许本次', () => answer(true), 'accent'),
    ]);
  }
  async function send() {
    const chat = state().chat;
    const text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    scrolled = true;
    if (current()?.ready && sync.dirty) await sync.sync();
    try {
      await api('chat/send', {
        message: text,
        ...context.payload(),
        steer: !!chat.turnId,
        turnId: chat.turnId,
      });
      if (text === input.value.trim()) {
        input.value = '';
        context.clear();
      }
    } finally {
      await refresh();
    }
  }
  async function select(threadId, mode) {
    const write = mode !== 'read-only';
    const full = mode === 'danger-full-access';
    if (write) {
      if (current()?.ready) await sync.sync(true);
      if (
        !confirm(
          full ? '允许 Codex 完全访问这台电脑？除工程外，还能读写其他文件、联网及执行命令，无需逐次确认。仅对可信任务开启。工程为\n' + state().project.root :
          '允许 Codex 在以下工程内直接修改源码？\n' +
            state().project.root +
            '\n请先保留未提交的修改。导出和产品审批仍需分别确认。',
        )
      )
        return;
    }
    await api('chat/select', { threadId, mode, confirmWrite: write, confirmFull: full });
    close();
    context.clear();
    switchView('chat');
    await refresh();
    input.focus();
  }
  async function openEntry() {
    await refresh();
    const entry = state().project.entryStatus;
    if (!entry?.hash) throw Error(entry?.error || '当前工程没有可用的 HTML 入口');
    const content = await api('entry', {}, true);
    close();
    await load(new File([content], entry.name, { type: 'text/html' }));
  }
  async function settings(history = false) {
    await refresh();
    const { chat, project, snapshot, warnings } = state();
    const choices = box('co-choices');
    function choice(mode, title, hint) {
      const button = btn(title, () => select(null, mode), 'co-choice');
      button.dataset.mode = mode;
      button.setAttribute('aria-label', title);
      button.append(el('small', hint));
      button.disabled = !!chat.busy || (mode !== 'read-only' && !project.canEdit);
      choices.append(button);
    }
    choice('read-only', '新建只读会话', '讨论方案、检查代码和审批意见。不会修改文件。');
    choice('workspace-write', '新建工程写入会话', project.canEdit
      ? '确认后可创建 HTML、修改源码。无需先导入包体。'
      : '请先在设置中绑定可写的工程目录和入口。');
    choice('danger-full-access', '新建完全访问会话', '可访问工程外文件、联网并执行命令，无需逐次确认。');
    const details = el('details', undefined, 'co-card');
    details.append(el('summary', '工程路径与协同设置'), el('pre',
      [project.root, '收件　' + project.inbox, '候选　' + project.output, chat.version].join('\n')));
    const data = [el('strong', project.name + (project.entry ? '  /  ' + project.entry : ''))];
    if (!history) data.push($('co-options'), el('strong', '权限 · 当前为' + $('co-mode').textContent + '，选择后新建对话'), choices);
    if (history && !chat.threads.length) data.push(el('p', '本工程暂无历史对话。'));
    if (project.demo)
      data.push(
        el(
          'small',
          '当前为练习工程。可在 Windows 版「设置」绑定开发目录和试玩入口。',
        ),
      );
    if (chat.error) data.push(el('p', chat.error, 'co-warn'));
    const auto = toggle('本次连接自动分析新退回意见', chat.auto);
    auto.control.disabled = chat.mode !== 'read-only';
    auto.control.onchange = async () => {
      try {
        await api('chat/auto', { enabled: auto.control.checked });
      } catch (e) {
        auto.control.checked = !auto.control.checked;
        ui.show(e.message);
      }
    };
    details.append(
      box(
        'co-card',
        auto.label,
        el(
          'p',
          '仅对新提交且匹配当前原件的退回记录触发。使用 Codex 额度，每小时最多 5 次。在本机保留审阅记录，自动分析会把对应文字与结构化证据发给模型。',
        ),
      ),
    );
    if (snapshot) {
      details.append(
        el('h3', '已同步的工作副本'),
        el(
          'pre',
          snapshot.packages
            .map(
              (p) =>
                (p.base ? '[基准] ' : '') + p.name + '\n原件 ' + short(p.hash) + '　当前 ' + short(p.working),
            )
            .join('\n'),
        ),
      );
    }
    if (state().sharedKnowledge)
      data.push(
        box(
          'co-card',
          el('strong', '已向本机 MCP 共享 ' + state().sharedKnowledge + ' 条选型摘要'),
          btn('停止共享', async () => {
            await api('library', { items: [] });
            await settings(history);
          }),
        ),
      );
    if (warnings.length) data.push(el('p', warnings.join('\n'), 'co-warn'));
    if (history && chat.threads.length) {
      data.push(el('h3', '本工程会话'));
      for (const t of chat.threads.slice(0, 25)) {
        data.push(
          box(
            'co-card',
            el('strong', t.title),
            el('small', (t.mode === 'read-only' ? '只读' : t.mode === 'danger-full-access' ? '完全访问' : '工程写入') + ' · ' + time(t.updated)),
            btn(t.id === chat.threadId ? '当前会话' : '继续会话', () => select(t.id, t.mode), 'co-link'),
          ),
        );
      }
    }
    data.push(details);
    open(history ? '历史会话' : 'Agent 设置', data);
  }
  wireModels({ api, state, refresh, notice, toast });
  wire($('co-root'), settings);
  wire($('co-sessions'), () => settings(true));
  wire($('co-switch'), settings);
  wire($('co-agent'), settings);
  wire($('co-new'), settings);
  wire($('co-send'), send);
  wire($('co-stop'), () => api('chat/stop'));
  wire($('co-entry'), openEntry);
  wire($('co-connect'), async () => {
    await api('chat/connect');
    await refresh();
  });
  wire($('co-sync'), async () => {
    await refresh();
    if (
      sync.previous !== state().snapshot?.id &&
      state().snapshot &&
      !confirm('本机服务中的快照来自其他页面。用此页的工作副本替换它？')
    )
      return;
    await sync.resync(state());
    notice('已同步到本机协同服务');
  });
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing && !e.shiftKey && !e.repeat) {
      e.preventDefault();
      $('co-send').click();
    }
  };
  return { render, event, attention, openEntry };
}
