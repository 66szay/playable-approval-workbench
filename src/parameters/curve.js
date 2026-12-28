import { curveLimits, curvePath, curveProblem, insertion, plotRange, sortedKeys, validCurve } from './curve-model.js';

const clamp = (n, [min, max]) => Math.max(min, Math.min(max, n));
const svgNS = 'http://www.w3.org/2000/svg';
const left = 53, top = 16, width = 256, height = 120;
const scale = ([a, b], start, span) => (v) => start + ((v - a) / (b - a)) * span;
const unscale = ([a, b], t) => a + (b - a) * t;
const rounded = (n) => Number(n.toPrecision(7));
const label = (n) => String(Number(n.toPrecision(4)));

// Keep all state local to this field. A history suggestion or a candidate plan must never edit the live game.
export function createCurveControl(host, descriptor, value, commit, invalid) {
  const { options = {}, readonly } = descriptor;
  const limits = curveLimits(options);
  const reference = sortedKeys(validCurve(descriptor.default) ? descriptor.default : validCurve(value) ? value : []);
  const normalized = !!options.normalized;
  const presets = normalized && options.fixedEnds && options.interpolation === 'cosine' &&
    reference.length === 3 && reference[0].time === 0 && reference[0].value === 0 &&
    reference[1].value === 1 && reference[2].time === 1 && reference[2].value === 0 &&
    reference.every((key) => Object.keys(key).length === 2);
  const unit = normalized ? 100 : 1;
  let keys = validCurve(value) ? sortedKeys(value) : [];
  let selected = keys.length > 2 ? 1 : keys.length - 1;
  let range, drag = null;
  const fixed = (i) => options.fixedEnds && keys.length >= 2 && (i === 0 || i === keys.length - 1);
  const paths = [
    reference,
    [{ time: 0, value: 0 }, { time: .25, value: 1 }, { time: 1, value: 0 }],
    [{ time: 0, value: 0 }, { time: .26, value: 1 }, { time: .54, value: 0 },
      { time: .77, value: .55 }, { time: 1, value: 0 }],
  ];
  host.classList.add('curve-control');
  host.innerHTML = `
    <div class="curve-presets">
      <button type="button">默认单跳</button><button type="button">快起慢落</button><button type="button">双跳</button>
    </div>
    <svg class="curve-chart" viewBox="0 0 338 163" role="group" aria-label="关键帧曲线">
      <g class="curve-grid"><path d="M53 16H309M53 76H309M53 136H309M53 16V136M117 16V136M181 16V136M245 16V136M309 16V136"/></g>
      <g class="curve-axis" text-anchor="end"><text x="46" y="20"/><text x="46" y="80"/><text x="46" y="140"/></g>
      <g class="curve-axis" text-anchor="middle"><text x="53" y="155"/><text x="181" y="155"/><text x="309" y="155"/></g>
      <svg x="53" y="16" width="256" height="120" viewBox="53 16 256 120" overflow="hidden">
        <path class="curve-area"/><path class="curve-ref"/><path class="curve-line"/>
      </svg>
      <g class="curve-keys"></g>
      <text class="curve-axis curve-empty" x="181" y="80" text-anchor="middle">暂无关键帧</text>
    </svg>
    <div class="curve-legend"><span>当前曲线</span><span class="curve-original"></span><small></small></div>
    <div class="curve-values">
      <label><span></span><input data-curve-time type="number" step="any"></label>
      <label><span></span><input data-curve-value type="number" step="any"></label>
      <button type="button" data-add>加点</button><button type="button" data-remove>删点</button>
    </div>
    <div class="curve-tools"><small></small><button type="button" data-raw aria-expanded="false">JSON</button></div>
    <textarea class="param-input param-json" rows="6" spellcheck="false" aria-label="曲线关键帧 JSON" hidden></textarea>`;
  const get = (s) => host.querySelector(s);
  const chart = get('.curve-chart'), dots = get('.curve-keys'), raw = get('textarea');
  const time = get('[data-curve-time]'), amount = get('[data-curve-value]');
  const add = get('[data-add]'), remove = get('[data-remove]');
  const fields = [time, amount];
  const names = presets ? ['进度 %', '高度 %'] : normalized ? ['时间 %', '值 %'] : ['时间', '值'];
  fields.forEach((input, i) => {
    input.previousElementSibling.textContent = names[i];
    input.setAttribute('aria-label', '关键帧' + names[i]);
  });
  get('.curve-presets').hidden = !presets;
  const buttons = [...host.querySelectorAll('.curve-presets button')];
  get('.curve-original').textContent = validCurve(descriptor.default) ? '默认参考' : '原始参考';
  get('.curve-original').hidden = !reference.length;
  const duration = Number.isFinite(options.duration) ? options.duration + ' 秒' : '';
  get('.curve-tools small').textContent = readonly ? '只读' : '拖动调节 · 双击加点';
  raw.disabled = !!readonly;
  function toggleRaw(open) {
    raw.hidden = !open;
    get('[data-raw]').setAttribute('aria-expanded', String(open));
    if (open) raw.value = JSON.stringify(keys, null, 2);
    else invalid(raw, '');
  }
  get('[data-raw]').onclick = () => toggleRaw(raw.hidden);

  function draw() {
    if (!drag) range = plotRange(keys, reference, limits);
    const x = scale(range.time, left, width), y = scale(range.value, top + height, -height);
    const axis = (n) => normalized ? label(n * 100) + '%' : label(n);
    const ticks = [1, .5, 0].map((v) => unscale(range.value, v))
      .concat([0, .5, 1].map((v) => unscale(range.time, v)));
    chart.querySelectorAll('g.curve-axis text').forEach((el, i) => {
      const text = axis(ticks[i]);
      el.textContent = text;
      if (text.length > 6) {
        el.setAttribute('textLength', 42);
        el.setAttribute('lengthAdjust', 'spacingAndGlyphs');
      } else el.removeAttribute('textLength');
    });
    const line = curvePath(keys, options.interpolation, x, y);
    get('.curve-line').setAttribute('d', line);
    get('.curve-area').setAttribute('d', !line ? '' :
      line + 'V' + (top + height) + 'H' + x(keys[0].time) + 'Z');
    get('.curve-ref').setAttribute('d', curvePath(reference, options.interpolation, x, y));
    get('.curve-empty').style.display = keys.length ? 'none' : '';
    get('.curve-legend small').textContent = duration || keys.length + ' 个点';
    // Reuse circles during drags so focus and pointer capture stay on the same element.
    while (dots.childElementCount > keys.length) dots.lastChild.remove();
    keys.forEach((key, i) => {
      let dot = dots.children[i];
      if (!dot) {
        dot = document.createElementNS(svgNS, 'circle');
        dot.dataset.index = String(i);
        dots.append(dot);
      }
      dot.setAttribute('cx', x(key.time));
      dot.setAttribute('cy', y(key.value));
      dot.setAttribute('r', i === selected ? 6 : 4.8);
      dot.classList.toggle('selected', i === selected);
      dot.classList.toggle('fixed', !!(readonly || fixed(i)));
    });
    const key = keys[selected];
    time.disabled = amount.disabled = remove.disabled = !!readonly || !key || !!fixed(selected);
    add.disabled = !!readonly;
    time.value = key ? (normalized ? rounded(key.time * unit) : key.time) : '';
    amount.value = key ? (normalized ? rounded(key.value * unit) : key.value) : '';
    if (presets) buttons.forEach((button, i) => {
      button.disabled = !!readonly;
      button.setAttribute('aria-pressed', String(JSON.stringify(keys) === JSON.stringify(paths[i])));
    });
  }
  function send(phase = 'change') {
    draw();
    invalid(raw, '');
    if (!raw.hidden) raw.value = JSON.stringify(keys, null, 2);
    commit(keys.map((k) => ({ ...k })), phase);
  }
  draw();
  if (!validCurve(value) && value != null) {
    toggleRaw(true);
    raw.value = JSON.stringify(value, null, 2);
    invalid(raw, '请输入包含 time 和 value 数值的关键帧数组。');
  }
  if (readonly) return;

  function edit(t, v, phase) {
    if (!keys[selected] || fixed(selected)) return;
    const key = keys[selected];
    const lo = keys[selected - 1]?.time ?? -Infinity;
    const hi = keys[selected + 1]?.time ?? Infinity;
    const next = clamp(t, limits.time);
    if (next > lo && next < hi) key.time = next;
    key.value = clamp(v, limits.value);
    send(phase);
  }
  function insert(key) {
    if (keys.some((k) => k.time === key.time)) return;
    if (options.fixedEnds && keys.length >= 2 &&
        (key.time < keys[0].time || key.time > keys.at(-1).time)) return;
    keys.push(key);
    keys.sort((a, b) => a.time - b.time);
    selected = keys.indexOf(key);
    send();
  }
  add.onclick = () => insert(insertion(keys, selected, limits));
  remove.onclick = () => {
    if (selected < 0 || fixed(selected)) return;
    keys.splice(selected, 1);
    selected = Math.min(selected, keys.length - 1);
    send();
  };
  buttons.forEach((button, i) => button.onclick = () => {
    keys = sortedKeys(paths[i]);
    selected = keys.length > 2 ? 1 : keys.length - 1;
    send();
  });
  time.onchange = amount.onchange = (event) => {
    if (!fields.every((input) => Number.isFinite(input.valueAsNumber))) return draw();
    const key = keys[selected];
    if (key) edit(event.target === time ? time.valueAsNumber / unit : key.time,
      event.target === amount ? amount.valueAsNumber / unit : key.value, 'change');
  };
  raw.onchange = () => {
    let data;
    try {
      data = JSON.parse(raw.value);
    } catch {
      return invalid(raw, 'JSON 格式有误，请检查括号、引号和逗号。');
    }
    if (!validCurve(data)) return invalid(raw, '每个关键帧都需要有效的 time 和 value 数值。');
    const next = sortedKeys(data);
    const problem = curveProblem(next, limits, options.fixedEnds ? keys : null);
    if (problem) return invalid(raw, problem);
    keys = next;
    selected = keys.length > 2 ? 1 : keys.length - 1;
    send();
  };
  function point(event) {
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(chart.getScreenCTM().inverse());
    const t = clamp((p.x - left) / width, [0, 1]);
    const v = clamp(1 - (p.y - top) / height, [0, 1]);
    return { time: clamp(rounded(unscale(range.time, t)), limits.time),
      value: clamp(rounded(unscale(range.value, v)), limits.value) };
  }
  chart.ondblclick = (e) => {
    if (!e.target.closest('circle')) insert(point(e));
  };
  chart.onpointerdown = (e) => {
    if (drag || e.button !== 0 || !e.target.matches('circle[data-index]')) return;
    selected = Number(e.target.dataset.index);
    draw();
    if (fixed(selected)) return;
    drag = { id: e.pointerId, before: keys[selected], moved: false };
    keys[selected] = { ...drag.before };
    chart.setPointerCapture(e.pointerId);
  };
  chart.onpointermove = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    drag.moved = true;
    const p = point(e);
    edit(p.time, p.value, 'input');
  };
  function finish(e) {
    if (!drag || drag.id !== e.pointerId) return;
    if (e.type === 'pointercancel') keys[selected] = drag.before;
    const { moved } = drag;
    drag = null;
    if (moved) send();
  }
  chart.onpointerup = chart.onpointercancel = chart.onlostpointercapture = finish;
}
