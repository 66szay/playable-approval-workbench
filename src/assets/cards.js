// One row owns its own preview, replacement target and download.
export const showResourceCards = function (w, term, handlers) {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  };
  const btn = (label, fn, action) => {
    const b = el('button', '', label);
    b.type = 'button';
    if (action) b.dataset.assetAction = action;
    b.onclick = fn;
    return b;
  };
  const lite = window.reviewPackage.edition === 'lite';
  const needle = term.trim().toLowerCase();
  const identity = (a) => [a.binding?.id, ...(a.binding?.usedBy || [])].filter(Boolean).join(' · ');
  const matches = (a, term) =>
    [a.name, a.binding?.name, identity(a), a.resource, ...a.path].join(' ').toLowerCase().includes(term);
  function describe(a, parent) {
    const text = identity(a);
    if (!text) return;
    const info = el('small', 'asset-binding', text);
    info.title = text;
    parent.append(info);
  }
  function bindCard(row, a) {
    row.classList.toggle('modified', w.staged.has(a.i));
    row.dataset.assetPath = a.resource;
    row.dataset.index = a.i;
    if (a.binding?.id) row.dataset.assetId = a.binding.id;
    row.ondragover = (e) => {
      if (e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        if (document.body.hasAttribute('data-replay')) {
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'none';
        } else e.dataTransfer.dropEffect = 'copy';
      }
    };
    row.ondrop = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (document.body.hasAttribute('data-replay')) return;
      const file = e.dataTransfer.files[0];
      if (file) handlers.drop(a, file);
    };
  }
  function actionsFor(a) {
    const actions = el('div', 'asset-actions');
    const edit = (fn) => () => {
      if (!document.body.hasAttribute('data-replay')) fn(a);
    };
    actions.append(btn('替换', edit(handlers.replace), 'replace'));
    if (w.staged.has(a.i)) actions.append(btn('恢复', edit(handlers.restore), 'restore'));
    if (!lite && a.mime.startsWith('image/')) {
      actions.append(btn('复制', () => handlers.copy(a), 'copy'));
      actions.append(btn('粘贴', () => handlers.paste(a), 'paste'));
    }
    if (!lite || a.mime.startsWith('audio/')) actions.append(btn('导出', () => handlers.save(a), 'save'));
    return actions;
  }
  function fileSize(url) {
    const padding = url.endsWith('==') ? 2 : url.endsWith('=') ? 1 : 0;
    const bytes = Math.floor((url.length - url.indexOf(',') - 1) * 0.75) - padding;
    return (bytes / 1024).toFixed(1) + ' KB';
  }
  function card(a) {
    const row = el('article', 'asset-card');
    bindCard(row, a);
    const url = w.current(a.i);
    const show = () => {
      const node = el('img');
      node.src = url;
      node.alt = a.name;
      const content = $('media-content');
      content.replaceChildren(node, el('small', '', a.binding?.name || a.name));
      describe(a, content);
      $('media-view').showModal();
    };
    const thumb = btn('', show, 'preview');
    thumb.className = 'asset-thumb';
    thumb.setAttribute('aria-label', '预览 ' + a.name);
    const meta = el('div', 'asset-info'),
      filename = a.path.at(-1),
      name = el('strong', '', a.binding?.name || filename);
    name.title = a.name + ' · ' + a.resource;
    const size = fileSize(url);
    const sub = el('small', '', size);
    meta.append(name);
    describe(a, meta);
    meta.append(sub);
    const img = el('img');
    img.alt = a.name;
    img.loading = 'lazy';
    img.onload = () => (sub.textContent = img.naturalWidth + '×' + img.naturalHeight + ' · ' + size);
    img.src = url;
    thumb.append(img);
    row.append(thumb, meta, actionsFor(a));
    return row;
  }
  handlers.sounds.render(w, needle, { matches, bindCard, actionsFor, fileSize });
  {
    const group = $('group-image'),
      all = w.items.filter((a) => a.mime.startsWith('image/'));
    const filtered = needle ? all.filter((a) => matches(a, needle)) : all;
    group.querySelector('summary span').textContent =
      (needle ? filtered.length + ' / ' : '') + all.length + ' 张';
    const host = $('image-cards');
    const render = () => {
      if (!group.open) return;
      const empty = all.length ? '没有匹配的资源' : '未识别到图片';
      host.replaceChildren(...(filtered.length ? filtered.map(card) : [el('small', 'quiet', empty)]));
    };
    group.ontoggle = render;
    render();
  }
  const group = $('group-model');
  group.querySelector('summary span').textContent = handlers.models.length + ' 个';
  let refresh = $('model-refresh');
  if (!refresh) {
    const toolbar = el('div', 'model-toolbar');
    refresh = btn('刷新列表', handlers.refreshModels);
    refresh.id = 'model-refresh';
    group.querySelector('summary').after(toolbar);
    toolbar.append($('model-search'), refresh);
  }
  refresh.onclick = handlers.refreshModels;
  const query = $('model-search').value.trim().toLowerCase();
  const visible = handlers.models.filter(
    (m) =>
      m.name.toLowerCase().includes(query) ||
      (m.asset && matches(m.asset, query)) ||
      m.users?.some((u) => u.path.toLowerCase().includes(query)) ||
      m.members?.some((part) => part.name.toLowerCase().includes(query)),
  );
  group.thumbnailObserver?.disconnect();
  const observer = (group.thumbnailObserver = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      handlers.previewModel(visible[Number(target.dataset.index)], target);
    }
  }));
  const renderModels = () => {
    observer.disconnect();
    if (!group.open) return;
    const rows = visible.map((m, index) => {
      const row = el('article', 'model-card');
      row.dataset.model = m.name;
      const head = el('div', 'model-heading'),
        preview = btn('正在生成预览…', () => handlers.previewModel(m), 'preview');
      preview.className = 'model-open';
      preview.title = '预览 ' + m.name;
      preview.dataset.index = index;
      preview.setAttribute('aria-label', '打开 3D 预览 ' + m.name);
      observer.observe(preview);
      head.append(el('strong', '', m.asset?.binding?.name || m.name));
      row.append(head);
      if (m.asset) {
        bindCard(row, m.asset);
        head.append(actionsFor(m.asset));
        describe(m.asset, row);
      }
      row.append(preview);
      const info = [m.kind, (m.meshCount || 1) + ' 个网格'];
      if (m.asset) info.push(fileSize(w.current(m.asset.i)));
      if (m.refs.length) info.push(m.refs.length + ' 张贴图');
      if (m.users?.length) info.push(m.users.length + ' 个使用对象');
      row.append(el('small', '', info.join(' · ')));
      if (m.users?.length && window.reviewPackage.edition !== 'lite') {
        const list = el('details'),
          title = el('summary', '', '编辑对象材质');
        list.append(title);
        for (const owner of m.users) list.append(btn(owner.path, () => handlers.editModel(owner)));
        row.append(list);
      }
      if (m.refs.length) {
        const textures = el('details');
        textures.append(el('summary', '', '关联贴图（' + m.refs.length + '）'));
        for (const r of m.refs) textures.append(card(r.asset));
        row.append(textures);
      }
      return row;
    });
    if (!rows.length) rows.push(el('small', '', query ? '未找到匹配的模型' : '此试玩没有识别到模型资产。'));
    group.querySelector('.resource-list').replaceChildren(...rows);
  };
  group.ontoggle = renderModels;
  renderModels();
};
