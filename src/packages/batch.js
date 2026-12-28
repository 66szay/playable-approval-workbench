import { readManifest } from '../approval/review.js';
import { stripAutoplayPreview } from '../source/autoplay.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function valuesOf(html) {
  const match = html.match(/<script id="review-params-values" type="application\/json">([^<]*)<\/script>/);
  return match ? JSON.parse(match[1]) : {};
}

function checkStructure(fields, values, expected) {
  const lookup = new Map(fields.map((f) => [f.path, f]));
  for (const [key, value] of Object.entries(values)) {
    const f = lookup.get(key);
    if (
      !f ||
      f.type !== expected.get(key)?.type ||
      f.hidden ||
      f.readonly ||
      (f.target?.injector && f.target.injector !== 'head-script')
    ) {
      throw Error('参数不存在、类型不同或只读 · ' + key);
    }
    if (typeof value === 'number' && (value < f.options?.min || value > f.options?.max)) {
      throw Error('数值超出范围 · ' + key);
    }
  }
}

// Stage every result before mutating any input. The base already includes its own
// material/layout edits. Other packages receive only the changed parameter values.
export async function prepareBatch({
  entries,
  base,
  descriptors,
  values,
  strict,
  writeParams,
  probe,
  status,
  validateFields,
  forExport = false,
}) {
  const paths = Object.keys(values);
  const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
  if (paths.some((key) => key.split(/[./@\[\]]/).some((part) => forbidden.has(part)))) {
    throw Error('参数路径无效');
  }

  const expected = new Map(descriptors.map((f) => [f.path, f]));
  const results = new Map();
  const previews = forExport ? new Map() : results;
  for (const item of entries) {
    try {
      const other = item !== base;
      const schema = readManifest(item.html);
      if (other && schema) checkStructure(schema.parameters, values, expected);
      if (schema) validateFields?.(schema.parameters, values);
      // Validate the exact deliverable. Switching the base after an export
      // must still reopen the edited preview, including its autoplay plan.
      const preview = other ? writeParams(item.html, values) : item.html;
      const html = forExport ? stripAutoplayPreview(preview) : preview;
      if (other && paths.length) {
        const written = valuesOf(html);
        if (paths.some((k) => !same(values[k], written[k]))) throw Error('参数写入不完整');
      }
      if (paths.length && (strict || (!schema && other))) {
        status('正在检查启动参数 · ' + item.name);
        const report = await probe(html, paths);
        checkStructure(report.descriptors, values, expected);
        validateFields?.(report.descriptors, values);
        for (const key of paths) {
          if (!same(values[key], report.values[key])) throw Error('重开后参数不一致 · ' + key);
        }
      }
      results.set(item, html);
      if (forExport) previews.set(item, preview);
    } catch (error) {
      throw Error(item.name + ' · ' + error.message + '，本批次未导出');
    }
  }
  const note = paths.length ? (strict ? '已检查启动值' : '仅检查静态写入') : '保留原值';
  return { results, previews, count: paths.length, note };
}
