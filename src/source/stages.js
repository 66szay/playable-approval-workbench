// Read inert data only. Never mount the imported document in the host to find its stages.
const declaration =
  /(<script\b(?=[^>]*\sid\s*=\s*["']playable-stages["'])(?=[^>]*\stype\s*=\s*["']application\/json["'])[^>]*>)([^<]*)(<\/script\s*>)/i;
const key = /^[a-z][a-z0-9_-]{0,47}$/;
const device = /^(?:con|prn|aux|nul|(?:com|lpt)[1-9])$/;
export const stageLinkHint = '这是阶段快捷入口。请导入同组完整 HTML 或预览 ZIP，再从「完整作品」选择阶段。';

// Read at most three UTF-8 bytes per UTF-16 code unit from an archive.
const headText = (source, limit) => typeof source === 'string'
  ? source.slice(0, limit)
  : new TextDecoder().decode(source.subarray(0, limit * 3)).slice(0, limit);

// The stage generator writes the marker before the first script. A renamed
// shortcut (including an old project's index.html) is still a redirect.
function linkHead(source) {
  const head = headText(source, 4096);
  if (!/playable-stage-link/i.test(head)) return '';
  const tags = /<!--[\s\S]*?-->|<meta\b[^>]*>|<(?:script|template|body)\b|<\/head\b/gi;
  for (const tag of head.matchAll(tags)) {
    if (tag[0].startsWith('<!--')) continue;
    if (!/^<meta\b/i.test(tag[0])) break;
    if (/\sname\s*=\s*["']playable-stage-link["']/i.test(tag[0])) return head.slice(tag.index);
  }
  return '';
}

export function isStageLink(path, source) {
  return /\.stage\.html?$/i.test(path) || !!(source && linkHead(source));
}

// Read only the generated relative anchor. Never evaluate a shortcut's
// script, follow a URL or use the decoded name to access the filesystem.
export function stageLinkTarget(source) {
  const match = /<a\s+href=["']\.\.\/([^"'/?#]+)#playable-stage=([a-z][a-z0-9_-]{0,47})["']/i.exec(
    linkHead(source),
  );
  if (!match || !key.test(match[2])) return;
  try {
    const name = decodeURIComponent(match[1]);
    if (/[/\\!?:#\x00-\x1f]/.test(name) || !/\.html?$/i.test(name) || isStageLink(name)) return;
    return { name, id: match[2] };
  } catch {
    // A broken escape sequence cannot identify an archived game.
  }
}

function manifest(html) {
  const head = headText(html, 131072);
  if (!head.includes('playable-stages')) return;
  // Ignore examples in comments, JS strings and templates. The workflow writes
  // its declaration in the head, before any of the game's large resources.
  const tags = /<!--[\s\S]*?-->|<template\b[^>]*>[\s\S]*?<\/template\s*>|<script\b[^>]*>[\s\S]*?<\/script\s*>|<\/head\s*>|<body\b/gi;
  let found;
  for (const tag of head.matchAll(tags)) {
    if (/^<(?:\/head|body)\b/i.test(tag[0])) break;
    if (!/^<script\b/i.test(tag[0])) continue;
    const match = declaration.exec(tag[0]);
    if (!match || match.index !== 0) continue;
    if (found) throw Error('重复声明');
    const data = JSON.parse(match[2]);
    const rows = data?.stages;
    if (data?.version !== 1 || !Array.isArray(rows) || rows.length < 2 || rows.length > 32)
      throw Error('版本或阶段数量无效');
    const stages = [];
    for (const row of rows) {
      const { id, name, description = '' } = row || {};
      if (
        typeof id !== 'string' || !key.test(id) || device.test(id) ||
        typeof name !== 'string' || !name.trim() || name.trim().length > 48 ||
        typeof description !== 'string' || description.trim().length > 160 ||
        stages.some((s) => s.id === id || s.name === name.trim())
      ) throw Error('阶段标识、名称或说明无效');
      stages.push({ id, name: name.trim(), description: description.trim() });
    }
    if (data.defaultStage !== undefined && !stages.some((s) => s.id === data.defaultStage))
      throw Error('默认阶段不存在');
    found = { data, stages, offset: tag.index + match[1].length, length: match[2].length };
  }
  return found;
}

export function stagePreview(html, requested) {
  try {
    const entry = manifest(html);
    if (!entry) return { stages: [] };
    const id = requested ?? entry.data.defaultStage ?? '';
    const active = entry.stages.find((s) => s.id === id);
    return { stages: entry.stages, active, id: active?.id || '' };
  } catch {
    return { stages: [], id: '', warning: '阶段清单无效，已切换到完整作品' };
  }
}

// Compare a workflow preview with its actual build, even if the builder wrote
// the release file last. Never infer equivalence just from two index.html names.
export function stageOriginals(html) {
  const start = html.indexOf('<!--playable-stages:start-->');
  const endTag = '<!--playable-stages:end-->';
  const end = html.indexOf(endTag, start);
  if (start < 0 || end < start || end > 131072) return [];
  const before = html.slice(0, start);
  const after = html.slice(end + endTag.length);
  const charset = '<meta charset="utf-8">';
  const originals = [before + after];
  if (before.endsWith(charset)) originals.push(before.slice(0, -charset.length) + after);
  return originals;
}

// A stage download is an explicit copy. Normal exports, saved versions and
// channel builds must always retain their original startup configuration.
export function standaloneStage(html, id) {
  const entry = manifest(html);
  if (!entry?.stages.some((s) => s.id === id)) throw Error('当前作品没有此阶段');
  const json = JSON.stringify({ ...entry.data, defaultStage: id }).replace(/</g, '\\u003c');
  return html.slice(0, entry.offset) + json + html.slice(entry.offset + entry.length);
}
