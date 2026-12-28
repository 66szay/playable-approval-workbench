import { createModel } from '../knowledge/model.js';
import { el } from './elements.js';

export { modelExtensions } from './reference-types.js';

// The reference library flattens uploads. Match relative glTF sidecars by
// basename within this model's own folder and read them by registered ID only.
export function modelLibrary(item, items, blob, read) {
  const directory = (entry) => entry.directoryId ?? entry.path.slice(0, -entry.name.length);
  const project = directory(item);
  const files = new Map([[item.id, { path: item.name, project }]]);
  const byName = new Map();
  for (const entry of items) {
    if (
      entry.missing ||
      directory(entry) !== project ||
      !/\.(bin|png|jpe?g|webp|gif|bmp|avif)$/i.test(entry.name)
    )
      continue;
    files.set(entry.id, { path: entry.name, project });
    byName.set(entry.name.toLowerCase(), entry.id);
  }
  function gltfLinks(json) {
    const ids = new Set();
    for (const ref of [...(json.buffers || []), ...(json.images || [])]) {
      if (!ref.uri || /^data:/i.test(ref.uri)) continue;
      const path = decodeURIComponent(ref.uri.split(/[?#]/)[0]).replaceAll('\\', '/');
      if (/[:\x00-\x1f]|^\/|(?:^|\/)\.\.(?:\/|$)/.test(path))
        throw Error('模型预览只支持内嵌数据或同目录的参考文件。');
      const name = path.split('/').at(-1);
      const id = byName.get(name.toLowerCase());
      if (!id && /\.bin$/i.test(name)) throw Error('请将 ' + name + ' 与模型上传到同一参考目录。');
      if (id) ids.add(id);
      // Only mutate the loader's in-memory JSON. Preserve literal % and case
      // in file names when the loading manager resolves the rewritten URL.
      ref.uri = encodeURIComponent(files.get(id)?.path || name);
    }
    return ids;
  }
  return {
    files,
    gltfLinks,
    async data(id) {
      if (id === item.id) return new Uint8Array(await blob.arrayBuffer());
      if (!files.has(id)) throw Error('模型引用了未登记的文件。');
      return read(id);
    },
  };
}

export async function previewModel({ stage, tools, item, items, blob, read, signal, status }) {
  signal.throwIfAborted();
  const canvas = el('canvas', undefined, 'co-reference-model');
  canvas.setAttribute('aria-label', item.name + ' · 拖动旋转，滚轮缩放');
  Object.assign(canvas.style, {
    display: 'block',
    width: '100%',
    height: '100%',
    minWidth: '0',
    minHeight: '0',
  });
  stage.replaceChildren(canvas);
  const lib = modelLibrary(item, items, blob, read);
  let model,
    observer,
    raf,
    last,
    elapsed = 0;
  function dispose() {
    cancelAnimationFrame(raf);
    observer?.disconnect();
    model?.dispose();
    model = null;
    canvas.remove();
  }
  signal.addEventListener('abort', dispose, { once: true });
  function button(text, key, action) {
    const button = el('button', text);
    button.type = 'button';
    button.dataset[key] = '';
    button.addEventListener('click', action, { signal });
    tools.append(button);
    return button;
  }
  try {
    model = await createModel(canvas, lib, { file: item.id }, 'material', {
      signal,
      gltfLinks: lib.gltfLinks,
    });
    signal.throwIfAborted();
    status(model.description);
    observer = new ResizeObserver(() => model?.draw());
    observer.observe(canvas);
    const wire = button('线框', 'wire', () => {
      const on = wire.getAttribute('aria-pressed') !== 'true';
      wire.setAttribute('aria-pressed', String(on));
      model.setStyle(on ? 'wire' : 'material');
    });
    wire.setAttribute('aria-pressed', 'false');
    button('重置视角', 'reset', () => model.reset());
    canvas.addEventListener('dblclick', () => model.reset(), { signal });
    if (model.animations.length) {
      const select = el('select');
      select.setAttribute('aria-label', '模型动作');
      select.style.maxWidth = '14em';
      model.animations.forEach((name, i) => select.add(new Option(name || '动作 ' + (i + 1), i)));
      tools.append(select);
      const toggle = button('暂停', 'play', () => play(raf == null));
      function tick(stamp) {
        if (!model) return;
        elapsed += Math.min(0.1, (stamp - (last ?? stamp)) / 1000);
        last = stamp;
        model.draw(elapsed);
        raf = requestAnimationFrame(tick);
      }
      function play(on) {
        cancelAnimationFrame(raf);
        last = null;
        raf = on ? requestAnimationFrame(tick) : null;
        toggle.textContent = on ? '暂停' : '播放';
      }
      select.addEventListener(
        'change',
        () => {
          elapsed = 0;
          model.select(select.selectedIndex);
          play(true);
        },
        { signal },
      );
      play(true);
    }
  } catch (error) {
    signal.removeEventListener('abort', dispose);
    dispose();
    if (signal.aborted || /[\u4e00-\u9fff]/.test(error.message)) throw error;
    throw Error('模型预览失败，请检查模型格式、贴图和 WebGL 支持。');
  }
}
