import { el, box, kinds, short, time } from './elements.js';
import { exportJSON } from '../storage/exports.js';

const labels = {
  reviewer: '审阅人',
  scene_note: '布局与点选实测',
  param_note: '玩法参数实测',
  text: '批注内容',
  note: '调整说明',
};
function fields(values) {
  const controls = [], result = structuredClone(values);
  function add(key, value, index) {
    const label = el('label', labels[key] || '建议 ' + (index + 1), 'co-review-field');
    const input = el(key === 'reviewer' ? 'input' : 'textarea');
    input.name = key;
    input.maxLength = key === 'reviewer' ? 80 : 12000;
    input.value = value;
    input.oninput = () => {
      if (key === 'notes') result.notes[index] = input.value;
      else result[key] = input.value;
    };
    label.append(input);
    controls.push(label);
  }
  for (const [key, value] of Object.entries(values)) {
    if (key === 'notes') value.forEach((entry, i) => add(key, entry, i));
    else add(key, value);
  }
  const form = box('co-review-fields', ...controls);
  form.dataset.reviewEditing = '';
  return { form, result };
}

export function createReviewEditor({
  api, state, ui, staged, updateNote, toast, refresh, feedback, resumeApproval, sync,
}) {
  const { open, close, btn } = ui;
  const present = (form) => ui.dialog.open && ui.body.contains(form);
  const info = (r) => [r.name, short(r.hash), time(r.at)].filter(Boolean).join(' · ');
  async function edit(event) {
    const project = state()?.project.id;
    const r = await api('review', { id: event.id });
    if (project !== state()?.project.id) return;
    if (!r.editable) {
      await refresh();
      throw Error(r.readAt ? 'Agent 已读取，记录已转入已读历史。' : '这条记录不能修改。');
    }
    const { form, result } = fields(r.editable);
    const save = btn('保存修改', async () => {
      if (project !== state()?.project.id) throw Error('工程已切换。');
      const { reviewCard } = await api('review-edit', { id: r.id, revision: r.revision, changes: result });
      if (project !== state()?.project.id) return;
      feedback.replaceCard(reviewCard);
      if (r.content.sessionId && result.text !== undefined)
        updateNote(r.content.sessionId, r.content.id, { text: result.text.trim() });
      if (present(form)) close();
      toast('已更新协同记录和待发送引用');
      await refresh();
    }, 'accent');
    open('编辑未读' + kinds[r.kind], [
      el('small', info(r)), form,
      el('small', '保留原件、截图和审批结论。已导出的 JSON 不会被覆盖。'),
    ], [btn('取消', close), save]);
  }
  async function editDraft(item) {
    if (!item.data.row) return resumeApproval(item.hash);
    item = await staged.get(item.id);
    if (!item) throw Error('草稿已提交，请查看最新记录。');
    const { row, sessionId } = item.data;
    const { form, result } = fields({ text: row.text });
    const contents = [el('small', info(item))];
    if (row.target?.name) contents.push(el('strong', row.target.path || row.target.name));
    if (row.screenshot?.dataUrl) {
      const image = el('img');
      image.className = 'co-review-full';
      image.alt = '暂存时的画面';
      image.src = row.screenshot.dataUrl;
      contents.push(image);
    }
    contents.push(form);
    let busy = false;
    const save = async (submit) => {
      if (busy) return;
      busy = true;
      const project = state()?.project.id;
      try {
        const text = result.text.trim();
        if (!text && !row.drawing) throw Error('请填写批注内容。');
        const data = { ...item.data, row: { ...row, text } };
        item = await staged.save({ ...item, data });
        if (!present(form) || project !== state()?.project.id) return;
        updateNote(sessionId, row.id, { text });
        if (submit) {
          const record = { ...data, row: { ...data.row, submission: 'submitted' } };
          if (project) {
            if (sync.held) throw Error('请先在协同面板确认当前工程。');
            const receipt = await api('report', record);
            if (project !== state()?.project.id) return;
            feedback.submitted(record);
            feedback.received(record, receipt);
          } else {
            await exportJSON('批注-' + row.id + '.json', {
              schemaVersion: 1, activeSessionId: sessionId, exportedAt: new Date().toISOString(),
              sessions: [{ id: sessionId, source: { name: item.name, sha256: item.hash }, records: [record.row] }],
            });
          }
          updateNote(sessionId, row.id, { text, submission: 'submitted' });
          await staged.remove(item);
          if (project) await refresh();
        }
        if (present(form)) close();
        toast(submit ? '批注已提交' : '已保存未提交批注');
      } finally {
        busy = false;
      }
    };
    open('未提交 · 批注', contents, [
      btn('保存草稿', () => save(false)),
      btn(state() ? '提交批注' : '提交并导出 JSON', () => save(true), 'accent'),
    ]);
  }
  async function discard(item) {
    if (!confirm('放弃这份未提交的草稿？此操作无法撤销。')) return;
    await staged.remove(item);
    if (item.data.row) updateNote(item.data.sessionId, item.data.row.id, null);
    if (ui.dialog.open && ui.body.querySelector('[data-local-draft]')) {
      if (staged.list().length) showDrafts();
      else close();
    }
  }
  function draftCards() {
    return staged.list().map((item) => {
      const { row, scene_note, param_note } = item.data;
      const text = row ? row.text || '画笔标记' : [scene_note, param_note].filter(Boolean).join(' · ');
      const card = box('co-card',
        box('co-row', el('strong', row ? '批注' : '节点与参数审批'), el('small', time(item.at))),
        el('div', text.slice(0, 160) || '待填写审批意见'),
        el('small', item.name + ' · ' + short(item.hash)),
        box('co-actions', btn('放弃草稿', () => discard(item)), btn('继续编辑', () => editDraft(item), 'co-link')),
      );
      card.dataset.localDraft = item.id;
      return card;
    });
  }
  function showDrafts() {
    open('未提交', [
      el('small', '仅保存在本机。提交后才会同步到协同记录。'),
      ...draftCards(),
    ]);
  }
  return { edit, editDraft, draftCards, showDrafts };
}
