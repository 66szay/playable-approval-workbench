import { $, element } from '../ui/dom.js';
import { fields, axes, transformSpace } from '../editor/vectors.js';
import { createReviewParamField } from '../parameters/fields.js';
import { recordedNote, timecode } from '../timeline/history.js';
import {
  describeProposal,
  historicalParameters,
  localVectors,
  makeProposal,
  pendingHistory,
  resetHistory,
} from './history-proposals.js';

function numberInput(value) {
  const input = element('input');
  input.type = 'number';
  input.step = 'any';
  input.required = true;
  input.value = String(value);
  return input;
}

function transformControl(node, index, edits, proposal) {
  const details = element('details');
  details.open = true;
  details.append(element('summary', '', node.path || node.name));
  const keys = localVectors(node);
  if (keys.length && transformSpace(node) !== 'local')
    details.append(
      element(
        'p',
        '',
        transformSpace(node) === 'canvas-css'
          ? '相对录制绘制项中心调整，位置为画布 CSS 像素偏移。'
          : '位置使用渲染空间坐标。旋转和缩放相对于录制姿态，仅供画面参考。',
      ),
    );
  if (!keys.length) details.append(element('p', '', '当时未记录局部变换，可在下方填写调整说明。'));
  const patch = {};
  edits.set(index, patch);
  for (const key of keys) {
    const row = element('div', 'history-vector');
    row.append(element('span', '', fields[key]));
    patch[key] = (proposal?.[key] || node[key]).slice();
    for (const [axis, name] of axes.entries()) {
      const label = element('label', '', name);
      const input = numberInput(patch[key][axis]);
      input.dataset.field = key;
      input.dataset.axis = name.toLowerCase();
      input.setAttribute('aria-label', node.name + ' · ' + fields[key] + ' ' + name);
      input.title = '历史值 ' + node[key][axis];
      input.oninput = () => {
        patch[key][axis] = input.valueAsNumber;
      };
      input.oninvalid = () => {
        details.open = true;
      };
      label.append(input);
      row.append(label);
    }
    details.append(row);
  }
  return details;
}

function parameterControl(field, values) {
  const { options, value, type, path } = field;
  const name = field.label || path;
  const subtitle = element('small', '', path + ' · 历史值 ' + JSON.stringify(value));
  if (type === 'enum' || typeof value !== 'number') {
    const row = createReviewParamField(field, value, (next) => values.set(path, next));
    row.querySelector('.param-label').append(subtitle);
    return row;
  }
  // Native validity blocks out-of-range suggestions instead of silently
  // clamping a proposed value when the numeric control loses focus.
  const row = element('label');
  row.dataset.paramPath = path;
  const title = element('span', '', name);
  title.append(subtitle);
  const input = numberInput(value);
  if (Number.isFinite(options.min)) input.min = options.min;
  if (Number.isFinite(options.max)) input.max = options.max;
  if (type === 'percent') {
    input.min = Math.max(0, options.min ?? 0);
    input.max = Math.min(1, options.max ?? 1);
  }
  if (Number.isFinite(options.step) && options.step > 0) input.step = options.step;
  else if (['integer', 'int'].includes(type)) input.step = 1;
  input.setAttribute('aria-label', name);
  input.oninput = input.onchange = () => values.set(path, input.valueAsNumber);
  row.append(title, input);
  return row;
}

export function createHistoryEdits({ toast, record }) {
  const dialog = $('history-edit-dialog');
  // The approval template is in the package pane, which is hidden during playback.
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  const status = $('history-edit-status'),
    note = $('history-edit-note');
  const transforms = $('history-edit-transforms'),
    parameters = $('history-edit-params');
  let draft;
  $('history-edit-cancel').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    draft = null;
    transforms.replaceChildren();
    parameters.replaceChildren();
    note.value = '';
  });
  form.oninput = () => {
    status.textContent = '';
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!draft || !dialog.open) return;
    const { frame, nodes, edits, values } = draft;
    try {
      const invalid = parameters.querySelector('[aria-invalid="true"]');
      if (invalid) {
        invalid.focus();
        throw Error('请修正标出的参数值。');
      }
      const proposal = makeProposal(frame, nodes, edits, values, note.value);
      record('historyProposal', {
        ...recordedNote(frame),
        ...proposal,
        target: proposal.targets.at(-1),
        text: '待确认 · ' + describeProposal(proposal),
      });
      pendingHistory(document).push(proposal);
      dialog.close();
      toast('已加入待确认建议，可在「节点与参数审批」中查看');
    } catch (error) {
      status.textContent = error.message;
    }
  };
  return {
    open(frame, nodes = [], proposals) {
      if (!frame || dialog.open) return;
      const edits = new Map(),
        values = new Map();
      draft = { frame, nodes, edits, values };
      note.value = status.textContent = '';
      $('history-edit-stamp').textContent =
        timecode(frame.ms) +
        (frame.blob || frame.picture ? ' · 录制帧 #' : ' · 状态帧 #') +
        frame.serial +
        ' · ' +
        nodes.length +
        ' 个对象';
      transforms.replaceChildren(
        ...nodes.map((node, i) => transformControl(node, i, edits, proposals?.get(node.id))),
      );
      transforms.parentElement.hidden = !nodes.length;
      const params = historicalParameters(frame.params);
      parameters.replaceChildren(...params.map((p) => parameterControl(p, values)));
      if (!params.length) parameters.append(element('p', '', '该帧没有可调整的历史参数。'));
      dialog.showModal();
    },
    reset() {
      draft = null;
      if (dialog.open) dialog.close();
      resetHistory(document);
    },
    get pending() {
      return pendingHistory(document).slice();
    },
  };
}
