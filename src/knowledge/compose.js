import { fileKind } from './manifest.js';
import { button, showPreview, tag } from './preview.js';

// This editor stores only layer geometry and existing references. Imported
// pixels, source scene records and prior approval metadata are left untouched.
export function compositionEditor(body, lib, ids, original) {
  const items = ids.map((id) => lib.entries.get(id));
  const image = (e) => e?.file && fileKind(lib.files.get(e.file).path) === 'image';
  const images = items.every(image);
  const pictures = items.every((e) => image(e) || e?.preview?.type === 'spine');
  const layouts =
    pictures && items.length <= 64 && items.filter((e) => e.preview?.type === 'spine').length <= 5;
  const sequence = images && items.length <= 240;
  if (items.length < 2 || (!layouts && !sequence)) return;
  const chooser = tag('label', '', '组合方式');
  const mode = tag('select');
  mode.id = 'kb-composition-mode';
  mode.add(new Option('组件集合 · 保留各自原件', 'group'));
  if (layouts) mode.add(new Option('界面布局 · 可拖动图层', 'layout'));
  if (sequence) mode.add(new Option('帧序列 · 按选中顺序播放', 'clip'));
  const previous = original?.preview;
  mode.value = previous?.type || 'group';
  chooser.append(mode);
  const tools = tag('div', 'kb-composition-tools'),
    mount = tag('div', 'kb-compose-preview');
  body.append(chooser, tools, mount);
  let dispose = null,
    version = 0;
  const state = previous?.type === 'layout' ? structuredClone(previous) : null;
  const bounds = state?.area.slice(2) || [720, 1280];
  const data =
    state?.layers ||
    items.map((e, i) => {
      const cols = Math.ceil(Math.sqrt(items.length)),
        rows = Math.ceil(items.length / cols);
      const w = bounds[0] / cols,
        h = bounds[1] / rows,
        size = Math.round(Math.min(w, h) * 0.83);
      return {
        name: e.title,
        file: e.file,
        ...(image(e) ? {} : { skeleton: e.id }),
        x: Math.round(w * ((i % cols) + 0.5) - size / 2),
        y: Math.round(h * (Math.floor(i / cols) + 0.5) - size / 2),
        w: size,
        h: size,
        opacity: 1,
        angle: 0,
      };
    });
  let active = 0,
    fps = previous?.fps || 24,
    first = !state;
  const fields = new Map();
  const layerPicker = tag('select');
  layerPicker.id = 'kb-layer-choice';
  layerPicker.setAttribute('aria-label', '选择图层');
  function list() {
    layerPicker.replaceChildren(...data.map((l, i) => new Option('图层 ' + (i + 1) + ' · ' + l.name, i)));
    layerPicker.value = String(active);
  }
  function number(container, name, key, value, min, max, change) {
    const label = tag('label', '', name),
      n = tag('input');
    n.type = 'number';
    n.min = min;
    n.max = max;
    n.value = value;
    n.id = 'kb-layer-' + key;
    n.onchange = () => {
      const v = Math.max(min, Math.min(max, Math.round(Number(n.value) || 0)));
      n.value = v;
      change(v);
    };
    label.append(n);
    container.append(label);
    return n;
  }
  function resize(index) {
    const l = data[index],
      element = mount.querySelectorAll('.kb-layer')[index];
    if (!element) return;
    const [w, h] = bounds;
    element.style.left = (l.x / w) * 100 + '%';
    element.style.top = (l.y / h) * 100 + '%';
    element.style.width = (l.w / w) * 100 + '%';
    element.style.height = (l.h / h) * 100 + '%';
    element.style.opacity = String(l.opacity);
    element.style.transform = 'rotate(' + l.angle + 'deg)';
  }
  function focus(i) {
    active = i;
    layerPicker.value = String(i);
    mount.querySelectorAll('.kb-layer').forEach((el, k) => (el.dataset.active = String(i === k)));
    for (const [k, n] of fields) n.value = k === 'opacity' ? Math.round(data[i].opacity * 100) : data[i][k];
  }
  function makePreview() {
    if (mode.value === 'layout')
      return {
        type: 'layout',
        layers: structuredClone(data),
        area: [0, 0, ...bounds],
        fidelity: '本机组合布局 · 坐标为设计像素。请在实际项目中复核适配和交互。',
      };
    if (mode.value === 'clip')
      return {
        type: 'clip',
        fps,
        duration: items.length / fps,
        speed: 1,
        wrap_mode: 0,
        tracks: [
          {
            target: '帧序列',
            property: 'spriteFrame',
            type: 'sequence',
            channels: [{ _times: items.map((e, i) => i / fps) }],
            frames: items.map((e) => ({ file: e.file })),
          },
        ],
        fidelity: '本机组合帧序列 · ' + fps + ' fps · ' + items.length + ' 帧',
      };
    return undefined;
  }
  function draw() {
    dispose?.();
    dispose = null;
    const ticket = ++version;
    mount.replaceChildren();
    const preview = makePreview();
    mount.hidden = !preview;
    if (!preview) return;
    dispose = showPreview(
      mount,
      lib,
      { preview },
      {
        compact: true,
        onReady() {
          if (version !== ticket || mode.value !== 'layout') return;
          const box = mount.querySelector('.kb-composite');
          box.querySelectorAll('.kb-layer').forEach((el, i) => {
            const img = el.querySelector('img');
            if (first && img?.naturalHeight) {
              const l = data[i],
                aspect = img.naturalWidth / img.naturalHeight;
              const w = Math.max(1, Math.round(Math.min(l.w, l.h * aspect)));
              const h = Math.max(1, Math.round(w / aspect));
              l.x += Math.round((l.w - w) / 2);
              l.y += Math.round((l.h - h) / 2);
              l.w = w;
              l.h = h;
              resize(i);
            }
            el.onpointerdown = (event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              el.setPointerCapture(event.pointerId);
              focus(i);
              const rect = box.getBoundingClientRect();
              const { x, y } = data[i];
              el.onpointermove = (move) => {
                if (!el.hasPointerCapture(move.pointerId)) return;
                const dx = ((move.clientX - event.clientX) * bounds[0]) / Math.max(rect.width, 1);
                const dy = ((move.clientY - event.clientY) * bounds[1]) / Math.max(rect.height, 1);
                const l = data[i];
                l.x = Math.round(Math.min(bounds[0] - 1, Math.max(1 - l.w, x + dx)));
                l.y = Math.round(Math.min(bounds[1] - 1, Math.max(1 - l.h, y + dy)));
                resize(i);
                focus(i);
              };
              el.onlostpointercapture = () => {
                el.onpointermove = null;
              };
            };
          });
          focus(active);
          first = false;
        },
      },
    );
  }
  function move(delta) {
    const index = active + delta;
    if (index < 0 || index >= data.length) return;
    const [row] = data.splice(active, 1);
    data.splice(index, 0, row);
    active = index;
    list();
    focus(index);
    draw();
  }
  mode.onchange = () => {
    tools.replaceChildren();
    fields.clear();
    if (mode.value === 'layout') {
      const size = tag('div', 'kb-layer-fields'),
        row = tag('div', 'kb-layer-order'),
        form = tag('div', 'kb-layer-fields');
      for (let axis = 0; axis < 2; axis++)
        number(size, axis ? '画布高' : '画布宽', axis ? 'height' : 'width', bounds[axis], 32, 8192, (v) => {
          const ratio = v / bounds[axis];
          for (const l of data) {
            const p = axis ? 'y' : 'x',
              s = axis ? 'h' : 'w';
            l[p] = Math.round(l[p] * ratio);
            l[s] = Math.max(1, Math.round(l[s] * ratio));
          }
          bounds[axis] = v;
          focus(active);
          draw();
        });
      row.append(
        layerPicker,
        button('下移', () => move(-1)),
        button('上移', () => move(1)),
      );
      layerPicker.onchange = () => focus(Number(layerPicker.value));
      list();
      for (const [key, name, min, max] of [
        ['x', 'X', -8192, 8192],
        ['y', 'Y', -8192, 8192],
        ['w', '宽', 1, 8192],
        ['h', '高', 1, 8192],
        ['angle', '角度', -360, 360],
        ['opacity', '不透明度 %', 0, 100],
      ]) {
        fields.set(
          key,
          number(form, name, key, 0, min, max, (v) => {
            data[active][key] = key === 'opacity' ? v / 100 : v;
            resize(active);
          }),
        );
      }
      tools.append(size, row, form, tag('p', '', '拖动图层调整位置。序号靠后的图层显示在上方。'));
      focus(active);
    }
    if (mode.value === 'clip') {
      number(tools, '帧率 · 每秒帧数', 'fps', fps, 1, 120, (v) => {
        fps = v;
        draw();
      });
      tools.append(
        tag('p', '', items.length + ' 帧 · 从「' + items[0].title + '」到「' + items.at(-1).title + '」'),
      );
    }
    draw();
  };
  mode.onchange();
  body.closest('dialog').addEventListener(
    'close',
    () => {
      version++;
      dispose?.();
      mount.replaceChildren();
    },
    { once: true },
  );
  return () => ({
    preview: makePreview(),
    manualGroup: true,
    summary:
      mode.value === 'layout'
        ? '本机建立的界面布局'
        : mode.value === 'clip'
          ? items.length + ' 帧 · ' + fps + ' fps · 本机组合帧序列'
          : '本机建立的组件集合',
  });
}
