import { makeReport, prepareReview, proposalReport } from './review.js';
import { describeProposal, pendingHistory } from './history-proposals.js';
import { captureReviewFrame, timecode } from '../timeline/history.js';

export function createApprovalDialog($, downloadJSON, reviewFrame, onReport, request, staged) {
  const dialog = $('approval');
  const status = $('review-status');
  const owner = dialog.ownerDocument;
  const hint = $('draft-state');
  let review, reference, queue, draft, timer, dirty, writes = Promise.resolve();
  const notes = () => ({
    reviewer: $('reviewer').value,
    scene_note: $('scene-note').value,
    param_note: $('param-note').value,
  });
  function persist() {
    clearTimeout(timer);
    if (!dirty || !draft) return writes;
    dirty = false;
    const form = draft;
    const data = {
      ...notes(), include: $('include-replay').checked, reference,
      proposals: review.evidence.history_proposals,
    };
    writes = writes.catch(() => {}).then(async () => {
      form.item = await staged.save({ ...form.item, data });
      if (form === draft && !dirty) hint.textContent = '未提交 · 已保存到本机。提交时将导出审批 JSON。';
    }).catch((e) => {
      if (form === draft) {
        dirty = true;
        hint.textContent = '草稿保存失败 · ' + e.message;
      }
      throw e;
    });
    return writes;
  }
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (!saving) dialog.querySelector('[value=cancel]').click();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    reference = review = queue = draft = null;
    $('history-list').replaceChildren();
    $('replay-picture').removeAttribute('src');
  });
  function showBindingStatus() {
    if (!review) return;
    status.textContent = review.valid || review.proposalsOnly ? '' : '有节点或参数未正确接入，只能退回修改。';
  }
  dialog.addEventListener('input', () => {
    showBindingStatus();
    if (!draft || saving) return;
    dirty = true;
    hint.textContent = '未提交 · 正在保存…';
    clearTimeout(timer);
    timer = setTimeout(() => persist().catch(() => {}), 250);
  });

  let saving = false;
  dialog.querySelector('form').onsubmit = async (event) => {
    const action = event.submitter?.value;
    event.preventDefault();
    if (saving) return;
    saving = true;
    const controls = dialog.querySelectorAll('button:not(:disabled), input, textarea');
    for (const control of controls) control.disabled = true;
    try {
      if (!action || action === 'cancel' || action === 'draft') {
        if (draft && action === 'draft') dirty = true;
        try {
          await persist();
        } catch (error) {
          if (action !== 'cancel' || !confirm(error.message + ' 仍要关闭并放弃未保存的输入吗？')) throw error;
        }
        dialog.close(action);
        return;
      }
      if (queue !== pendingHistory(owner)) throw Error('试玩已切换，请重新打开审批。');
      const report =
        action === 'proposals'
          ? proposalReport(review)
          : makeReport(review, action, notes());
      if (reference && $('include-replay').checked) report.preview_reference = reference;
      const name = action === 'proposals' ? 'proposals' : action === 'approve' ? 'approval' : 'changes';
      try {
        await persist();
        if (draft?.item.version && (await staged.get(draft.item.id))?.version !== draft.item.version)
          throw Object.assign(Error('此草稿已在其他窗口更新或提交，请重新打开。'), { code: 'DRAFT_CONFLICT' });
      } catch (error) {
        if (error.code === 'DRAFT_CONFLICT' || !confirm('本机未能保存草稿。仍要立即提交并导出审批 JSON 吗？'))
          throw error;
      }
      await downloadJSON('workbench.' + name + '.json', report);
      onReport?.(report);
      if (action !== 'proposals' && draft?.item.version)
        await staged.remove(draft.item).catch(() => {
          hint.textContent = '已提交，其他窗口有更新的草稿。';
        });
      dialog.close(action);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      saving = false;
      for (const control of controls) control.disabled = false;
    }
  };

  return async function show(snapshot, expectedHash) {
    dialog.dataset.pending = '';
    try {
      await open(snapshot, expectedHash);
    } finally {
      delete dialog.dataset.pending;
    }
  };
  async function open(snapshot, expectedHash) {
    queue = pendingHistory(owner);
    review = await prepareReview(snapshot, queue);
    const hash = review.evidence.html_sha256;
    if (expectedHash && hash !== expectedHash) throw Error('请切回草稿对应的原件后再继续审批。');
    const id = 'approval/' + hash;
    const saved = review.proposalsOnly ? null : await staged.get(id);
    if (saved?.data.proposals?.length) {
      const proposals = new Map();
      for (const p of [...saved.data.proposals, ...(review.evidence.history_proposals || [])])
        proposals.set(JSON.stringify(p), p);
      review.evidence.history_proposals = [...proposals.values()];
    }
    draft = review.proposalsOnly ? null : { item: saved || { id, hash, name: snapshot.name } };
    dirty = false;
    writes = Promise.resolve();
    // A frame is optional supporting evidence, never an admission criterion.
    // Keep it distinct from the SHA-256 of the imported source.
    const frame = reviewFrame?.();
    reference = null;
    $('include-replay').checked = false;
    $('replay-reference').hidden = true;
    const shot = saved ? null : await captureReviewFrame(frame, request).catch(() => null);
    if (saved?.data.reference) {
      reference = saved.data.reference;
      $('include-replay').checked = saved.data.include;
      $('replay-picture').hidden = !reference.image;
      if (reference.image) $('replay-picture').src = reference.image;
      $('replay-caption').textContent = '附上草稿中的' + (reference.image ? '截图' : '帧信息');
      $('replay-hint').textContent = reference.recorded_frame != null
        ? timecode(reference.elapsed_ms) + ' · 录制帧 ' + reference.recorded_frame
        : '保留记录时的画面';
      $('replay-reference').hidden = false;
    } else if (!saved && reviewFrame?.() === frame && (frame || shot)) {
      $('include-replay').checked = !!shot;
      if (frame) {
        reference = {
          source: frame.blob || frame.picture ? 'preview-recording' : 'preview-state',
          elapsed_ms: frame.ms,
          recorded_frame: frame.serial,
          runtime_frame: frame.metrics.frame,
          ...(shot ? { viewport: frame.viewport, image: shot.image } : {}),
        };
        $('replay-caption').textContent =
          (shot ? '附上 ' : '关联 ') +
          timecode(frame.ms) +
          (shot ? ' 的录制帧 ' : ' 的状态帧 ') +
          frame.serial;
      } else {
        reference = { source: 'preview-live', viewport: shot.viewport, image: shot.image };
        $('replay-caption').textContent = '附上当前试玩画面';
      }
      const picture = $('replay-picture');
      picture.hidden = !shot;
      if (shot) picture.src = shot.image;
      $('replay-hint').textContent = shot
        ? '截图随审批记录保存，引用时自动发送给 Agent。'
        : '仅附时间和帧号，无截图。';
      $('replay-reference').hidden = false;
    }
    if (queue !== pendingHistory(owner)) throw Error('试玩已切换，请重新打开审批。');
    const proposals = review.evidence.history_proposals || [];
    $('history-proposals').hidden = !proposals.length;
    $('history-count').textContent = '历史帧调整建议 · ' + proposals.length + ' 项待确认';
    $('history-list').replaceChildren(
      ...proposals.map((proposal) => {
        const row = owner.createElement('pre');
        row.textContent = describeProposal(proposal);
        return row;
      }),
    );
    for (const id of ['scene-note', 'param-note', 'reviewer'])
      $(id).closest('label').hidden = !!review.proposalsOnly;
    dialog.querySelector('.pkg-actions').hidden = !!review.proposalsOnly;
    $('subject').textContent = '审批导入原件 · ' + snapshot.name + ' · SHA-256 ' + hash.slice(0, 16) + '…（不含临时调整）';
    $('summary').textContent = review.summary;
    $('scene-note').value = saved?.data.scene_note || '';
    $('param-note').value = saved?.data.param_note || '';
    $('reviewer').value = saved?.data.reviewer || '';
    hint.hidden = !!review.proposalsOnly;
    hint.textContent = saved
      ? '未提交 · 已恢复本机草稿。提交时将导出审批 JSON。'
      : '未提交 · 自动保存到本机。提交退回或通过后导出审批 JSON。';
    showBindingStatus();
    dialog.querySelector('[value=approve]').disabled = !review.valid;
    dialog.showModal();
  }
}
