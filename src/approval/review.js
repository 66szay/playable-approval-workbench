// The same embedded manifest drives the package compatibility check and the review.
export function readManifest(html) {
  const match = html.match(/<script id="playable-workbench" type="application\/json">([^<]*)<\/script>/);
  return match ? JSON.parse(match[1]) : null;
}

function describeManifest(spec, boundNodes, fields) {
  const paths = new Map();
  const lines = ['场景节点树 · ' + spec.nodes.length + ' 项'];
  for (const n of spec.nodes) {
    const path = (paths.get(n.parentId) || '') + '/' + n.name;
    paths.set(n.id, path);
    const indent = '　'.repeat(path.split('/').length - 2);
    lines.push(indent + '└ ' + n.name + (boundNodes.has(n.id) ? '' : '（未绑定）'));
  }
  lines.push('', '游戏参数 · ' + spec.parameters.length + ' 项');
  for (const f of spec.parameters) {
    const o = f.options || {};
    const range = o.min == null ? '' : ' · ' + o.min + '～' + o.max + ' / ' + o.step;
    const mode = f.mode === 'live' ? ' · 实时' : ' · 重开';
    const missing = fields.has(f.path) ? '' : '（未上报）';
    lines.push(
      '「' +
        f.group +
        '」' +
        f.label +
        ' · 默认 ' +
        JSON.stringify(f.default) +
        range +
        mode +
        missing +
        '\n  ' +
        paths.get(f.node) +
        ' · ' +
        f.path,
    );
  }
  return lines.join('\n');
}

// Admission uses the reported schema and bindings, never the edited preview values.
export function assessBindings(spec, { runtimeNodes = [], descriptors = [] }) {
  if (!spec) throw Error('当前包未附纯 HTML 场景清单。请用新版生成模板构建后审批。');
  if (!Array.isArray(spec.nodes) || !Array.isArray(spec.parameters)) {
    throw Error('场景清单缺少节点或参数列表');
  }

  const fields = new Map(descriptors.map((field) => [field.path, field]));
  const bound = new Set(runtimeNodes);
  const nodesMatch =
    spec.nodes.length > 0 &&
    bound.size === spec.nodes.length &&
    runtimeNodes.length === spec.nodes.length &&
    spec.nodes.every((n, i) => n.id === runtimeNodes[i]);
  const fieldsMatch =
    spec.parameters.length === fields.size &&
    fields.size === descriptors.length &&
    new Set(spec.parameters.map((f) => f.path)).size === fields.size &&
    spec.parameters.every((f) => {
      const actual = fields.get(f.path);
      return actual && actual.type === f.type && JSON.stringify(actual.default) === JSON.stringify(f.default);
    });
  const editable = descriptors.some((f) => !f.readonly && !f.hidden && f.target?.injector === 'head-script');

  return {
    valid: nodesMatch && fieldsMatch && editable,
    summary: describeManifest(spec, bound, fields),
    evidence: {
      format: 'playable-workbench-approval',
      version: 1,
      manifest: spec,
      runtime_nodes: runtimeNodes,
      runtime_paths: [...fields.keys()].sort(),
    },
  };
}

export async function prepareReview({ originalHTML, params }, proposals = []) {
  const manifest = readManifest(originalHTML);
  const review =
    !manifest && proposals.length
      ? {
          valid: false,
          proposalsOnly: true,
          summary: '该原件未附场景清单，仅可导出待确认建议。',
          evidence: {},
        }
      : assessBindings(manifest, params);
  // Hash the exact imported HTML, including a possible UTF-8 BOM and CRLF.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(originalHTML));
  review.evidence.html_sha256 = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  if (proposals.length) review.evidence.history_proposals = structuredClone(proposals);
  return review;
}

export function proposalReport(review, time = new Date().toISOString()) {
  const { html_sha256, history_proposals } = review.evidence;
  if (!html_sha256 || !history_proposals?.length) throw Error('当前原件没有待确认建议。');
  return { format: 'playable-workbench-history-proposals', version: 1, html_sha256, history_proposals, time };
}

// A disabled button is UI feedback. The report writer also enforces the decision rules.
export function makeReport(review, action, notes, time = new Date().toISOString()) {
  if (review.proposalsOnly) throw Error('该原件仅可导出待确认建议。');
  if (action !== 'approve' && action !== 'changes') throw Error('审批操作无效');
  if (action === 'approve' && !review.valid) throw Error('有节点或参数未正确接入，只能退回修改。');
  const reviewer = notes.reviewer.trim();
  const scene_note = notes.scene_note.trim();
  const param_note = notes.param_note.trim();
  if (!reviewer || !scene_note || !param_note) throw Error('请填写审阅人和两项实测或退回原因。');
  const decision = action === 'approve' ? 'approved' : 'changes-requested';
  return { ...review.evidence, decision, reviewer, scene_note, param_note, time };
}
