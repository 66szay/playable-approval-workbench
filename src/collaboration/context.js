import { $ } from '../ui/dom.js';
import { el, box, short, kinds, time } from './elements.js';
import { captureReviewFrame } from '../timeline/history.js';
import { createFeedback, reviewPicture } from './feedback.js';
import { reviewCard, numberReviews } from './review-card.js';
import { createDrafts } from './drafts.js';
import { createReviewEditor } from './review-editor.js';

export function createContext({
  api,
  ui,
  state,
  switchView,
  refresh,
  current,
  request,
  reviewFrame,
  selection,
  notice,
  library,
  jumpTo,
  versionInfo,
  staged,
  updateNote,
  resumeApproval,
  toast,
  sync,
}) {
  const { btn, open, close } = ui;
  const drafts = createDrafts(() => ({ refs: new Map(), items: [], focus: false }));
  const feedback = createFeedback({ api, ui, state, versionInfo, showReview, changed: renderRefs, notice, drafts });
  const editor = createReviewEditor({
    api, state, ui, staged, updateNote, toast, refresh, feedback, sync,
    async resumeApproval(hash) {
      await resumeApproval(hash);
      close();
    },
  });
  let older = [], hasMore, pageRequest = 0;
  const title = (r) => kinds[r.kind] || r.kind;
  function activate(tabId) {
    if (drafts.activate(tabId)) {
      feedback.detach();
      renderRefs();
    }
  }
  function renderRefs() {
    const { refs } = drafts.current;
    $('co-refs').replaceChildren(
      ...Array.from(refs, ([key, item]) => {
        const remove = btn(item.label + ' ×', () => {
          refs.delete(key);
          renderRefs();
        });
        remove.title = item.label + ' · 点击移除';
        return remove;
      }),
    );
    feedback.render();
  }
  function attach(key, label, data) {
    drafts.current.refs.set(key, { label, ...data });
    renderRefs();
    close();
    switchView('chat');
    $('co-text').focus();
  }
  async function cite(r) {
    const project = state().project.id;
    const owner = drafts.current;
    const detail = r.content ? r : await api('review', { id: r.id });
    if (project !== state()?.project.id || owner !== drafts.current) return false;
    feedback.cite(detail);
    close();
    switchView('chat');
    $('co-text').focus();
    return true;
  }
  async function showReview(event) {
    const project = state().project.id;
    const owner = drafts.current;
    const r = await api('review', { id: event.id });
    if (project !== state()?.project.id || owner !== drafts.current) return;
    const data = r.content;
    const contents = [
      box(
        'co-row co-wrap',
        el('strong', title(r)),
        el('small', time(r.at)),
        el('span', r.source === 'inbox' ? '目录导入，身份待核对' : '工作台提交', 'co-state'),
      ),
      el('p', r.title),
      el('small', r.readAt ? '已读历史 · Agent 于 ' + time(r.readAt) + ' 读取'
        : state().reviewWorkflow ? '已提交 · Agent 未读' : '请更新协同服务以显示已读状态'),
      el('small', 'SHA-256　' + r.hash),
      el(
        'p',
        r.bound ? '记录匹配当前批次的导入原件' : '原件未在当前快照中，核对版本后再处理',
        r.bound ? 'co-ok' : 'co-warn',
      ),
    ];
    if (data.supersededBy != null)
      contents.push(el('p', '这条记录已被回溯到第 ' + data.supersededBy + ' 帧的操作取代。', 'co-warn'));
    if (data.stage?.name) contents.push(el('p', '起始阶段 · ' + data.stage.name));
    if (data.scene_note) contents.push(el('h3', '布局与点选'), el('p', data.scene_note));
    if (data.param_note) contents.push(el('h3', '游戏参数'), el('p', data.param_note));
    const card = event.numbers ? event : numberReviews([reviewCard(r)])[0];
    if (card.targets.length)
      contents.push(
        el('h3', '引用对象'),
        ...card.targets.map((n, i) =>
          box(
            'co-feedback-line',
            el('span', String(card.numbers[i]), 'co-feedback-no'),
            el('p', n.path || n.name),
          ),
        ),
      );
    if (data.text) contents.push(el('p', data.text));
    if (data.recordedFrame != null)
      contents.push(el('small', '录制帧 #' + data.recordedFrame + '　' + Math.round(data.elapsedMs) + ' ms'));
    if (data.history_proposals)
      contents.push(el('p', data.history_proposals.length + ' 条历史调整建议待确认。'));
    const detail = el('details');
    detail.append(el('summary', '查看结构化记录'), el('pre', JSON.stringify(data, null, 2)));
    contents.push(detail);
    const actions = [btn('引用到对话', () => cite(r), 'accent')];
    if (r.editable) actions.unshift(btn('编辑未读', () => editor.edit(r)));
    if (data.sessionId && data.supersededBy == null && Number.isFinite(data.elapsedMs)) {
      actions.unshift(
        btn('定位时间线', () => {
          jumpTo(data.sessionId, data);
          close();
        }),
      );
    }
    if (r.hasImage) {
      const { image } = await reviewPicture(api, card).catch(() => ({}));
      if (project !== state()?.project.id || owner !== drafts.current) return;
      if (image) {
        const img = el('img');
        img.src = image;
        img.alt = '批注截图';
        img.className = 'co-review-full';
        contents.splice(1, 0, img, el('small', '截图随批注自动发送给 Agent。'));
      } else contents.push(el('small', '截图无法显示，请检查原始审阅记录。'));
    }
    open('查看审阅依据', contents, actions);
  }
  function reviews() {
    const first = state()?.events?.filter((e) => Object.hasOwn(kinds, e.kind)) || [];
    return older.length ? [...first, ...older.filter((e) => e.seq < first.at(-1)?.seq)] : first;
  }
  async function loadMore(reload = false) {
    const project = state().project.id, requestId = ++pageRequest;
    const next = reload ? [] : older.slice();
    const length = reload ? older.length : older.length + 100;
    let more = state().reviewHasMore;
    while (more && next.length < length) {
      const beforeSeq = (next.at(-1) || state().events.at(-1)).seq;
      const response = await api('reviews', { beforeSeq, limit: 100 });
      if (project !== state()?.project.id || requestId !== pageRequest) return;
      next.push(...response.events);
      more = response.hasMore;
    }
    older = next;
    hasMore = more;
    render();
  }
  async function openRecord(sessionId, row) {
    if (row.submission === 'draft') {
      const item = await staged.get('note/' + sessionId + '/' + row.id);
      if (!item) throw Error('未找到本机草稿，请检查截图是否仍在准备。');
      return editor.editDraft(item);
    }
    if (!state()) throw Error('连接协同服务后可查看、编辑未读记录。');
    const match = () => reviews().find((r) => r.sessionId === sessionId && r.rowId === row.id);
    if (!match()) await refresh();
    if (!match()) throw Error('请在协同的「审批与批注」中查看已同步的记录。');
    await showReview(match());
  }
  function render() {
    activate(state().chat.tabId);
    const records = reviews();
    feedback.reconcile(records);
    const local = editor.draftCards();
    $('co-record-count').textContent = records.length + local.length || '';
    const list = $('co-records');
    function recordCard(r) {
        const v = versionInfo(r.hash);
        const scope =
          r.targetName && !['review.approved', 'review.changes'].includes(r.kind)
            ? '对象引用 · ' + r.targetName
            : '通用';
        const top = box(
          'co-row',
          el('strong', title(r)),
          el('small', r.supersededBy != null ? '回溯前记录 · ' + time(r.at) : time(r.at)),
        );
        const card = box(
          'co-card',
          top,
          el('small', [v && 'v' + v.seq, scope].filter(Boolean).join(' · '), 'co-review-scope'),
          el('div', r.title),
          el('small', (r.source === 'inbox' ? '目录导入' : '工作台') + ' · ' + short(r.hash)),
          box(
            'co-actions',
            btn('查看记录', () => showReview(r)),
            btn('引用到对话', () => cite(r), 'co-link'),
          ),
        );
        card.dataset.tone = r.kind === 'review.approved' ? 'ok' : r.kind === 'review.changes' ? 'warn' : '';
        card.dataset.event = r.id;
        if (state().reviewWorkflow && !r.readAt && r.kind !== 'review.rewind' && r.supersededBy == null)
          card.querySelector('.co-actions').prepend(btn('编辑', () => editor.edit(r)));
        return card;
    }
    const sections = [];
    function section(key, label, items) {
      const group = document.createElement('details');
      group.className = 'co-review-group';
      group.dataset.group = key;
      const previous = list.querySelector('[data-group="' + key + '"]');
      group.open = !!items.length && (!previous || previous.dataset.empty || previous.open);
      if (!items.length) group.dataset.empty = '1';
      group.append(el('summary', label + ' · ' + items.length));
      group.append(...(items.length ? items : [el('small', '暂无记录', 'co-muted')]));
      sections.push(group);
    }
    section('draft', '未提交', local);
    section('submitted', state().reviewWorkflow ? '已提交 · 未读' : '已提交',
      records.filter((r) => !r.readAt && r.supersededBy == null).map(recordCard));
    section('read', '已读历史', records.filter((r) => r.readAt).map(recordCard));
    const rewound = records.filter((r) => r.supersededBy != null && !r.readAt);
    if (rewound.length) section('replaced', '回溯前记录', rewound.map(recordCard));
    list.replaceChildren(...sections);
    if (hasMore ?? state().reviewHasMore) list.append(btn('加载更早记录', () => loadMore(), 'co-link'));
    if (!state().reviewWorkflow)
      list.prepend(el('p', '当前服务不支持编辑和已读状态，请刷新到新版协同服务。', 'co-warn'));
    if (!records.length && !local.length)
      list.append(
        el(
          'p',
          '提交审批或记录批注后，这里会显示最新记录。也可将已有 JSON 放入工程设置中的收件目录。',
          'co-muted',
        ),
      );
  }
  function frameReference(frame) {
    return {
      elapsedMs: frame.ms,
      recordedFrame: frame.serial,
      runtimeFrame: frame.metrics?.frame,
      viewport: frame.viewport,
    };
  }
  async function screenshot() {
    if (!current()?.ready) throw Error('请先加载试玩');
    const owner = drafts.current;
    const frame = reviewFrame();
    const shot = await captureReviewFrame(frame, request);
    if (owner !== drafts.current) return;
    if (frame && reviewFrame() !== frame) throw Error('时间线位置已变化，请重新预览要引用的画面。');
    const metadata = frame ? frameReference(frame) : null;
    if (!shot?.image) throw Error('此画面无法截取，可改用时间点或批注');
    const img = el('img');
    img.src = shot.image;
    img.alt = '将附上的截图';
    open(
      '检查截图',
      [
        img,
        el(
          'p',
          (frame ? '历史帧 #' + frame.serial + ' · ' + Math.round(frame.ms) + ' ms。' : '') +
            '随下一条消息发送给模型，可在发送前移除。',
        ),
      ],
      [
        btn(
          '附上这张截图',
          () =>
            attach('image', frame ? '历史帧 #' + frame.serial : '画面截图', { image: shot.image, metadata }),
          'accent',
        ),
      ],
    );
  }
  function parameterDiff() {
    const snap = state().snapshot;
    if (!snap || state().dirty) throw Error('请先同步当前包');
    attach('changes', '参数差异 · ' + Object.keys(snap.changes).length + ' 项', {
      value: { snapshotId: snap.id, changes: snap.changes },
    });
  }
  function add() {
    const cards = [];
    const choice = (title, description, action) =>
      cards.push(box('co-card', el('strong', title), el('p', description), action));
    const snapshot = state()?.snapshot;
    if (snapshot)
      choice(
        '当前批次',
        snapshot.packages.length + ' 个包 · ' + Object.keys(snapshot.changes).length + ' 项修改',
        box(
          'co-actions',
          btn('引用包列表', () =>
            attach('packages', snapshot.packages.length + ' 个包', {
              value: { snapshotId: snapshot.id, packages: snapshot.packages },
            }),
          ),
          btn('参数差异', parameterDiff),
        ),
      );
    const nodes = selection?.() || [];
    if (nodes.length)
      choice(
        '当前选中对象',
        nodes
          .slice(0, 6)
          .map((n) => n.name || n.path)
          .join('、'),
        btn('引用 ' + nodes.length + ' 个对象', () =>
          attach('selection', '对象 · ' + (nodes[0].name || nodes[0].id), { value: nodes.slice(0, 60) }),
        ),
      );
    const frame = reviewFrame();
    if (frame)
      choice(
        '时间线 · 第 ' + frame.serial + ' 帧',
        Math.round(frame.ms) + ' ms',
        btn('引用时间点', () =>
          attach('frame', '录制帧 #' + frame.serial, {
            value: frameReference(frame),
          }),
        ),
      );
    if (current()?.ready)
      choice('当前画面', '截图只会在你确认并发送消息后附带。', btn('预览截图', screenshot));
    const selected = library.selectedMetadata();
    if (selected.length) {
      choice(
        '知识库选型',
        selected.length + ' 条当前可用来源 · 仅包含标题、编号、标签与摘要',
        btn('核对选型', () => {
          const items = selected.slice(0, 50);
          open(
            '核对知识库选型',
            [
              el(
                'p',
                '只读取已选中的可用条目，不会附带原件、文件路径或个人备注。引用的摘要会随消息发给模型。允许 MCP 搜索后，本机连接的 Codex 在 30 分钟内也可查询这些条目。',
              ),
              ...items.map((item) =>
                box(
                  'co-card',
                  el('strong', item.title),
                  el('p', item.summary),
                  el('small', item.kind + ' · ' + item.id),
                ),
              ),
            ],
            [
              btn('允许 MCP 搜索这批条目', async () => {
                await api('library', { items });
                await refresh();
                close();
                notice('已共享选型元数据，可在工程设置中停止。');
              }),
              btn(
                '仅引用到对话',
                () => attach('selectionLibrary', '知识选型 · ' + items.length + ' 项', { value: items }),
                'accent',
              ),
            ],
          );
        }),
      );
    } else {
      choice(
        '知识库选型',
        '可在知识库中选择允许复用的当前条目，再回来引用标题与摘要。',
        btn('打开知识库', () => {
          close();
          $('library-open').click();
        }),
      );
    }
    for (const r of reviews().slice(0, 8))
      choice(
        title(r),
        r.title,
        btn('引用记录', () => cite(r)),
      );
    if (!cards.length) cards.push(el('p', '请先载入试玩或提交审批。'));
    open('添加上下文', cards);
  }
  ui.wire($('co-add'), add);
  ui.wire($('co-reload'), refresh);
  ui.wire($('co-analyze'), async () => {
    const latest = reviews().find((r) => r.kind === 'review.changes');
    if (!latest) {
      switchView('reviews');
      return notice('请先在「包体与审批」中提交退回意见，或导入退回 JSON。');
    }
    if (!(await cite(latest))) return;
    if (!$('co-text').value.trim()) $('co-text').value = '分析这条退回记录，给出修改方案和逐包复验步骤。';
  });
  ui.wire($('co-suggest'), () => {
    parameterDiff();
    $('co-text').value = '检查基准包修改的参数，说明会影响哪些包，暂时不要导出。';
  });
  return {
    activate,
    openRecord,
    showDrafts: editor.showDrafts,
    drop(tabId) {
      if (drafts.drop(tabId)) {
        feedback.detach();
        renderRefs();
      }
    },
    get count() {
      return drafts.current.refs.size + feedback.count;
    },
    countFor(tabId) {
      const draft = drafts.get(tabId);
      return draft ? draft.refs.size + draft.items.length : 0;
    },
    submitted: feedback.submitted,
    received: feedback.received,
    takeFocus: feedback.takeFocus,
    history: feedback.history,
    automatic: feedback.automatic,
    updatedCards: feedback.updatedCards,
    get hasFeedback() {
      return feedback.count > 0;
    },
    render,
    reloadHistory() {
      if (older.length) loadMore(true).catch((e) => notice(e.message));
    },
    clear(keepFeedback = false) {
      pageRequest++;
      older = [];
      hasMore = undefined;
      if (keepFeedback) drafts.current.refs.clear();
      else {
        feedback.clear();
        drafts.clear();
      }
      renderRefs();
    },
    async prepare() {
      const { refs } = drafts.current;
      const attachments = [...refs];
      const batch = await feedback.prepare();
      const context = {};
      if (Object.keys(batch.versions).length) context.reviewVersions = batch.versions;
      let image;
      for (const [key, ref] of attachments) {
        if (ref.image) {
          image = ref.image;
          if (ref.metadata) context.screenshotFrame = ref.metadata;
        } else context[key] = ref.value;
      }
      return {
        feedbackMessage: batch.message,
        payload: {
          reviewIds: batch.reviewIds, reviewImages: batch.reviewImages, context, image,
          ...(state()?.reviewWorkflow && { reviewRevisions: batch.revisions }),
        },
        valid: () => batch.valid() && attachments.every(([key, ref]) => refs.get(key) === ref),
        commit() {
          for (const [key, ref] of attachments) if (refs.get(key) === ref) refs.delete(key);
          batch.commit();
          if (refs === drafts.current.refs) renderRefs();
        },
      };
    },
  };
}
