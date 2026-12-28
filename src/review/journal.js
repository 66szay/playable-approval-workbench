import { $, element } from '../ui/dom.js';
import { reviewBrush } from './brush.js';
import { fmtTime, shortTime, recordLabel, describe, eventDetail } from './format.js';

export function createJournal({ state, chartState }) {
  const { review } = state;
  function renderSessions() {
    const ctrl = $('history-select');
    ctrl.replaceChildren();
    for (const s of review.sessions.slice().reverse()) {
      const option = element(
        'option',
        '',
        [s.id === review.active?.id && '当前', shortTime(s.startedAt), s.stage?.name, s.source.name]
          .filter(Boolean).join(' · '),
      );
      option.value = s.id;
      ctrl.append(option);
    }
    ctrl.value = review.browseId || '';
    ctrl.disabled = !review.sessions.length;
    $('export-button').disabled = $('copy-summary').disabled = !chartState();
  }
  function renderJournal() {
    const s = chartState(),
      host = $('journal-rows');
    const session = $('history-select');
    session.toggleAttribute('data-history', !!s && s !== review.active);
    session.title = session.selectedOptions[0]?.textContent || '切换审阅会话';
    document
      .querySelectorAll('[data-filter]')
      .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === review.filter)));
    const entries = !s
      ? []
      : review.filter === 'events'
        ? s.events
        : review.filter === 'performance'
          ? s.performance
          : s.records;
    $('record-count').textContent = entries.length;
    const body = document.createDocumentFragment();
    const totals = s?.performanceHistory?.overall;
    if (review.filter === 'performance' && totals?.samples) {
      const summary = ['全程 ' + totals.samples + ' 个样本'];
      if (totals.fps) summary.push('FPS 最低 ' + totals.fps.min + ' / 均值 ' + totals.fps.mean.toFixed(1));
      if (totals.drawCalls) summary.push('Draw calls 峰值 ' + totals.drawCalls.max);
      body.append(element('p', 'performance-summary', summary.join('　·　')));
    }
    if (s?.draft && s !== review.active && review.filter === 'review') {
      const draft = element('div', 'journal-row');
      draft.append(
        element('time', '', '—'),
        element('span', 'tag', '未提交草稿'),
        element('div', 'journal-detail', s.draft),
      );
      body.append(draft);
    }
    if (!entries.length)
      body.append(
        element(
          'div',
          'void',
          review.filter === 'events'
            ? '暂无运行事件'
            : review.filter === 'performance'
              ? '等待性能采样…'
              : '暂无批注与变更',
        ),
      );
    // Keep recent entries immediately visible; exports always include the entire retained history.
    for (const row of entries.slice().reverse()) {
      const item = element('div', 'journal-row'),
        time = element('time', '', fmtTime(row.elapsedMs));
      if (row.kind) item.dataset.kind = row.kind;
      time.title = row.at || '';
      if (s === review.active && row.supersededBy == null && Number.isFinite(row.elapsedMs)) {
        const seek = element('button', 'seek-record');
        seek.title = '在时间线上回看 ' + time.textContent;
        seek.setAttribute('aria-label', seek.title);
        seek.type = 'button';
        seek.append(time);
        seek.onclick = () => state.tools.timeline.jump(row);
        item.append(seek);
      } else item.append(time);
      const type =
        review.filter === 'performance'
          ? '性能'
          : review.filter === 'events'
            ? row.kind
            : recordLabel(row);
      item.append(element('span', 'tag', type));
      const desc = element('div', 'journal-detail');
      if (review.filter === 'performance')
        desc.textContent = 'FPS ' + (row.fps ?? '—') + '  ·  Draw calls ' + (row.drawCalls ?? '—');
      else desc.textContent = review.filter === 'events' ? eventDetail(row) : describe(row);
      const context = [
        row.supersededBy != null ? '回溯前记录' : '',
        row.recordedFrame ? '录制帧 ' + row.recordedFrame : '',
        row.frame == null ? '' : '帧 ' + row.frame,
        row.target?.path || row.target?.name || '',
        review.filter === 'performance' ? row.source || '' : '',
      ].filter(Boolean);
      if (context.length) desc.append(element('small', '', context.join(' · ')));
      if (row.kind === 'annotation' && row.supersededBy == null) {
        const action = element('button', 'review-note-open', row.submission === 'draft' ? '未提交 · 编辑' : '已提交 · 查看');
        action.type = 'button';
        action.onclick = () => state.tools.workbench.openRecord(s.id, row);
        desc.append(action);
      }
      if (row.target?.history || row.objectNote) {
        const details = element('details');
        details.append(element('summary', '', '查看对象状态'));
        for (const target of row.targets || [row.target]) {
          const pre = element('pre', 'history-record', JSON.stringify(target, null, 2));
          details.append(pre);
        }
        desc.append(details);
      }
      if (row.screenshot?.dataUrl || row.drawing) {
        const details = element('details'),
          summary = element('summary', '', row.drawing ? '查看画笔标记' : '查看画面截取');
        details.append(summary);
        details.addEventListener('toggle', () => {
          if (!details.open || details.children.length > 1) return;
          if (row.screenshot?.dataUrl) {
            const img = element('img');
            img.alt = '批注时的试玩画布';
            img.src = row.screenshot.dataUrl;
            details.append(img);
          } else if (row.drawing) details.append(reviewBrush.preview(row.drawing));
        });
        desc.append(details);
      }
      item.append(desc);
      body.append(item);
    }
    host.replaceChildren(body);
  }

  return { renderSessions, renderJournal };
}
