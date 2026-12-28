import { $ } from '../ui/dom.js';
import { el, box, kinds } from './elements.js';
import { numberReviews, reviewCard } from './review-card.js';
import { markReviewImage } from './marked-image.js';
import { timecode } from '../timeline/history.js';

const scopes = { general: '通用', object: '对象引用' };
const limit = 6;
const actionable = new Set(['review.changes', 'review.annotation']);
// Keep the visible hint and the instruction sent on an empty draft aligned.
// Only consider the current batch, never comments queued for a later turn.
export function feedbackPrompt(mode, cards) {
  const writable = mode === 'workspace-write' || mode === 'danger-full-access';
  if (writable && cards.some((c) => c.supersededBy == null && actionable.has(c.kind)))
    return {
      placeholder: '补充要求，或直接发送让 Agent 按反馈修改并复验…',
      message: '请核对本轮退回意见和批注的版本和对象，在绑定工程中实际修改并复验明确的试玩问题，逐条说明结果。跳过已通过、已撤销、待确认、版本不匹配或要求不明确的条目。',
    };
  return {
    placeholder: '补充要求，或直接发送以分析反馈…',
    message: '请逐条分析所附审批与批注，给出修改建议和复验步骤。',
  };
}
export async function reviewPicture(api, card) {
  const { image, sourceHash, targets } = await api('review-image', { id: card.id });
  const rendered = await markReviewImage(image, [{ ...card, targets: targets || card.targets }]);
  return { id: card.id, sourceHash, ...rendered };
}
const localKey = (data) =>
  data.row ? data.sessionId + '/' + data.row.id : [data.format, data.html_sha256, data.time].join('/');
const groupBy = (items, key) => {
  const groups = new Map();
  for (const item of items) {
    const k = key(item);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  }
  return groups;
};

function tag(scope) {
  const node = el('span', scopes[scope], 'co-scope');
  node.dataset.scope = scope;
  return node;
}

function frameLabel(card) {
  const frame =
    card.recordedFrame != null
      ? '录制帧 #' + card.recordedFrame
      : card.frame != null
        ? '现场帧 ' + card.frame
        : '';
  return [card.stage?.name, frame, card.elapsedMs != null ? timecode(card.elapsedMs) : '']
    .filter(Boolean).join(' · ');
}

// A receipt updates the exact local submission. Inbox imports, old queue items,
// screenshot updates and refreshes must never silently create new citations.
export function createFeedback({ api, ui, state, versionInfo, showReview, changed, notice, drafts }) {
  const { btn, close, open } = ui;
  const recent = new Map();
  const version = (hash) => {
    const v = versionInfo(hash);
    if (v?.seq) return 'v' + v.seq;
  };
  // Outbox receipts can arrive after the user has moved to another tab.
  // The session/row key belongs to the same draft throughout synchronization.
  function findSubmission(key) {
    for (const owner of drafts.values()) {
      const item = owner.items.find((d) => d.key === key);
      if (item) return { owner, item };
    }
    return {};
  }
  function submitted(data) {
    const row = data.row;
    if (row?.kind === 'rewind') return;
    const key = localKey(data);
    const { owner, item } = findSubmission(key);
    if (row?.supersededBy != null) {
      if (item) remove([item], owner);
      return;
    }
    if (item) return;
    const hash = data.hash || data.html_sha256 || versionInfo()?.hash;
    const kind = row
      ? row.kind === 'annotation'
        ? 'review.annotation'
        : 'review.history'
      : data.decision === 'approved'
        ? 'review.approved'
        : data.decision
          ? 'review.changes'
          : 'review.proposals';
    const card = reviewCard({ kind, hash, title: kinds[kind], content: row || data }, version(hash));
    drafts.current.items.push({ key, card, pending: true });
    drafts.current.focus = true;
    changed();
  }
  function received(data, receipt) {
    const id = receipt?.reviewId || receipt?.events?.find((r) => kinds[r.kind])?.id;
    const { owner, item } = findSubmission(localKey(data));
    if (!item) return;
    if (!id) {
      // Older services only return newly created events.
      if (item.card.id) return;
      remove([item], owner);
      if (receipt) notice('记录已同步，请从「审批与批注」手动引用。');
      return;
    }
    const duplicate = owner.items.find((d) => d !== item && d.card.id === id);
    const card = receipt.reviewCard || { ...item.card, id, hash: data.hash || data.html_sha256 };
    if (
      card.supersededBy != null ||
      (owner === drafts.current && state()?.chat.messages.some((m) => m.automatic && m.reviewIds?.includes(id)))
    )
      return remove([item], owner);
    if ((item.card.revision ?? 0) <= (card.revision ?? 0))
      item.card = { ...card, version: item.card.hash === card.hash ? item.card.version : version(card.hash) };
    item.pending = false;
    if (duplicate) remove([duplicate], owner);
    else if (owner === drafts.current) changed();
  }
  function cite(review) {
    const draft = drafts.current.items;
    if (!draft.some((d) => d.card.id === review.id)) {
      draft.push({ card: reviewCard(review, version(review.hash)) });
      changed();
    }
  }
  function replaceCard(card) {
    if (!card?.id) return;
    for (const owner of drafts.values()) {
      const item = owner.items.find((entry) => entry.card.id === card.id);
      if (!item || (item.card.revision ?? 0) > card.revision) continue;
      item.card = { ...card, version: item.card.version };
      if (owner === drafts.current) changed();
    }
  }
  function remove(items, owner = drafts.current) {
    const draft = owner.items;
    for (const item of items) {
      const i = draft.indexOf(item);
      if (i >= 0) draft.splice(i, 1);
    }
    if (!draft.length) owner.focus = false;
    if (items.length && owner === drafts.current) changed();
  }
  function reconcile(records) {
    recent.clear();
    for (const event of records) {
      recent.set(event.id, event);
      if (!event.sessionId || !event.rowId) continue;
      const key = event.sessionId + '/' + event.rowId;
      const { owner, item } = findSubmission(key);
      if (!item || (item.card.hash && item.card.hash !== event.hash)) continue;
      if (event.supersededBy != null) remove([item], owner);
      else if (event.hasScreenshot && !item.card.hasImage) {
        item.card = {
          ...item.card, id: event.id, hash: event.hash, hasImage: true,
          revision: item.card.revision ?? 0, readAt: event.readAt,
        };
        item.pending = false;
        if (owner === drafts.current) changed();
      }
    }
    // A different browser may have edited a citation already in the composer.
    const stale = new Set();
    for (const owner of drafts.values()) {
      for (const { card } of owner.items) {
        const current = recent.get(card.id);
        if (current?.revision > (card.revision ?? 0)) stale.add(card.id);
      }
    }
    const project = state().project.id;
    for (const id of stale)
      api('review', { id }).then((r) => {
        if (project === state()?.project.id) replaceCard(reviewCard(r));
      }).catch(() => {});
    const sent = new Set(
      state()
        .chat.messages.filter((m) => m.automatic)
        .flatMap((m) => m.reviewIds || []),
    );
    if (sent.size) remove(drafts.current.items.filter((d) => d.key && sent.has(d.card.id)));
  }
  function updatedCards(cards) {
    return cards.map((card) => {
      const fresh = recent.get(card.id);
      if (!fresh) return card;
      return {
        ...card,
        hasImage: card.hasImage || !!fresh.hasScreenshot,
        supersededBy: fresh.supersededBy ?? card.supersededBy,
      };
    });
  }
  function render() {
    const draft = drafts.current.items;
    const count = draft.length;
    const badge = $('co-pending');
    badge.hidden = !count;
    badge.textContent = count > 99 ? '99+' : String(count);
    $('co-tab').title = count ? '协同对话 · ' + count + ' 条待引用反馈' : 'Codex 协同开发';
    $('co-text').placeholder = count
      ? feedbackPrompt(state()?.chat.mode, draft.slice(0, limit).map((d) => d.card)).placeholder
      : $('co-text').dataset.placeholder || '';
    const hint = $('co-ref-hint');
    const pending = draft.filter((d) => d.pending).length;
    hint.textContent = pending
      ? pending + ' 条反馈正在准备截图…'
      : count > limit
        ? '本次引用前 6 条，另 ' + (count - limit) + ' 条留到下轮。'
        : '';
    const shots = draft.slice(0, limit).filter((d) => d.card.hasImage).length;
    $('co-images-hint').hidden = !count || !!pending;
    $('co-images-hint').textContent = shots
      ? '将随反馈发送 ' + shots + ' 张截图'
      : '暂无可用截图，将发送批注内容';
    hint.hidden = !hint.textContent;
    for (const [scope, items] of groupBy(draft, (d) => d.card.scope)) {
      const label = items.length + ' 条评论';
      const details = btn('', () => inspect(scope), 'co-chip-view');
      const icon = el('span', '', 'co-comment-icon');
      icon.setAttribute('aria-hidden', 'true');
      details.append(icon, el('strong', label), tag(scope));
      details.title = '查看' + scopes[scope] + '反馈';
      details.setAttribute('aria-haspopup', 'dialog');
      const drop = btn('×', () => remove(items), 'co-chip-remove');
      drop.title = '移除' + scopes[scope] + '反馈';
      drop.setAttribute('aria-label', drop.title);
      const chip = box('co-feedback-chip', details, drop);
      chip.dataset.scope = scope;
      $('co-refs').append(chip);
    }
    const opened = ui.body.querySelector('[data-draft-scope]');
    if (opened && ui.dialog.open) inspect(opened.dataset.draftScope);
  }
  function inspect(scope) {
    const draft = drafts.current.items;
    const items = draft.filter((d) => d.card.scope === scope);
    if (!items.length) return close();
    const help = el(
      'p',
      '批注截图会自动随消息发给 Agent。图中框号与下方对象编号对应，移除批注也会移除它的截图。',
      'co-muted',
    );
    help.dataset.draftScope = scope;
    const numbered = [];
    for (let i = 0; i < draft.length; i += limit)
      numbered.push(...numberReviews(draft.slice(i, i + limit).map((entry) => entry.card)));
    const cards = items.map((entry) => {
      const index = draft.indexOf(entry);
      const card = numbered[index];
      const view = btn(card.id ? '查看详情' : '同步中…', () => showReview(card), 'co-link');
      view.disabled = !card.id;
      const drop = btn('移除', () => remove([entry]));
      const actions = box('co-actions', view, drop);
      if (index >= limit) actions.prepend(el('small', '后续轮次'));
      return box('co-review-item', feedbackGroup([card]), actions);
    });
    open(
      scopes[scope] + '反馈 · ' + items.length + ' 条评论',
      [help, ...cards],
      [btn('完成', close, 'accent')],
    );
  }

  // Preview, sent cards and Agent input use exactly the same numbering and renderer.
  const imageCards = new WeakMap();
  const images = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!target.isConnected) images.unobserve(target);
      else if (isIntersecting && state()) {
        images.unobserve(target);
        reviewPicture(api, imageCards.get(target))
          .then(({ image }) => {
            if (target.isConnected) target.src = image;
          })
          .catch(() => {
            target.alt = '截图不可用';
          });
      }
    }
  });
  function feedbackGroup(cards) {
    const first = cards[0];
    const caption = cards.every((c) => c.recordedFrame != null)
      ? new Set(cards.map((c) => c.recordedFrame)).size + ' 帧'
      : cards.length + ' 条';
    const head = box('co-feedback-head', el('strong', '场景反馈 · ' + caption), tag(first.scope));
    const stamp = el('small', first.version || first.hash?.slice(0, 8));
    stamp.title = first.hash || '';
    head.append(stamp);
    const group = box('co-feedback', head);
    group.dataset.scope = first.scope;
    for (const [i, card] of cards.entries()) {
      const lines = card.numbers.map((n, index) => {
        const target = card.targets[index];
        const name = el('strong', target?.name || kinds[card.kind]);
        name.title = target?.path || name.textContent;
        const details = box('co-feedback-copy', name, el('p', card.text));
        if (target && card.hasImage && !target.box) details.append(el('small', '未取得可见边界，图中未画框'));
        return box('co-feedback-line', el('span', String(n), 'co-feedback-no'), details);
      });
      const caption = [card.supersededBy != null ? '回溯前记录' : '', frameLabel(card)]
        .filter(Boolean)
        .join(' · ');
      if (caption) lines.at(-1).lastChild.append(el('small', caption));
      if (card.id) {
        const view = btn('', () => showReview(card), 'co-feedback-view');
        view.append(...lines);
        view.title = '查看审批与批注详情';
        const fallback = i === 0 && cards.every((c) => !c.hasImage) && versionInfo(card.hash)?.thumbnail;
        if (card.hasImage || fallback) {
          const img = el('img');
          if (fallback) {
            img.alt = '版本预览 · 不随消息发送';
            img.src = fallback;
          } else {
            img.alt = card.targets.some((n) => n.box) ? '对象标注' : card.marked ? '批注画面' : '原始画面';
            img.dataset.review = card.id;
            imageCards.set(img, card);
            images.observe(img);
          }
          view.prepend(box('co-feedback-image', img, el('small', img.alt)));
        }
        group.append(view);
      } else group.append(...lines);
    }
    return group;
  }
  function history(cards) {
    const groups = groupBy(numberReviews(cards), (card) =>
      [card.hash, card.version, card.scope, card.stage?.id].join('/'),
    );
    return [...groups.values()].map(feedbackGroup);
  }
  return {
    submitted,
    received,
    cite,
    replaceCard,
    render,
    history,
    reconcile,
    updatedCards,
    get count() {
      return drafts.current.items.length;
    },
    takeFocus() {
      const result = drafts.current.focus;
      drafts.current.focus = false;
      return result;
    },
    automatic(item) {
      if (item.automatic && item.reviewIds)
        remove(drafts.current.items.filter((d) => d.key && item.reviewIds.includes(d.card.id)));
    },
    detach() {
      images.disconnect();
      if (ui.dialog.open && ui.body.querySelector('[data-draft-scope]')) close();
    },
    async prepare() {
      const owner = drafts.current;
      const tabId = state()?.chat.tabId;
      const mode = state()?.chat.mode;
      const batch = owner.items.slice(0, limit);
      const valid = () => owner === (tabId ? drafts.get(tabId) : drafts.current) &&
        batch.every((item, i) => item === owner.items[i]);
      const deadline = Date.now() + 15000;
      while (valid() && batch.some((d) => d.pending || !d.card.id)) {
        if (Date.now() >= deadline) throw Error('批注截图仍在同步，已保留草稿。请稍后重试。');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!valid()) throw Error('待发批注已变化，请核对后发送。');
      const cards = numberReviews(batch.map((d) => d.card));
      const revisions = Object.fromEntries(cards.map((c) => [c.id, c.revision ?? 0]));
      const overlays = [];
      for (const card of cards) {
        if (!card.hasImage || !card.targets.some((n) => n.box)) continue;
        if (!valid()) throw Error('待发批注已变化，请核对后发送。');
        const annotated = await reviewPicture(api, card);
        if (annotated.boxed.length) overlays.push(annotated);
      }
      const versions = {};
      for (const { card } of batch) if (card.version) versions[card.id] = card.version;
      return {
        message: cards.length ? feedbackPrompt(mode, cards).message : undefined,
        reviewIds: batch.map((d) => d.card.id),
        revisions,
        reviewImages: overlays,
        valid,
        versions,
        commit: () => remove(batch, owner),
      };
    },
    clear() {
      images.disconnect();
      recent.clear();
    },
  };
}
