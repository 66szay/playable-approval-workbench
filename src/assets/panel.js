import { $, say, download } from '../ui/dom.js';
import { reviewModels } from '../models/viewer.js';
import { showResourceCards } from './cards.js';
import { createAudioLibrary } from './audio-library.js';
import { renderedGame, reloadState } from '../workspace/render.js';
export function createAssetPanel({
  current,
  onEdit,
  visible,
  request,
  chooseNode,
  setPane,
  queue,
  action,
  fileChange,
  record,
  reload,
  restart,
  lite,
  audio,
}) {
  const sounds = createAudioLibrary(audio, visible);
  $('model-search').oninput = () => renderAssets();
  const payload = (url) => Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));
  function clipboardBlob(source, mime) {
    return createImageBitmap(source).then((bitmap) => {
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close();
      return new Promise((ok, fail) =>
        canvas.toBlob((b) => (b?.type === mime ? ok(b) : fail(Error('浏览器无法编码 ' + mime))), mime),
      );
    });
  }
  async function discoverModels(s, retry = 0) {
    if (!s.ready || (!lite && s.adapter !== 'cocos') || !visible()) return;
    const serial = ++s.modelRequest;
    try {
      const models = (await request('material', { action: 'sceneModels' })).value;
      if (current() !== s || serial !== s.modelRequest) return;
      if (models.length || s.sceneModels.length) {
        s.sceneModels = models;
        renderAssets();
      }
      // Creator can launch its scene well after DOMContentLoaded in lite mode.
      if (!models.length && retry < 4)
        setTimeout(() => {
          if (current() === s && serial === s.modelRequest) discoverModels(s, retry + 1);
        }, [450, 850, 1500, 2600][retry]);
    } catch (e) {
      if (current() === s && serial === s.modelRequest && visible()) say('asset-status', e.message);
    }
  }
  function renderAssets(msg) {
    if (!current()) return;
    const s = current(),
      w = s.workspace;
    say(
      'asset-status',
      msg ||
        (w.pending() || w.staged.size
          ? '已替换 ' + w.staged.size + ' 项 · ' + (w.pending() ? '等待应用' : '已应用')
          : ''),
    );
    if (s.collabPending !== w.pending()) {
      if (s.collabPending !== undefined || w.pending()) onEdit?.();
      s.collabPending = w.pending();
    }
    $('asset-apply').disabled = !w.pending();
    $('asset-reset').disabled = !w.staged.size;
    $('asset-write').hidden = !w.directory;
    for (const id of ['asset-bind', 'asset-import', 'asset-zip']) $(id).disabled = !w.items.length;
    if (!visible()) return;
    showResourceCards(w, $('asset-search').value, {
      sounds,
      models: reviewModels.combine(w.models, s.sceneModels),
      refreshModels: () => discoverModels(s),
      previewModel: (m, button) => {
        const get = async (keys) => {
          if (current() !== s) throw Error('试玩已切换，请在新列表中打开模型');
          return (await request('material', { action: 'previewModels', keys })).value;
        };
        if (button) reviewModels.thumbnail(button, m, w, get);
        else reviewModels.open(m, w, get);
      },
      editModel(owner) {
        if (lite) return;
        s.scope = owner.node;
        chooseNode(owner.node);
        $('mat-layer').value = 'material';
        setPane('materials');
      },
      replace(a) {
        const f = $('asset-file');
        f.accept = a.mime === 'model/gltf-binary' ? '.glb,model/gltf-binary' : a.mime;
        f.dataset.index = a.i;
        f.click();
      },
      drop(a, file) {
        queue(async () => {
          await w.stageFile(a.i, new Uint8Array(await file.arrayBuffer()));
          if (current() === s) renderAssets();
        }, 'asset-status');
      },
      restore(a) {
        queue(() => {
          w.restore(a.i);
          renderAssets();
        }, 'asset-status');
      },
      save(a) {
        download(a.path.at(-1), payload(w.current(a.i)), a.mime);
      },
      copy(a) {
        queue(async () => {
          const blob = new Blob([payload(w.current(a.i))], { type: a.mime });
          await navigator.clipboard.write([
            new ClipboardItem({ 'image/png': clipboardBlob(blob, 'image/png') }),
          ]);
          say('asset-status', '已复制 ' + a.name);
        }, 'asset-status');
      },
      paste(a) {
        queue(async () => {
          for (const item of await navigator.clipboard.read()) {
            const type =
              item.types.find((t) => t === a.mime) || item.types.find((t) => t.startsWith('image/'));
            if (!type) continue;
            const source = await item.getType(type),
              blob = type === a.mime ? source : await clipboardBlob(source, a.mime);
            await w.stageFile(a.i, new Uint8Array(await blob.arrayBuffer()));
            renderAssets();
            return;
          }
          throw Error('剪贴板中没有可用图片');
        }, 'asset-status');
      },
    });
  }
  $('workspace-name').onchange = (e) => current()?.workspace.setName(e.target.value);
  $('asset-search').oninput = () => renderAssets();
  action(
    'asset-reset',
    (s) => {
      s.workspace.staged.clear();
      renderAssets();
    },
    'asset-status',
  );
  action('shell-reload', restart);
  fileChange(
    'asset-file',
    async (s, f) => {
      await s.workspace.stageFile(+$('asset-file').dataset.index, new Uint8Array(await f.arrayBuffer()));
      if (current() === s) renderAssets();
    },
    'asset-status',
  );
  action(
    'asset-zip',
    async (s) => download(s.workspace.folder + '.zip', await s.workspace.zip(), 'application/zip'),
    'asset-status',
  );
  $('asset-import').onclick = () => $('workspace-file').click();
  fileChange(
    'workspace-file',
    async (s, f) => {
      const result = await s.workspace.importZip(new Uint8Array(await f.arrayBuffer()));
      if (current() === s)
        renderAssets(
          result.missing
            ? '已替换 ' + result.replaced + ' 项 · ZIP 缺少 ' + result.missing + ' 项，已保留原资源'
            : undefined,
        );
    },
    'asset-status',
  );
  action(
    'asset-bind',
    async (s) => {
      await s.workspace.bind();
      if (current() === s)
        renderAssets('已绑定 ' + s.workspace.directory.name + ' · 已替换 ' + s.workspace.staged.size + ' 项');
    },
    'asset-status',
  );
  action(
    'asset-refresh',
    async (s) => {
      if (s.workspace.directory) await s.workspace.refresh();
      else await s.workspace.ready;
      if (current() === s) {
        renderAssets();
        await discoverModels(s);
      }
    },
    'asset-status',
  );
  action(
    'asset-write',
    async (s) => {
      const count = await s.workspace.writeDir();
      if (current() === s) renderAssets('已写回 ' + count + ' 个文件 · ' + s.workspace.directory.name);
    },
    'asset-status',
  );
  action(
    'asset-apply',
    async (s) => {
      const w = s.workspace,
        changes = new Map(w.staged);
      const html = renderedGame(s, changes);
      if (!lite) record('asset', { text: '应用换皮资产 · ' + changes.size + ' 项' });
      w.commit(changes);
      await reload(html, s.name, reloadState(s));
    },
    'asset-status',
  );

  say('asset-status', '请先导入试玩');
  return {
    showAudio(index) {
      if (!current()) return;
      $('asset-search').value = '';
      $('group-audio').open = true;
      setPane('assets');
      sounds.reveal(index);
    },
    refresh() {
      const s = current();
      if (s) {
        renderAssets();
        discoverModels(s);
      }
    },
    reset() {
      const opened = current();
      sounds.reset();
      // Hidden groups still own preview links and handlers for the previous game.
      for (const id of ['group-model', 'group-image', 'group-audio']) {
        const group = $(id);
        group.ontoggle = null;
        group.querySelector('summary span').textContent = '';
        (id === 'group-image' ? $('image-cards') : group.querySelector('.resource-list')).replaceChildren();
      }
      const refresh = $('model-refresh');
      if (refresh) {
        refresh.onclick = null;
        refresh.disabled = !opened;
      }
      $('model-search').value = '';
      $('asset-search').value = '';
      if (!opened) {
        $('workspace-name').value = '';
        $('asset-apply').disabled = $('asset-reset').disabled = true;
        $('asset-write').hidden = true;
        say('asset-status', '请先导入试玩');
        return;
      }
      $('workspace-name').value = opened.workspace.folder.replace(/-assets$/, '');
      renderAssets();
      opened.workspace.ready.then(() => {
        if (current() === opened) renderAssets();
      });
    },
    ready() {
      if (visible()) discoverModels(current());
    },
  };
}
