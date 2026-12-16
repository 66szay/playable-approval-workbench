// Read only Creator's serialized data. Resolve IDs within one input project,
// with explicit work limits for cyclic graphs and very large effect assets.
const array = (x) => (Array.isArray(x) ? x : []);
const omitted = new Set([
  'node',
  '_parent',
  '_components',
  '_children',
  '_prefab',
  '__prefab',
  '_particleSystem',
  '__proto__',
]);
const unavailable = (reason) => ({ type: 'unavailable', reason });
const maxValue = (v, def = 0) => v?.constantMax ?? v?.constant ?? v?.multiplier ?? def;
const numeric = (x, fallback = 0) => (Number.isFinite(x) ? x : fallback);

function serialized(data) {
  const nodes = Array.isArray(data) ? data : [data];
  let budget = 50000;
  function get(x) {
    return Number.isInteger(x?.__id__) ? nodes[x.__id__] || {} : x;
  }
  function expand(x, depth = 0) {
    if (--budget < 0) throw Error('轨道复杂，需在原工程查看');
    if (depth > 9) return null;
    const v = get(x);
    if (Array.isArray(v)) return v.map((item) => expand(item, depth + 1));
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v)
          .filter(([k]) => !omitted.has(k))
          .map(([k, value]) => [k, expand(value, depth + 1)]),
      );
    return v;
  }
  return { nodes, get, expand };
}

function particles({ nodes, get, expand }, texture) {
  const emitters = [],
    warnings = [];
  let duration = 0;
  for (const item of nodes) {
    if (item?.__type__ !== 'cc.ParticleSystem' || item._enabled === false) continue;
    const node = get(item.node) || {};
    let parent = node,
      enabled = true;
    const seen = new Set();
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      if (parent._active === false) {
        enabled = false;
        break;
      }
      parent = get(parent._parent);
    }
    if (!enabled) continue;
    const tex = texture(get(item.renderer)?._mainTexture?.__uuid__);
    if (!tex) {
      warnings.push('未解析发射器贴图 · ' + (node._name || '粒子'));
      continue;
    }
    const emitter = expand(item);
    Object.assign(emitter, {
      texture: tex,
      name: node._name || '粒子',
      position: node._lpos || { x: 0, y: 0 },
      scale: node._lscale || { x: 1, y: 1 },
    });
    emitters.push(emitter);
    const end =
      Math.max(0, emitter.duration ?? 5) + maxValue(emitter.startDelay) + maxValue(emitter.startLifetime, 1);
    duration = Math.max(duration, end / Math.max(0.01, emitter.simulationSpeed ?? 1));
    if (emitters.length > 128) throw Error('发射器数量过多');
  }
  if (!emitters.length) return unavailable('没有可独立预览的启用发射器和纹理，请在原工程核对。');
  return {
    type: 'particle',
    duration: Math.min(60, Math.max(0.1, duration)),
    speed: 1,
    emitters,
    warnings,
    fidelity: '原始贴图与粒子参数的二维示意。形状、颜色、重力简化，未还原碰撞、拖尾及自定义着色。',
  };
}

function animation({ nodes, get, expand }, texture) {
  const clip = nodes.find((n) => n?.__type__ === 'cc.AnimationClip');
  const tracks = [],
    warnings = new Set();
  for (const ref of array(clip?._tracks)) {
    const track = get(ref);
    const paths = array(get(get(track?._binding)?.path)?._paths);
    const property = paths.filter((v) => typeof v === 'string').at(-1) || '';
    const target =
      paths
        .map(get)
        .filter((v) => /Hierarchy/.test(v?.__type__))
        .map((v) => v.path)
        .join('/') || '根节点';
    const channels = array(track?._channels || [track?._channel]).map((v) => expand(get(v)?._curve || {}));
    const row = { target, property, type: track?.__type__ || '', channels };
    if (property === 'spriteFrame') {
      row.frames = array(channels[0]?._values).map((v) => texture(v?.__uuid__));
      if (row.frames.some((f) => !f)) warnings.add('部分序列帧贴图缺失，保留空帧。');
    }
    tracks.push(row);
    if (tracks.length > 2048) throw Error('轨道数量过多');
  }
  if (!tracks.length) return unavailable('无法解析动画轨道，文件与依赖中可查看原始曲线。');
  if (tracks.every((t) => t.property === 'spriteFrame' && !t.frames.some(Boolean)))
    return unavailable('缺少序列帧贴图，文件与依赖中可查看原始曲线。');
  return {
    type: 'clip',
    duration: clip._duration || 1,
    speed: clip.speed ?? 1,
    wrap_mode: clip.wrapMode || 0,
    tracks,
    warnings: [...warnings],
    fidelity: '原始轨道与帧序列示意。缓动和层级简化，预览不触发游戏回调。',
  };
}

export function parameterPreview(data, kind, texture) {
  try {
    const preview = (kind === 'motion' ? animation : particles)(serialized(data), texture);
    if (JSON.stringify(preview).length > 1048576) throw Error('预览参数过大');
    return preview;
  } catch {
    return unavailable('序列化数据过于复杂或格式不兼容，请在源引擎查看。');
  }
}

const groupTypes = [
  [
    'settlement',
    /^(?:game[-_]?)?(?:win|fail|over|result|settlement|victory|defeat|结算|胜利|失败)(?:layer|root|panel|ui|界面)?$/i,
  ],
  ['guide', /^(?:guide|tutorial|引导|手势)(?:layer|root|panel|ui|界面)?$/i],
  ['hud', /^(?:hud|top[-_]?ui|顶部|状态栏)(?:layer|panel|root|ui)?$/i],
];
const two = (n) => Math.round(n * 100) / 100;
export function sceneGroups(data, file, entries, resolve) {
  if (!Array.isArray(data) || data.length > 100000) return [];
  const { get } = serialized(data);
  const groups = [];
  function components(n) {
    return array(n?._components).map(get).filter(Boolean);
  }
  function ui(node) {
    return components(node).find((c) => c.__type__ === 'cc.UITransform') || {};
  }
  let visits = 0;
  for (const [index, root] of data.entries()) {
    if (root?.__type__ !== 'cc.Node') continue;
    const kind = groupTypes.find(([, re]) => re.test(root._name))?.[0];
    const parent = get(root._parent);
    if (
      !kind ||
      !parent ||
      !(
        /^(canvas|uiroot|ui)$/i.test(parent._name) ||
        components(parent).some((c) => c.__type__ === 'cc.Canvas')
      )
    )
      continue;
    const design = ui(parent)._contentSize || {};
    const width = Math.max(1, numeric(design.width, 720)),
      height = Math.max(1, numeric(design.height, 1280));
    const layers = [],
      seen = new Set();
    function add(node, x, y, sx, sy, trail, depth) {
      if (!node || depth > 60 || seen.has(node) || layers.length >= 500 || ++visits > 120000) return;
      seen.add(node);
      const name = String(node._name || '节点'),
        source = trail ? trail + '/' + name : name;
      x += sx * numeric(node._lpos?.x);
      y -= sy * numeric(node._lpos?.y);
      sx *= numeric(node._lscale?.x, 1);
      sy *= numeric(node._lscale?.y, 1);
      const u = ui(node),
        anchor = u._anchorPoint || {};
      const w = Math.abs(sx * numeric(u._contentSize?.width)),
        h = Math.abs(sy * numeric(u._contentSize?.height));
      for (const c of components(node)) {
        const t = c.__type__;
        if (
          !['cc.Sprite', 'cc.Label', 'sp.Skeleton'].includes(t) ||
          c._enabled === false ||
          !w ||
          !h ||
          layers.length >= 500
        )
          continue;
        const ref = resolve(c._spriteFrame?.__uuid__ || c._skeletonData?.__uuid__),
          color = c._color || {};
        const entry = entries.get('a-' + ref);
        if (t !== 'cc.Label' && !entry) continue;
        const row = {
          name,
          source,
          w: two(w),
          h: two(h),
          x: two(x - w * numeric(anchor.x, 0.5)),
          y: two(y - h * (1 - numeric(anchor.y, 0.5))),
          angle: -numeric(node._euler?.z),
          opacity: numeric(color.a, 255) / 255,
        };
        if (![row.w, row.h, row.x, row.y].every(Number.isFinite)) continue;
        if (t === 'cc.Label') {
          row.text = String(c._string || '').slice(0, 100);
          row.font = Math.abs(sx * numeric(c._fontSize, 24));
          row.color =
            '#' +
            ['r', 'g', 'b']
              .map((k) =>
                Math.min(255, Math.max(0, Math.round(numeric(color[k], 255))))
                  .toString(16)
                  .padStart(2, '0'),
              )
              .join('');
        } else {
          if (t === 'sp.Skeleton') {
            if (entry.preview?.type !== 'spine') continue;
            row.skeleton = entry.id;
          } else if (entry.kind !== 'image') continue;
          row.file = ref;
        }
        layers.push(row);
      }
      for (const ref of array(node._children)) {
        const child = get(ref);
        if (child?._active !== false) add(child, x, y, sx, sy, source, depth + 1);
      }
    }
    add(root, width / 2, height / 2, 1, 1, '', 0);
    const files = Array.from(new Set(layers.map((l) => l.file).filter(Boolean)));
    if (!files.length) continue;
    groups.push({
      id: 'layout-' + file.id + '-' + index,
      kind,
      project: file.project,
      title: root._name + ' · ' + file.path.split('/').at(-1),
      state: 'candidate',
      priority: 30,
      files,
      members: files.map((id) => 'a-' + id),
      summary: '按场景层级解析静态布局，需复核屏幕适配与脚本动态修改。',
      preview: { type: 'layout', layers, area: [0, 0, width, height], scene: file.path },
    });
  }
  return groups;
}
