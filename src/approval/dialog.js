import { makeReport, prepareReview, proposalReport } from './review.js';
import { describeProposal, pendingHistory } from './history-proposals.js';
import { recordedCapture, timecode } from '../timeline/history.js';

export function createApprovalDialog($, downloadJSON, reviewFrame, onReport) {
  const dialog = $('approval');
  const status = $('review-status');
  const owner = dialog.ownerDocument;
  let review, reference, queue;
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    reference = review = queue = null;
    $('history-list').replaceChildren();
    $('replay-picture').removeAttribute('src');
  });
  function showBindingStatus() {
    if (!review) return;
    status.textContent = review.valid || review.proposalsOnly ? '' : '有节点或参数未正确接入，只能退回修改。';
  }
  dialog.addEventListener('input', showBindingStatus);

  let saving = false;
  dialog.querySelector('form').onsubmit = async (event) => {
    const action = event.submitter?.value;
    if (action === 'cancel' || !action) return;
    event.preventDefault();
    if (saving) return;
    saving = true;
    const submitter = event.submitter;
    submitter.disabled = true;
    try {
      if (queue !== pendingHistory(owner)) throw Error('试玩已切换，请重新打开审批。');
      const report =
        action === 'proposals'
          ? proposalReport(review)
          : makeReport(review, action, {
              reviewer: $('reviewer').value,
              scene_note: $('scene-note').value,
              param_note: $('param-note').value,
            });
      if (reference && $('include-replay').checked) report.preview_reference = reference;
      const name = action === 'proposals' ? 'proposals' : action === 'approve' ? 'approval' : 'changes';
      await downloadJSON('workbench.' + name + '.json', report);
      onReport?.(report);
      dialog.close(action);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      saving = false;
      submitter.disabled = false;
    }
  };

  return async function show(snapshot) {
    queue = pendingHistory(owner);
    review = await prepareReview(snapshot, queue);
    // A frame is optional supporting evidence, never an admission criterion.
    // Keep it distinct from the SHA-256 of the imported source.
    const frame = reviewFrame?.();
    reference = null;
    $('include-replay').checked = false;
    $('replay-reference').hidden = true;
    if (frame) {
      const shot = frame.blob || frame.picture ? await recordedCapture(frame).catch(() => null) : null;
      if (reviewFrame() === frame) {
        reference = {
          source: shot ? 'preview-recording' : 'preview-state',
          elapsed_ms: frame.ms,
          recorded_frame: frame.serial,
          runtime_frame: frame.metrics.frame,
          ...(shot ? { viewport: frame.viewport, image: shot.image } : {}),
        };
        const picture = $('replay-picture');
        picture.hidden = !shot;
        if (shot) picture.src = shot.image;
        $('replay-caption').textContent =
          (shot ? '附上 ' : '关联 ') +
          timecode(frame.ms) +
          (shot ? ' 的录制帧 ' : ' 的状态帧 ') +
          frame.serial;
        $('replay-hint').textContent = shot
          ? '预览截图可能包含临时调整，仅供定位。审批仍对应导入原件。'
          : '仅附时间和帧号，不包含截图。';
        $('replay-reference').hidden = false;
      }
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
    const hash = review.evidence.html_sha256.slice(0, 16);
    $('subject').textContent = '审批导入原件 · ' + snapshot.name + ' · SHA-256 ' + hash + '…（不含临时调整）';
    $('summary').textContent = review.summary;
    $('scene-note').value = '';
    $('param-note').value = '';
    showBindingStatus();
    dialog.querySelector('[value=approve]').disabled = !review.valid;
    dialog.showModal();
  };
}
