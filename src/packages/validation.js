import { validParameter } from '../approval/history-proposals.js';

const reserved = /(?:^|[./@[\]])(?:__proto__|prototype|constructor)(?:$|[./@[\]])/;

export function validPath(path) {
  return (
    typeof path === 'string' &&
    !!path.trim() &&
    path.length <= 360 &&
    !reserved.test(path) &&
    !/[\x00-\x1f]/.test(path)
  );
}

export function validateJSON(value, depth = 0) {
  if (depth > 16) throw Error('参数嵌套过深');
  if (value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) return;
  if (!value || typeof value !== 'object') throw Error('参数需要可序列化的值');
  for (const [key, part] of Object.entries(value)) {
    if (!validPath(key)) throw Error('参数路径无效');
    validateJSON(part, depth + 1);
  }
}

// Validate the base and each target independently. A missing manifest is
// resolved against the startup report before this output can be committed.
export function validateFields(fields, changes) {
  validateJSON(changes);
  for (const [key, value] of Object.entries(changes)) {
    const matches = fields.filter((f) => f.path === key);
    const field = matches[0];
    if (
      matches.length !== 1 ||
      field.readonly ||
      field.hidden ||
      (field.target?.injector && field.target.injector !== 'head-script')
    )
      throw Error('参数不存在、重名或不可写 · ' + key);
    if (!validParameter(field, value)) throw Error('参数类型、范围或选项不匹配 · ' + key);
    const { min, step } = field.options || {};
    if (typeof value === 'number' && Number.isFinite(step) && step > 0) {
      const index = (value - (Number.isFinite(min) ? min : 0)) / step;
      if (!Number.isFinite(index) || Math.abs(index - Math.round(index)) > 1e-6)
        throw Error('参数步长不匹配 · ' + key);
    }
  }
}
