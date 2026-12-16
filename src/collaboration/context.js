import { $ } from '../ui/dom.js';
import { el, box, short, kinds, time } from './elements.js';
import { recordedCapture } from '../timeline/history.js';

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
}) {
  const { btn, open, close } = ui;
  const refs = new Map();
  const title = (r) => kinds[r.kind] || r.kind;
  function renderRefs() {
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
  }
  function attach(key, label, data) {
    if (
      key.startsWith('evt_') &&
      [...refs.keys()].filter((k) => k.startsWith('evt_')).length >= 6 &&
      !refs.has(key)
    )
      throw Error('最多引用六条记录');
    refs.set(key, { label, ...data });
    renderRefs();
    close();
    switchView('chat');
    $('co-text').focus();
  }
  function cite(r) {
    attach(r.id, title(r) + ' · ' + r.title.slice(0, 38), { reviewId: r.id });
  }
  async function showReview(event) {
    const r = await api('review', { id: event.id });
    const data = r.content;
    const contents = [
      box(
        'co-row co-wrap',
        el('strong', title(r)),
        el('small', time(r.at)),
        el('span', r.source === 'inbox' ? '目录导入，身份待核对' : '工作台提交', 'co-state'),
      ),
      el('p', r.title),
      el('small', 'SHA-256　' + r.hash),
      el(
        'p',
        r.bound ? '记录匹配当前批次的导入原件' : '原件未在当前快照中，核对版本后再处理',
        r.bound ? 'co-ok' : 'co-warn',
      ),
    ];
    if (data.supersededBy != null)
      contents.push(el('p', '这条记录已被回溯到第 ' + data.supersededBy + ' 帧的操作取代。', 'co-warn'));
    if (data.scene_note) contents.push(el('h3', '布局与点选'), el('p', data.scene_note));
    if (data.param_note) contents.push(el('h3', '游戏参数'), el('p', data.param_note));
    if (data.text) contents.push(el('p', data.text));
    if (data.recordedFrame != null)
      contents.push(el('small', '录制帧 #' + data.recordedFrame + '　' + Math.round(data.elapsedMs) + ' ms'));
    if (data.history_proposals)
      contents.push(el('p', data.history_proposals.length + ' 条历史调整建议待确认。'));
    const detail = el('details');
    detail.append(el('summary', '查看结构化记录'), el('pre', JSON.stringify(data, null, 2)));
    contents.push(detail);
    const actions = [btn('引用到对话', () => cite(r), 'accent')];
    if (data.sessionId && data.supersededBy == null && Number.isFinite(data.elapsedMs)) {
      actions.unshift(
        btn('定位时间线', () => {
          jumpTo(data.sessionId, data);
          close();
        }),
      );
    }
    if (r.hasImage) {
      const { image } = await api('review-image', { id: r.id });
      const img = el('img');
      img.src = image;
      img.alt = '批注截图';
      contents.push(img);
      actions.unshift(btn('附上截图', () => attach('image', '批注截图', { image })));
    }
    open('查看审阅依据', contents, actions);
  }
  function reviews() {
    return state()?.events?.filter((e) => Object.hasOwn(kinds, e.kind)) || [];
  }
  function render() {
    const records = reviews();
    $('co-record-count').textContent = records.length || '';
    const list = $('co-records');
    list.replaceChildren(
      ...records.map((r) => {
        const top = box(
          'co-row',
          el('strong', title(r)),
          el('small', r.supersededBy != null ? '回溯前记录 · ' + time(r.at) : time(r.at)),
        );
        const card = box(
          'co-card',
          top,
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
        return card;
      }),
    );
    if (!records.length)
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
    const frame = reviewFrame();
    if (frame && !frame.blob && !frame.picture?.blob)
      throw Error('当前为状态帧，仅支持引用时间与帧号。请回到现场或选择带截图的记录。');
    const shot = frame ? await recordedCapture(frame) : await request('capture');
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
  ui.wire($('co-analyze'), () => {
    const latest = reviews().find((r) => r.kind === 'review.changes');
    if (!latest) {
      switchView('reviews');
      return notice('请先在「包体与审批」中提交退回意见，或导入退回 JSON。');
    }
    cite(latest);
    $('co-text').value = '分析这条退回记录，给出修改方案和逐包复验步骤。';
  });
  ui.wire($('co-suggest'), () => {
    parameterDiff();
    $('co-text').value = '检查基准包修改的参数，说明会影响哪些包，暂时不要导出。';
  });
  return {
    render,
    clear() {
      refs.clear();
      renderRefs();
    },
    payload() {
      const context = {},
        reviewIds = [];
      let image;
      for (const [key, ref] of refs) {
        if (ref.reviewId) reviewIds.push(ref.reviewId);
        else if (ref.image) {
          image = ref.image;
          if (ref.metadata) context.screenshotFrame = ref.metadata;
        } else context[key] = ref.value;
      }
      return { reviewIds, context, image };
    },
  };
}
