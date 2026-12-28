import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, fields, label, limit, privateFolder, projectFile, sha } from './common.js';
import { rasterSize } from './image-size.js';
import { hasHtmlHeader } from '../src/collaboration/html-source.js';

const maxTotal = 200 * 1024 * 1024;
const kinds = {
  image: ['jpg', 'png', 'webp', 'gif'],
  video: ['mp4', 'mov', 'webm'],
  html: ['html'],
};

export function validateHtml(bytes) {
  check(hasHtmlHeader(bytes), '无法识别 HTML 内容，请检查文件格式。');
}

function extension(kind, bytes) {
  const head = bytes.toString('latin1', 0, 16);
  if (kind === 'image' && bytes.length >= 12) {
    if (head.startsWith('\xff\xd8\xff')) return 'jpg';
    if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
    if (/^GIF8[79]a/.test(head)) return 'gif';
    if (/^RIFF[\s\S]{4}WEBP/.test(head)) return 'webp';
  }
  if (kind === 'html') {
    validateHtml(bytes);
    return 'html';
  }
  if (kind === 'video' && bytes.length >= 12) {
    if (head.startsWith('\x1a\x45\xdf\xa3')) return 'webm';
    if (head.slice(4, 8) === 'ftyp') return head.slice(8, 12) === 'qt  ' ? 'mov' : 'mp4';
    if (/^(moov|mdat|wide)$/.test(head.slice(4, 8))) return 'mov';
  }
  check(false, '无法识别附件内容，请检查图片、HTML 或视频格式。');
}

// Keep reference materials outside the watched playable root. Never derive a
// filesystem path from a supplied filename or serve the uploaded HTML as a page.
const directory = (store) => privateFolder(join(store.project.home, 'chat-files'));
export function upload(store, kind, bytes) {
  check(
    typeof kind === 'string' && Object.hasOwn(kinds, kind) &&
      Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= limit.html,
    '无效的附件类型或大小',
  );
  const ext = extension(kind, bytes);
  const id = sha(bytes) + '.' + ext;
  const path = projectFile(directory(store), id, true);
  if (!existsSync(path)) writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  else read(store, kind, id);
  return { id, size: bytes.length };
}

function read(store, kind, id, remaining = maxTotal) {
  check(
    typeof id === 'string' && /^[a-f0-9]{64}\.[a-z0-9]{3,4}$/.test(id) &&
      typeof kind === 'string' && Object.hasOwn(kinds, kind) && kinds[kind].includes(id.slice(65)),
    '附件编号或格式无效',
  );
  const path = projectFile(directory(store), id);
  const stat = lstatSync(path);
  check(stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= limit.html, '附件无效或超过 150 MiB');
  check(stat.size <= remaining, '本轮附件超过 200 MiB');
  const bytes = readFileSync(path);
  check(bytes.length === stat.size && sha(bytes) === id.slice(0, 64), '本机附件已变化，请重新选择');
  return { path, bytes };
}

// The preview bytes live only until the CLI accepts this input. Keeping them
// out of the file descriptor prevents accidental serialization into chat.
const previews = new WeakMap();

export function prepareAttachments(store, items = [], preceding = 0) {
  check(Array.isArray(items) && items.length <= 6, '每轮最多添加 6 个文件');
  const images = [];
  let remaining = maxTotal;
  const files = items.map((item) => {
    fields(item, ['kind', 'id', 'name', 'size', 'preview']);
    const { kind, id, preview } = item;
    const name = label(item.name, 260);
    check(!/[\\/:*?"<>|\u202a-\u202e\u2066-\u2069]/.test(name), '附件名称不可包含路径或控制字符');
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
    const { path, bytes } = read(store, kind, id, remaining);
    check(
      name.includes('.') && kinds[kind].includes(ext === 'jpeg' ? 'jpg' : ext === 'htm' ? 'html' : ext),
      '附件名称与文件类型不一致',
    );
    check(item.size == null || item.size === bytes.length, '附件大小已变化，请重新选择');
    remaining -= bytes.length;
    const file = { id, kind, name, size: bytes.length, path };
    if (preview) {
      check(kind !== 'html', 'HTML 原件仅供本机读取');
      previews.set(file, rasterSize(preview, '附件预览图无效'));
      images.push({ type: 'image', url: preview });
      file.imageIndex = preceding + images.length;
    } else check(kind !== 'image', '无法读取图片，请重新选择。');
    return file;
  });
  return { files, images };
}

function member(store, threadId, id) {
  const info = threadId && typeof id === 'string' && store.attachment(threadId, id);
  check(info, '附件不属于当前会话', 'NOT_FOUND', 404);
  return info;
}

export function download(store, threadId, id) {
  const info = member(store, threadId, id);
  const { bytes } = read(store, info.kind, id);
  return { bytes, name: info.name };
}

const previewKey = (threadId, id) => 'chat-thumbnail:' + sha(JSON.stringify([threadId, id]));

export function cacheThumbnails(store, threadId, files) {
  for (const file of files) {
    const preview = previews.get(file);
    if (!preview) continue;
    previews.delete(file);
    const { bytes, mime } = preview;
    const hash = sha(bytes);
    const path = projectFile(directory(store), hash + '.thumb', true);
    if (!existsSync(path)) writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
    store.set(previewKey(threadId, file.id), { hash, mime });
  }
}

export function thumbnail(store, threadId, id) {
  member(store, threadId, id);
  const entry = store.get(previewKey(threadId, id));
  const missing = '当前会话没有该文件的预览图';
  check(entry && /^[a-f\d]{64}$/.test(entry.hash) && /^image\/(jpeg|png|webp)$/.test(entry.mime),
    missing, 'NOT_FOUND', 404);
  const path = projectFile(directory(store), entry.hash + '.thumb', true);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  check(stat?.isFile() && stat.nlink === 1 && stat.size <= 1200000, missing, 'NOT_FOUND', 404);
  const bytes = readFileSync(path);
  check(sha(bytes) === entry.hash, missing, 'NOT_FOUND', 404);
  return { bytes, mime: entry.mime };
}
