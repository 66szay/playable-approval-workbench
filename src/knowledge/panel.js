import { download } from '../ui/dom.js';
import { exportJSON, outputName } from '../storage/exports.js';
import {
  kinds,
  categories,
  states,
  selectionReport,
  newID,
  subset,
  pack,
  sourceZip,
  blocked,
  references,
  bytesLabel,
  fileKind,
  nameOf,
  mediaType,
} from './manifest.js';
import { repository } from './repository.js';
import { createManager } from './manager.js';
import { icon } from './icons.js';
import { showPreview, tag, button, motion } from './preview.js';
import { coverQueue } from './covers.js';

const $ = (id) => document.getElementById('kb-' + id);
const pageSize = 36;
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const keyText = (t) =>
  String(t || '')
    .normalize('NFKC')
    .toLowerCase();
const labels = { all: '全部条目', selected: '已选条目', ...kinds };
function tableRow(box, term, value) {
  if (!value) return;
  box.append(tag('dt', '', term), tag('dd', '', value));
}
function searchIndex(lib) {
  const result = new Map();
  for (const item of lib.entries.values()) {
    const f = lib.files.get(item.file);
    const values = [
      item.title,
      item.id,
      kinds[item.kind],
      item.kind,
      ...(item.tags || []),
      item.userNote,
      item.summary,
      item.search,
      lib.projects.get(item.project)?.name,
      item.project,
      item.file,
      f?.path,
      f?.sha256,
      f?.uuid,
      f?.note,
      states[item.state],
    ];
    for (const kid of item.members || []) values.push(lib.entries.get(kid)?.title);
    for (const id of item.module?.primary || []) values.push(lib.files.get(id)?.path);
    result.set(item.id, keyText(values.join(' ')));
  }
  return result;
}

export function mountLibrary(playable) {
  for (const key of ['close', 'hide-detail', 'modal-close']) $(key).append(icon('close'));
  for (const key of ['manage', 'overview', 'import', 'analyze', 'new', 'enlarge']) $(key).prepend(icon(key));
  $('workflow').prepend(icon('workflow'));
  const main = document.getElementById('knowledge'),
    repo = repository(() => {
      $('storage').dataset.temporary = 'true';
      $('storage').textContent = '本次会话 · 请及时导出整库';
      message('本机存储不可用。本次编辑仅在当前页面有效，请先导出整库和选型。');
    });
  const pendingPosters = coverQueue();
  let lib,
    index,
    all = [],
    rows = [],
    selectable = [],
    page = 0,
    category = 'all',
    active,
    tab = 'info',
    loading = false,
    initialized = false;
  let disposeMedia, disposeLarge, disposeHover, hoverTimeout, messageTimer, searchTimeout;
  let urls = [],
    details = [],
    tileObserver;
  const compact = matchMedia('(max-width:950px)');
  function message(text) {
    clearTimeout(messageTimer);
    $('message').textContent = text;
    $('message').hidden = false;
    messageTimer = setTimeout(() => ($('message').hidden = true), 5300);
  }
  function stopHover() {
    clearTimeout(hoverTimeout);
    disposeHover?.();
    disposeHover = null;
  }
  function release(list) {
    for (const url of list) URL.revokeObjectURL(url);
    list.length = 0;
  }
  function clearGrid() {
    stopHover();
    pendingPosters.reset();
    tileObserver?.disconnect();
    release(urls);
  }
  function clearPreview() {
    disposeMedia?.();
    disposeMedia = null;
    release(details);
    $('preview').replaceChildren();
  }
  async function run(label, fn) {
    if (loading) return;
    loading = true;
    stopHover();
    $('message').hidden = true;
    $('busy-label').textContent = label;
    $('busy').hidden = false;
    $('progress').removeAttribute('value');
    $('task-progress').textContent = '';
    $('body').inert = true;
    $('empty').inert = true;
    main.querySelector('.kb-header').inert = true;
    await frame();
    try {
      await fn((n, total, phase) => {
        if (phase) $('busy-label').textContent = phase;
        $('progress').value = n / Math.max(total, 1);
        $('task-progress').textContent = n + ' / ' + total;
      });
    } catch (e) {
      if (e.name !== 'AbortError') message(e.message || '未能完成操作');
    } finally {
      $('busy').hidden = true;
      loading = false;
      $('body').inert = false;
      $('empty').inert = false;
      main.querySelector('.kb-header').inert = false;
    }
  }

  function refreshLibraries() {
    const list = repo.all();
    $('libraries').replaceChildren(
      ...list.map((r) => new Option(r.name + (r.embedded ? ' · 随附' : ''), r.key)),
    );
    $('libraries').value = repo.active || '';
    $('libraries').disabled = !list.length;
    $('overview').disabled = !list.length;
    $('seed-restore').hidden = !repo.seedHidden;
  }
  function replace(data, target) {
    clearGrid();
    clearPreview();
    refreshLibraries();
    active = null;
    lib = data;
    $('body').hidden = !lib;
    $('empty').hidden = !!lib;
    // Keep a single pair of import controls, moving them out of the header on first use.
    if (lib) $('new').before($('sources'));
    else $('empty-actions').append($('sources'));
    $('import').classList.toggle('accent', !lib);
    if (!lib) return;
    all = [...lib.entries.values()].filter((e) => !lib.hidden.has(e.id));
    all.sort(
      (a, b) => (b.priority || 0) - (a.priority || 0) || Number(blocked(a, lib)) - Number(blocked(b, lib)),
    );
    index = searchIndex(lib);
    const options = Array.from(lib.projects.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    $('project').replaceChildren(new Option('全部来源', ''), ...options.map((p) => new Option(p.name, p.id)));
    $('storage').dataset.temporary = String(repo.temporary);
    $('storage').textContent = repo.temporary
      ? '本次会话 · 请及时导出整库'
      : lib.projects.size +
        ' 个来源 · ' +
        lib.files.size.toLocaleString() +
        ' 份索引 · ' +
        bytesLabel(lib.total);
    $('storage').title = repo.temporary
      ? '本机存储不可用，关闭页面将丢失本次导入和修改'
      : '显示文件索引数量与去重后的内嵌数据大小';
    $('detail').dataset.shown = 'false';
    reset(target);
  }
  async function open() {
    if (main.open) return;
    main.showModal();
    if (!initialized) {
      await run('打开本机知识库', async () => {
        await repo.list();
        try {
          replace(await repo.open(repo.last));
        } catch (error) {
          // Other libraries still need to be accessible if one saved archive
          // is missing, corrupted or was imported by an older browser.
          replace(null);
          message('本机副本无法读取。可在管理中切换，或重新导入原 ZIP。' + error.message);
        }
        initialized = true;
      });
      if (!lib) $('empty').hidden = false;
    } else if (lib) {
      renderGrid();
      if (active) show(active, !compact.matches, true);
    }
  }
  document.getElementById('library-open').onclick = open;
  $('close').onclick = () => main.close();
  main.oncancel = (e) => {
    if (loading) e.preventDefault();
    else if (compact.matches && $('detail').dataset.shown === 'true') {
      e.preventDefault();
      hideDetail();
    }
  };
  main.onclose = () => {
    clearTimeout(searchTimeout);
    clearGrid();
    clearPreview();
    $('grid').replaceChildren();
    $('properties').replaceChildren();
    $('detail').dataset.shown = 'false';
    $('message').hidden = true;
  };
  const manager = createManager({
    repo,
    current: () => lib,
    filtered: () => rows,
    run,
    replace,
    message,
    playable,
    filterProject(id) {
      reset();
      $('project').value = id;
      filter();
    },
  });
  $('overview').onclick = manager.overview;
  $('manage').onclick = manager.manage;
  $('new').onclick = () => manager.build();
  $('workflow').onclick = () => manager.build(true);
  $('analyze').onclick = manager.analysis;
  $('seed-restore').onclick = manager.restore;
  function importFile(file) {
    if (!file) return;
    run('核对知识库索引和原件', async (progress) => {
      const data = await repo.importPack(file, progress);
      if (!data) return;
      replace(data);
      message(
        '已导入「' +
          data.doc.name +
          '」 · ' +
          data.entries.size +
          ' 条' +
          (repo.temporary ? ' · 当前浏览器只能临时使用' : ''),
      );
    });
  }
  $('import').onclick = () => $('import-file').click();
  $('import-file').onchange = (e) => {
    importFile(e.target.files[0]);
    e.target.value = '';
  };
  main.ondragover = (e) => {
    e.preventDefault();
    main.classList.add('kb-drop');
  };
  main.ondragleave = (e) => {
    if (!main.contains(e.relatedTarget)) main.classList.remove('kb-drop');
  };
  main.ondrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    main.classList.remove('kb-drop');
    if (e.dataTransfer.files.length !== 1) return message('请一次导入一个知识库 ZIP');
    importFile(e.dataTransfer.files[0]);
  };
  $('libraries').onchange = () =>
    run('切换知识库', async () => {
      try {
        replace(await repo.open($('libraries').value));
      } finally {
        refreshLibraries();
      }
    });

  function reset(target) {
    $('search').value = '';
    $('project').value = '';
    $('state').value = '';
    $('playable').checked = false;
    category = 'all';
    filter(target);
  }
  $('reset').onclick = () => reset();
  $('search').oninput = () => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => filter(), 100);
  };
  for (const id of ['project', 'state', 'playable']) $(id).onchange = () => filter();
  function filter(target) {
    clearTimeout(searchTimeout);
    const terms = keyText($('search').value.trim()).split(/\s+/).filter(Boolean);
    const project = $('project').value,
      state = $('state').value,
      anim = $('playable').checked;
    const results = all.filter(
      (e) =>
        (!project || e.project === project) &&
        (!state || e.state === state) &&
        (!anim || motion(e)) &&
        terms.every((v) => index.get(e.id).includes(v)),
    );
    const counts = new Map([['all', results.length]]);
    for (const e of results) counts.set(e.kind, (counts.get(e.kind) || 0) + 1);
    const nav = $('nav'),
      restoreFocus = nav.contains(document.activeElement),
      scroll = nav.scrollTop,
      left = nav.scrollLeft;
    nav.replaceChildren();
    function navChoice(kind) {
      const b = button(
        '',
        () => {
          category = kind;
          filter();
        },
        'kb-nav-item',
      );
      b.dataset.kind = kind;
      b.classList.toggle('kb-zero', !counts.get(kind));
      b.setAttribute('aria-pressed', String(category === kind));
      b.append(icon(kind), tag('span', '', labels[kind]), tag('i', '', String(counts.get(kind) || 0)));
      nav.append(b);
    }
    navChoice('all');
    for (const [section, types] of categories) {
      nav.append(tag('h3', '', section));
      types.forEach(navChoice);
    }
    nav.scrollTop = scroll;
    nav.scrollLeft = left;
    if (restoreFocus) nav.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    rows =
      category === 'selected'
        ? results.filter((e) => lib.selected.has(e.id))
        : category === 'all'
          ? results
          : results.filter((e) => e.kind === category);
    if (['effect', 'motion', 'model', 'spine'].includes(category))
      rows.sort((a, b) => Number(!!b.poster || motion(b)) - Number(!!a.poster || motion(a)));
    $('title-kind').textContent = labels[category];
    $('count').textContent = rows.length.toLocaleString('zh-CN') + ' 项';
    const at = rows.findIndex((e) => e.id === target);
    page = at < 0 ? 0 : Math.floor(at / pageSize);
    renderGrid();
    show(rows[Math.max(at, 0)], false);
  }
  function switchPage(next) {
    page = next;
    renderGrid();
    show(rows[page * pageSize], false);
  }
  $('prev').onclick = () => switchPage(page - 1);
  $('next').onclick = () => switchPage(page + 1);
  $('page').onchange = () => switchPage(Number($('page').value));
  function renderGrid() {
    clearGrid();
    const start = page * pageSize,
      visible = rows.slice(start, start + pageSize);
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    $('prev').disabled = page === 0;
    $('next').disabled = page >= pages - 1;
    $('page').replaceChildren(
      ...Array.from({ length: pages }, (_, n) => new Option(n + 1 + ' / ' + pages, n)),
    );
    $('page').value = String(page);
    $('page').closest('.kb-pages').hidden = pages === 1;
    $('range').textContent = rows.length
      ? start + 1 + ' – ' + (start + visible.length) + ' / ' + rows.length
      : '0 项';
    $('scroll').scrollTop = 0;
    $('no-results').hidden = !!visible.length;
    selectable = visible.filter((e) => !blocked(e, lib));
    $('all-visible').disabled = !selectable.length;
    tileObserver = new IntersectionObserver(
      (records) => {
        for (const r of records)
          if (r.isIntersecting) {
            if (r.target.dataset.loaded === 'true') continue;
            if (r.target.dataset.queued === 'true') continue;
            r.target.dataset.queued = 'true';
            const item = lib.entries.get(r.target.dataset.id);
            if (item) fillCover(item, r.target);
          }
      },
      { root: $('scroll'), rootMargin: '160px' },
    );
    $('grid').replaceChildren(...visible.map(card));
    syncSelection();
  }
  async function photo(fid, img, list) {
    const owner = lib;
    try {
      const data = await owner.data(fid);
      if (!img.isConnected || lib !== owner) return;
      const url = URL.createObjectURL(new Blob([data], { type: mediaType(owner.files.get(fid).path) }));
      list.push(url);
      img.src = url;
      img.onerror = () => img.remove();
    } catch {
      img.remove();
    }
  }
  function fillCover(e, cover) {
    if (!cover.isConnected || e.state === 'missing') return;
    if (['case', 'card', 'workflow', 'doc'].includes(e.kind) && e.summary) {
      const text = e.summary
        .replace(/[\x60*]/g, '')
        .replace(/\[([^\]]{1,200})\]\(.{1,900}?\)/g, '$1')
        .trim();
      cover.replaceChildren(tag('span', 'kb-snippet', text));
      return;
    }
    const paint = (url) => {
      const image = tag('img');
      image.alt = e.title;
      image.src = url;
      for (const placeholder of cover.querySelectorAll(':scope > svg,:scope > img,:scope > .kb-tiles'))
        placeholder.remove();
      cover.dataset.loaded = 'true';
      cover.prepend(image);
    };
    if (
      typeof e.poster === 'string' &&
      e.poster.length <= 600000 &&
      /^data:image\/(?:webp|png);base64,[A-Za-z0-9+/=]+$/.test(e.poster)
    ) {
      paint(e.poster);
      return;
    }
    pendingPosters.add(cover, e, lib, paint);
    if (cover.dataset.loaded === 'true' || cover.querySelector('img')) return;
    const candidates = e.thumb
      ? [e.thumb]
      : e.kind === 'image'
        ? [e.file]
        : [...(e.members || []).map((id) => lib.entries.get(id)?.file), ...(e.files || [])].filter(
            (fid) => fid && fileKind(lib.files.get(fid).path) === 'image',
          );
    const refs = [...new Set(candidates)].filter((id) => !lib.files.get(id)?.missing).slice(0, 4);
    if (!refs.length) return;
    if (refs.length < 3 || e.thumb || e.kind === 'image') {
      const img = tag('img');
      img.alt = '';
      cover.append(img);
      photo(refs[0], img, urls);
    } else {
      const grid = tag('span', 'kb-tiles');
      cover.append(grid);
      for (const id of refs) {
        const img = tag('img');
        img.alt = '';
        grid.append(img);
        photo(id, img, urls);
      }
    }
    cover.querySelector('svg')?.remove();
  }
  function card(e) {
    const tile = tag('article', 'kb-card');
    tile.dataset.id = e.id;
    tile.dataset.current = String(active?.id === e.id);
    const open = button('', () => show(e, true), 'kb-open');
    open.title = e.title;
    const cover = tag('span', 'kb-cover');
    cover.dataset.id = e.id;
    cover.dataset.media = e.kind;
    cover.append(icon(e.kind));
    const badge = tag(
      'span',
      'kb-badge',
      (blocked(e, lib)
        ? (blocked(e) ? states[e.state] : '依赖受限') + ' · '
        : e.state === 'current'
          ? '当前 · '
          : '') + kinds[e.kind],
    );
    badge.dataset.state = blocked(e, lib) && !blocked(e) ? 'missing' : e.state || '';
    const text = tag('span', 'kb-card-text');
    text.append(tag('b', '', e.title), tag('small', '', lib.projects.get(e.project)?.name));
    open.append(cover, badge, text);
    const check = button('', () => toggle(e), 'kb-check');
    check.disabled = blocked(e, lib);
    check.title = blocked(e, lib)
      ? (lib.restricted.get(e.id) || states[e.state]) + ' · 仅供查阅'
      : '选择或取消选择';
    check.setAttribute('aria-label', '选择 ' + e.title);
    tile.append(open, check);
    tileObserver.observe(cover);
    const animated = motion(e);
    if (animated || e.kind === 'model') {
      if (animated) cover.append(tag('span', 'kb-badge play', '▶'));
      tile.onpointerenter = (event) => {
        if (event.pointerType === 'touch') return;
        stopHover();
        hoverTimeout = setTimeout(() => {
          if (!cover.isConnected || !main.open) return;
          const mount = tag('span', 'kb-hover');
          cover.append(mount);
          const dispose = showPreview(mount, lib, e, { compact: true, onFail: () => mount.remove() });
          disposeHover = () => {
            dispose();
            mount.remove();
          };
        }, 260);
      };
      tile.onpointerleave = stopHover;
    }
    return tile;
  }
  function syncSelection() {
    const count = lib.selected.size;
    for (const item of $('grid').children) {
      const selected = lib.selected.has(item.dataset.id);
      const check = item.querySelector('.kb-check');
      check.replaceChildren(...(selected ? [icon('selected')] : []));
      item.dataset.selected = String(selected);
      check.setAttribute('aria-pressed', String(selected));
      item.dataset.current = String(active?.id === item.dataset.id);
    }
    $('selected-view').textContent = '已选 ' + count;
    $('selected-view').setAttribute('aria-pressed', String(category === 'selected'));
    $('grid').classList.toggle('kb-selecting', count > 0);
    $('outputs').hidden = $('group').hidden = $('clear').hidden = !count;
    $('all-visible').textContent =
      selectable.length && selectable.every((e) => lib.selected.has(e.id)) ? '取消本页' : '选择本页';
    for (const id of ['clear', 'manifest', 'originals', 'share']) $(id).disabled = !count;
    $('group').disabled = count < 2;
    $('select').disabled = !active || blocked(active, lib);
    $('select').textContent = blocked(active, lib)
      ? blocked(active)
        ? states[active.state]
        : '依赖受限'
      : lib.selected.has(active?.id)
        ? '取消选中'
        : '＋ 选中';
    for (const el of $('properties').querySelectorAll('[data-select-id]'))
      el.textContent = lib.selected.has(el.dataset.selectId) ? '移出' : '选中';
  }
  function toggle(e) {
    if (!e || blocked(e, lib)) return;
    if (lib.selected.has(e.id)) lib.selected.delete(e.id);
    else lib.selected.add(e.id);
    repo.persist(lib);
    if (category === 'selected') filter();
    else syncSelection();
  }
  $('select').onclick = () => toggle(active);
  $('all-visible').onclick = () => {
    const clear = selectable.every((e) => lib.selected.has(e.id));
    for (const e of selectable)
      if (clear) lib.selected.delete(e.id);
      else lib.selected.add(e.id);
    repo.persist(lib);
    if (category === 'selected') filter();
    else syncSelection();
  };
  $('clear').onclick = () => {
    lib.selected.clear();
    repo.persist(lib);
    if (category === 'selected') {
      category = 'all';
      filter();
    } else syncSelection();
  };
  $('selected-view').onclick = () => {
    const enter = category !== 'selected';
    $('project').value = '';
    $('state').value = '';
    $('playable').checked = false;
    $('search').value = '';
    category = enter ? 'selected' : 'all';
    filter();
  };
  function hideDetail() {
    $('detail').dataset.shown = 'false';
    clearPreview();
  }
  $('hide-detail').onclick = hideDetail;
  compact.onchange = () => {
    if (!compact.matches && active && main.open) show(active, false);
    else hideDetail();
  };
  function show(e, user = false, keepTab = false) {
    stopHover();
    clearPreview();
    active = e;
    $('detail').hidden = !e;
    if (!e) {
      syncSelection();
      return;
    }
    $('detail').dataset.shown = String(user);
    $('detail-kicker').textContent = kinds[e.kind] + '  /  ' + lib.projects.get(e.project).name;
    $('entry-title').textContent = e.title;
    $('entry-title').title = e.title;
    $('resource').disabled = blocked(e, lib);
    $('members').textContent = '组件 ' + (e.members?.length || 0);
    $('members').disabled = !e.members?.length;
    $('files').textContent = '文件与依赖';
    if (!keepTab) tab = e.members?.length && !e.preview ? 'members' : 'info';
    if (!compact.matches || user) {
      disposeMedia = showPreview($('preview'), lib, e);
      properties();
    }
    syncSelection();
  }
  function enlarge(e) {
    stopHover();
    if (!e) return;
    if (!$('fullscreen').open) $('fullscreen').showModal();
    $('full-title').textContent = e.title;
    disposeLarge?.();
    disposeMedia?.();
    disposeMedia = null;
    disposeLarge = showPreview($('large-preview'), lib, e);
  }
  $('enlarge').onclick = () => enlarge(active);
  $('full-close').onclick = () => $('fullscreen').close();
  $('fullscreen').onclose = () => {
    disposeLarge?.();
    disposeLarge = null;
    $('large-preview').replaceChildren();
    if (active && main.open) disposeMedia = showPreview($('preview'), lib, active);
  };
  for (const b of main.querySelectorAll('[data-kbtab]'))
    b.onclick = () => {
      tab = b.dataset.kbtab;
      properties();
      syncSelection();
    };
  function properties() {
    const el = $('properties');
    el.replaceChildren();
    release(details);
    el.scrollTop = 0;
    for (const b of main.querySelectorAll('[data-kbtab]'))
      b.setAttribute('aria-pressed', String(b.dataset.kbtab === tab));
    const e = active,
      f = lib.files.get(e.file),
      p = lib.projects.get(e.project);
    if (tab === 'info') {
      const tags = tag('div', 'kb-tags');
      const mark = tag('span', '', states[e.state] || '待复核');
      mark.dataset.state = e.state || 'candidate';
      tags.append(mark);
      for (const t of (e.tags || []).slice(0, 10)) tags.append(tag('span', '', t));
      el.append(tags);
      if (lib.restricted.has(e.id))
        el.append(tag('p', 'kb-warning', '仅供查阅 · ' + lib.restricted.get(e.id)));
      const dl = tag('dl');
      tableRow(dl, '来源', p.name);
      tableRow(dl, '引擎', p.engine);
      tableRow(dl, '位置', f?.path || e.preview?.scene);
      tableRow(dl, '文件', f?.size ? bytesLabel(f.size) : null);
      if (e.module) {
        tableRow(
          dl,
          '依赖',
          e.module.unresolved?.length ? e.module.unresolved.length + ' 项待解析' : '已记录静态引用',
        );
        tableRow(
          dl,
          '外部依赖',
          e.module.external?.map?.((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join('、'),
        );
      }
      el.append(dl);
      for (const t of [
        e.userNote,
        e.summary,
        e.module?.usage?.code_reuse,
        f?.missing,
        e.preview?.fidelity,
        ...(e.preview?.warnings || []).slice(0, 6),
      ]) {
        if (t) el.append(tag('p', t === f?.missing ? 'kb-warning' : '', t));
      }
      if (e.preview?.type === 'layout') {
        const link = button(
          '查看组合图层',
          () => {
            tab = 'members';
            properties();
          },
          'text-button',
        );
        el.append(link);
      }
      const ids = tag('details', 'kb-ids');
      const fields = tag('dl');
      tableRow(fields, '指纹', f?.sha256);
      tableRow(fields, '节点 UUID', f?.uuid);
      tableRow(fields, '来源提交', p.revision);
      tableRow(fields, '标识', e.id);
      ids.append(tag('summary', '', '查看指纹与标识'), fields);
      el.append(ids);
      return;
    }
    const refs = new Set();
    const pending = new Set([e]);
    for (const source of pending) {
      const links = references(source);
      for (const id of links.files) refs.add(id);
      for (const id of links.entries) pending.add(lib.entries.get(id));
    }
    for (const id of refs) for (const other of lib.files.get(id)?.links || []) refs.add(other);
    const items =
      tab === 'members'
        ? e.members.map((k) => lib.entries.get(k))
        : [...refs].map((k) => {
            const file = lib.files.get(k);
            const entry = lib.entries.get('a-' + k);
            return entry && entry.preview?.type !== 'unavailable'
              ? entry
              : {
                  file: k,
                  title: nameOf(file.path),
                  kind: fileKind(file.path),
                  state: file.missing ? 'missing' : file.state || 'candidate',
                };
          });
    if (!items.length) {
      el.append(tag('p', '', '没有额外依赖。'));
      return;
    }
    const count = tag('p', '', items.length + (tab === 'members' ? ' 个组件' : ' 份文件'));
    el.append(count);
    if (tab === 'files' && e.module?.unresolved?.length) {
      const alerts = tag('details');
      alerts.append(
        tag('summary', 'kb-warning', '未解析引用 · ' + e.module.unresolved.length),
        tag('p', '', JSON.stringify(e.module.unresolved, null, 1).slice(0, 6000)),
      );
      el.append(alerts);
    }
    const more = button('继续显示', next, 'text-button');
    let start = 0;
    function next() {
      more.remove();
      for (const child of items.slice(start, start + 32)) {
        const row = tag('div', 'kb-small-row'),
          content = tag('div'),
          file = lib.files.get(child.file);
        if (file && fileKind(file.path) === 'image') {
          const im = tag('img');
          im.alt = '';
          row.append(im);
          photo(file.id, im, details);
        }
        content.append(tag('b', '', child.title));
        const description =
          tab === 'members'
            ? kinds[child.kind] + ' · ' + (states[child.state] || '')
            : file.path + ' · ' + bytesLabel(file.size || 0);
        content.append(tag('small', '', description));
        row.append(
          content,
          button('预览', () => enlarge(child)),
        );
        if (child.id && !blocked(child, lib) && !lib.hidden.has(child.id)) {
          const btn = button(lib.selected.has(child.id) ? '移出' : '选中', () => toggle(child));
          btn.dataset.selectId = child.id;
          row.append(btn);
        }
        el.append(row);
      }
      start += 32;
      if (start < items.length) el.append(more);
    }
    next();
  }
  $('copy').onclick = async () => {
    const item = active;
    const { poster, search, ...entry } = item;
    const value = JSON.stringify(
      {
        library: lib.doc.name,
        project: lib.projects.get(item.project),
        entry,
        file: lib.files.get(item.file),
      },
      null,
      2,
    );
    try {
      await navigator.clipboard.writeText(value);
      message('已复制来源信息');
    } catch {
      await exportJSON(outputName(item.title + '-来源.json'), JSON.parse(value)).catch((e) =>
        message(e.message),
      );
    }
  };
  $('edit').onclick = () => manager.edit(active);
  $('group').onclick = () => manager.edit(null, true);
  $('remove').onclick = () => manager.remove(active);
  function originals(ids) {
    run('正在核对依赖和原件', async (progress) => {
      const data = await sourceZip(lib, ids, progress);
      download(outputName(lib.doc.name + '-原件.zip'), data, 'application/zip');
      message('已提取原件和选型清单');
    });
  }
  $('resource').onclick = () => originals([active.id]);
  $('originals').onclick = () => originals(lib.selected);
  $('manifest').onclick = () =>
    run('生成选型清单', async () => {
      await exportJSON(outputName(lib.doc.name + '-选型.json'), selectionReport(lib, lib.selected));
      message('已导出选型清单');
    });
  $('share').onclick = () =>
    run('打包选型和关联依赖', async (progress) => {
      const doc = subset(lib, lib.selected, { id: newID() });
      if (
        !confirm(
          '将分享 ' +
            doc.entries.length +
            ' 条知识和 ' +
            doc.files.length +
            ' 份关联文件。请核对授权和内部资料。确定生成 ZIP？',
        )
      )
        return;
      const data = await pack(doc, lib.read, progress);
      download(outputName(doc.name + '.playkb.zip'), data, 'application/zip');
      message('已生成可导入的选型库');
    });
  if (repo.startOpen) open();
  return {
    // A caller must explicitly select the items. Exclude raw archives, private
    // notes, local source paths and entries without permission to be reused.
    selectedMetadata() {
      if (!lib || loading) return [];
      return [...lib.selected].flatMap((id) => {
        const row = lib.entries.get(id);
        if (!row || row.state !== 'current' || blocked(row, lib)) return [];
        return [
          {
            id,
            title: row.title,
            kind: row.kind,
            summary: String(row.summary || '').slice(0, 800),
            tags: (row.tags || []).slice(0, 16),
            library: lib.doc.id,
            state: 'current',
          },
        ];
      });
    },
  };
}
