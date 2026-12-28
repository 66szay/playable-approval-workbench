import { el, box, toggle, field, short, shown } from './elements.js';
import { createReviewParamField } from '../parameters/fields.js';

function editor(field) {
  const { type, options = {}, value } = field;
  let control = el('input'),
    get = () => control.value;
  if (['number', 'integer', 'float', 'int', 'range', 'percent'].includes(type)) {
    control.type = 'number';
    control.step = options.step ?? (['integer', 'int'].includes(type) ? 1 : 'any');
    if (options.min != null) control.min = options.min;
    if (options.max != null) control.max = options.max;
    control.value = value ?? field.default ?? '';
    get = () => {
      if (control.value === '' || !control.checkValidity())
        throw Error('请核对 ' + field.path + ' 的数值范围与步长');
      return control.valueAsNumber;
    };
  } else if (['bool', 'boolean', 'enum'].includes(type)) {
    control = el('select');
    const values = [];
    for (const item of type === 'enum' ? options.items || [] : [true, false]) {
      const entry = item && typeof item === 'object' ? item.value : item;
      const option = new Option(item?.label ?? String(entry), String(values.length));
      option.selected = Object.is(value, entry);
      values.push(entry);
      control.append(option);
    }
    get = () => values[control.selectedIndex];
  } else if (type === 'curve') {
    let draft = value ?? field.default ?? [];
    control = createReviewParamField(field, draft, (next) => { draft = next; });
    get = () => {
      if (control.querySelector('[aria-invalid="true"]')) throw Error('请检查曲线数据 · ' + field.path);
      return draft;
    };
  } else if (['list', 'array', 'matrix'].includes(type) || typeof value === 'object') {
    control.value = JSON.stringify(value);
    get = () => {
      try {
        return JSON.parse(control.value);
      } catch {
        throw Error('请填写有效 JSON · ' + field.path);
      }
    };
  } else control.value = value ?? '';
  control.setAttribute('aria-label', '设置 ' + field.path);
  return { control, get };
}

export function planEditor({ ui, snapshot, submit }) {
  const { open, btn } = ui;
  const title = field('导出名称', '试玩候选');
  const choices = snapshot.packages.map((p) => ({
    id: p.id,
    ...toggle(p.name + (p.base ? ' · 基准' : '') + '　' + short(p.hash), true),
  }));
  const include = toggle('同步基准包已修改的参数（' + Object.keys(snapshot.changes).length + ' 项）', true);
  const types = snapshot.parameters.filter(
    (f) => !f.hidden && !f.readonly && (!f.target?.injector || f.target.injector === 'head-script'),
  );
  const list = box('co-fields'),
    variants = [];
  let number = 0;
  function addVariant() {
    if (variants.length >= 24) throw Error('最多设置 24 个方案');
    const fields = box('co-fields'),
      rows = [];
    const suffix = field('版本后缀', number ? '方案' + (number + 1) : '');
    suffix.control.placeholder = '可选，如 Easy-30';
    function addField() {
      const select = el('select');
      select.setAttribute('aria-label', '目标参数');
      for (const f of types) select.append(new Option((f.label || f.path) + ' · ' + f.path, f.path));
      const defaultField = types.find((f) => !rows.some((r) => r.select.value === f.path));
      if (!defaultField) throw Error('没有更多可用参数');
      select.value = defaultField.path;
      const row = box('co-field', select);
      const line = { select };
      rows.push(line);
      const remove = btn(
        '移除',
        () => {
          rows.splice(rows.indexOf(line), 1);
          row.remove();
        },
        'co-link',
      );
      select.onchange = () => {
        const f = types[select.selectedIndex];
        const edit = editor(f);
        line.value = edit.get;
        edit.control.title = '当前值 ' + shown(f.value);
        row.replaceChildren(select, edit.control, remove);
      };
      select.onchange();
      fields.append(row);
    }
    const variant = { rows, name: suffix.control };
    const controls = box('co-actions');
    const card = box('co-card', suffix.label, fields, controls);
    if (types.length) controls.append(btn('＋ 添加参数', addField, 'co-link'));
    controls.append(
      btn(
        '移除方案',
        () => {
          if (variants.length === 1) throw Error('至少保留一个方案');
          variants.splice(variants.indexOf(variant), 1);
          card.remove();
        },
        'co-plain',
      ),
    );
    variants.push(variant);
    list.append(card);
    number++;
    return card;
  }
  addVariant();
  async function review() {
    const packageIds = choices.filter((x) => x.control.checked).map((x) => x.id);
    const plans = variants.map(({ name, rows }) => {
      const values = Object.create(null);
      for (const row of rows) {
        if (Object.hasOwn(values, row.select.value)) throw Error('同一方案不能重复设置 ' + row.select.value);
        values[row.select.value] = row.value();
      }
      const suffix = name.value.trim();
      return { ...(suffix ? { name: suffix } : {}), overrides: values };
    });
    await submit({
      snapshotId: snapshot.id,
      packageIds,
      name: title.control.value,
      includeChanges: include.control.checked,
      variants: plans,
    });
  }
  const intro = el('p', '各包保留自己的素材、布局和材质。多个方案分别从同一份工作副本生成。', 'co-muted');
  const summary = box('co-card', el('strong', '目标包'), ...choices.map((c) => c.label), include.label);
  open(
    '批量生成候选包',
    [
      intro,
      title.label,
      summary,
      el('h3', '参数方案'),
      list,
      btn('＋ 增加一组参数', () => addVariant().scrollIntoView({ block: 'nearest' }), 'co-link'),
      el('small', '每份候选都会重开检查。无修改时仅做启动检查，正式通过仍需逐包验收。'),
    ],
    [btn('取消', ui.close), btn('预检并查看差异', review, 'accent')],
  );
}
