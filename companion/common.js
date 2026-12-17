import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve } from 'node:path';

export class WorkbenchError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function check(condition, message, code = 'INVALID_ARGUMENT', status = 400) {
  if (!condition) throw new WorkbenchError(code, message, status);
}

export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const id = (prefix) => prefix + '_' + randomBytes(12).toString('hex');
export const secret = () => randomBytes(32).toString('base64url');
export const now = () => new Date().toISOString();
export const object = (value) => value != null && typeof value === 'object' && !Array.isArray(value);
export const clip = (str, n = 300) => (typeof str === 'string' ? str.slice(0, n) : '');
export const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function sameToken(a, b) {
  return (
    typeof a === 'string' &&
    typeof b === 'string' &&
    b.length > 20 &&
    Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b))
  );
}

export function label(value, max = 150) {
  check(
    typeof value === 'string' && value.length <= max && value.trim() && !/[\x00-\x1f]/.test(value),
    '名称为空、过长或包含控制字符',
  );
  return value.trim();
}

export function fields(data, allowed) {
  check(object(data) && Object.keys(data).every((k) => allowed.includes(k)), '请求含有未知字段');
}

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (object(value))
    return (
      '{' +
      Object.keys(value)
        .sort()
        .filter((k) => value[k] !== undefined)
        .map((k) => JSON.stringify(k) + ':' + canonical(value[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}

export function inside(root, target) {
  const path = relative(root, target);
  return path === '' || (!isAbsolute(path) && !/^\.\.(?:[\\/]|$)/.test(path));
}

export function privateFolder(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  check(!lstatSync(path).isSymbolicLink() && statSync(path).isDirectory(), '数据目录必须是本地真实目录');
  return realpathSync(path);
}

export function projectFile(root, path, canCreate = false) {
  check(
    typeof path === 'string' && path && !isAbsolute(path) && !/[:\x00-\x1f]/.test(path),
    '必须使用工程内的相对路径',
  );
  const full = resolve(root, path);
  check(inside(root, full) && full !== root, '文件超出工程目录');
  let here = root;
  for (const name of relative(root, full).split(/[\\/]/)) {
    here = resolve(here, name);
    if (!existsSync(here) && canCreate) break;
    check(
      existsSync(here) && !lstatSync(here).isSymbolicLink() && inside(root, realpathSync(here)),
      '文件不存在或经过目录链接 · ' + basename(path),
    );
  }
  return full;
}

export function safeOutput(name) {
  check(
    name &&
      typeof name === 'string' &&
      name.length <= 150 &&
      !/[\\/:*?"<>|\x00-\x1f]/.test(name) &&
      !/^[. ]|[. ]$|^(con|prn|nul|aux|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name),
    '无效输出文件名 · ' + clip(name, 80),
  );
  return name;
}

export const bounded = (n, lo, hi) => Number.isSafeInteger(n) && n >= lo && n <= hi;
export const limit = {
  html: 150 * 1024 * 1024,
  meta: 1024 * 1024,
  report: 12 * 1024 * 1024,
  packages: 48,
  variants: 24,
  outputs: 96,
};
