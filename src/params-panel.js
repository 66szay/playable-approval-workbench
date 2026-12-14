// Host-side controls. Only the current preview frame can report or apply parameters.
window.createReviewParamPanel = ({current, visible, request, queue, restart}) => {
  const el = id => document.getElementById(id);
  const fields = el('params-fields'), status = el('params-status'), search = el('params-search');
  let report = [], values = Object.create(null), serial = 0, timer, limit = 50;
  const revisions = new Map();
  const buttons = ['params-export','params-import','params-defaults'].map(el);
  const editable = f => !f.readonly && !f.hidden && !['asset-file','json-file'].includes(f.target?.injector);
  const numberOrder = value => Number.isFinite(value) ? value : Infinity;
  const label = field => String(field.label || field.path);
  function schedule() {
    clearTimeout(timer);
    if (visible() && current()?.ready) timer = setTimeout(read, 80);
  }
  function reset(keepSearch) {
    clearTimeout(timer);
    serial++;
    revisions.clear();
    report = [];
    values = Object.create(null);
    limit = 50;
    if (!keepSearch) search.value = '';
    fields.replaceChildren();
    el('params-filter').hidden = true;
    el('params-actions').hidden = true;
    el('params-more').hidden = true;
    el('params-count').textContent = '0 项';
    el('params-refresh').disabled = true;
    for (const b of buttons) b.disabled = true;
    status.textContent = '等待试玩载入';
  }
  async function read() {
    const s = current();
    if (!s?.ready || !visible()) return;
    const stamp = ++serial;
    el('params-refresh').disabled = false;
    try {
      const {value} = await request('params', {action:'list'});
      if (current() !== s || stamp !== serial) return;
      const seen = new Set();
      report = (value?.descriptors || []).filter(f => {
        if (!f || typeof f.path !== 'string' || f.hidden || seen.has(f.path)) return false;
        seen.add(f.path);
        return true;
      });
      values = Object.assign(Object.create(null), value?.values);
      const writable = report.some(editable);
      const compact = window.reviewPackage.edition==='lite' && report.length<=5;
      el('params-filter').hidden = !report.length || compact;
      if(compact)search.value='';
      el('params-actions').hidden = !writable;
      for (const b of buttons) b.disabled = !writable;
      el('params-defaults').disabled = !report.some(f => editable(f) && Object.hasOwn(f,'default'));
      el('params-count').textContent = report.length + ' 项';
      status.textContent = !report.length ? '当前试玩未报告可调参数。请进入游戏后点「重新读取」。若仍为空，需在试玩中接入游戏参数。'
        : writable ? '调整后可在试玩中查看效果。' : '当前试玩只提供了只读参数。';
      render();
    } catch (e) {
      if (current() === s && stamp === serial) status.textContent = e.message;
    }
  }
  function change(field, value, kind, redraw = false) {
    const s = current();
    if (!s?.ready || !editable(field)) return;
    const revision = (revisions.get(field.path) || 0) + 1;
    revisions.set(field.path, revision);
    queue(async target => {
      if (current() !== s || revisions.get(field.path) !== revision) return;
      let reply;
      try { reply = await request('params', {action:'apply', values:{[field.path]:value}}); }
      catch (e) {
        if (current() === s && revisions.get(field.path) === revision) render();
        throw e;
      }
      if (current() !== s) return;
      target.params[field.path] = value;
      values[field.path] = value;
      if (reply.value?.reloadRequired && kind !== 'input') {
        status.textContent = '此参数在启动时读取，正在重新载入预览…';
        await restart(target);
      } else {
        status.textContent = reply.value?.reloadRequired ? '松开控件后重新载入预览。' : '已应用 · ' + label(field);
        if (redraw) render();
      }
    }, 'params-status');
  }
  function render() {
    const query = search.value.toLocaleLowerCase().trim();
    const matches = report.filter(f => [label(f), f.path, f.group].some(v => String(v || '').toLocaleLowerCase().includes(query)));
    const groups = new Map();
    for (const field of matches) {
      const name = String(field.group || '常规');
      if (!groups.has(name)) groups.set(name, {name, order:Infinity, rows:[]});
      const group = groups.get(name);
      group.order = Math.min(group.order, numberOrder(field.groupOrder));
      group.rows.push(field);
    }
    const frag = document.createDocumentFragment();
    let count = 0;
    for (const group of [...groups.values()].sort((a,b) => a.order - b.order || a.name.localeCompare(b.name, 'zh-CN'))) {
      if (count >= limit) break;
      const heading = document.createElement('h3');
      heading.textContent = group.name;
      frag.append(heading);
      for (const field of group.rows.sort((a,b) => numberOrder(a.order) - numberOrder(b.order) || label(a).localeCompare(label(b), 'zh-CN'))) {
        if (count >= limit) break;
        const row = document.createElement('div');
        row.className = 'param-item';
        row.dataset.path = field.path;
        row.title = field.path;
        const value = Object.hasOwn(values, field.path) ? values[field.path] : field.default;
        const canEdit = editable(field);
        row.append(window.createReviewParamField(canEdit ? field : {...field, readonly:true}, value,
          (next, kind) => change(field, next, kind)));
        if (!canEdit) {
          const badge = document.createElement('small');
          badge.className = 'param-readonly';
          badge.textContent = '只读';
          row.append(badge);
        } else if (Object.hasOwn(field, 'default')) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'param-default';
          button.textContent = '恢复默认';
          button.setAttribute('aria-label', '恢复默认 · ' + label(field));
          button.onclick = () => change(field, field.default, 'change', true);
          row.append(button);
        }
        frag.append(row);
        count++;
      }
    }
    if (report.length && !count) frag.append(document.createTextNode('没有匹配的参数'));
    fields.replaceChildren(frag);
    el('params-more').hidden = matches.length <= count;
  }
  search.oninput = () => { limit = 50; render(); };
  el('params-more').onclick = () => { limit += 50; render(); };
  function batch(s, changes, message) {
    return queue(async target => {
      if (s !== current()) return;
      const {value} = await request('params', {action:'apply', values:changes});
      if (s !== current()) return;
      Object.assign(target.params, changes);
      Object.assign(values, changes);
      if (value.reloadRequired) await restart(target);
      else { render(); status.textContent = message; }
    }, 'params-status');
  }
  el('params-defaults').onclick = () => {
    const changes = Object.fromEntries(report.filter(f => editable(f) && Object.hasOwn(f,'default')).map(f => [f.path,f.default]));
    if (Object.keys(changes).length) batch(current(), changes, '已恢复当前试玩的参数默认值。');
  };
  el('params-export').onclick = () => queue(async s => {
    const {value} = await request('params',{action:'list'});
    if (s !== current()) return;
    const rows = value.descriptors.filter(editable);
    const name = s.name.replace(/\.html?$/i,'') + '-参数';
    const profile = {format:'html-shell-profile', version:1, name,
      字段类型:Object.fromEntries(rows.map(f => [f.path,f.type])),
      values:Object.fromEntries(rows.map(f => [f.path, Object.hasOwn(value.values,f.path) ? value.values[f.path] : f.default])),
      binaryPaths:[]};
    const url = URL.createObjectURL(new Blob([JSON.stringify(profile,null,2)],{type:'application/json'}));
    const link = document.createElement('a');
    link.href = url; link.download = name + '.json'; document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url),15000);
    status.textContent = '已导出 ' + rows.length + ' 项游戏参数。';
  }, 'params-status');
  el('params-import').onclick = () => el('params-file').click();
  el('params-file').onchange = async event => {
    const file = event.target.files[0], s = current();
    event.target.value = '';
    if (!file || !s) return;
    try {
      const profile = JSON.parse(await file.text());
      if (s !== current()) return;
      if (!profile || (profile.format !== undefined && (profile.format !== 'html-shell-profile' || profile.version !== 1)) ||
          typeof profile.name !== 'string' || !profile.name.trim() ||
          !profile.values || typeof profile.values !== 'object' || Array.isArray(profile.values)) throw Error('请选择有效的游戏参数方案 JSON');
      const binary = new Set((Array.isArray(profile.binaryPaths) ? profile.binaryPaths : []).map(path => Array.isArray(path) ? path[0] : path));
      const changes = Object.fromEntries(report.filter(f => editable(f) && !binary.has(f.path) && Object.hasOwn(profile.values,f.path) &&
        (!Object.hasOwn(profile.字段类型 || {},f.path) || profile.字段类型[f.path] === f.type)).map(f => [f.path,profile.values[f.path]]));
      const count = Object.keys(changes).length;
      if (!count) throw Error('方案中没有与当前试玩匹配的可写参数。');
      await batch(s,changes,'已应用 '+count+' 项参数，跳过 '+(Object.keys(profile.values).length-count)+' 项。');
    } catch (e) { if (current() === s) status.textContent = e.message; }
  };
  el('params-refresh').onclick = schedule;
  return {reset, schedule};
};
