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
export function conversation({ ui, api, state, context, refresh, notice, sync, current, switchView, load }) {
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
    if (item.type === 'user' || item.type === 'notice' || item.type === 'assistant') {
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
    if (type === 'message') message(data.item);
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
    $('co-mode').textContent = chat.mode === 'workspace-write' ? '工程写入' : '只读';
    $('co-root').textContent =
      project.name + ' · ' + (snapshot ? snapshot.packages.length + ' 包' : '未同步');
    $('co-root').title = project.root;
    $('co-sync').textContent = dirty ? '待同步' : '同步';
    $('co-sync').disabled = !current()?.ready;
    $('co-entry').hidden =
      !project.entryStatus?.hash ||
      (current() && snapshot?.packages.some((p) => p.base && p.hash === project.entryStatus?.hash));
    $('co-entry').textContent = project.demo ? '打开积分练习' : '打开工程入口';
    $('co-connect').hidden = ready;
    $('co-connect').disabled = chat.status === 'connecting';
    $('co-help').textContent =
      chat.error ||
      (ready
        ? '已连接本机 Codex。引用记录或画面后发送，所选上下文会交给模型。'
        : '可直接发消息连接本机 Codex。只做候选导出无需登录。');
    const picker = $('co-model');
    const choices = chat.models || [];
    if (picker.dataset.items !== JSON.stringify([choices, chat.model, chat.version])) {
      picker.dataset.items = JSON.stringify([choices, chat.model, chat.version]);
      picker.replaceChildren(
        ...(choices.length
          ? choices.map((m) => new Option(m.name, m.id))
          : [new Option(chat.model || chat.version || '本机 CLI', chat.model || '')]),
      );
    }
    picker.value = chat.model || '';
    picker.disabled = !!busy || !choices.length || !ready;
    $('co-model').title = chat.version || '';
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
    const write = mode === 'workspace-write';
    if (write) {
      if (current()?.ready) await sync.sync(true);
      if (
        !confirm(
          '允许 Codex 在以下工程内直接修改源码？\n' +
            state().project.root +
            '\n请先保留未提交的修改。导出和产品审批仍需分别确认。',
        )
      )
        return;
    }
    await api('chat/select', { threadId, mode, confirmWrite: write });
    close();
    context.clear();
    switchView('chat');
    await refresh();
    input.focus();
  }
  async function openEntry() {
    const entry = state().project.entryStatus;
    if (!entry?.hash) throw Error(entry?.error || '当前工程没有可用的 HTML 入口');
    const content = await api('entry', {}, true);
    close();
    await load(new File([content], entry.name, { type: 'text/html' }));
  }
  async function settings() {
    await refresh();
    const { chat, project, snapshot, warnings } = state();
    const actions = box(
      'co-actions',
      btn('新建只读会话', () => select(null, 'read-only')),
    );
    if (project.canEdit) actions.append(btn('新建工程写入会话', () => select(null, 'workspace-write')));
    if (project.entryStatus?.hash) actions.append(btn('载入工程入口', openEntry));
    if (chat.status !== 'connected')
      actions.append(
        btn('重新连接 Codex', async () => {
          await api('chat/connect');
          await settings();
        }),
      );
    const data = [
      el('h3', project.name),
      el(
        'pre',
        [
          project.root,
          project.entry
            ? '入口　' + project.entry + '　' + short(project.entryStatus?.hash)
            : '尚未指定工程入口',
          '收件　' + project.inbox,
          '候选　' + project.output,
          chat.version || chat.error,
        ].join('\n'),
      ),
      actions,
    ];
    if (project.demo)
      data.push(
        el(
          'small',
          '当前是独立练习工程。要开发真实项目，请将工程文件夹拖到启动器上，或在命令行指定 --project 与 --entry。',
        ),
      );
    if (chat.error) data.push(el('p', chat.error, 'co-warn'));
    const auto = toggle('本次连接自动分析新退回意见', chat.auto);
    auto.control.disabled = chat.mode === 'workspace-write';
    auto.control.onchange = async () => {
      try {
        await api('chat/auto', { enabled: auto.control.checked });
      } catch (e) {
        auto.control.checked = !auto.control.checked;
        ui.show(e.message);
      }
    };
    data.push(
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
      data.push(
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
            await settings();
          }),
        ),
      );
    if (warnings.length) data.push(el('p', warnings.join('\n'), 'co-warn'));
    if (chat.threads.length) {
      data.push(el('h3', '本工程会话'));
      for (const t of chat.threads.slice(0, 25)) {
        data.push(
          box(
            'co-card',
            el('strong', t.title),
            el('small', (t.mode === 'read-only' ? '只读' : '工程写入') + ' · ' + time(t.updated)),
            btn(t.id === chat.threadId ? '当前会话' : '继续会话', () => select(t.id, t.mode), 'co-link'),
          ),
        );
      }
    }
    open('工程与会话', data);
  }
  $('co-model').onchange = async () => {
    try {
      await api('chat/model', { model: $('co-model').value });
      await refresh();
    } catch (e) {
      notice(e.message);
      render();
    }
  };
  wire($('co-root'), settings);
  wire($('co-sessions'), settings);
  wire($('co-new'), () => select(null, 'read-only'));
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
