import { $ } from '../ui/dom.js';
import { prepareReference } from '../source/preview.js';
import { el } from './elements.js';
import { decodeHtmlSource } from './html-source.js';
import { previewModel } from './reference-model.js';
import { referenceKind, referenceMime } from './reference-types.js';

const extension = (name) => name.split('.').at(-1).toLowerCase();

function tool(parent, label, action, id) {
  const button = el('button', label);
  if (id) button.id = 'co-reference-' + id;
  button.type = 'button';
  button.onclick = action;
  parent.append(button);
  return button;
}

async function play({ stage, tools, item, blob, signal, status }) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();
  const { text, encoding } = decodeHtmlSource(bytes);
  const doc = prepareReference(text);
  let landscape = false;
  function orient() {
    stage.dataset.layout = landscape ? 'landscape' : 'portrait';
    rotate.textContent = landscape ? '切换竖屏' : '切换横屏';
    status((landscape ? '横屏 16∶9' : '竖屏 9∶16') + ' · ' + encoding.toUpperCase() + ' · 独立试玩');
  }
  function restart() {
    const frame = el('iframe');
    frame.title = '参考试玩 · ' + item.name;
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('allow', 'autoplay');
    frame.referrerPolicy = 'no-referrer';
    stage.replaceChildren(frame);
    // Measure the final viewport before the playable's first inline script.
    if (!frame.clientWidth || !frame.clientHeight) throw Error('无法初始化参考试玩视口。');
    frame.srcdoc = doc;
  }
  const rotate = tool(
    tools,
    '',
    () => {
      landscape = !landscape;
      orient();
    },
    'orientation',
  );
  tool(tools, '重玩', restart, 'restart');
  orient();
  restart();
}

function showMedia({ stage, tools, item, blob, signal, status, fail }, kind) {
  const picture = kind === 'image';
  const node = el(picture ? 'img' : kind);
  const url = URL.createObjectURL(blob.slice(0, blob.size, referenceMime[extension(item.name)]));
  signal.addEventListener(
    'abort',
    () => {
      if (!picture) node.pause();
      node.removeAttribute('src');
      if (!picture) node.load();
      URL.revokeObjectURL(url);
    },
    { once: true },
  );
  node.addEventListener('error', () => fail('浏览器无法解码此文件，请核对格式与编码。'), { signal });
  if (picture) {
    node.alt = item.name;
    node.draggable = false;
    const scroller = el('div', undefined, 'co-reference-image');
    scroller.append(node);
    stage.replaceChildren(scroller);
    node.addEventListener(
      'load',
      () => {
        status(node.naturalWidth + ' × ' + node.naturalHeight + ' px · 点击图片切换原始尺寸');
        const toggle = () => {
          const actual = scroller.toggleAttribute('data-actual');
          fit.textContent = actual ? '适应窗口' : '原始尺寸';
        };
        const fit = tool(tools, '原始尺寸', toggle);
        node.onclick = toggle;
      },
      { once: true, signal },
    );
  } else {
    node.controls = true;
    node.playsInline = true;
    node.disablePictureInPicture = true;
    node.setAttribute('controlslist', 'nodownload noremoteplayback');
    node.addEventListener(
      'loadedmetadata',
      () => {
        const size = kind === 'video' ? node.videoWidth + ' × ' + node.videoHeight + ' · ' : '';
        const duration = Number.isFinite(node.duration) ? ' · ' + node.duration.toFixed(1) + ' 秒' : '';
        status(size + extension(item.name).toUpperCase() + duration);
      },
      { signal },
    );
    stage.replaceChildren(node);
  }
  node.src = url;
  if (!picture)
    node.play().catch(() => {
      /* Controls remain available when autoplay is blocked. */
    });
}

// Keep the library mounted underneath. No workspace load, package registration,
// chat attachment or project version is involved in the preview lifecycle.
export function openReference({ item, items, readFile, lifetime, onClose }) {
  if (lifetime.aborted) return;
  const kind = referenceKind(item.name);
  const dialog = $('co-reference-viewer-template').content.firstElementChild.cloneNode(true);
  const stage = dialog.querySelector('.co-reference-stage');
  const tools = dialog.querySelector('.co-actions');
  const footer = dialog.querySelector('footer');
  const controller = new AbortController();
  const { signal } = controller;
  function close() {
    if (!dialog.isConnected) return;
    lifetime.removeEventListener('abort', close);
    controller.abort();
    dialog.close();
    dialog.remove();
    onClose?.();
  }
  function fail(message) {
    if (signal.aborted) return;
    controller.abort();
    tools.replaceChildren();
    stage.replaceChildren(el('p', message));
    footer.textContent = '无法预览 · 可返回列表核对文件';
  }
  const status = (text) => {
    if (!signal.aborted) footer.textContent = text;
  };
  const title = dialog.querySelector('h2');
  title.title = title.textContent = item.name;
  dialog.dataset.kind = kind;
  dialog.querySelector('#co-reference-back').onclick = close;
  dialog.addEventListener('close', close, { once: true });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  lifetime.addEventListener('abort', close, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  status('正在读取参考作品…');
  const read = (id) => readFile(id, signal);
  async function load() {
    const blob = await read(item.id);
    signal.throwIfAborted();
    const view = { stage, tools, item, items, blob, read, signal, status, fail };
    if (kind === 'html') return play(view);
    if (kind === 'model') return previewModel(view);
    showMedia(view, kind);
  }
  load().catch((error) =>
    fail(
      ['未知参考作品操作', '请求含有未知字段'].includes(error.message)
        ? '当前服务不支持预览，请在任务结束后重启新版协同服务。'
        : error.message,
    ),
  );
}
