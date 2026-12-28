import { $, download } from '../ui/dom.js';
import { box, el } from './elements.js';
import { attachment, pictureSize, validAttachment } from '../runtime/picture.js';
import { timecode } from '../timeline/history.js';
import { decodeHtmlSource } from './html-source.js';
import { createDrafts } from './drafts.js';

const MiB = 1024 * 1024;
const types = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  html: 'text/html',
  htm: 'text/html',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
};
const titles = { image: '图片', video: '视频', html: 'HTML' };
const extension = (name) => name.split('.').at(-1).toLowerCase();
const sizeText = (size) => (size < MiB ? Math.ceil(size / 1024) + ' KiB' : (size / MiB).toFixed(1) + ' MiB');

function entry(file) {
  let name = file.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
  if (!name.includes('.')) {
    const ext = Object.keys(types).find((key) => types[key] === file.type);
    if (ext) name = (name || '粘贴附件') + '.' + ext;
  }
  const ext = extension(name);
  if (!Object.hasOwn(types, ext)) throw Error('请添加 JPG、PNG、GIF、WebP、HTML、MP4、MOV 或 WebM 文件');
  if (!file.size) throw Error('无法添加空文件或文件夹');
  if (file.size > 150 * MiB) throw Error('单个文件不能超过 150 MiB');
  const kind = types[ext].split('/')[0];
  if (name.length > 255) name = name.slice(0, 245) + '.' + ext;
  return { file, name, size: file.size, kind: kind === 'text' ? 'html' : kind };
}

function encode(canvas) {
  const image = attachment(canvas).image;
  if (!validAttachment(image)) throw Error('无法生成预览图');
  return image;
}

async function imagePreview(file, maxEdge = 4096) {
  const picture = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, maxEdge / Math.max(picture.width, picture.height));
    Object.assign(canvas, pictureSize(picture.width, picture.height, scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
    return encode(canvas);
  } finally {
    picture.close();
  }
}

function mediaEvent(video, event, signal) {
  return new Promise((resolve, reject) => {
    function finish(e) {
      video.removeEventListener(event, finish);
      video.removeEventListener('error', finish);
      signal.removeEventListener('abort', finish);
      if (e.type === event) resolve();
      else reject(Error('浏览器无法读取视频'));
    }
    signal.throwIfAborted();
    signal.addEventListener('abort', finish);
    video.addEventListener(event, finish);
    video.addEventListener('error', finish);
  });
}

// Sample locally without playing audio. A codec not supported by this browser
// still allows the original file to be sent to the local service.
async function videoPreview(item) {
  const video = document.createElement('video');
  const url = URL.createObjectURL(item.file);
  const signal = AbortSignal.any([AbortSignal.timeout(12000), item.cancel.signal]);
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  try {
    const loaded = mediaEvent(video, 'loadeddata', signal);
    video.src = url;
    await loaded;
    const seek = async (seconds) => {
      if (video.currentTime === seconds && video.readyState >= 2) return;
      const done = mediaEvent(video, 'seeked', signal);
      video.currentTime = seconds;
      await done;
    };
    // Some MediaRecorder WebM files only reveal their duration after seeking.
    if (video.duration === Infinity) await seek(1e8);
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const portrait = video.videoHeight > video.videoWidth;
    const columns = portrait ? 3 : 2;
    const w = portrait ? 260 : 448;
    const h = portrait ? 436 : 252;
    const count = duration > 0 ? 6 : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(columns, count) * w;
    canvas.height = Math.ceil(count / columns) * (h + 32);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#10151b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 18px monospace';
    const ratio = Math.min((w - 4) / video.videoWidth, h / video.videoHeight);
    const width = video.videoWidth * ratio,
      height = video.videoHeight * ratio;
    for (let i = 0; i < count; i++) {
      await seek(duration * ((i + 0.25) / count));
      const x = (i % columns) * w,
        y = Math.floor(i / columns) * (h + 32);
      ctx.drawImage(video, x + (w - width) / 2, y + (h - height) / 2, width, height);
      ctx.fillText(timecode(video.currentTime * 1000), x + 10, y + h + 22);
    }
    return encode(canvas);
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

export function createAttachments({ api, ui, state, notice }) {
  const input = $('co-files'),
    tray = $('co-attachments'),
    chat = $('co-chat');
  const drafts = createDrafts(() => [], (items) => {
    for (const item of items) item.cancel.abort();
    items.length = 0;
  });
  const batches = new WeakMap();
  let queue = Promise.resolve();
  let release, picker;
  // The history only stores metadata. Never fetch an original video or HTML
  // just because its message scrolled into view.
  const thumbnails = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!target.isConnected) thumbnails.unobserve(target);
        else if (isIntersecting) {
          thumbnails.unobserve(target);
          api('chat/thumbnail', { id: target.dataset.file }, true)
            .then(async (blob) => {
              if (!blob.size || !target.isConnected) return;
              const img = el('img');
              img.alt = '附件预览';
              img.src = await imagePreview(blob, 144);
              if (target.isConnected) target.replaceChildren(img);
            })
            .catch(() => {
              /* Older services may only have the original. */
            });
        }
      }
    },
    { root: $('co-stream'), rootMargin: '120px 0px' },
  );

  function dismiss() {
    release?.();
    release = null;
  }
  ui.dialog.addEventListener('close', () => {
    if (!ui.dialog.open) dismiss();
  });
  async function open(item) {
    dismiss();
    const panel = box('co-attachment-preview', el('small', '正在读取…'));
    const save = ui.btn(
      '下载原件',
      () => download(item.name, file, 'application/octet-stream'),
      'co-attachment-download',
    );
    save.disabled = true;
    ui.open(
      item.name,
      [el('small', titles[item.kind] + ' · ' + sizeText(item.size)), panel],
      [save, ui.btn('完成', ui.close, 'accent')],
    );
    const active = () => ui.dialog.open && panel.isConnected;
    const file = item.file || (await api('chat/file', { id: item.id }, true));
    if (!active()) return;
    save.disabled = false;
    if (item.kind === 'html') {
      // Treat HTML solely as plain source, including scripts and data URLs.
      const limit = 256 * 1024;
      const bytes = new Uint8Array(await file.slice(0, limit).arrayBuffer());
      const { text, encoding } = decodeHtmlSource(bytes, file.size > limit);
      if (!active()) return;
      const detail = file.size > limit ? ' · 仅显示前 256 KiB，下载可查看全部。' : '';
      panel.replaceChildren(
        el('small', 'HTML 源码 · ' + encoding.toUpperCase() + detail),
        el('pre', text),
      );
      return;
    }
    const video = item.kind === 'video';
    const media = el(video ? 'video' : 'img');
    if (video) {
      media.controls = true;
      media.playsInline = true;
    } else media.alt = item.name;
    const mime = types[extension(item.id || item.name)];
    const url = URL.createObjectURL(file.slice(0, file.size, mime));
    media.onerror = () => panel.replaceChildren(el('p', '浏览器无法预览此格式，可下载原件。'));
    media.src = url;
    panel.replaceChildren(media);
    release = () => {
      media.onerror = null;
      if (video) media.pause();
      media.removeAttribute('src');
      if (video) media.load();
      URL.revokeObjectURL(url);
    };
  }

  function updateCount() {
    const draft = drafts.current;
    tray.hidden = !draft.length;
    tray.setAttribute('aria-label', '本轮附件 ' + draft.length + ' 个');
    if (draft.length) $('co-attach').dataset.count = String(draft.length);
    else delete $('co-attach').dataset.count;
  }
  function remove(item, draft) {
    const index = draft.indexOf(item);
    if (index < 0) return;
    draft.splice(index, 1);
    item.cancel.abort();
    item.node.remove();
    if (draft === drafts.current) updateCount();
  }
  function renderDraft() {
    thumbnails.disconnect();
    chat.removeAttribute('data-drop');
    if (ui.body.querySelector('.co-attachment-preview')) ui.close();
    dismiss();
    tray.replaceChildren(...drafts.current.map((item) => item.node));
    updateCount();
  }
  function card(item) {
    const local = !!item.file;
    const thumb = el(
      'span',
      item.kind === 'html' ? '</>' : item.kind === 'video' ? '▷' : '图',
      'co-attachment-icon',
    );
    const meta = titles[item.kind] + ' · ' + sizeText(item.size);
    const status = el('small', meta);
    const button = ui.btn('', () => open(item), 'co-attachment-open');
    button.title = '查看 ' + item.name + ' · ' + sizeText(item.size);
    button.append(thumb, box('co-attachment-copy', el('strong', item.name), status));
    const node = box('co-attachment', button);
    node.dataset.kind = item.kind;
    if (!local) {
      if (item.imageIndex != null && item.kind !== 'html') {
        thumb.dataset.file = item.id;
        thumbnails.observe(thumb);
      }
      return node;
    }
    const draft = drafts.current;
    const drop = ui.btn('×', () => remove(item, draft), 'co-attachment-remove');
    if (item.kind === 'html') status.dataset.type = titles.html;
    drop.title = '移除 ' + item.name;
    drop.setAttribute('aria-label', drop.title);
    node.append(drop);
    if (item.kind !== 'html') {
      status.textContent = '正在生成预览…';
      // Serialize decodes to avoid expanding several large files at once.
      item.ready = queue = queue.then(async () => {
        if (item.cancel.signal.aborted) return;
        try {
          item.preview = await (item.kind === 'video' ? videoPreview(item) : imagePreview(item.file));
          const img = el('img');
          img.alt = item.kind === 'video' ? '视频时间点预览' : '图片预览';
          img.src = item.preview;
          thumb.replaceChildren(img);
          status.textContent = meta;
          status.dataset.type = titles[item.kind];
        } catch {
          status.textContent = item.kind === 'video' ? '仅发送视频原件' : '图片无法读取';
        }
      });
    }
    return node;
  }

  function add(files) {
    const draft = drafts.current;
    let warning;
    for (const file of files) {
      try {
        if (draft.length >= 6) throw Error('每轮最多添加 6 个文件');
        const item = entry(file);
        if (draft.reduce((sum, f) => sum + f.size, file.size) > 200 * MiB)
          throw Error('本轮附件合计不能超过 200 MiB');
        item.cancel = new AbortController();
        item.project = state()?.project?.id;
        item.thread = state()?.chat?.threadId;
        item.node = card(item);
        draft.push(item);
        tray.append(item.node);
      } catch (error) {
        warning ||= file.name + ' · ' + error.message;
      }
    }
    if (warning) notice(warning);
    updateCount();
    tray.scrollTop = tray.scrollHeight;
    $('co-text').focus();
  }

  $('co-attach').onclick = () => {
    picker = drafts.current;
    input.click();
  };
  input.oncancel = () => { picker = null; };
  input.onchange = () => {
    if (!picker || picker === drafts.current) add([...input.files]);
    else notice('会话已切换，请在目标对话重新添加附件。');
    picker = null;
    input.value = '';
  };
  for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
    chat.addEventListener(type, (event) => {
      if (type === 'dragleave') {
        if (!chat.contains(event.relatedTarget)) chat.removeAttribute('data-drop');
        return;
      }
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      if (type === 'drop') {
        event.stopPropagation();
        chat.removeAttribute('data-drop');
        add(event.dataTransfer.files);
      } else {
        event.dataTransfer.dropEffect = 'copy';
        chat.setAttribute('data-drop', '');
      }
    });
  }
  chat.addEventListener('paste', (event) => {
    const data = event.clipboardData;
    if (!data) return;
    const files = data.files.length
      ? [...data.files]
      : [...data.items].map((i) => i.getAsFile()).filter(Boolean);
    if (!files.length) return;
    event.preventDefault();
    add(files);
  });

  return {
    activate(tabId) {
      if (drafts.activate(tabId)) renderDraft();
    },
    drop(tabId) {
      if (drafts.drop(tabId)) renderDraft();
    },
    get count() {
      return drafts.current.length;
    },
    countFor: (tabId) => drafts.get(tabId)?.length || 0,
    snapshot: () => [...drafts.current],
    async prepare(items) {
      const batch = [], draft = drafts.current;
      const project = state()?.project?.id,
        tabId = state()?.chat?.tabId,
        thread = state()?.chat?.threadId;
      function check() {
        const chat = state()?.chat;
        const owner = tabId ? chat?.tabs?.find((t) => t.tabId === tabId) : chat;
        if (
          draft !== (tabId ? drafts.get(tabId) : drafts.current) ||
          state()?.project?.id !== project ||
          owner?.threadId !== thread ||
          items.some((f) => !draft.includes(f) || f.project !== project || (f.thread && f.thread !== thread))
        )
          throw Error('会话或附件已变化，请核对后重新发送。');
      }
      await Promise.all(items.map((item) => item.ready));
      check();
      const failed = items.find((item) => item.kind === 'image' && !item.preview);
      if (failed) throw Error('图片无法读取，请重新选择 · ' + failed.name);
      for (const item of items) {
        const path = 'chat/upload/' + item.kind + (tabId ? '?tabId=' + encodeURIComponent(tabId) : '');
        const { id, size } = await api(path, item.file).catch((error) => {
          // An already running pre-upgrade service still insists on UTF-8.
          if (item.kind === 'html' && error.message === '请使用 UTF-8 编码的 HTML 文件。')
            throw Error('旧版协同服务仅支持 UTF-8。请在当前任务结束后重启新版协同服务，再发送原件。');
          throw error;
        });
        check();
        batch.push({ id, size, kind: item.kind, name: item.name, preview: item.preview });
      }
      batches.set(batch, { draft, items });
      return batch;
    },
    commit(batch) {
      const sent = batches.get(batch);
      if (sent) for (const item of sent.items) remove(item, sent.draft);
      batches.delete(batch);
    },
    clear() {
      drafts.clear();
      renderDraft();
    },
    history(files) {
      return box('co-attachment-history', ...files.map(card));
    },
  };
}
