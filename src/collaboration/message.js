import { el } from './elements.js';

const labels = {
  wb_context_get: '读取工作台快照',
  wb_events_list: '读取审批进度',
  wb_review_get: '读取审阅依据',
  wb_batch_plan: '预检导出差异',
  wb_batch_submit: '提交候选任务',
  wb_job_get: '查询任务',
  wb_job_cancel: '取消任务',
  wb_build_candidate: '请求构建',
  wb_preview_attach: '附上本轮试玩',
  wb_artifacts_list: '核对产物',
  wb_knowledge_search: '检索已共享选型',
};

export function toolLabel(text) {
  const name = text.split(' / ').at(-1);
  return Object.hasOwn(labels, name) ? labels[name] : text;
}

// Only support non-interactive text formatting. Never interpret tool output,
// generated HTML, image URLs, local paths or Markdown as executable markup.
function inline(container, line) {
  const parts = line.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
  for (const [i, part] of parts.entries()) {
    if (i % 2 === 0) container.append(part);
    else if (part.startsWith('`')) container.append(el('code', part.slice(1, -1)));
    else container.append(el('strong', part.slice(2, -2)));
  }
}
function tableCells(line) {
  const stripped = line?.trim();
  if (!stripped?.includes('|')) return [];
  return stripped
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));
}
function tableRow(table, cells, tag) {
  const row = el('tr');
  for (const value of cells) {
    const cell = el(tag);
    inline(cell, value);
    row.append(cell);
  }
  table.append(row);
}
export function formattedMessage(text) {
  const fragment = document.createDocumentFragment();
  let code = null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!code && line.includes('|')) {
      const headers = tableCells(line),
        separator = tableCells(lines[i + 1]);
      if (
        headers.length >= 2 &&
        headers.length <= 20 &&
        headers.length === separator.length &&
        separator.every((c) => /^:?-{2,}:?$/.test(c))
      ) {
        const area = el('div', undefined, 'co-table'),
          table = el('table');
        area.append(table);
        tableRow(table, headers, 'th');
        i++;
        while (i + 1 < lines.length) {
          const values = tableCells(lines[i + 1]);
          if (values.length !== headers.length) break;
          tableRow(table, values, 'td');
          i++;
        }
        fragment.append(area);
        continue;
      }
    }
    if (line.trimStart().startsWith('```')) {
      if (code) code = null;
      else {
        code = el('pre');
        fragment.append(code);
      }
    } else if (code) code.append(line + '\n');
    else {
      const row = el(/^#{1,4} /.test(line) ? 'strong' : 'div');
      inline(row, line.replace(/^#{1,4} /, '').replace(/^\s*[-*] /, '• '));
      if (!line) row.className = 'co-gap';
      fragment.append(row);
    }
  }
  return fragment;
}
export function diffView(text) {
  const area = el('pre');
  for (const line of text.split('\n')) {
    const cls = line.startsWith('+') ? 'co-ok' : line.startsWith('-') ? 'co-warn' : '';
    area.append(el('span', line + '\n', cls));
  }
  return area;
}
