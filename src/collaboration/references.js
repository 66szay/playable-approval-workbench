import { $, download } from '../ui/dom.js';
import { localReferences } from '../storage/references.js';
import { localCover } from './local-cover.js';
import { box, el } from './elements.js';
import {
  isReferenceFile,
  maxSelected,
  referenceAccept,
  referenceCategory,
  referenceKind,
} from './reference-types.js';
import { openReference } from './reference-preview.js';
import { createCovers } from './reference-covers.js';
import { createDrafts } from './drafts.js';

const filename = (path) => path.split(/[\\/]/).at(-1);
const sizeText = (n) => (n < 1048576 ? Math.ceil(n / 1024) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB');

const categories = {
  all: '全部',
  html: 'HTML',
  image: '图片',
  video: '视频',
  model: '模型',
  audio: '音频',
  font: '字体',
  archive: '压缩包',
  other: '其他',
};
const symbols = {
  html: 'M4 4h16v16H4z M10 8l6 4-6 4z',
  image: 'M3 4h18v16H3z M3 17l6-6 4 4 3-3 5 5 M16 8h.1',
  video: 'M3 5h12v14H3z M15 10l6-4v12l-6-4z',
  audio: 'M8 17V5l12-2v12 M8 9l12-2 M8 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M20 15a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  model: 'M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5 M12 12v10',
  archive: 'M3 4h18v5H3z M5 9v11h14V9 M10 13h4',
  font: 'M3 20 10 3l7 17 M5 15h10 M17 10h5 M20 10v10',
  other: 'M5 3h9l5 5v13H5z M14 3v6h5 M9 13h6 M9 17h4',
  copy: 'M9 9h12v12H9z M15 6V3H3v12h3',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  remove: 'M5 5l14 14 M19 5 5 19',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ui-icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', symbols[name]);
  svg.append(path);
  return svg;
}

const localId = (id) => id.startsWith('local-');

function serviceReferences(api) {
  return {
    list: () => api('references/list'),
    pick: () => api('references/pick'),
    reset: () => api('references/reset'),
    remove: (id) => api('references/remove', { id }),
    read: (id, signal) => api('references/file', { id }, true, signal),
    upload(file, destination, name = file.name) {
      const query = new URLSearchParams({ name, destination });
      return api('references/upload?' + query, file);
    },
  };
}

export function createReferences({ api, ui, state, holdPlayable, openChat }) {
  const tray = $('co-reference-draft');
  const service = serviceReferences(api);
  let ref, onDisconnect;
  function localStore() {
    if (ref) return localReferences('project/' + ref.doc.id, ref.folder);
    const project = state()?.project;
    return localReferences(project ? 'service/' + project.id : 'standalone');
  }
  // Drafts hold only IDs and display paths, never file contents.
  const drafts = createDrafts(() => ({ files: new Map() }));
  function setDraft(owner, files) {
    owner.files = files;
    if (owner === drafts.current) renderDraft();
  }
  function renderDraft() {
    const owner = drafts.current, draft = owner.files;
    tray.hidden = !draft.size;
    tray.replaceChildren();
    if (!draft.size) return;
    const paths = [...draft.values()];
    const show = el('span', '本轮引用 · ' + draft.size + '　' + filename(paths[0]));
    show.title = paths.join('\n');
    const clear = ui.btn('×', () => setDraft(owner, new Map()));
    clear.setAttribute('aria-label', '取消本轮参考作品');
    tray.append(show, clear);
  }

  async function open(local = !!ref || !state(), selection) {
    const store = local ? localStore() : service;
    const project = state()?.project.id;
    let cite = !!project;
    const owner = drafts.current;
    const panel = $('co-reference-template').content.firstElementChild.cloneNode(true);
    const get = (key) => panel.querySelector('#co-reference-' + key);
    const lifetime = new AbortController();
    const active = () =>
      ui.dialog.open &&
      panel.isConnected &&
      !lifetime.signal.aborted &&
      (local || (state()?.project.id === project && drafts.current === owner));
    const files = get('files'),
      list = get('list'),
      search = get('search'),
      status = get('status');
    const checked = new Map(selection || (cite ? owner.files : []));
    let library,
      filter = 'all',
      matches = [],
      mounted = 0,
      busy = false;
    const apply = ui.btn(
      '',
      () => {
        if (!active() || !cite || drafts.current !== owner || state()?.project.id !== project) return;
        setDraft(owner, checked);
        ui.close();
        if (checked.size) openChat();
      },
      'accent',
    );
    apply.id = 'co-reference-apply';
    const saveOnly = ui.btn('关闭', ui.close);
    saveOnly.title = '已保存的参考作品会保留';
    let release;
    const title = ref?.doc.name || state()?.project.name || '独立参考库';
    ui.open('参考作品 · ' + title, [panel], [saveOnly, apply], () => {
      onDisconnect = null;
      lifetime.abort();
      release?.();
    });
    release = holdPlayable();
    files.accept = referenceAccept;
    const switchStore = get('switch');
    switchStore.textContent = local ? '切换到协同目录' : '切换到本地参考';
    ui.wire(switchStore, () => open(!local, checked));
    get('open').hidden = local;
    get('pick').hidden = local && !window.showDirectoryPicker && !document.body.hasAttribute('data-native');
    function standalone() {
      cite = false;
      checked.clear();
      apply.hidden = switchStore.hidden = get('clear').hidden = true;
      status.textContent = '可拖入文件，点击卡片预览或下载原件。';
      if (library) renderCards();
    }
    if (!cite) standalone();
    else {
      switchStore.hidden = false;
      if (local) status.textContent = '可直接预览。发送对话时才会将勾选的原件复制到本机协同目录。';
    }
    if (local) onDisconnect = () => {
      if (cite) standalone();
    };
    function thumbnail(id, signal) {
      if (!local) return api('references/thumbnail', { id }, true, signal);
      const items = library.items;
      return localCover({
        item: items.find((item) => item.id === id),
        items,
        signal,
        read: (key) => store.read(key, signal, false),
      });
    }
    const covers = createCovers(list, thumbnail, lifetime.signal);
    const tabs = Object.entries(categories).map(([key, title]) => {
      const count = el('span');
      const button = ui.btn(title, () => {
        if (!library || filter === key) return;
        filter = key;
        renderCards();
      });
      button.dataset.filter = key;
      button.append(count);
      get('filters').append(button);
      return { key, count, button };
    });

    function update() {
      get('clear').disabled = !checked.size;
      apply.textContent = checked.size
        ? '引用到对话（' + checked.size + '）'
        : owner.files.size
          ? '取消本轮引用'
          : '完成';
      get('count').textContent =
        (matches.length === library.items.length ? '' : matches.length + ' / ') +
        library.items.length +
        ' 项' +
        (checked.size ? ' · 已选 ' + checked.size : '');
    }
    function draw(data) {
      library = data;
      get('directory').textContent = data.directory;
      get('directory').title = local && data.destination === 'browser'
        ? '清理站点数据会删除浏览器中的参考作品，请提前下载需要保留的原件。'
        : data.directory;
      get('reset').hidden = !data.custom;
      for (const id of checked.keys()) {
        if (localId(id) !== local) continue;
        if (!data.items.some((item) => item.id === id && !item.missing && item.path === checked.get(id)))
          checked.delete(id);
      }
      renderCards();
    }
    function renderCards() {
      const query = search.value.trim().toLowerCase();
      const totals = { all: 0 };
      matches = [];
      for (const item of library.items) {
        if (query && !item.path.toLowerCase().includes(query)) continue;
        const type = referenceCategory(item.name);
        totals.all++;
        totals[type] = (totals[type] || 0) + 1;
        if (filter === 'all' || filter === type) matches.push(item);
      }
      for (const { key, button, count } of tabs) {
        count.textContent = totals[key] || 0;
        button.setAttribute('aria-pressed', String(key === filter));
      }
      covers.reset();
      mounted = 0;
      list.replaceChildren();
      list.scrollTop = 0;
      appendCards();
      if (!matches.length)
        list.append(
          el(
            'p',
            library.items.length
              ? '没有匹配的作品，请调整分类或搜索词。'
              : '拖放 HTML、图片、音视频或模型到这里，或点击上方「上传参考作品」。',
            'co-muted',
          ),
        );
      update();
    }
    function appendCards() {
      const batch = matches.slice(mounted, mounted + 48);
      mounted += batch.length;
      list.append(...batch.map(row));
    }
    list.onscroll = () => {
      if (mounted < matches.length && list.scrollTop + list.clientHeight >= list.scrollHeight - 160)
        appendCards();
    };
    function row(item) {
      const { id, name, path, size, missing } = item;
      const input = el('input');
      input.type = 'checkbox';
      input.setAttribute('aria-label', name);
      input.checked = checked.has(id);
      input.disabled = missing;
      input.onchange = () => {
        ui.show('');
        if (!input.checked) checked.delete(id);
        else if (checked.size < maxSelected) checked.set(id, path);
        else {
          input.checked = false;
          ui.show('每轮最多引用 ' + maxSelected + ' 项作品。');
        }
        update();
      };
      const kind = referenceKind(name),
        category = referenceCategory(name);
      const action = kind === 'html' ? '试玩' : '预览';
      const cover = box('co-reference-cover', icon(category));
      const location = el('small', path, 'sr-only');
      const info = box('co-reference-info', el('strong', name), location);
      info.title = path;
      const meta = el('span', missing ? '文件失效' : sizeText(size), 'co-reference-meta');
      let target;
      if (kind && !missing) {
        if (kind !== 'audio') covers.watch(cover, id, kind);
        target = ui.btn(
          '',
          () => {
            if (!active()) return;
            covers.pause();
            openReference({
              item,
              items: library.items,
              readFile: store.read,
              lifetime: lifetime.signal,
              onClose: covers.resume,
            });
          },
          'co-reference-preview',
        );
        target.setAttribute('aria-label', action + ' ' + name);
        target.append(cover, info, el('span', action, 'co-reference-action'));
      } else {
        target = box('co-reference-static', cover, info);
        if (!missing && cite) {
          meta.classList.add('co-reference-cite-only');
          meta.append(el('span', ' · 仅供引用'));
        }
      }
      const exportButton = ui.btn(
        '',
        async () => {
          if (local) {
            const blob = await store.read(id, lifetime.signal);
            if (active()) download(name, blob, 'application/octet-stream');
            return;
          }
          await navigator.clipboard.writeText(path);
          status.textContent = '已复制路径 · ' + name;
        },
        'co-link',
      );
      const remove = ui.btn(
        '',
        async () => {
          const retention = local && !item.folder ? '将清除浏览器内的副本，源文件仍保留。' : '磁盘原件仍保留。';
          if (!confirm('从参考作品中移除「' + name + '」？' + retention)) return;
          await run(async () => {
            const data = await store.remove(id);
            if (!active()) return;
            for (const draft of drafts.values()) {
              if (!draft.files.has(id)) continue;
              const next = new Map(draft.files);
              next.delete(id);
              setDraft(draft, next);
            }
            draw(data);
            status.textContent = '已移除参考作品，源文件仍保留。';
          });
        },
        'co-plain co-reference-remove',
      );
      for (const [button, symbol, title] of [
        local ? [exportButton, 'download', '下载原件'] : [exportButton, 'copy', '复制路径'],
        [remove, 'remove', '移除'],
      ]) {
        button.title = title;
        button.setAttribute('aria-label', title + ' · ' + name);
        button.append(icon(symbol));
      }
      const tag = el('span', name.split('.').at(-1).toUpperCase(), 'co-reference-tag');
      const entry = box(
        'co-reference-item',
        ...(cite ? [input] : []),
        target,
        tag,
        box('co-reference-foot', meta, exportButton, remove),
      );
      entry.dataset.kind = category;
      if (missing) entry.dataset.missing = '';
      return entry;
    }
    // Serialize directory changes and transfers. An upload that finishes after
    // a project switch may only update its original project's index.
    async function run(action) {
      if (busy || !active()) return;
      busy = panel.inert = apply.disabled = true;
      ui.show('');
      try {
        await action();
      } catch (error) {
        if (active() && error.name !== 'AbortError') {
          if (!library) get('directory').textContent = '读取失败';
          ui.show(
            !local && error.status === 404 && !library ? '协同目录暂不可用，请切换到本地参考。' : error.message,
          );
        }
      } finally {
        busy = false;
        panel.inert = false;
        apply.disabled = get('upload').disabled = search.disabled = !library;
      }
    }
    async function upload(batch) {
      if (!batch.length || !library) return;
      const { destination } = library;
      const failures = [];
      let added = 0,
        reused = 0;
      for (const [i, file] of batch.entries()) {
        if (!active()) return;
        status.textContent = '保存中 ' + (i + 1) + ' / ' + batch.length + ' · ' + file.name;
        try {
          if (!isReferenceFile(file.name)) throw Error('不支持此文件类型');
          if (!file.size || file.size > 150 * 1024 * 1024) throw Error('请选择不超过 150 MiB 的非空文件');
          const { item, duplicate } = await store.upload(file, destination);
          if (!active()) return;
          if (duplicate) reused++;
          else added++;
          library.items = [
            item,
            ...library.items.filter((other) => other.id !== item.id && (local || other.path !== item.path)),
          ];
          if (cite && checked.size < maxSelected) checked.set(item.id, item.path);
        } catch (error) {
          const message = error.name === 'QuotaExceededError'
            ? '浏览器存储空间不足，请更改保存位置后重试。'
            : error.message;
          failures.push(file.name + ' · ' + message);
        }
      }
      if (!active()) return;
      search.value = '';
      filter = 'all';
      draw(library);
      list.scrollTop = 0;
      status.textContent = '已保存 ' + added + ' 项' + (reused ? '，复用 ' + reused + ' 项' : '') + '。';
      if (cite) {
        status.textContent += checked.size === maxSelected
          ? '已达本轮引用上限，请核对勾选项。'
          : local
            ? '发送对话时才会复制勾选的原件。'
            : '仅向本轮对话发送勾选项的路径。';
      }
      if (failures.length) ui.show(failures.join('；'));
    }
    files.onchange = () => {
      const batch = [...files.files];
      files.value = '';
      run(() => upload(batch));
    };
    get('upload').onclick = () => {
      if (!local || !library?.startIn || !window.showOpenFilePicker) return files.click();
      run(async () => {
        const handles = await window.showOpenFilePicker({
          id: 'playable-reference-files', startIn: library.startIn, multiple: true,
        });
        await upload(await Promise.all(handles.map((handle) => handle.getFile())));
      });
    };
    panel.ondragover = (event) => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      panel.dataset.drop = '';
    };
    panel.ondragleave = (event) => {
      if (!panel.contains(event.relatedTarget)) delete panel.dataset.drop;
    };
    panel.ondrop = (event) => {
      event.preventDefault();
      event.stopPropagation();
      delete panel.dataset.drop;
      const batch = [...event.dataTransfer.files];
      run(() => upload(batch));
    };
    search.oninput = () => library && renderCards();
    get('clear').onclick = () => {
      if (!library) return;
      checked.clear();
      for (const input of list.querySelectorAll('input:checked')) input.checked = false;
      update();
    };
    if (!local) ui.wire(get('open'), () => api('references/open'));
    for (const action of ['pick', 'reset']) {
      get(action).onclick = () =>
        run(async () => {
          const data = await store[action]();
          if (!active()) return;
          if (library?.directory !== data.directory)
            status.textContent = '新上传的文件将保存在这里，已有文件保持原位。';
          draw(data);
        });
    }
    get('directory').textContent = '正在读取…';
    apply.textContent = '完成';
    await run(async () => {
      const data = await store.list();
      if (active()) draw(data);
    });
  }
  return {
    open,
    bind(next) {
      if (ref !== next && ui.dialog.open && ui.body.querySelector('#co-reference-library')) ui.close();
      ref = next;
    },
    keepLocalOpen() {
      if (!onDisconnect) return false;
      onDisconnect();
      return true;
    },
    activate(tabId) {
      if (drafts.activate(tabId)) renderDraft();
    },
    drop(tabId) {
      if (drafts.drop(tabId)) renderDraft();
    },
    get count() {
      return drafts.current.files.size;
    },
    countFor: (tabId) => drafts.get(tabId)?.files.size || 0,
    clear() {
      drafts.clear();
      renderDraft();
    },
    snapshot() {
      const owner = drafts.current, sent = owner.files, tabId = state()?.chat.tabId;
      const project = state()?.project.id, local = localStore();
      const valid = () => state()?.project.id === project &&
        owner === (tabId ? drafts.get(tabId) : drafts.current) && owner.files === sent;
      return {
        valid,
        // The chat protocol accepts only IDs issued for the connected project.
        // Resolve local originals only after the user submits this turn.
        async prepare() {
          const ids = new Set();
          let destination;
          for (const [id, path] of sent) {
            if (!localId(id)) {
              ids.add(id);
              continue;
            }
            if (!valid()) throw Error('工程或引用已变化，请核对后发送。');
            destination ??= (await service.list()).destination;
            const blob = await local.read(id);
            if (!valid()) throw Error('工程或引用已变化，请核对后发送。');
            const { item } = await service.upload(blob, destination, filename(path));
            ids.add(item.id);
          }
          return [...ids];
        },
        commit: () => {
          if (owner.files === sent) setDraft(owner, new Map());
        },
      };
    },
    history(paths) {
      const details = el('details', undefined, 'co-reference-history');
      const summary = el('summary', '参考作品 · ' + paths.length + '　' + filename(paths[0]));
      summary.title = paths.join('\n');
      details.append(summary, el('pre', paths.join('\n')));
      return details;
    },
  };
}
