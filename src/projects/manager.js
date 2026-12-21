import { $ } from '../ui/dom.js';
import { observeJSON, writeNewFile } from '../storage/exports.js';
import { addVersion, htmlText, locate, number, now, putContent, short } from './model.js';
import { uid } from '../host/bridge.js';
import { recentProjects, commit } from './storage.js';
import { createEditing } from './editing.js';
import { action, esc, icon, ID, link, recentRow, primary, hint } from './ui.js';
import { picker } from './forms.js';
import { projectPage } from './views.js';
import { detectEngine, droppedFiles } from './import.js';
import { actions } from './operations.js';
import { mountEditorBar } from './toolbar.js';
import { appendRecord, classifyReport } from './records.js';
import { watchBuilds } from './watch.js';
import { connectVersions } from './tree.js';

export function mountProjects(host, api) {
  const dialog = ID('dialog');
  const editorBar = mountEditorBar();
  const openFolderButton = ID('open-folder');
  const native = document.body.hasAttribute('data-native');
  if (!native) openFolderButton.title = '打开工程文件夹 · 仅浏览，不导入';
  if ($('try-example')) document.querySelector('.pj-quick').append($('try-example'));
  const tree = connectVersions(ID('page'));
  const c = {
    host,
    api,
    ref: null,
    bound: null,
    page: 'center',
    selected: null,
    delivery: null,
    tab: 'packages',
    recent: [],
    cart: new Set(),
    history: [],
    busy: false,
    run,
    go,
    redraw,
    refresh,
    dismiss,
    state,
    notice,
    activate,
    change,
    recents,
  };
  const editing = (c.editing = createEditing(c, api));
  const ops = actions(c);
  const startWatching = watchBuilds(c, dialog);
  let recentsTicket = 0,
    tail = Promise.resolve(),
    pending = 0;
  function run(fn, silent = false) {
    // Both UI writes and debounced edits use this queue. Do not enqueue a
    // second copy of a double-click while the first one is being committed.
    pending++;
    const next = tail.then(async () => {
      c.busy = true;
      if (!silent) {
        notice('');
        dialog.setAttribute('aria-busy', 'true');
      }
      try {
        await fn();
      } catch (e) {
        if (e.name !== 'AbortError') {
          const message =
            e.name === 'QuotaExceededError' ? '浏览器空间不足，请备份到本机目录。' : e.message || String(e);
          if (silent && c.ref) state(message, true);
          if (!silent && c.unsaved && c.unsaved.ref === c.ref && c.page !== 'conflict') go('conflict');
          notice(message, true);
        }
      } finally {
        pending--;
        c.busy = false;
        dialog.removeAttribute('aria-busy');
      }
    });
    tail = next.catch(() => {});
    return next;
  }
  function notice(text, error = false) {
    const box = ID('message');
    box.hidden = !text;
    box.textContent = text;
    box.toggleAttribute('data-error', error);
    if (text && !dialog.open) api.toast(text);
  }
  function state(text, error = false) {
    const label = ID('state');
    label.hidden = text === '已保存到目录' && !error;
    label.textContent = label.title = text;
    label.toggleAttribute('data-error', error);
  }
  async function recents() {
    const ticket = ++recentsTicket;
    let rows = [];
    try {
      rows = await recentProjects();
    } catch {
      /* Directory mode and single-file preview remain available. */
    }
    if (ticket !== recentsTicket) return;
    c.recent = rows;
    const visible = rows.filter((r) => !r.archived).slice(0, 4);
    ID('example-again').hidden = !visible.length;
    ID('recent').innerHTML = visible.length
      ? visible.map(recentRow).join('')
      : '<div class="pj-demo">' + icon('versions') +
        '<b>暂无最近工程</b>' +
        action('example', '打开示例工程', '', 'accent-quiet', 'play', 'title="体验版本对比、分支与交付"') +
        '</div>';
  }
  function updateBlankPreview(ref) {
    const current = ID('blank-preview');
    const blank = ref && !ref.doc.versions.length;
    if (current && (!blank || current.dataset.project !== ref.doc.id)) {
      current.remove();
      $('stage-empty').hidden = !$('frame-wrap').hidden;
    }
    if (!blank || ID('blank-preview')) return;
    const frame = document.createElement('iframe');
    frame.id = 'pj-blank-preview';
    frame.dataset.project = ref.doc.id;
    frame.title = '空工程预览';
    frame.tabIndex = -1;
    frame.setAttribute('sandbox', '');
    frame.srcdoc = window.reviewPackage.blank;
    $('stage-empty').hidden = true;
    $('viewport-preview').prepend(frame);
  }
  function refresh() {
    const ref = c.ref;
    document.body.toggleAttribute('data-project', !!ref);
    editorBar(!!ref);
    openFolderButton.hidden =
      !ref?.folder || !(native || window.showOpenFilePicker || window.showDirectoryPicker);
    updateBlankPreview(ref);
    ID('compact').hidden = false;
    if (ref) {
      document.body.removeAttribute('data-launch');
      const doc = ref.doc;
      const current = doc.current && locate(doc, doc.current);
      ID('current').textContent = doc.name;
      ID('current').title = doc.name;
      ID('base').textContent = ID('base').title = current
        ? current.version.branch + ' / ' + number(current.version) + ' · ' + current.version.title
        : '尚无版本';
      ID('save').hidden = !current;
      ID('save').disabled = !c.bound;
      state(
        ref.warning ||
          (doc.drafts.some((d) => d.packageId === c.bound)
            ? '草稿已暂存'
            : ref.folder
              ? '已保存到目录'
              : '已保存到此浏览器'),
        !!ref.warning,
      );
      ID('compact').innerHTML =
        '<h2>' +
        esc(doc.name) +
        '</h2>' +
        hint(current ? current.version.title + ' · ' + current.item.name : '还没有试玩包体') +
        '<div class="pj-inline">' +
        (current ? primary('preview', '继续编辑', doc.current, 'play') : link('add', '导入外部版本')) +
        action('versions', '版本管理') +
        link('settings', '工程设置') +
        '</div>';
      $('switch-game-label').textContent = '切换版本';
      $('switch-game').title = '从工程选择包体或添加新版本';
    } else {
      ID('compact').innerHTML =
        '<h2>单包工作区</h2>' +
        hint('拖入单文件 HTML 或试玩 ZIP，随时可转为工程。') +
        '<div class="pj-inline">' +
        link('home', '返回工程首页') +
        '</div>';
      $('switch-game-label').textContent = '换包';
      $('switch-game').title = '选择另一个 HTML 或 ZIP 文件';
    }
  }
  function show(page, keep = false) {
    notice('');
    c.page = page;
    const top = ID('page'),
      nav = ID('nav'),
      footer = ID('footer');
    const prev = keep
      ? {
          query: ID('query')?.value || '',
          scroll: top.scrollTop,
          list: top.querySelector('.pj-scroll')?.scrollTop,
          detail: top.querySelector('.pj-details')?.scrollTop,
        }
      : null;
    const view = picker(c) || projectPage(c);
    dialog.className = 'pj-' + view.mode;
    ID('title').textContent = view.title;
    ID('status').textContent = view.status || '';
    ID('back').hidden = !c.history.length;
    nav.hidden = !view.nav;
    nav.innerHTML = view.nav || '';
    footer.hidden = !view.foot;
    footer.innerHTML = view.foot || '';
    top.innerHTML = view.body;
    if (!dialog.open) dialog.showModal();
    tree.update();
    if (ID('folder-name')) {
      ops.folderLabel();
      ID('name')?.addEventListener('input', ops.folderLabel);
    }
    if (ID('mode')) ops.toggleMode();
    if (prev?.query && ID('query')) {
      ID('query').value = prev.query;
      filter();
    }
    const list = top.querySelector('.pj-scroll'),
      detail = top.querySelector('.pj-details');
    top.scrollTop = prev?.scroll || 0;
    if (list) {
      list.scrollTop = prev?.list || 0;
      const current = list.querySelector('[aria-current]');
      if (current && !prev?.query) current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    if (detail) detail.scrollTop = prev?.detail || 0;
    if (!keep && view.mode === 'narrow')
      top.querySelector('input[type=text],textarea')?.focus({ preventScroll: true });
  }
  function go(page, nested = false) {
    if (nested && dialog.open) c.history.push(c.page);
    else if (!nested) c.history = [];
    show(page);
  }
  function redraw(keep = false) {
    show(c.page, keep);
  }
  function dismiss() {
    if (dialog.open) dialog.close();
    c.page = 'center';
    c.history = [];
    c.scan = c.temp = c.restored = c.attachment = c.folder = c.reading = null;
    ID('page').replaceChildren();
    tree.update();
    ID('message').hidden = true;
    recents();
  }
  async function bindDevelopment(ref) {
    if (!ref?.folder || ref.warning || !window.chrome?.webview) return;
    if (ref.folder.nativeKey)
      window.dispatchEvent(new CustomEvent('workbench-project-open', { detail: ref.folder.nativeKey }));
    else ref.warning = '请重新打开工程目录以绑定桌面协同。';
  }
  c.bindDevelopment = bindDevelopment;
  async function activate(ref, confirmed = false) {
    await editing.unmount(confirmed);
    const previous = c.ref;
    if (previous || ref) {
      api.scope?.(!!ref);
      host.resetProfiles();
    }
    c.ref = ref;
    await bindDevelopment(ref);
    c.cart.clear();
    c.tab = 'packages';
    c.delivery = null;
    c.selected = ref?.doc.current ? locate(ref.doc, ref.doc.current).version.id : null;
    refresh();
    c.scan = c.temp = c.restored = c.folder = c.attachment = c.reading = null;
    if (ref) {
      try {
        await startWatching(ref);
        if (ref.doc.current && !ref.doc.archived) return await editing.launch(ref.doc.current);
      } catch (e) {
        go('versions');
        notice('自动打开失败 · ' + e.message, true);
        return;
      }
      if (ref.doc.versions.length || ref.warning) go('versions');
      else dismiss();
      if (ref.warning) notice(ref.warning);
    } else {
      await startWatching(null);
      document.body.setAttribute('data-launch', '');
      dismiss();
    }
  }
  async function change(mutate) {
    const doc = structuredClone(c.ref.doc),
      blobs = new Map();
    const changed = await mutate(doc, blobs);
    if (changed === false) return;
    await commit(c.ref, doc, blobs);
    refresh();
  }
  function filter() {
    const terms = ID('query').value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const el of ID('page').querySelectorAll('[data-match]')) {
      const text = el.dataset.match.toLowerCase();
      el.hidden = !terms.every((q) => text.includes(q));
      if (!el.hidden) shown++;
    }
    for (const el of ID('page').querySelectorAll('.pj-no-results')) el.hidden = !!shown;
    tree.update();
  }
  function accept(files, adding) {
    if (files?.length) return run(() => ops.readFiles([...files], adding));
  }
  for (const id of ['folder', 'files', 'archive', 'evidence', 'repair']) {
    const input = ID(id);
    input.onchange = () => {
      const files = [...input.files];
      input.value = '';
      if (!files.length) return;
      run(async () => {
        if (id === 'archive') return ops.unpack(files[0]);
        if (id === 'evidence') return ops.readRecord(files[0]);
        if (id === 'repair') return ops.repair(files[0]);
        return ops.readFiles(files, c.page === 'add');
      });
    };
  }
  function center() {
    return run(async () => {
      if (c.ref) {
        await editing.flush(false);
        if (c.bound) c.selected = locate(c.ref.doc, c.bound).version.id;
        c.tab = 'packages';
        go('versions');
      } else {
        await recents();
        go('recent');
      }
    });
  }
  document.addEventListener('click', (e) => {
    const target = e.target.closest?.('[data-pj]');
    const more = e.target.closest?.('.pj-actions>summary');
    if (more) {
      const bounds = more.getBoundingClientRect(),
        panel = dialog.getBoundingClientRect();
      more.parentElement.classList.toggle('open-right', bounds.right - panel.left < 168);
      more.parentElement.classList.toggle(
        'open-up',
        panel.bottom - bounds.bottom < 200 && bounds.top - panel.top > 205,
      );
    }
    for (const menu of dialog.querySelectorAll('.pj-actions[open]'))
      if (!menu.contains(e.target) || target) menu.open = false;
    if (!target || target.disabled || (pending && dialog.getAttribute('aria-busy') === 'true')) return;
    const id = target.dataset.pj,
      value = target.dataset.value;
    if (id === 'center') return center();
    if (id === 'back') {
      notice('');
      if (c.page === 'scan' && ID('choices').hidden) return ops.scanStep(false);
      if (c.history.length) show(c.history.pop());
      else dismiss();
      return;
    }
    if (id === 'dismiss') return dismiss();
    if (id === 'versions' && !dialog.open) return center();
    run(() => ops.action(id, value, target));
  });
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (c.busy) return;
    if (c.page === 'scan' && ID('choices').hidden) return ops.scanStep(false);
    if (c.history.length) show(c.history.pop());
    else dismiss();
  });
  dialog.addEventListener('input', (e) => {
    if (e.target.id === 'pj-query') filter();
  });
  dialog.addEventListener('change', (e) => ops.toggle(e.target));
  for (const type of ['dragover', 'dragleave', 'drop']) {
    dialog.addEventListener(
      type,
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        const drop = dialog.querySelector('.pj-drop');
        drop?.classList.toggle('over', type === 'dragover');
        if (type === 'drop' && drop && !pending) manager.drop(e.dataTransfer, c.page === 'add');
      },
      true,
    );
  }
  // Keep the original JSON printable and compatible with external tooling. The
  // project reference is stored separately, and only after a successful export.
  observeJSON((name, report, raw) => {
    if (!c.bound || !c.ref) return;
    let kind = classifyReport(report);
    if (kind === 'evidence' && name.endsWith('-材质.json')) kind = 'material';
    if (kind === 'evidence') return;
    const ref = c.ref;
    const tag = report.sessions?.find?.((s) => s.id === report.activeSessionId)?.project;
    if (tag && tag.id !== ref.doc.id) return;
    const packageId = tag?.packageId || c.bound;
    return () => {
      run(async () => {
        if (c.ref !== ref) throw Error('已导出 JSON，工程已切换，未关联到新工程');
        const copy = JSON.parse(raw);
        await change((doc, blobs) => appendRecord(doc, blobs, packageId, kind, name, copy, raw));
        if (ref.folder && ['review', 'approval', 'changes'].includes(kind)) {
          const inbox = await ref.folder.getDirectoryHandle('inbox', { create: true });
          await writeNewFile(inbox, name, new Blob([raw], { type: 'application/json' }));
        }
      }, true);
    };
  });
  const manager = {
    get active() {
      return !!c.ref;
    },
    get packageRoot() {
      return c.ref?.folder || null;
    },
    get bound() {
      return !!c.bound;
    },
    playCard(item, read) {
      const ref = c.ref;
      return run(async () => {
        if (!ref || ref !== c.ref) return;
        if (host.current()?.workspace.pending()) throw Error('请先应用或撤销待预览的素材修改');
        const matches = ref.doc.versions.flatMap(v => v.packages).filter(p => p.sha256 === item.hash);
        const saved = matches.find(p => p.id === c.bound) || matches.at(-1);
        if (saved) {
          if (saved.id === c.bound && host.current()) return host.restart();
          return editing.launch(saved.id);
        }
        const bytes = new Uint8Array(await new Blob([await read()]).arrayBuffer());
        const html = htmlText(bytes);
        if (!/<[a-z][\s\S]*>/i.test(html)) throw Error('试玩卡片内容不是有效的 HTML');
        await editing.flush(true);
        await change(async (doc, blobs) => {
          const file = await putContent(blobs, bytes);
          if (file.sha256 !== item.hash) throw Error('试玩卡片内容校验失败');
          if (doc.engine === 'auto') doc.engine = detectEngine(html);
          addVersion(doc, { title: item.name, source: 'AI 试玩卡片', unknown: true, kind: 'detected' },
            [{ ...file, name: item.name, paths: [item.name] }]);
        });
        await editing.launch(ref.doc.current);
      });
    },
    async prepareExit(action) {
      if (!c.bound) return api.beforeExit ? api.beforeExit(action) : true;
      let saved = false;
      await run(async () => {
        await editing.flush(true);
        saved = true;
      }, true);
      return saved || confirm('工程草稿未能保存。继续' + action + '可能丢失最后一次修改，是否仍要继续？');
    },
    changed: editing.schedule,
    beforeReload: editing.beforeReload,
    tagSession: editing.tagSession,
    exported(rows) {
      const ref = c.ref,
        bound = c.bound;
      if (!ref || !bound) return;
      // A direct export is a recoverable action, not a new branch or approval.
      run(async () => {
        if (ref !== c.ref) return;
        await change(async (doc, blobs) => {
          const { version } = locate(doc, bound);
          for (const row of rows) {
            const file = { name: row.name, ...(await putContent(blobs, row.html)) };
            doc.log.push({
              id: uid(),
              at: now(),
              versionId: version.id,
              file,
              text:
                '导出' + (rows.length > 1 ? '批量' : '试玩') + ' · ' + row.name + ' · ' + short(file.sha256),
            });
          }
        });
      }, true);
    },
    center,
    drop(data, adding = !!c.ref) {
      const result = droppedFiles(data);
      run(async () => ops.readFiles(await result, adding));
    },
    closePreview() {
      return run(async () => {
        await editing.unmount();
        refresh();
        go('versions');
      });
    },
    intercept(file) {
      if (/\.playproj\.zip$/i.test(file.name)) {
        run(() => ops.unpack(file));
        return true;
      }
      if (c.ref) {
        accept([file], true);
        return true;
      }
      return false;
    },
  };
  host.attachProjects(manager);
  refresh();
  recents();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && c.bound) run(() => editing.flush(false), true);
  });
  return manager;
}
