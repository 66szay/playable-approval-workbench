import { makeReport, prepareReview } from './review.js';

export function createApprovalDialog($, downloadJSON) {
  const dialog = $('approval');
  const status = $('review-status');
  let review;
  function showBindingStatus() {
    status.textContent = review.valid ? '' : '有节点或参数未正确接入，只能退回修改。';
  }
  dialog.addEventListener('input', showBindingStatus);

  dialog.querySelector('form').onsubmit = (event) => {
    const action = event.submitter?.value;
    if (action === 'cancel' || !action) return;
    try {
      const report = makeReport(review, action, {
        reviewer: $('reviewer').value,
        scene_note: $('scene-note').value,
        param_note: $('param-note').value,
      });
      downloadJSON(action === 'approve' ? 'workbench.approval.json' : 'workbench.changes.json', report);
    } catch (error) {
      event.preventDefault();
      status.textContent = error.message;
    }
  };

  return async function show(snapshot) {
    review = await prepareReview(snapshot);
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
