import { fileKind, mediaType, nameOf, bytesLabel, extOf } from './manifest.js';
import { createSpine } from './spine-player.js';
import { createParameterPlayer } from './parameter-player.js';
import { createModel } from './model.js';
import { paper } from './document.js';

export function tag(type, klass, value) {
  const n = document.createElement(type);
  if (klass) n.className = klass;
  if (value != null) n.textContent = value;
  return n;
}
export function button(caption, action, cls) {
  const n = tag('button', cls, caption);
  n.type = 'button';
  n.onclick = action;
  return n;
}
const plain = (path) =>
  /^(md|json|js|ts|html?|txt|mtl|atlas|effect|frag|vert|prefab|anim|scene|css|cs|csv|xml|mjs|py|lua|shader|yaml|meta|yml|cjs)$/i.test(
    extOf(path),
  );
export const motion = (e) =>
  ['clip', 'particle', 'spine'].includes(e.preview?.type) ||
  e.kind === 'video' ||
  (e.preview?.type === 'layout' && e.preview.layers.some((l) => l.skeleton || l.spin));
export const previewKind = (lib, item) =>
  item.preview?.type || (item.file ? fileKind(lib.files.get(item.file).path) : 'group');

function lifecycle(lib) {
  let active = true;
  const release = [];
  const urls = new Map();
  const clean = (fn) => (active ? release.push(fn) : fn());
  async function url(id) {
    if (!id || !lib.files.has(id)) throw Error('缺少预览所需文件');
    if (urls.has(id)) return urls.get(id);
    const data = await lib.data(id);
    if (!active) throw Error('预览已关闭');
    if (urls.has(id)) return urls.get(id);
    const u = URL.createObjectURL(new Blob([data], { type: mediaType(lib.files.get(id).path) }));
    urls.set(id, u);
    clean(() => URL.revokeObjectURL(u));
    return u;
  }
  return {
    lib,
    url,
    clean,
    get active() {
      return active;
    },
    dispose() {
      active = false;
      for (const fn of release.reverse())
        try {
          fn();
        } catch {}
      release.length = 0;
      urls.clear();
    },
  };
}

async function animation(scope, canvas, item, inLayout = false) {
  const p = item.preview;
  let engine;
  if (p.type === 'spine') {
    if (!['3.8', '4.2'].includes(p.version)) throw Error('未内置此版本的 Spine 运行库 · ' + p.version);
    const [raw, atlas, pages] = await Promise.all([
      scope.url(item.file),
      scope.url(p.atlas),
      Promise.all(p.pages.map(async (page) => ({ name: page.name, url: await scope.url(page.file) }))),
    ]);
    engine = await createSpine(canvas, {
      inLayout,
      version: p.version,
      spine: { format: p.format || 'json', export_version: p.exportVersion },
      file: { url: raw },
      atlas_url: atlas,
      pages,
    });
  } else {
    // Only local, verified blobs may enter the renderer. Discard URLs from
    // imported JSON, including those in nested sprite-frame sequences.
    const data = structuredClone(p);
    data.kind = p.type;
    const textures =
      data.kind === 'clip'
        ? data.tracks.flatMap((t) => t.frames || []).filter(Boolean)
        : data.emitters.map((e) => e.texture);
    await Promise.all(
      textures.map(async (r) => {
        r.url = await scope.url(r.file);
      }),
    );
    if (!Number.isFinite(data.duration) || data.duration < 0 || data.duration > 3600)
      throw Error('动效时长超出预览范围');
    engine = await createParameterPlayer(canvas, data);
  }
  scope.clean(() => engine.dispose());
  return engine;
}

async function composition(scope, stage, item) {
  const {
    layers,
    area: [x, y, w, h],
  } = item.preview;
  const frame = tag('div', 'kb-composite');
  stage.append(frame);
  const resize = () => {
    const factor = Math.min(stage.clientWidth / w, stage.clientHeight / h) * 0.97;
    frame.style.width = w * factor + 'px';
    frame.style.height = h * factor + 'px';
    frame.style.setProperty('--kb-scale', factor);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  scope.clean(() => observer.disconnect());
  resize();
  const animated = [];
  let duration = 0;
  const descriptions = [];
  for (const l of layers) {
    const el = tag('div', 'kb-layer');
    el.title = l.name || '';
    Object.assign(el.style, {
      left: (100 * (l.x - x)) / w + '%',
      top: (100 * (l.y - y)) / h + '%',
      width: (100 * l.w) / w + '%',
      height: (100 * l.h) / h + '%',
      opacity: String(Math.min(1, Math.max(0, Number(l.opacity ?? 1)))),
      transform: 'rotate(' + (Number(l.angle) || 0) + 'deg)',
    });
    frame.append(el);
    if (l.skeleton) {
      const canvas = tag('canvas');
      el.append(canvas);
      const spine = await animation(scope, canvas, scope.lib.entries.get(l.skeleton), true);
      descriptions.push(spine.description);
      duration = Math.max(duration, spine.duration);
      animated.push((t) => spine.draw(Math.min(t, spine.duration)));
    } else if (l.file) {
      const im = tag('img');
      im.alt = l.name || '';
      im.src = await scope.url(l.file);
      el.append(im);
      if (Number.isFinite(l.spin) && l.spin > 0) {
        duration = Math.max(duration, l.spin);
        animated.push(
          (t) => (el.style.transform = 'rotate(' + ((Number(l.angle) || 0) + (t * 360) / l.spin) + 'deg)'),
        );
      }
    } else if (l.text) {
      el.textContent = l.text;
      el.classList.add('kb-caption');
      el.style.fontSize = 'calc(var(--kb-scale) * ' + Math.max(4, Math.min(200, l.font || 20)) + 'px)';
      if (/^#[a-fA-F0-9]{6}$/.test(l.color)) el.style.color = l.color;
    }
  }
  await Promise.all([...frame.querySelectorAll('img')].map((im) => im.decode()));
  return {
    duration,
    draw: (t) => animated.forEach((fn) => fn(t)),
    description: '源场景布局 · ' + layers.length + ' 层 · ' + (descriptions.join(' / ') || '设计坐标示意'),
  };
}

function playback(scope, engine, stage, controls, compact, kind) {
  let t = 0,
    last = 0,
    speed = 1,
    raf = 0,
    playing = !!engine.duration,
    disposed = false;
  let toggle, seek, time, skin, action;
  function draw() {
    if (!scope.active || disposed) return;
    engine.draw(t);
    if (toggle) {
      toggle.textContent = playing ? '暂停' : '播放';
      seek.value = (1000 * t) / (engine.duration || 1);
      time.textContent = t.toFixed(1) + ' / ' + (engine.duration || 0).toFixed(1) + 's';
    }
    stage.dataset.time = t.toFixed(3);
    stage.dataset.playing = String(playing);
  }
  function tick(stamp) {
    if (!scope.active || !playing) return;
    if (last) t += Math.min(0.1, (stamp - last) / 1000) * speed * (engine.speed ?? 1);
    last = stamp;
    if (t >= engine.duration) t = 0;
    try {
      draw();
    } catch (e) {
      stage.dataset.error = e.message;
      return;
    }
    raf = requestAnimationFrame(tick);
  }
  function play(value) {
    cancelAnimationFrame(raf);
    playing = value && !!engine.duration;
    last = 0;
    draw();
    if (playing) raf = requestAnimationFrame(tick);
  }
  const ro = new ResizeObserver(() => {
    if (!playing) draw();
  });
  ro.observe(stage);
  scope.clean(() => {
    disposed = true;
    cancelAnimationFrame(raf);
    ro.disconnect();
  });
  if (!compact) {
    function select(options, label, change) {
      const element = tag('select');
      element.setAttribute('aria-label', label);
      element.title = label;
      for (const name of options) element.add(new Option(name || '默认', name));
      element.onchange = () => change(element.value);
      controls.append(element);
      return element;
    }
    function restart() {
      t = 0;
      engine.select?.(action?.value, skin?.value);
      play(true);
    }
    if (kind === 'model') {
      const style = button('线框', () => {
        const wire = style.getAttribute('aria-pressed') !== 'true';
        style.setAttribute('aria-pressed', String(wire));
        engine.setStyle(wire ? 'wire' : 'material');
      });
      controls.append(
        style,
        button('重置视角', () => engine.reset()),
      );
    }
    if (engine.duration || engine.animations?.length) {
      toggle = button('暂停', () => play(!playing));
      seek = tag('input', 'kb-seek');
      seek.type = 'range';
      seek.min = 0;
      seek.max = 1000;
      seek.value = 0;
      seek.setAttribute('aria-label', '预览时间');
      seek.oninput = () => {
        t = (engine.duration * Number(seek.value)) / 1000;
        play(false);
      };
      time = tag('span', 'kb-time');
      controls.append(toggle, button('重播', restart), seek, time);
      const rate = select(['0.25×', '0.5×', '1×', '1.5×', '2×'], '预览速度', (v) => (speed = parseFloat(v)));
      rate.value = '1×';
      if (engine.animations?.length) action = select(engine.animations, '动作', restart);
      if (engine.skins?.length) skin = select(engine.skins, '皮肤', restart);
      if (engine.setZoom && kind !== 'model')
        select(['100%', '50%', '75%', '125%', '150%', '200%'], '预览缩放', (v) => {
          engine.setZoom(parseFloat(v) / 100);
          draw();
        });
    }
  }
  play(playing);
}

export function showPreview(host, lib, item, { compact = false, onReady, onFail, still = false } = {}) {
  const scope = lifecycle(lib);
  const view = tag('div', 'kb-preview' + (compact ? ' compact' : ''));
  const stage = tag('div', 'kb-display'),
    controls = tag('div', 'kb-play-tools');
  const note = tag('div', 'kb-fidelity');
  const wait = tag('span', 'kb-wait', '读取中…');
  view.append(stage, controls, note);
  stage.append(wait);
  host.replaceChildren(view);
  const normal = previewKind(lib, item);
  stage.dataset.preview = normal;
  function ready(engine) {
    if (!scope.active) return;
    wait.remove();
    view.dataset.status = 'ready';
    onReady?.(stage, engine);
  }
  async function load() {
    if (item.state === 'missing') throw Error(lib.files.get(item.file)?.missing || '本库仅保留索引');
    const file = lib.files.get(item.file);
    let engine;
    if (normal === 'layout') engine = await composition(scope, stage, item);
    else if (['model', 'spine', 'particle', 'clip'].includes(normal)) {
      const canvas = tag('canvas');
      stage.append(canvas);
      if (normal === 'model') {
        engine = await createModel(canvas, lib, item);
        scope.clean(() => engine.dispose());
      } else engine = await animation(scope, canvas, item);
    } else if (normal === 'image') {
      const im = tag('img', 'kb-picture');
      im.alt = item.title;
      im.src = await scope.url(item.file);
      await im.decode();
      stage.append(im);
      note.textContent =
        im.naturalWidth + ' × ' + im.naturalHeight + ' px · ' + extOf(file.path).toUpperCase();
      if (!compact)
        controls.append(
          button('原尺寸', (event) => {
            const actual = stage.classList.toggle('kb-natural');
            event.target.textContent = actual ? '适应窗口' : '原尺寸';
          }),
        );
    } else if (normal === 'audio' || normal === 'video') {
      const media = tag(normal);
      media.src = await scope.url(item.file);
      media.controls = !compact;
      media.loop = true;
      if (normal === 'video') {
        media.muted = true;
        media.playsInline = true;
      }
      stage.append(media);
      scope.clean(() => {
        media.pause();
        media.removeAttribute('src');
        media.load();
      });
      if (normal === 'video') media.play().catch(() => {});
      note.textContent = nameOf(file.path);
    } else if (normal === 'unavailable') throw Error(item.preview.reason || '请在原工程预览');
    else if (file && plain(file.path)) {
      const pre = tag('pre', 'kb-source');
      const data = await lib.data(item.file);
      const source = new TextDecoder().decode(data.subarray(0, 160000));
      pre.textContent = source;
      if (extOf(file.path) === 'md') {
        const view = paper(source, item);
        stage.append(view);
        controls.append(
          button('查看原文', (event) => {
            const read = stage.contains(pre);
            stage.replaceChildren(read ? view : pre);
            event.target.textContent = read ? '查看原文' : item.case ? '返回案例' : '阅读模式';
          }),
        );
      } else stage.append(pre);
      note.textContent =
        bytesLabel(file.size) + (file.size > 160000 ? ' · 显示前 160 KB' : '') + ' · 只读，不执行脚本';
    } else if (!file && item.members?.length) {
      const group = tag('div', 'kb-contact');
      const all = item.members
        .map((id) => lib.entries.get(id))
        .filter((e) => e?.kind === 'image' && e.state !== 'missing');
      for (const child of all.slice(0, 24)) {
        const im = tag('img');
        im.alt = child.title;
        im.title = child.title;
        im.src = await scope.url(child.file);
        group.append(im);
      }
      if (!group.childElementCount) group.append(tag('p', '', item.summary || '请选择下方的组件逐项检查'));
      stage.append(group);
      note.textContent =
        '组件集合 · ' + item.members.length + ' 项' + (all.length > 24 ? ' · 展示前 24 张' : '');
    } else {
      stage.append(tag('p', 'kb-file-note', item.summary || file?.path || '当前文件请在源工程中打开'));
      note.textContent = '文件参考';
    }
    if (!scope.active) return;
    if (engine) {
      note.textContent = engine.description;
      if (!still) playback(scope, engine, stage, controls, compact, normal);
    }
    if (!compact && ['layout', 'model', 'spine', 'clip', 'particle', 'image'].includes(normal)) {
      let bg = 0;
      controls.append(button('背景', () => (stage.dataset.bg = ['', 'dark', 'light'][++bg % 3])));
    }
    ready(engine);
  }
  load().catch((err) => {
    if (!scope.active) return;
    scope.dispose();
    view.dataset.status = 'unavailable';
    stage.replaceChildren(tag('p', 'kb-file-note', err.message));
    note.textContent = '可查看来源信息或依赖记录';
    onFail?.(err);
  });
  return () => scope.dispose();
}
