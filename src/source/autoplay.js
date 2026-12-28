import { prologue } from './prologue.js';

// A plan is inert data. Use the same validator for HTML declarations, imported
// JSON and games that register their plan after the engine has started.
const actions = {
  wait: ['ms'],
  tap: ['target', 'input', 'duration', 'timeout'],
  drag: ['from', 'to', 'input', 'duration', 'timeout'],
  key: ['code', 'duration'],
  waitFor: ['target', 'text', 'timeout'],
};
const gameKey = /^(?:Key[A-Z]|Digit[0-9]|Arrow(?:Up|Down|Left|Right)|Space|Enter)$/;
const stageKey = /^[a-z][a-z0-9_-]{0,47}$/;

function fields(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('需要 JSON 对象');
  if (Object.keys(value).some((k) => !allowed.includes(k))) throw Error('含未支持的字段');
}

function text(value, name, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw Error(name + '需为 1–' + max + ' 个字符');
  return value.trim();
}

function time(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw Error(name + '需为 ' + min + '–' + max + ' 毫秒的整数');
}

// Only compound selectors for one element. No lists, combinators or pseudo
// classes that could make each frame scan a whole subtree for a condition.
const identifier = '(?:-?[_\\p{L}]|--)[_\\p{L}\\p{N}-]*';
const attribute = '\\[data-[\\w-]+(?:=(?:"[^"\\\\]*"|\'[^\'\\\\]*\'|' + identifier + '))?\\]';
const selector = new RegExp('^(?:canvas|button)?(?:[#.]' + identifier + '|' + attribute + ')*$', 'u');

export function target(value) {
  if (typeof value === 'string' && /^@[\p{L}\p{N}_.:-]{1,120}$/u.test(value)) return value;
  if (Array.isArray(value) && value.length === 2) {
    const point = [value[0], value[1]];
    if (point.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) return point;
  }
  if (
    typeof value === 'string' &&
    value.length &&
    value.length <= 160 &&
    !/[\x00-\x1f]/.test(value) &&
    selector.test(value)
  )
    return value;
  throw Error('目标需为简单选择器、@场景节点或 0–1 的视口坐标 [x,y]');
}

// References may only appear in a plan. A live resolver must return an actual
// target, never another reference (including itself).
function planTarget(value) {
  if (typeof value === 'string' && /^\$[A-Za-z]\w{0,63}$/.test(value)) return value;
  return target(value);
}

export function checkpointName(value) {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}_.:-]{1,64}$/u.test(value))
    throw Error('检查点的阶段与点位标识需为 1–64 个字母、数字或 _ . : -');
  return value;
}

export function checkpointPosition(value) {
  if (
    !Array.isArray(value) ||
    (value.length !== 2 && value.length !== 3) ||
    ![...value].every(Number.isFinite)
  )
    throw Error('检查点位置需为二维或三维有限数值坐标');
  return [...value];
}

export function validateCheckpoint(value) {
  fields(value, ['stage', 'point', 'position']);
  const result = { stage: checkpointName(value.stage), point: checkpointName(value.point) };
  if ('position' in value) result.position = checkpointPosition(value.position);
  return result;
}

function validateStep(step) {
  const action = step?.action;
  if (typeof action !== 'string' || !Object.hasOwn(actions, action)) throw Error('动作无效');
  fields(step, ['action', 'label', 'checkpoint', ...actions[action]]);
  const row = { ...step };
  if ('checkpoint' in row) row.checkpoint = validateCheckpoint(row.checkpoint);
  if ('label' in row) row.label = text(row.label, '步骤说明', 80);
  if ('timeout' in row) time(row.timeout, '超时', 100, 60000);
  if ('duration' in row || action === 'drag')
    time(row.duration, '持续时间', action === 'drag' ? 1 : 0, 30000);
  if ('input' in row && !['mouse', 'pointer', 'touch'].includes(row.input)) throw Error('输入类型无效');
  if (action === 'wait') time(row.ms, '等待时间', 0, 60000);
  if (action === 'key' && (typeof row.code !== 'string' || !gameKey.test(row.code)))
    throw Error('仅支持方向键、字母、数字、空格和回车');
  if (action === 'tap' || action === 'waitFor') row.target = planTarget(row.target);
  if ('text' in row) {
    if (row.target[0] === '@') throw Error('场景节点只支持等待可见状态');
    text(row.text, '等待文本', 120);
  }
  if (action === 'drag') {
    row.from = planTarget(row.from);
    row.to = planTarget(row.to);
  }
  return row;
}

export function validateAutoplayPlan(plan) {
  fields(plan, ['name', 'goal', 'stageId', 'steps']);
  const { stageId = '', steps } = plan;
  const name = text(plan.name, '脚本名称', 48);
  const goal = text(plan.goal, '策划目标', 240);
  if (typeof stageId !== 'string' || (stageId && !stageKey.test(stageId))) throw Error('阶段标识无效');
  if (!Array.isArray(steps) || !steps.length || steps.length > 300) throw Error('每套脚本需有 1–300 步');
  const checkpoints = new Set();
  let duration = 0;
  const rows = Array.from(steps, (step, index) => {
    try {
      const row = validateStep(step);
      if (row.checkpoint) {
        if (index && !checkpoints.size) throw Error('声明了检查点，请从首步开始标记');
        const { stage, point } = row.checkpoint;
        const key = JSON.stringify([stage, point]);
        if (checkpoints.has(key)) throw Error('与已有检查点重复');
        checkpoints.add(key);
      }
      if (!checkpoints.size && [row.target, row.from, row.to].some((v) => v?.[0] === '$'))
        throw Error('使用动态目标时需从首步开始标记检查点');
      duration += row.ms ?? row.duration ?? 0;
      if (duration > 600000) throw Error('等待与操作时长累计超过 10 分钟');
      return row;
    } catch (err) {
      throw Error('第 ' + (index + 1) + ' 步' + err.message);
    }
  });
  return { name, goal, ...(stageId && { stageId }), steps: rows };
}

function validatedPlans(data) {
  fields(data, ['version', 'plans']);
  if (data.version !== 1 || !Array.isArray(data.plans) || !data.plans.length || data.plans.length > 33)
    throw Error('需使用版本 1 并提供 1–33 套脚本');
  const plans = new Map();
  for (const entry of data.plans) {
    const plan = validateAutoplayPlan(entry);
    const id = plan.stageId || '';
    if (plans.has(id)) throw Error('同一阶段重复声明');
    plans.set(id, plan);
  }
  return plans;
}

export function selectAutoplay(data, stageId = '') {
  try {
    const plans = validatedPlans(data);
    if (plans.has(stageId)) return { plan: plans.get(stageId) };
    return { warning: (stageId ? '当前阶段' : '完整作品') + '没有托管脚本' };
  } catch (err) {
    return { warning: '托管脚本无效 · ' + err.message };
  }
}

function declaration(attributes) {
  const attrs = new Map();
  const pairs = /([^\s="'<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g;
  for (const [, name, double, single, bare] of attributes.matchAll(pairs)) {
    const key = name.toLowerCase();
    if (!attrs.has(key)) attrs.set(key, double ?? single ?? bare ?? '');
  }
  if (attrs.get('id') !== 'playable-autoplay') return false;
  if (attrs.get('type')?.trim().toLowerCase() !== 'application/json' || attrs.has('src'))
    throw Error('请用内嵌 application/json 声明');
  return true;
}

const limit = 131072;
const startMarker = '<!--wb-autoplay:start-->';
const endMarker = '<!--wb-autoplay:end-->';
const idAttr = 'id\\s*=\\s*(?:"playable-autoplay"|\'playable-autoplay\')';
const typeAttr = 'type\\s*=\\s*(?:"application/json"|\'application/json\')';
const dataTag = new RegExp(
  '^\\s*<script\\s+(?:' +
    idAttr +
    '\\s+' +
    typeAttr +
    '|' +
    typeAttr +
    '\\s+' +
    idAttr +
    ')\\s*>([^<]*)</script\\s*>\\s*',
);
const probeTag = /^<script\s+id\s*=\s*(["'])playable-autoplay-probe\1\s*>([\s\S]*?)<\/script\s*>\s*/;

function readJSON(source) {
  try {
    return JSON.parse(source);
  } catch {
    throw Error('JSON 格式错误');
  }
}

function validateProbe(probe) {
  if (typeof probe !== 'string' || !probe.trim() || /<\/?script|<!--|-->|\x00/i.test(probe))
    throw Error('预览探针需为不含脚本标签或 HTML 注释的独立 JS 源码');
}

// Only a dedicated, contiguous declaration and optional named probe are
// removable. Do not skip intervening scripts to find a later closing marker.
function previewBlock(head, start) {
  let offset = start + startMarker.length;
  const declaration = dataTag.exec(head.slice(offset));
  if (!declaration) throw Error('托管预览块缺少有效声明');
  offset += declaration[0].length;
  const probe = probeTag.exec(head.slice(offset));
  if (probe) {
    validateProbe(probe[2]);
    offset += probe[0].length;
  }
  if (!head.startsWith(endMarker, offset)) throw Error('托管预览块不完整或含其他内容');
  return { data: readJSON(declaration[1]), probe: probe?.[2], start, end: offset + endMarker.length };
}

// Read a bounded head prefix without parsing imported markup into the host.
// Skip raw script/style text, attributes, comments and inert templates.
function manifest(html) {
  const head = html.slice(0, limit);
  if (!head.includes('playable-autoplay') && !head.includes('<!--wb-autoplay:')) return;
  const tags =
    /<!--[\s\S]*?-->|<!doctype\b[^>]*>|<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:[^"'>]|"[^"]*"|'[^']*')*)>/iy;
  let depth = 0,
    offset = 0,
    found;
  while (offset < head.length) {
    const next = head.indexOf('<', offset);
    if (next < 0 || (!depth && head.slice(offset, next).trim())) break;
    tags.lastIndex = next;
    const tag = tags.exec(head);
    if (!tag) break;
    offset = tags.lastIndex;
    if (!depth && tag[0] === startMarker) {
      if (found) throw Error('重复声明');
      found = previewBlock(head, next);
      offset = found.end;
      continue;
    }
    if (!depth && tag[0] === endMarker) throw Error('托管预览块缺少起始标记');
    if (!tag[2]) continue;
    const name = tag[2].toLowerCase();
    if (name === 'template') {
      depth = Math.max(0, depth + (tag[1] ? -1 : 1));
      continue;
    }
    if (!depth && (tag[1] || !/^(html|head|meta|link|base|script|style|title|noscript)$/.test(name))) break;
    if (tag[1] || !/^(script|style|title|noscript)$/.test(name)) continue;
    const end = new RegExp('</' + name + '\\s*>', 'ig');
    end.lastIndex = offset;
    const close = end.exec(head);
    if (!depth && name === 'script' && declaration(tag[3])) {
      if (found) throw Error('重复声明');
      if (!close) throw Error('声明须完整位于 HTML 开头 128 KiB 内');
      found = { data: readJSON(head.slice(offset, close.index)), end: end.lastIndex };
    }
    if (!close) break;
    offset = tags.lastIndex = end.lastIndex;
  }
  if (found && new TextEncoder().encode(head.slice(0, found.end)).length > limit)
    throw Error('声明须完整位于 HTML 开头 128 KiB 内');
  return found;
}

export function parseAutoplay(html, stageId = '') {
  try {
    const entry = manifest(html);
    return entry ? selectAutoplay(entry.data, stageId) : {};
  } catch (err) {
    return { warning: '托管脚本无效 · ' + err.message };
  }
}

function insertionOffset(html) {
  const prefix = prologue.exec(html)[0];
  // Keep the original encoding declaration within the browser's first 1024 bytes.
  const meta = /^(?:\s*<meta\b(?:[^"'>]|"[^"]*"|'[^']*')*>)*/i;
  return prefix.length + meta.exec(html.slice(prefix.length, limit))[0].length;
}

export function withAutoplayPreview(html, plan, probe) {
  const entry = manifest(html);
  if (entry && entry.start === undefined) throw Error('已有旧版托管声明，请先改用预览专用块');
  const plans = entry ? validatedPlans(entry.data) : new Map();
  const next = validateAutoplayPlan(plan);
  plans.set(next.stageId || '', next);
  if (plans.size > 33) throw Error('最多支持 33 套托管脚本');
  if (probe === undefined) probe = entry?.probe;
  if (probe !== undefined) validateProbe(probe);
  const json = JSON.stringify({ version: 1, plans: [...plans.values()] }).replace(/</g, '\\u003c');
  const block =
    startMarker +
    '<script id="playable-autoplay" type="application/json">' +
    json +
    '</script>' +
    (probe ? '<script id="playable-autoplay-probe">' + probe + '</script>' : '') +
    endMarker;
  const offset = entry?.start ?? insertionOffset(html);
  const result = html.slice(0, offset) + block + html.slice(entry?.end ?? offset);
  if (manifest(result)?.start !== offset) throw Error('无法在 HTML 开头 128 KiB 的文档头中写入托管脚本');
  return result;
}

function removableBlock(html) {
  if (!html.slice(0, limit).includes('<!--wb-autoplay:')) return;
  const entry = manifest(html);
  if (entry?.start === undefined) return;
  validatedPlans(entry.data);
  return entry;
}

export function stripAutoplayPreview(html) {
  const entry = removableBlock(html);
  return entry ? html.slice(0, entry.start) + html.slice(entry.end) : html;
}

// Channel uploads may contain a BOM and arbitrary binary data after the head.
// Verify byte offsets before splicing; never transcode the original payload.
export function stripAutoplayPreviewBytes(bytes) {
  const head = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, limit));
  const entry = removableBlock(head);
  if (!entry) return bytes;
  const encoder = new TextEncoder();
  const prefix = encoder.encode(head.slice(0, entry.end));
  if (prefix.some((byte, index) => byte !== bytes[index])) throw Error('托管预览块之前的编码不是有效 UTF-8');
  const start = encoder.encode(head.slice(0, entry.start)).length;
  const result = new Uint8Array(bytes.length - prefix.length + start);
  result.set(bytes.subarray(0, start));
  result.set(bytes.subarray(prefix.length), start);
  return result;
}
