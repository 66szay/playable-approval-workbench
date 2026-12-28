import { fields, transformSpace } from '../editor/vectors.js';
import { timecode } from '../timeline/history.js';

// Both dialogs belong to the same workbench document. Replacing the collection
// on a package switch also invalidates an approval still waiting for its hash.
const queues = new WeakMap();
export function pendingHistory(doc) {
  if (!queues.has(doc)) queues.set(doc, []);
  return queues.get(doc);
}
export function resetHistory(doc) {
  queues.delete(doc);
}

const numbers = new Set(['number', 'integer', 'int', 'float', 'range', 'percent']);
const strings = new Set(['string', 'text', 'textarea', 'multiline', 'color']);
const scalar = (value) => Number.isFinite(value) || ['string', 'boolean'].includes(typeof value);
const vector = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const components = {
  vec2: 'xy',
  vector2: 'xy',
  vec3: 'xyz',
  vector3: 'xyz',
  quat: 'xyz',
  vec4: 'xyzw',
  vector4: 'xyzw',
  size: ['width', 'height'],
  rect: ['x', 'y', 'width', 'height'],
};
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
function jsonValue(value) {
  return (
    value === null ||
    scalar(value) ||
    (typeof value === 'object' &&
      Object.entries(value).every(([key, item]) => !forbidden.has(key) && jsonValue(item)))
  );
}

export function validParameter({ type, options = {} }, value) {
  if (numbers.has(type))
    return (
      Number.isFinite(value) &&
      (!['int', 'integer'].includes(type) || Number.isInteger(value)) &&
      (type !== 'percent' || (value >= 0 && value <= 1)) &&
      (options.min == null || value >= options.min) &&
      (options.max == null || value <= options.max)
    );
  if (type === 'boolean' || type === 'bool') return typeof value === 'boolean';
  if (type === 'enum')
    return (
      scalar(value) &&
      Array.isArray(options.items) &&
      options.items.some((item) => (typeof item === 'object' ? item?.value : item) === value)
    );
  if (type === 'color')
    return typeof value === 'string' && /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value);
  if (Object.hasOwn(components, type)) {
    const keys = components[type];
    const parts =
      typeof value === 'string'
        ? value.split(',')
        : Array.isArray(value)
          ? value
          : Array.from(keys, (key) => value?.[key]);
    return (
      parts.length === keys.length &&
      parts.every(
        (n) => Number.isFinite(n) || (typeof n === 'string' && n.trim() && Number.isFinite(Number(n))),
      )
    );
  }
  if (type === 'curve')
    return Array.isArray(value) && value.every((k) => Number.isFinite(k?.time) && Number.isFinite(k?.value));
  if (type === 'matrix')
    return Array.isArray(value) && value.every((row) => Array.isArray(row) && row.length === value[0].length);
  if (type === 'array' || type === 'list') return Array.isArray(value);
  return strings.has(type) && typeof value === 'string';
}

export function historicalParameters(params) {
  const entries = new Map();
  for (const raw of Array.isArray(params) ? params : []) {
    if (
      !raw ||
      !Object.hasOwn(raw, 'value') ||
      !jsonValue(raw.value) ||
      typeof raw.path !== 'string' ||
      !raw.path.trim() ||
      entries.has(raw.path) ||
      raw.path.split(/[./@\[\]]/).some((s) => forbidden.has(s)) ||
      raw.hidden ||
      raw.readonly ||
      (raw.target?.injector && raw.target.injector !== 'head-script')
    )
      continue;
    const field = { ...raw, type: raw.type || typeof raw.value, options: raw.options || {} };
    if (validParameter(field, field.value)) entries.set(field.path, field);
  }
  return [...entries.values()];
}

export function localVectors(node) {
  return Object.keys(fields).filter((key) => vector(node[key]));
}

// Values come exclusively from the recorded sample. Never consult the live
// parameter bridge or infer a local transform from screen/world coordinates.
export function makeProposal(frame, nodes, edits, values, note) {
  const targets = nodes.map(({ id, name, path, kind, history, instance, rotationOrder, bounds }, i) => ({
    id,
    name,
    path,
    kind,
    history,
    instance,
    rotationOrder,
    ...(bounds ? { bounds } : {}),
    space: transformSpace(nodes[i]),
  }));
  const transforms = [],
    parameters = [];
  for (const [index, patch] of edits) {
    const node = nodes[index];
    const before = {},
      after = {};
    for (const [key, next] of Object.entries(patch)) {
      if (!node || !Object.hasOwn(fields, key) || !vector(node[key]) || !vector(next))
        throw Error('请填写有效的局部变换数值。');
      if (next.every((v, i) => v === node[key][i])) continue;
      before[key] = node[key];
      after[key] = next;
    }
    if (Object.keys(after).length) transforms.push({ target: targets[index], before, after });
  }
  const params = new Map(historicalParameters(frame.params).map((field) => [field.path, field]));
  for (const [path, after] of values) {
    const field = params.get(path);
    if (!field || !jsonValue(after) || !validParameter(field, after))
      throw Error('参数值缺失、超出范围或类型不符 · ' + path);
    if (JSON.stringify(after) !== JSON.stringify(field.value))
      parameters.push({ path, label: field.label || path, type: field.type, before: field.value, after });
  }
  note = note.trim();
  const spaces = new Set(transforms.map((item) => item.target.space));
  if (!transforms.length && !parameters.length && !note) throw Error('请修改局部变换、参数或填写调整说明。');
  return structuredClone({
    status: 'pending',
    recordedFrame: frame.serial,
    elapsedMs: frame.ms,
    frame: frame.metrics.frame,
    generation: frame.generation,
    viewport: frame.viewport,
    targets,
    space: spaces.size > 1 ? 'mixed' : transforms[0]?.target.space || 'local',
    rotationUnit: 'degrees',
    transforms,
    parameters,
    note,
  });
}

export function describeProposal(proposal) {
  const lines = [
    timecode(proposal.elapsedMs) +
      ' · #' +
      proposal.recordedFrame +
      ' · ' +
      (proposal.targets.map((n) => n.path || n.name).join('、') || '玩法参数'),
  ];
  for (const { target, before, after } of proposal.transforms) {
    for (const key of Object.keys(after))
      lines.push(
        target.name +
          ' · ' +
          (target.space === 'render' ? '渲染空间' : target.space === 'canvas-css' ? '画布相对' : '局部') +
          fields[key] +
          '  ' +
          before[key].join(', ') +
          ' → ' +
          after[key].join(', '),
      );
  }
  for (const p of proposal.parameters)
    lines.push(p.label + ' · ' + p.path + '  ' + JSON.stringify(p.before) + ' → ' + JSON.stringify(p.after));
  if (proposal.note) lines.push(proposal.note);
  return lines.join('\n');
}
