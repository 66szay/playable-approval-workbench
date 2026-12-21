import { exportJSON } from '../storage/exports.js';
import { $, say, title } from '../ui/dom.js';
import { addFieldHint } from '../parameters/hint.js';
export function createMaterialPanel({
  onEdit,
  current,
  visible,
  request,
  chooseNode,
  setPane,
  queue,
  action,
  fileChange,
}) {
  let listVersion = 0,
    fieldVersion = 0,
    refreshTimer = 0;
  const call = async (action, args = {}) =>
    (await request('material', { action, layer: $('mat-layer').value, ...args })).value;
  const select = $('material-group');
  const materialInputs = [
    'material-refresh',
    'mat-reset',
    'mat-reset-all',
    'mat-save',
    'mat-load',
    'mat-export',
    'mat-import',
    'material-group',
  ];
  $('material-refresh').onclick = () => refresh();
  $('mat-layer').onchange = () => {
    if (current()) current().scope = $('mat-layer').value === 'shader' ? '' : current().selectedNode;
    refresh();
  };
  function configureMaterials(s, groups) {
    const object = $('material-object'),
      previous = select.value,
      allOwners = groups.flatMap((g) => g.owners);
    const objects = new Map(allOwners.map((o) => [o.node, o.path]));
    if (s.engine === 'project' && !objects.size) s.scope = '';
    const scope = s.scope;
    if (scope && !objects.has(scope) && scope === s.selectedNode)
      objects.set(scope, s.selectedPath || '所选对象');
    if (scope && !objects.has(scope)) s.scope = '';
    object.replaceChildren(
      new Option('全部场景材质', ''),
      ...Array.from(objects, ([id, path]) => new Option(path, id)),
    );
    object.value = s.scope || '';
    object.title = object.selectedOptions[0]?.textContent || '';
    $('material-object-label').hidden = !objects.size;
    s.choices = [];
    for (const group of groups) {
      if (!s.scope) {
        s.choices.push(group);
        continue;
      }
      const matches = group.owners.filter(
        (o) => o.node === s.scope || (s.scope === s.selectedNode && o.selected),
      );
      if (s.engine === 'cocos') {
        for (const owner of matches)
          s.choices.push({
            ...group,
            id: owner.target,
            owner,
            label:
              group.label +
              ' · ' +
              owner.path.split('/').at(-1) +
              ' / ' +
              owner.type +
              ' [' +
              owner.slot +
              ']',
          });
      } else if (matches.length) s.choices.push(group);
    }
    select.replaceChildren(...s.choices.map((g) => new Option(g.label, g.id)));
    select.value =
      s.choices.find((g) => g.id === s.nextTarget)?.id ||
      s.choices.find((g) => g.id === previous)?.id ||
      s.choices[0]?.id ||
      '';
    select.title = select.selectedOptions[0]?.textContent || '';
    delete s.nextTarget;
    return s.choices.length;
  }
  function renderUsage(s, g) {
    const box = $('material-usage'),
      list = $('material-users');
    list.replaceChildren();
    box.hidden = !g;
    if (!g) return;
    const owners = g.owners;
    const summary = box.querySelector('summary');
    summary.textContent =
      s.engine === 'webgl'
        ? '使用此程序的画布'
        : '使用此材质的场景对象（' + new Set(owners.map((o) => o.node)).size + '）';
    if (!owners.length) summary.textContent = '材质作用范围';
    if (box.dataset.group !== g.id) {
      box.open = true;
      box.dataset.group = g.id;
    }
    for (const owner of owners) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent =
        owner.path +
        (s.engine === 'cocos' ? ' · ' + owner.type + ' #' + (owner.index + 1) + ' · 槽 ' + owner.slot : '');
      if (owner.target === g.owner?.target) b.setAttribute('aria-current', 'true');
      b.title = b.textContent;
      b.onclick = () => focusMaterialOwner(owner);
      list.append(b);
    }
    if (g.usage) {
      const p = document.createElement('p');
      p.textContent = g.usage;
      list.append(p);
    }
  }
  function focusMaterialOwner(owner) {
    const s = current();
    if (!s) return;
    s.scope = owner.node;
    if (s.engine === 'cocos') {
      s.nextTarget = owner.target;
      if (s.selectedNode !== owner.node) chooseNode(owner.node);
    }
    refresh();
  }
  $('material-object').onchange = (e) => {
    const s = current();
    if (!s) return;
    s.scope = e.target.value;
    if (s.scope && s.engine === 'cocos' && s.selectedNode !== s.scope) chooseNode(s.scope);
    refresh();
  };
  $('edit-object-material').onclick = () => {
    if (!current()?.selectedNode) return;
    current().scope = current().selectedNode;
    $('mat-layer').value = 'material';
    setPane('materials');
  };
  async function refresh(retries = 0) {
    clearTimeout(refreshTimer);
    const s = current(),
      version = ++listVersion;
    if (!s?.ready || !visible()) return;
    try {
      const found = await call('list', { node: s.selectedNode });
      if (current() !== s || version !== listVersion || !visible()) return;
      s.groups = found.groups;
      s.engine = found.engine;
      $('mat-layer-label').hidden = !found.advanced;
      const count = configureMaterials(s, found.groups);
      // Users can retry discovery after the scene changes, even if this frame has no editable material.
      for (const id of materialInputs) $(id).disabled = !count && id !== 'material-refresh';
      say(
        'material-status',
        count
          ? { project: '项目材质', cocos: 'Cocos 渲染材质', webgl: 'WebGL 程序' }[found.engine] +
              ' · ' +
              count +
              ' 组'
          : s.scope
            ? '所选对象及其子节点没有可编辑材质。'
            : '暂无可编辑材质，进入关卡后刷新。',
      );
      await showFields();
      if (!s.scope && !count && retries < 3)
        refreshTimer = setTimeout(() => {
          if (s === current()) refresh(retries + 1);
        }, 700);
    } catch (e) {
      if (current() === s) say('material-status', e.message);
    }
  }
  function input(type, label) {
    const n = document.createElement('input');
    n.type = type;
    n.setAttribute('aria-label', label);
    return n;
  }
  let hintIndex = 0;
  function renderField(s, id, f) {
    const layer = $('mat-layer').value;
    const row = document.createElement('div');
    row.className = 'mat-field';
    row.dataset.key = f.key;
    const head = document.createElement('strong');
    head.textContent = f.label;
    row.append(head);
    if (f.info) {
      const info = document.createElement('small');
      info.id = 'material-hint-' + ++hintIndex;
      info.textContent = f.info;
      addFieldHint(head, info, '材质说明');
      row.append(info);
    }
    const controls = document.createElement('div');
    controls.className = 'mat-values';
    row.append(controls);
    let valueNow = f.value;
    function commit(value) {
      if (current() !== s) return;
      valueNow = value;
      queue(async () => {
        try {
          const isolated = await call('set', { group: id, key: f.key, value, layer });
          if (isolated && current() === s && visible() && $('mat-layer').value === layer) {
            const version = listVersion,
              updated = await call('list', { node: s.selectedNode, layer });
            if (current() === s && version === listVersion && select.value === id) {
              s.groups = updated.groups;
              configureMaterials(s, s.groups);
              renderUsage(
                s,
                s.choices.find((g) => g.id === id),
              );
            }
          }
        } catch (e) {
          if (current() === s && id === select.value) await showFields();
          throw e;
        }
        if (current() !== s) return;
        s.config = await call('config');
        onEdit?.();
        if (current() === s) say('material-status', '已应用 · ' + f.label);
      }, 'material-status');
    }
    if (f.kind === 'readonly') {
      controls.textContent = f.value;
      return row;
    }
    if (f.kind === 'select') {
      const sel = document.createElement('select');
      sel.setAttribute('aria-label', f.label);
      for (const [k, v] of f.options) sel.add(new Option(v, k));
      sel.value = f.value;
      sel.onchange = () => commit(sel.value);
      controls.append(sel);
      return row;
    }
    if (f.kind === 'color') {
      const tile = input('color', f.label),
        code = input('text', f.label + '颜色值');
      tile.value = code.value = f.value;
      code.maxLength = 7;
      tile.oninput = () => {
        code.value = tile.value;
        commit(tile.value);
      };
      code.onchange = () => {
        if (/^#[0-9a-f]{6}$/i.test(code.value)) tile.value = code.value;
        commit(code.value);
      };
      controls.append(tile, code);
      return row;
    }
    const values = f.kind === 'vector' ? f.value : [f.value],
      numbers = [];
    let range = null,
      picker = null;
    const hex = (v) =>
      '#' +
      v
        .slice(0, 3)
        .map((n) => {
          const clamped = Math.max(0, Math.min(1, n));
          return Math.round((f.linear ? Math.sqrt(clamped) : clamped) * 255)
            .toString(16)
            .padStart(2, '0');
        })
        .join('');
    for (const [index, v] of values.entries()) {
      const n = input('number', f.label + (values.length > 1 ? ' ' + (index + 1) : ''));
      n.value = String(v);
      n.step = f.integer ? '1' : String(f.range?.[2] || 'any');
      if (f.range) {
        n.min = f.range[0];
        n.max = f.range[1];
      }
      n.onchange = () => {
        if (!n.checkValidity() || !Number.isFinite(n.valueAsNumber)) {
          n.reportValidity();
          return;
        }
        const value = values.length > 1 ? numbers.map((x) => x.valueAsNumber) : n.valueAsNumber;
        if (range) range.value = n.value;
        if (picker) picker.value = hex(value);
        commit(value);
      };
      numbers.push(n);
      controls.append(n);
    }
    if (f.color) {
      picker = input('color', f.label + ' RGB');
      picker.value = hex(values);
      picker.oninput = () => {
        const rgb = picker.value.match(/\w\w/g).map((h) => {
          const n = parseInt(h, 16) / 255;
          return f.linear ? n * n : n;
        });
        rgb.forEach((v, i) => (numbers[i].value = String(v)));
        commit([...rgb, ...valueNow.slice(3)]);
      };
      controls.prepend(picker);
    }
    if (f.range && f.kind === 'number' && f.range[1] - f.range[0] <= 10000) {
      range = input('range', f.label + ' 滑杆');
      range.min = f.range[0];
      range.max = f.range[1];
      range.step = f.range[2] || (f.integer ? 1 : 0.01);
      range.value = f.value;
      range.oninput = () => {
        numbers[0].value = range.value;
        commit(range.valueAsNumber);
      };
      row.append(range);
    }
    return row;
  }
  async function showFields() {
    const id = select.value,
      s = current(),
      version = ++fieldVersion;
    const host = $('material-fields');
    host.replaceChildren();
    const choice = s?.choices?.find((g) => g.id === id);
    select.title = choice?.label || '';
    say('material-info', choice ? choice.info + (choice.owner ? ' · 仅修改此对象的此材质槽' : '') : '');
    renderUsage(s, choice);
    if (!id) return;
    try {
      const fields = await call('fields', { group: id });
      if (current() !== s || version !== fieldVersion) return;
      if (s.engine === 'cocos') {
        const passes = new Map();
        for (const f of fields) {
          if (!passes.has(f.i)) {
            const section = document.createElement('details'),
              summary = document.createElement('summary');
            summary.textContent = 'Pass ' + (f.i + 1);
            section.open = !passes.size;
            section.append(summary);
            passes.set(f.i, section);
            host.append(section);
          }
          passes.get(f.i).append(renderField(s, id, f));
        }
      } else host.replaceChildren(...fields.map((f) => renderField(s, id, f)));
    } catch (e) {
      if (current() === s) say('material-status', e.message);
    }
  }
  select.onchange = showFields;
  for (const [button, one] of [
    ['mat-reset', true],
    ['mat-reset-all', false],
  ])
    $(button).onclick = () => {
      const group = one ? select.value : undefined;
      queue(async (s) => {
        await call('reset', { group });
        s.config = await call('config');
        onEdit?.();
        if (s === current()) {
          await refresh();
          say('material-status', '已恢复材质');
        }
      }, 'material-status');
    };
  const storageKey = (s) => 'review.materials.v1/' + s.name + '/' + s.engine;
  async function importConfig(s, config) {
    await call('import', { config });
    s.config = await call('config');
    onEdit?.();
    if (s === current()) {
      await refresh();
      say('material-status', '已载入材质配置');
    }
  }
  action(
    'mat-save',
    async (s) => {
      const config = await call('config');
      localStorage.setItem(storageKey(s), JSON.stringify(config));
      say('material-status', '材质配置已保存到本机');
    },
    'material-status',
  );
  action(
    'mat-load',
    async (s) => {
      const data = localStorage.getItem(storageKey(s));
      if (!data) throw Error('本机尚未保存此试玩的材质配置');
      await importConfig(s, JSON.parse(data));
    },
    'material-status',
  );
  action(
    'mat-export',
    async (s) => exportJSON(title(s) + '-材质.json', await call('config')),
    'material-status',
  );
  $('mat-import').onclick = () => $('mat-file').click();
  fileChange('mat-file', async (s, f) => importConfig(s, JSON.parse(await f.text())), 'material-status');
  for (const id of materialInputs) $(id).disabled = true;
  say('material-status', '请先导入试玩');
  return {
    refresh,
    reset() {
      clearTimeout(refreshTimer);
      ++listVersion;
      ++fieldVersion;
      $('mat-layer').value = 'material';
      $('mat-layer-label').hidden = true;
      for (const id of materialInputs) $(id).disabled = true;
      select.replaceChildren();
      select.title = '';
      $('material-object').replaceChildren();
      $('material-object').title = '';
      $('material-users').replaceChildren();
      $('material-fields').replaceChildren();
      $('material-usage').hidden = true;
      $('material-object-label').hidden = true;
      say('material-info', '');
      say('material-status', '等待试玩载入');
    },
    ready() {
      $('material-refresh').disabled = false;
      if (visible()) refresh();
    },
    selectNode(node) {
      if (!current()) return;
      const old = current().selectedNode;
      current().selectedNode = node?.id;
      current().selectedPath = node?.path;
      if (!node && current().scope === old) current().scope = '';
      if (node && $('mat-layer').value !== 'shader') current().scope = node.id;
      if (visible()) refresh();
    },
  };
}
