import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const read = (file) => readFileSync(resolve(root, file), 'utf8').replace(/\r\n/g, '\n');

export function template(name, parents = []) {
  if (parents.includes(name)) throw Error('模板循环引用 ' + [...parents, name].join(' → '));
  const text = read('src/' + name + '.html');
  return text.replace(/\{\{include:([\w/-]+)\}\}/g, (_, child) => template(child, [...parents, name]).trim());
}

export function inject(html, slots) {
  for (const [slot, value] of Object.entries(slots)) {
    if (html.split(slot).length !== 2) throw Error('模板必须包含唯一插槽 ' + slot);
    html = html.replace(slot, () => value);
  }
  if (/\{\{(?:include:|[A-Z_]+\}\})|<!-- REVIEW_/.test(html)) throw Error('存在未解析的插槽');
  return html;
}
