import { exportJSON } from '../storage/exports.js';
import { createReviewParamField } from './fields.js';
import { addFieldHint } from './hint.js';
// Host-side controls. Only the current preview frame can report or apply parameters.
export const createReviewParamPanel = ({ current, visible, request, queue, restart, onEdit }) => {
  const el = (id) => document.getElementById(id);
  const fields = el('params-fields'),
    status = el('params-status'),
    search = el('params-search');
  const selector = el('params-group'),
    modified = el('params-modified'),
    toggle = el('params-toggle');
  const expanded = new Map();
  let report = [],
    values = Object.create(null),
    serial = 0,
    timer,
    limit = 50;
  const revisions = new Map();
  const buttons = ['params-export', 'params-import', 'params-defaults'].map(el);
  const editable = (f) =>
    !f.readonly && !f.hidden && (!f.target?.injector || f.target.injector === 'head-script');
  const numberOrder = (value) => (Number.isFinite(value) ? value : Infinity);
  const label = (field) => String(field.label || field.path);
  const section = (field) => String(field.group || '常规');
  const actual = (field, source) => (Object.hasOwn(source, field.path) ? source[field.path] : field.default);
  const changed = (field, source) =>
    Object.hasOwn(field, 'default') &&
    JSON.stringify(actual(field, source)) !== JSON.stringify(field.default);
  const modifiedOnly = () => modified.getAttribute('aria-pressed') === 'true';
  const filtering = () => modifiedOnly() || search.value.trim() || selector.value;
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
    if (!keepSearch) {
      limit = 50;
      search.value = '';
      selector.replaceChildren();
      modified.setAttribute('aria-pressed', 'false');
      expanded.clear();
    }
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
      const { value } = await request('params', { action: 'list' });
      if (current() !== s || stamp !== serial) return;
      const seen = new Set();
      const next = (value?.descriptors || []).filter((f) => {
        if (!f || typeof f.path !== 'string' || f.hidden || seen.has(f.path)) return false;
        seen.add(f.path);
        return true;
      });
      // A live game may re-report the same values while a slider is being dragged.
      if (
        report.length &&
        JSON.stringify(next) === JSON.stringify(report) &&
        next.every((f) => JSON.stringify(actual(f, value.values || {})) === JSON.stringify(actual(f, values)))
      )
        return;
      report = next;
      values = Object.assign(Object.create(null), value?.values);
      const writable = report.some(editable);
      el('params-filter').hidden = !report.length;
      el('params-actions').hidden = !writable;
      for (const b of buttons) b.disabled = !writable;
      el('params-defaults').disabled = !report.some((f) => editable(f) && Object.hasOwn(f, 'default'));
      status.textContent = !report.length
        ? '未报告可调参数。进入关卡后重新读取，仍为空请检查协议 2。'
        : writable
          ? '自动应用 · 启动参数会重开试玩'
          : '当前参数只读';
      const active = selector.value;
      const options = groupsFor(report).map((g) => new Option(g.name + ' · ' + g.rows.length, g.name));
      selector.replaceChildren(new Option('全部分区', ''), ...options);
      if (options.some((o) => o.value === active)) selector.value = active;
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
    queue(async (target) => {
      if (current() !== s || revisions.get(field.path) !== revision) return;
      let reply;
      try {
        reply = await request('params', { action: 'apply', values: { [field.path]: value } });
      } catch (e) {
        if (current() === s && revisions.get(field.path) === revision) render();
        throw e;
      }
      if (current() !== s) return;
      target.params[field.path] = value;
      onEdit?.();
      values[field.path] = value;
      if (reply.value?.reloadRequired && kind !== 'input') {
        status.textContent = '此参数在启动时读取，正在重新载入预览…';
        await restart(target);
      } else {
        status.textContent = reply.value?.reloadRequired
          ? '松开控件后重新载入预览。'
          : '已应用 · ' + label(field);
        if (redraw || (modifiedOnly() && kind !== 'input' && !changed(field, values))) render();
        else updateBadges();
      }
    }, 'params-status');
  }
  function groupsFor(matches) {
    const groups = new Map();
    for (const field of matches) {
      const name = section(field);
      if (!groups.has(name)) groups.set(name, { name, order: Infinity, rows: [] });
      const group = groups.get(name);
      group.order = Math.min(group.order, numberOrder(field.groupOrder));
      group.rows.push(field);
    }
    // Keep the game's declaration order when no explicit sort keys are provided.
    return [...groups.values()].sort((a, b) => a.order - b.order);
  }
  function updateBadges() {
    const paths = new Set(),
      counts = new Map();
    for (const field of report) {
      if (!changed(field, values)) continue;
      paths.add(field.path);
      const name = section(field);
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    modified.textContent = '已修改 ' + paths.size;
    for (const card of fields.querySelectorAll('.param-group')) {
      const count = counts.get(card.dataset.group) || 0;
      const badge = card.querySelector('.param-change-badge');
      badge.hidden = !count;
      badge.textContent = '已修改 ' + count;
      for (const row of card.querySelectorAll('.param-item')) {
        row.classList.toggle('modified', paths.has(row.dataset.path));
      }
    }
  }
  function updateToggle() {
    toggle.disabled = !fields.querySelector('details');
    toggle.textContent = fields.querySelector('details:not([open])') ? '全部展开' : '全部收起';
  }
  function render() {
    const words = search.value.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    const matches = report.filter((f) => {
      if ((selector.value && section(f) !== selector.value) || (modifiedOnly() && !changed(f, values)))
        return false;
      const text = [
        label(f),
        f.path,
        section(f),
        f.description,
        f.hint,
        f.tooltip,
        f.options?.hint,
        f.unit,
        f.options?.unit,
      ]
        .join(' ')
        .toLocaleLowerCase();
      return words.every((word) => text.includes(word));
    });
    el('params-count').textContent = (filtering() ? matches.length + ' / ' : '') + report.length + ' 项';
    const groups = groupsFor(matches);
    const frag = document.createDocumentFragment();
    let count = 0;
    for (const group of groups) {
      const card = document.createElement('details');
      card.className = 'param-group';
      card.dataset.group = group.name;
      card.open = !!filtering() || (expanded.get(group.name) ?? groups.length <= 3);
      card.ontoggle = () => {
        if (!card.isConnected) return;
        if (!filtering()) expanded.set(group.name, card.open);
        updateToggle();
      };
      const heading = document.createElement('summary');
      const name = document.createElement('span');
      name.textContent = group.name;
      const badge = document.createElement('small');
      badge.className = 'param-change-badge';
      const size = document.createElement('small');
      size.textContent = group.rows.length + ' 项';
      heading.append(name, badge, size);
      card.append(heading);
      frag.append(card);
      for (const field of group.rows
        .sort((a, b) => numberOrder(a.order) - numberOrder(b.order))
        .slice(0, limit)) {
        const row = document.createElement('div');
        row.className = 'param-item';
        row.dataset.path = field.path;
        row.title = field.path;
        const value = actual(field, values);
        const canEdit = editable(field);
        row.append(
          createReviewParamField(canEdit ? field : { ...field, readonly: true }, value, (next, kind) =>
            change(field, next, kind),
          ),
        );
        const hint = row.querySelector('.param-field > .param-hint');
        if (hint) {
          hint.id = 'param-hint-' + count;
          addFieldHint(row.querySelector('.param-label'), hint, '参数说明');
        }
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
          button.title = '默认值 ' + JSON.stringify(field.default);
          button.setAttribute('aria-label', '恢复默认 · ' + label(field));
          button.onclick = () => change(field, field.default, 'change', true);
          row.append(button);
        }
        card.append(row);
        count++;
      }
    }
    if (report.length && !count) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.textContent = '没有匹配的参数 · 清除筛选';
      clear.onclick = () => {
        search.value = selector.value = '';
        modified.setAttribute('aria-pressed', 'false');
        filter();
      };
      frag.append(clear);
    }
    fields.replaceChildren(frag);
    el('params-more').hidden = matches.length <= count;
    updateBadges();
    updateToggle();
  }
  function filter() {
    limit = 50;
    render();
  }
  search.oninput = selector.onchange = filter;
  modified.onclick = () => {
    modified.setAttribute('aria-pressed', String(!modifiedOnly()));
    filter();
  };
  toggle.onclick = () => {
    const open = !!fields.querySelector('details:not([open])');
    for (const card of fields.querySelectorAll('details')) card.open = open;
    updateToggle();
  };
  el('params-more').onclick = () => {
    limit += 50;
    render();
  };
  async function batch(s, changes, message) {
    const { value } = await request('params', { action: 'apply', values: changes });
    if (s !== current()) throw Error('已切换试玩，请重新应用。');
    Object.assign(s.params, changes);
    onEdit?.();
    Object.assign(values, changes);
    if (value.reloadRequired) await restart(s);
    else {
      render();
      status.textContent = message;
    }
  }
  el('params-defaults').onclick = () => {
    const changes = Object.fromEntries(
      report.filter((f) => editable(f) && Object.hasOwn(f, 'default')).map((f) => [f.path, f.default]),
    );
    if (Object.keys(changes).length)
      queue((s) => batch(s, changes, '已恢复当前试玩的参数默认值。'), 'params-status');
  };
  function createProfile({ descriptors, values = {} }, name, onlyChanges = false) {
    const rows = descriptors.filter((f) => editable(f) && (!onlyChanges || changed(f, values)));
    return {
      format: 'html-shell-profile',
      version: 1,
      name,
      字段类型: Object.fromEntries(rows.map((f) => [f.path, f.type])),
      values: Object.fromEntries(rows.map((f) => [f.path, actual(f, values)])),
      binaryPaths: [],
    };
  }
  el('params-export').onclick = () =>
    queue(async (s) => {
      const { value } = await request('params', { action: 'list' });
      if (s !== current()) return;
      const name = s.name.replace(/\.html?$/i, '') + '-参数';
      const profile = createProfile(value, name);
      await exportJSON(name + '.json', profile);
      status.textContent = '已导出 ' + Object.keys(profile.values).length + ' 项游戏参数。';
    }, 'params-status');
  async function applyProfile(profile) {
    if (
      !profile ||
      (profile.format !== undefined && (profile.format !== 'html-shell-profile' || profile.version !== 1)) ||
      typeof profile.name !== 'string' ||
      !profile.name.trim() ||
      !profile.values ||
      typeof profile.values !== 'object' ||
      Array.isArray(profile.values)
    )
      throw Error('请选择有效的游戏参数方案 JSON');
    const binary = new Set(
      (Array.isArray(profile.binaryPaths) ? profile.binaryPaths : []).map((path) =>
        Array.isArray(path) ? path[0] : path,
      ),
    );
    let result, failure;
    // Fetch the current report even if the user opened the package tab first.
    await queue(async (s) => {
      try {
        const { value } = await request('params', { action: 'list' });
        if (s !== current()) return;
        const changes = Object.fromEntries(
          value.descriptors
            .filter(
              (f) =>
                editable(f) &&
                !binary.has(f.path) &&
                Object.hasOwn(profile.values, f.path) &&
                (!Object.hasOwn(profile.字段类型 || {}, f.path) || profile.字段类型[f.path] === f.type),
            )
            .map((f) => [f.path, profile.values[f.path]]),
        );
        const applied = Object.keys(changes).length,
          skipped = Object.keys(profile.values).length - applied;
        if (!applied) throw Error('方案中没有与当前试玩匹配的可写参数。');
        await batch(s, changes, '已应用 ' + applied + ' 项参数，跳过 ' + skipped + ' 项。');
        result = { applied, skipped };
      } catch (e) {
        failure = e;
      }
    });
    if (!result) throw failure || Error('请先加载试玩再应用方案。');
    return result;
  }

  el('params-import').onclick = () => el('params-file').click();
  el('params-file').onchange = async (event) => {
    const file = event.target.files[0],
      s = current();
    event.target.value = '';
    if (!file || !s) return;
    try {
      const profile = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
      if (s !== current()) return;
      await applyProfile(profile);
    } catch (e) {
      if (current() === s) status.textContent = e.message;
    }
  };
  el('params-refresh').onclick = schedule;
  return { reset, schedule, profiles: { create: createProfile, apply: applyProfile } };
};
