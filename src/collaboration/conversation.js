import { showModels, wireModels } from './models.js';
import { createAttachments } from './attachments.js';
import { chatStrip } from './chat-strip.js';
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
  versionInfo,
  noteVersion,
  starter,
  playCard,
  references,
  load,
}) {
  const { btn, wire, open, close } = ui;
  const attachments = createAttachments({api, ui, state, notice});
  const stream = $('co-stream'),
    messages = $('co-messages'),
    input = $('co-text');
  let scrolled = true,
    thread = null,
    permissionsKey = null;
  const views = new Map();
  const previews = new Map();
  const drafts = new Map();
  const stores = [attachments, context, references];
  let active, draft;
  const strip = chatStrip({
    btn,
    focus: (tabId) => tabId !== active && changeTab('focus', { tabId }),
    remove: (tabId) => {
      const value = drafts.get(tabId);
      if (value?.sending) return notice('消息正在发送，请稍后再关闭。');
      if (((tabId === active ? input.value : value?.text) || stores.some((s) => s.countFor(tabId))) &&
          !confirm('此对话有未发送的内容，关闭后会丢弃草稿。确认关闭？')) return;
      return changeTab('close', { tabId });
    },
    drop: (tabId) => {
      drafts.delete(tabId);
      for (const store of stores) store.drop(tabId);
    },
  });
  function activate(chat) {
    if (draft && active === chat.tabId) return false;
    if (draft) {
      draft.text = input.value;
      draft.scroll = scrolled ? null : stream.scrollTop;
    }
    active = chat.tabId;
    draft = drafts.get(active) || { text: drafts.size ? '' : input.value, scroll: null };
    drafts.set(active, draft);
    for (const store of stores) store.activate(active);
    input.value = draft.text;
    scrolled = draft.scroll == null;
    return true;
  }
  function renderTabs() {
    strip.render(state().chat, drafts);
    attention();
  }
  function reconnect(chat) {
    // A service restart creates a fresh initial tab. Keep the local editor
    // contents when reconnecting the same project without reloading the page.
    if (draft && chat.tabs?.length === 1 && !chat.threadId && !drafts.has(chat.tabId))
      drafts.set(chat.tabId, { text: input.value, scroll: null });
  }
  function hasDraft() {
    for (const [id, value] of drafts) {
      if ((id === active ? input.value : value.text).trim() || stores.some((s) => s.countFor(id))) return true;
    }
    return !!input.value.trim();
  }
  function renderSend() {
    const chat = state().chat;
    const button = $('co-send');
    button.textContent = draft.sending ? '准备中…' : chat.busy ? '补充 ↑' : '发送 ↑';
    button.disabled = !!draft.sending || (chat.busy && !chat.turnId);
    if (draft.sending) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
  }
  function preview(view, item) {
    const { tabId } = state().chat;
    const v = versionInfo(item.hash);
    const playing = v?.playing || (!managedProject() && current()?.ready && !state().dirty &&
      state().snapshot?.packages.some((p) => p.base && p.hash === item.hash));
    const play = btn(playing ? '▶ 重新试玩' : '▶ 试玩', async () => {
      await playCard(item, () => api('preview', { id: item.id, tabId }, true));
    }, 'accent');
    play.title = playing ? '从头重玩此版本' : '打开此版本';
    play.disabled = !!state().chat.busy;
    const head = box('co-package-head', el('strong', '已生成'));
    if (v) head.append(el('span', 'v' + v.seq));
    const summary = item.summary || v?.summary || item.name;
    const description = el('p', summary);
    description.title = summary;
    const card = box('co-package', box('co-package-info', head, description,
      el('small', time(item.at) + ' · ' + Math.ceil(item.bytes / 1024) + ' KB')), play);
    card.dataset.playing = String(!!playing);
    card.title = item.name + ' · ' + short(item.hash);
    if (v?.thumbnail) {
      const image = el('img');
      image.src = v.thumbnail;
      image.alt = 'v' + v.seq + ' 试玩预览';
      card.prepend(image);
    }
    view.replaceChildren(card);
  }
  document.addEventListener('workbench-version', () => {
    if (state()) for (const [view, item] of previews) preview(view, item);
  });
  const bottom = () => {
    if (scrolled) stream.scrollTop = stream.scrollHeight;
  };
  stream.addEventListener('scroll', () => {
    scrolled = stream.scrollHeight - stream.clientHeight - stream.scrollTop < 40;
  });
  // Keep errors, requests and active work visible. Only consecutive finished
  // actions fold together, and each action retains its own details.
  function foldAction(view) {
    view.dataset.done = 'true';
    if (view.parentElement !== messages) return;
    const previous = view.previousElementSibling;
    let group = previous?.matches('.co-operations') ? previous : null;
    if (!group && previous?.matches('.co-msg[data-done]')) {
      group = el('details', undefined, 'co-operations');
      previous.before(group);
      group.open = !!previous.querySelector('details[open]');
      group.append(el('summary'), previous);
    }
    if (!group) return;
    group.append(view);
    group.firstElementChild.textContent = '已完成 ' + (group.childElementCount - 1) + ' 项操作';
  }
  function message(item) {
    let view = views.get(item.id);
    if (!view) {
      view = box('co-msg');
      view.dataset.type = item.type;
      views.set(item.id, view);
      const reply = item.type === 'preview' && views.get(item.replyId);
      if (reply?.parentElement === messages) reply.after(view);
      else messages.append(view);
    }
    if (item.type === 'preview') {
      if (!previews.has(view) && item.summary) noteVersion(item);
      previews.set(view, item);
      preview(view, item);
    } else if (item.type === 'user' || item.type === 'notice' || item.type === 'assistant') {
      if (item.type === 'user' && (item.reviewCards?.length || item.files?.length || item.referencePaths?.length)) {
        const cards = context.updatedCards(item.reviewCards || []);
        const stamp = cards.map((c) => [c.hasImage, c.supersededBy].join('/')).join(',');
        if (view.dataset.feedback === stamp) return;
        view.dataset.feedback = stamp;
        view.replaceChildren(...context.history(cards));
        if (item.files?.length) view.append(attachments.history(item.files));
        if (item.referencePaths?.length) view.append(references.history(item.referencePaths));
        view.append(el('div', item.text), el('small',
          [item.automatic ? '自动分析' : '', item.imageCount ? '已发送 ' + item.imageCount + ' 张图片' :
            item.image ? '已附截图' : '', time(item.at)].filter(Boolean).join(' · ')));
        bottom();
        $('co-welcome').hidden = true;
        return;
      }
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
      if (item.status === 'completed' && item.type !== 'diff') foldAction(view);
    }
    $('co-welcome').hidden = true;
    bottom();
  }
  function event(type, data) {
    if (data.tabId !== active || data.threadId !== thread) return;
    if (type === 'message') {
      if (data.item.automatic) context.automatic(data.item);
      message(data.item);
      // An existing playable may be under review even when it isn't paused.
      // Keep its frame intact. The new card remains available for explicit playback.
      if (data.item.type === 'preview' && !managedProject() && !current()) {
        const projectId = state().project.id;
        api('preview', { id: data.item.id }, true).then(content => {
          if (managedProject() || current() || state()?.project.id !== projectId ||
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
    const switched = activate(chat);
    const ready = chat.status === 'connected';
    const busy = chat.busy;
    const connection = $('co-connection');
    connection.textContent = ready ? '已连接' : chat.status === 'connecting' ? '连接中' : '服务在线';
    connection.dataset.ok = String(ready);
    const write = chat.mode !== 'read-only';
    const full = chat.mode === 'danger-full-access';
    const blank = starter();
    const empty = blank || (!snapshot && !current()?.ready);
    $('codex-pane').dataset.mode = write ? 'write' : 'read';
    $('co-mode').textContent = full ? '完全访问' : write ? '可写入源码' : '只读';
    $('co-kind').textContent = full ? '完全访问' : write ? '工程开发' : '只读分析';
    $('co-welcome').querySelector('h3').textContent = write
      ? empty ? '想做一款什么试玩？' : '想修改哪些内容？'
      : blank ? '从空白工程开始' : empty ? '想聊聊什么玩法？' : '想了解哪部分？';
    $('co-develop').hidden = !blank || !project.canEdit;
    $('co-switch').hidden = !write && !project.canEdit;
    $('co-mode').classList.toggle('co-full', full);
    $('co-welcome').querySelector('.co-prompts').hidden = empty || write;
    input.dataset.placeholder = write ? '描述玩法或修改要求，Enter 发送…' : '提问或讨论方案，不会修改文件…';
    if (!context.hasFeedback) input.placeholder = input.dataset.placeholder;
    $('co-root').textContent = project.name +
      (blank ? ' · 开发中' : snapshot ? ' · ' + snapshot.packages.length + ' 包' : '');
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
    $('co-help').textContent = chat.cocosPreparing ? '正在准备 Cocos 3.8.8 · 检查本机工具并下载缺少的依赖，首次可能需要数分钟。' : chat.error ||
      (blank && !write && project.canEdit
        ? '授权后，Codex 会在本工程的 ' + project.entry + ' 中开发试玩。首包自动预览，后续版本可手动打开。'
        : full
        ? '可读写工程外文件、联网和执行命令，无需逐次确认。' + (project.entry ? '入口 ' + project.entry : '')
        : write
        ? '可直接创建或修改文件。' + (project.entry ? '入口 ' + project.entry : '')
        : project.canEdit ? '如需改动文件，请新建工程写入会话。' : '在设置中绑定工程后可开启写入。');
    showModels(chat);
    $('co-upgrade').hidden = !!chat.tabs;
    $('co-new').disabled = !chat.tabs && !!busy;
    $('co-new').title = chat.tabs ? '新建对话 · ' +
      (chat.defaultMode === 'danger-full-access' ? '完全访问' : '只读') : '旧版服务，请重启新版服务以使用并行对话';
    renderSend();
    $('co-stop').hidden = !chat.turnId;
    $('co-stop').disabled = !!chat.turnId && draft.stopping === chat.turnId;
    $('co-progress').hidden = !busy;
    if (switched || thread !== chat.threadId) {
      thread = chat.threadId;
      views.clear();
      previews.clear();
      messages.replaceChildren();
      if (!switched) scrolled = true;
    }
    $('co-welcome').hidden = chat.messages.length > 0 || !!busy;
    for (const m of chat.messages) {
      if (views.has(m.id) && m.type === 'assistant' && m.status === 'inProgress' && busy) continue;
      message(m);
    }
    if (switched && !scrolled) stream.scrollTop = draft.scroll;
    renderTabs();
    if (switched && draft.error) {
      notice(draft.error);
      draft.error = '';
    }
    if (permissionsKey && !chat.permissions.some((p) => p.key === permissionsKey)) {
      if (ui.dialog.open && ui.body.querySelector('[data-permission]')) close();
      permissionsKey = null;
    }
  }
  function attention() {
    const chat = state().chat;
    const pending = chat.permissions[0];
    const other = chat.tabs?.find((t) => t.pending && t.tabId !== active);
    const waiting = state().jobs.filter((j) => j.state === 'waiting').length;
    const alert = $('co-attention');
    alert.hidden = !pending && !other && !waiting;
    if (pending)
      alert.replaceChildren(
        el('strong', pending.title),
        btn('查看请求', () => approval(pending)),
      );
    else if (other)
      alert.replaceChildren(el('strong', '其他对话需要回应'),
        btn('切换查看', () => changeTab('focus', { tabId: other.tabId })));
    else if (waiting)
      alert.replaceChildren(
        el('span', waiting + ' 个导出计划等待确认'),
        btn('查看', () => switchView('jobs')),
      );
    $('co-unread').hidden = alert.hidden;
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
  async function send(owner) {
    const { chat, project } = state();
    const text = input.value.trim();
    const refs = references.snapshot();
    if (!text && !context.hasFeedback && !attachments.count && !references.count) {
      input.focus();
      return;
    }
    const picked = attachments.snapshot();
    scrolled = true;
    try {
      // Capture every input before the first await. A tab can move to the
      // background even while a video uploads or a review image is rendered.
      const [batch, files, referenceIds] = await Promise.all([
        context.prepare(), attachments.prepare(picked), refs.prepare(), current()?.ready && sync.dirty && sync.sync(),
      ]);
      if (state()?.project.id !== project.id || drafts.get(chat.tabId) !== owner) return;
      const target = chat.tabId ? state().chat.tabs.find((t) => t.tabId === chat.tabId) : state().chat;
      if (target?.mode !== chat.mode || target?.threadId !== chat.threadId ||
          text !== (draft === owner ? input.value : owner.text).trim() ||
          !batch.valid() || !refs.valid()) throw Error('消息或引用已变化，请核对后发送。');
      await api('chat/send', {
        tabId: chat.tabId,
        expectedMode: chat.mode,
        message: text || batch.feedbackMessage || (referenceIds.length
          ? '请结合本轮参考作品及所附资料进行分析，给出具体建议。'
          : '请结合本轮附件和反馈进行分析，给出具体建议。'),
        ...batch.payload,
        files,
        ...(referenceIds.length ? { referenceIds } : {}),
        steer: !!chat.turnId,
        turnId: chat.turnId,
      });
      if (drafts.get(chat.tabId) === owner) {
        if (owner === draft && text === input.value.trim()) input.value = '';
        if (owner !== draft && text === owner.text.trim()) owner.text = '';
        attachments.commit(files);
        refs.commit();
        batch.commit();
      }
    } finally {
      await refresh();
    }
  }
  async function changeTab(action, data) {
    const next = await api('chat/' + action, data);
    close();
    if (!next.tabs) await refresh();
    else if (state() && next.revision > state().chat.revision) {
      state().chat = next;
      render();
    }
    if ($('co-chat').hidden) switchView('chat');
  }
  async function select(threadId, mode) {
    const write = mode !== 'read-only';
    const full = mode === 'danger-full-access';
    const existing = threadId && state().chat.tabs?.find((t) => t.threadId === threadId);
    if (existing) return changeTab('focus', { tabId: existing.tabId });
    if (write && current()?.ready && sync.dirty) await sync.sync();
    if (write && (!full || state().chat.defaultMode !== 'danger-full-access')) {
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
    const legacy = !state().chat.tabs;
    await changeTab('select', { threadId, mode, confirmWrite: write, confirmFull: full });
    if (legacy) {
      attachments.clear();
      references.clear();
      context.clear(true);
    }
    input.focus();
  }
  async function openEntry() {
    const id = state().project.id;
    await refresh();
    if (state()?.project.id !== id) return;
    const entry = state().project.entryStatus;
    if (!entry?.hash) throw Error(entry?.error || '当前工程没有可用的 HTML 入口');
    if (managedProject()) return playCard(entry, () => api('entry', {}, true), '工程开发入口');
    const content = await api('entry', {}, true);
    if (managedProject() || state()?.project.id !== id) return;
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
      button.disabled = (!chat.tabs && !!chat.busy) || (mode !== 'read-only' && !project.canEdit);
      choices.append(button);
    }
    choice('danger-full-access', '新建完全访问会话',
      (chat.defaultMode === 'danger-full-access' ? '默认。' : '') + '可访问工程外文件、联网并执行命令，无需逐次确认。');
    choice('workspace-write', '新建工程写入会话', project.canEdit
      ? '确认后可创建 HTML、修改源码。无需先导入包体。'
      : '请先在设置中绑定可写的工程目录和入口。');
    choice('read-only', '新建只读会话', '讨论方案、检查代码和审批意见。不会修改文件。');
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
          '本窗口选中此只读对话时，仅对新提交且匹配当前原件的退回记录触发。使用 Codex 额度，每小时最多 5 次。自动分析会把审批文字、结构化证据和所附截图发给模型。',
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
  wire($('co-develop'), () => state().chat.mode === 'read-only' ? select(null, 'workspace-write') : input.focus());
  wire($('co-agent'), settings);
  wire($('co-new'), async () => {
    if (!state().chat.tabs) return settings();
    await changeTab('select', {});
    input.focus();
  });
  // A slow turn/start must not lock the shared button in another tab.
  $('co-send').onclick = async () => {
    const owner = draft;
    if (!owner || owner.sending) return;
    owner.sending = true;
    renderSend();
    renderTabs();
    try {
      await send(owner);
    } catch (e) {
      if (draft === owner) ui.show(e.message);
      else owner.error = e.message;
    } finally {
      owner.sending = false;
      if (state()) renderTabs();
      if (state() && draft === owner) renderSend();
    }
  };
  $('co-stop').onclick = async () => {
    const owner = draft;
    const { tabId, turnId } = state().chat;
    owner.stopping = turnId;
    $('co-stop').disabled = true;
    try {
      await api('chat/stop', { tabId, turnId });
    } catch (e) {
      if (draft === owner) ui.show(e.message);
      else owner.error = e.message;
    } finally {
      if (owner.stopping === turnId) {
        owner.stopping = null;
        if (draft === owner) $('co-stop').disabled = false;
      }
    }
  };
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
  function clear() {
    attachments.clear();
    references.clear();
    strip.clear();
    drafts.clear();
    draft = active = null;
    thread = permissionsKey = null;
    views.clear();
    previews.clear();
    messages.replaceChildren();
    scrolled = true;
  }
  return { render, renderTabs, reconnect, hasDraft, event, attention, openEntry, clear };
}
