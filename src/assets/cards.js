// One row owns its own preview, replacement target and download.
export const showResourceCards = function (w, term, handlers) {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  };
  const btn = (label, fn) => {
    const b = el('button', '', label);
    b.type = 'button';
    b.onclick = fn;
    return b;
  };
  const needle = term.trim().toLowerCase();
  function card(a) {
    const row = el('article', 'asset-card');
    row.classList.toggle('modified', w.staged.has(a.i));
    row.dataset.assetPath = a.resource;
    row.dataset.index = a.i;
    const image = a.mime.startsWith('image/'),
      url = w.current(a.i);
    row.ondragover = (e) => {
      if (e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }
    };
    row.ondrop = (e) => {
      e.preventDefault();
      const file = e.dataTransfer.files[0];
      if (file) handlers.drop(a, file);
    };
    const show = () => {
      const node = el(image ? 'img' : 'audio');
      node.src = url;
      if (image) node.alt = a.name;
      else node.controls = true;
      $('media-content').replaceChildren(node, el('small', '', a.name));
      $('media-view').showModal();
    };
    const thumb = btn('', show);
    thumb.className = 'asset-thumb';
    thumb.setAttribute('aria-label', '预览 ' + a.name);
    const meta = el('div', 'asset-info'),
      filename = a.path.at(-1),
      name = el('strong', '', filename);
    name.title = a.name + ' · ' + a.resource;
    const size = (Math.floor((url.length - url.indexOf(',') - 1) * 0.75) / 1024).toFixed(1) + ' KB';
    const sub = el('small', '', size);
    meta.append(name, sub);
    if (image) {
      const img = el('img');
      img.alt = a.name;
      img.loading = 'lazy';
      img.onload = () => (sub.textContent = img.naturalWidth + '×' + img.naturalHeight + ' · ' + size);
      img.src = url;
      thumb.append(img);
    } else thumb.textContent = '♫';
    const actions = el('div', 'asset-actions');
    const lite = window.reviewPackage.edition === 'lite';
    actions.append(btn('替换', () => handlers.replace(a)));
    if (w.staged.has(a.i)) actions.append(btn('恢复', () => handlers.restore(a)));
    if (image && !lite) actions.append(btn('复制', () => handlers.copy(a)));
    if (image && !lite) actions.append(btn('粘贴', () => handlers.paste(a)));
    if (!lite) actions.append(btn('导出', () => handlers.save(a)));
    row.append(thumb, meta, actions);
    return row;
  }
  for (const [id, img, unit] of [
    ['group-image', true, '张'],
    ['group-audio', false, '个'],
  ]) {
    const group = $(id),
      all = w.items.filter((a) => a.mime.startsWith('image/') === img);
    const matches = needle
      ? all.filter((a) => [a.name, a.resource, ...a.path].join(' ').toLowerCase().includes(needle))
      : all;
    group.querySelector('summary span').textContent =
      (needle ? matches.length + ' / ' : '') + all.length + ' ' + unit;
    const host = img ? $('image-cards') : group.querySelector('.resource-list');
    const render = () => {
      if (!group.open) return;
      const empty = all.length ? '没有匹配的资源' : img ? '未识别到图片' : '未识别到音频';
      host.replaceChildren(...(matches.length ? matches.map(card) : [el('small', 'quiet', empty)]));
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
        preview = btn('正在生成预览…', () => handlers.previewModel(m));
      preview.className = 'model-open';
      preview.title = '预览 ' + m.name;
      preview.dataset.index = index;
      preview.setAttribute('aria-label', '打开 3D 预览 ' + m.name);
      observer.observe(preview);
      head.append(el('strong', '', m.name));
      row.append(head, preview);
      const info = [m.kind, (m.meshCount || 1) + ' 个网格'];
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
