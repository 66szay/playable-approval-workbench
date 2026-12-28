// Build controls for one descriptor reported by an HTML Shell compatible playable.

import { createCurveControl } from './curve.js';
const numberTypes = new Set(['number', 'integer', 'range', 'percent']);
const components = {
  vector2: ['x', 'y'],
  vector3: ['x', 'y', 'z'],
  vector4: ['x', 'y', 'z', 'w'],
  size: ['width', 'height'],
  rect: ['x', 'y', 'width', 'height'],
  quat: ['x', 'y', 'z'],
};
const aliases = {
  float: 'number',
  int: 'integer',
  bool: 'boolean',
  vec2: 'vector2',
  vec3: 'vector3',
  vec4: 'vector4',
  text: 'string',
  multiline: 'textarea',
  array: 'list',
};
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
function typeName(type, value) {
  const name = String(type || 'auto').toLowerCase();
  if (name === 'auto') return Array.isArray(value) ? 'list' : typeof value;
  return Object.hasOwn(aliases, name) ? aliases[name] : name;
}
function colorHex(value) {
  if (typeof value !== 'string' || !/^#(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.test(value)) return '';
  const hex = value.slice(1).toLowerCase();
  return (hex.length < 5 ? [...hex].map((c) => c + c).join('') : hex).padEnd(8, 'f');
}
function enumItems(options) {
  return (Array.isArray(options.items) ? options.items : []).map((item) =>
    item && typeof item === 'object' ? item : { value: item, label: String(item) },
  );
}
function validItem(value, type, options = {}) {
  if (!type || type === 'auto')
    return typeof value === 'string' || typeof value === 'boolean' || finite(value);
  const name = typeName(type, value);
  if (numberTypes.has(name)) {
    return (
      finite(value) &&
      (name !== 'integer' || Number.isInteger(value)) &&
      (!finite(options.min) || value >= options.min) &&
      (!finite(options.max) || value <= options.max) &&
      (name !== 'percent' || (value >= 0 && value <= 1))
    );
  }
  if (name === 'string' || name === 'textarea') return typeof value === 'string';
  if (name === 'boolean') return typeof value === 'boolean';
  if (name === 'enum') return enumItems(options).some((item) => item.value === value);
  if (name === 'color') return !!colorHex(value);
  if (Object.hasOwn(components, name)) {
    const parts = typeof value === 'string' ? value.split(',') : value;
    return (
      Array.isArray(parts) &&
      parts.length === components[name].length &&
      parts.every(
        (v) => finite(v) || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))),
      )
    );
  }
  return true;
}
function jsonProblem(value, type, options, current) {
  if (type === 'matrix') {
    if (
      !Array.isArray(value) ||
      !value.every((row) => Array.isArray(row) && row.length === value[0].length)
    ) {
      return '矩阵需要使用各行长度相同的二维数组。';
    }
    for (let y = 0; y < value.length; y++) {
      for (let x = 0; x < value[y].length; x++) {
        if (!validItem(value[y][x], options.columnTypes?.[x] || options.itemType, options.itemOptions)) {
          return '第 ' + (y + 1) + ' 行、第 ' + (x + 1) + ' 列与声明的类型或范围不符。';
        }
      }
    }
  } else if (type === 'list') {
    if (!Array.isArray(value)) return '请输入 JSON 数组，例如 []。';
    if (options.itemType && options.itemType !== 'auto') {
      const index = value.findIndex((v) => !validItem(v, options.itemType, options.itemOptions));
      if (index >= 0) return '第 ' + (index + 1) + ' 项与声明的类型或范围不符。';
    }
  } else if (Array.isArray(current) && !Array.isArray(value)) return '请保留 JSON 数组结构。';
  else if (
    current &&
    typeof current === 'object' &&
    !Array.isArray(current) &&
    (!value || typeof value !== 'object' || Array.isArray(value))
  )
    return '请保留 JSON 对象结构。';
  return '';
}
function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
export const createReviewParamField = (descriptor, currentValue, onCommit) => {
  const label = String(descriptor.label || descriptor.path || '参数');
  const value = currentValue === undefined ? descriptor.default : currentValue;
  const options = descriptor.options || {};
  const type = typeName(descriptor.type, value);
  const row = element('div', 'param-field');
  row.dataset.paramPath = descriptor.path || '';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', label);
  row.hidden = !!descriptor.hidden;
  if (row.hidden) return row;
  const title = element('span', 'param-label', label);
  const controls = element('div', 'param-control');
  const error = element('small', 'param-error');
  error.setAttribute('role', 'status');
  error.hidden = true;
  row.append(title, controls);
  const hint = descriptor.hint || descriptor.description || descriptor.tooltip || options.hint;
  if (hint) row.append(element('small', 'param-hint', hint));
  row.append(error);
  function invalid(control, message) {
    control.setAttribute('aria-invalid', String(Boolean(message)));
    error.textContent = message;
    error.hidden = !message;
  }
  function control(tag, kind, name = label, parent = controls) {
    const el = element(tag, 'param-input');
    if (kind) el.type = kind;
    el.setAttribute('aria-label', name);
    el.disabled = !!descriptor.readonly;
    parent.append(el);
    return el;
  }
  function commit(next, phase = 'change') {
    if (!descriptor.readonly) onCommit(next, phase);
  }

  if (type === 'curve') {
    createCurveControl(controls, descriptor, value, commit, invalid);
  } else if (type === 'enum') {
    const items = enumItems(options);
    const index = items.findIndex((item) => item.value === value);
    if (options.control === 'tab' && items.length) {
      controls.classList.add('param-tabs');
      const buttons = items.map((item, i) => {
        const tab = control('button', 'button', label + ' · ' + String(item.label ?? item.value));
        tab.textContent = String(item.label ?? item.value);
        tab.setAttribute('aria-pressed', String(i === index));
        tab.addEventListener('click', () => {
          buttons.forEach((button, n) => button.setAttribute('aria-pressed', String(n === i)));
          commit(item.value);
        });
        return tab;
      });
    } else {
      const select = control('select');
      for (const item of items) select.append(element('option', '', String(item.label ?? item.value)));
      select.selectedIndex = index;
      if (!items.length) {
        select.add(new Option('未声明枚举选项'));
        select.disabled = true;
      }
      select.addEventListener('change', () => {
        if (select.selectedIndex >= 0 && items[select.selectedIndex])
          commit(items[select.selectedIndex].value);
      });
    }
  } else if (numberTypes.has(type)) {
    const integer = type === 'integer';
    const percent = type === 'percent';
    const bounded = finite(options.min) && finite(options.max) && options.max > options.min;
    const slider =
      options.control === 'slider' ||
      (options.control !== 'input' && (bounded || type === 'range' || percent));
    const scale = percent ? 100 : 1;
    const min = Math.max(
      percent ? 0 : -Infinity,
      finite(options.min) ? options.min : slider || percent ? 0 : -Infinity,
    );
    const max = Math.max(
      min,
      Math.min(
        percent ? 1 : Infinity,
        finite(options.max) ? options.max : percent ? 1 : slider ? 100 : Infinity,
      ),
    );
    const declaredStep = finite(options.step) && options.step > 0 ? options.step : 0;
    // Adding a slider to bounded numbers must not quantize hand-entered decimals.
    const step = integer
      ? Math.max(1, Math.round(declaredStep))
      : declaredStep || (percent ? 0.01 : type === 'range' ? 0.1 : 0);
    const display = (x) => Number((x * scale).toPrecision(14));
    const range = slider ? control('input', 'range', label + '滑条') : null;
    const number = control('input', 'number');
    if (range) controls.classList.add('param-slider');
    for (const input of [number, range].filter(Boolean)) {
      if (Number.isFinite(min)) input.min = String(display(min));
      if (Number.isFinite(max)) input.max = String(display(max));
      input.step = step ? String(display(step)) : 'any';
      if (finite(value)) input.value = String(display(value));
    }
    const unit = percent ? '%' : descriptor.unit || options.unit || '';
    if (unit) controls.append(element('span', 'param-unit', unit));
    if (Number.isFinite(min) || Number.isFinite(max)) {
      const limits = [
        Number.isFinite(min) ? display(min) : '不限',
        Number.isFinite(max) ? display(max) : '不限',
      ];
      number.title = '范围 ' + limits.join(' ～ ') + unit + (step ? ' · 步长 ' + display(step) : '');
      if (range) range.title = number.title;
    }
    function fill() {
      if (range)
        range.style.setProperty(
          '--progress',
          (max > min ? (100 * (range.valueAsNumber / scale - min)) / (max - min) : 0) + '%',
        );
    }
    fill();
    function read(input, phase) {
      if (!Number.isFinite(input.valueAsNumber)) return invalid(input, '请输入有效数字。');
      let next = input.valueAsNumber / scale;
      if (step) {
        const base = Number.isFinite(min) ? min : 0;
        next = base + Math.round((next - base) / step) * step;
      }
      next = Number(Math.max(min, Math.min(max, integer ? Math.round(next) : next)).toPrecision(14));
      invalid(number, '');
      number.value = String(display(next));
      if (range) {
        range.value = number.value;
        fill();
      }
      commit(next, phase);
    }
    number.addEventListener('change', () => read(number, 'change'));
    if (range)
      for (const phase of ['input', 'change']) range.addEventListener(phase, () => read(range, phase));
  } else if (type === 'boolean') {
    const input = control('input', 'checkbox');
    input.checked = value === true;
    input.addEventListener('change', () => commit(input.checked));
  } else if (type === 'color') {
    const hex = colorHex(value) || '000000ff';
    const swatch = control('input', 'color');
    const alphaLabel = element('label', 'param-component', 'A');
    controls.append(alphaLabel);
    const alpha = control('input', 'number', label + ' · A (0–255)', alphaLabel);
    alpha.min = '0';
    alpha.max = '255';
    alpha.step = '1';
    alpha.value = String(parseInt(hex.slice(6), 16));
    swatch.value = '#' + hex.slice(0, 6);
    function read(phase) {
      if (!alpha.validity.valid || !Number.isInteger(alpha.valueAsNumber))
        return invalid(alpha, '透明度须为 0～255 的整数。');
      invalid(alpha, '');
      commit(swatch.value + alpha.valueAsNumber.toString(16).padStart(2, '0'), phase);
    }
    for (const phase of ['input', 'change']) swatch.addEventListener(phase, () => read(phase));
    alpha.addEventListener('change', () => read('change'));
  } else if (Object.hasOwn(components, type)) {
    const keys = components[type];
    const object = value && typeof value === 'object' && !Array.isArray(value);
    const parts = Array.isArray(value)
      ? value
      : object
        ? keys.map((k) => value[k])
        : String(value ?? '').split(',');
    const inputs = keys.map((key, i) => {
      const caption =
        key === 'width' ? 'W' : key === 'height' ? 'H' : key.toUpperCase() + (type === 'quat' ? '°' : '');
      const wrap = element('label', 'param-component', caption);
      controls.append(wrap);
      const input = control('input', 'number', label + ' · ' + caption, wrap);
      input.step = finite(options.step) && options.step > 0 ? options.step : 'any';
      if (finite(options.min)) input.min = options.min;
      if (finite(options.max)) input.max = options.max;
      input.value = parts[i] ?? '';
      return input;
    });
    for (const input of inputs)
      input.addEventListener('change', () => {
        const bad = inputs.find((el) => !finite(el.valueAsNumber) || !el.validity.valid);
        for (const el of inputs) el.removeAttribute('aria-invalid');
        if (bad) return invalid(bad, '请为各分量填写范围内的有效数字。');
        invalid(input, '');
        const next = inputs.map((el) => el.valueAsNumber);
        commit(
          Array.isArray(value)
            ? next
            : object
              ? { ...value, ...Object.fromEntries(keys.map((k, i) => [k, next[i]])) }
              : next.join(','),
        );
      });
  } else if (type === 'string' || type === 'textarea') {
    const input = type === 'textarea' ? control('textarea') : control('input', 'text');
    input.value = value ?? '';
    input.addEventListener('change', () => commit(input.value));
  } else {
    const input = control('textarea');
    input.classList.add('param-json');
    input.spellcheck = false;
    input.rows = 4;
    input.value = JSON.stringify(value ?? (type === 'list' || type === 'matrix' ? [] : null), null, 2);
    if (type === 'matrix' && Array.isArray(options.headers) && options.headers.length) {
      controls.append(element('small', 'param-hint', '列名：' + options.headers.join('、')));
    }
    input.addEventListener('change', () => {
      let parsed;
      try {
        parsed = JSON.parse(input.value);
      } catch {
        return invalid(input, 'JSON 格式有误，请检查括号、引号和逗号。');
      }
      const problem = jsonProblem(parsed, type, options, value);
      invalid(input, problem);
      if (!problem) commit(parsed);
    });
  }
  return row;
};
