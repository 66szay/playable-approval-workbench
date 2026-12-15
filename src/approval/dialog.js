import { makeReport, prepareReview } from './review.js';
import { recordedCapture, timecode } from '../timeline/history.js';

export function createApprovalDialog($, downloadJSON, reviewFrame) {
  const dialog = $('approval');
  const status = $('review-status');
  let review, reference;
  dialog.addEventListener('close', () => {
    reference = null;
    $('replay-picture').removeAttribute('src');
  });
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
      if (reference && $('include-replay').checked) report.preview_reference = reference;
      downloadJSON(action === 'approve' ? 'workbench.approval.json' : 'workbench.changes.json', report);
    } catch (error) {
      event.preventDefault();
      status.textContent = error.message;
    }
  };

  return async function show(snapshot) {
    review = await prepareReview(snapshot);
    // A frame is optional supporting evidence, never an admission criterion.
    // Keep it distinct from the SHA-256 of the imported source.
    const frame = reviewFrame?.();
    reference = null;
    $('include-replay').checked = false;
    $('replay-reference').hidden = true;
    if (frame) {
      const shot = await recordedCapture(frame).catch(() => null);
      if (shot && reviewFrame() === frame) {
        reference = {
          source: 'preview-recording',
          elapsed_ms: frame.ms,
          recorded_frame: frame.serial,
          runtime_frame: frame.metrics.frame,
          viewport: frame.viewport,
          image: shot.image,
        };
        $('replay-picture').src = shot.image;
        $('replay-caption').textContent = '附上 ' + timecode(frame.ms) + ' 的录制帧 ' + frame.serial;
        $('replay-reference').hidden = false;
      }
    }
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
