const ns = 'http://www.w3.org/2000/svg';
const icons = {
  script: ['脚本', 'M6 5 2.5 8 6 11m4-6 3.5 3-3.5 3M9 3 7 13'],
  model: ['模型', 'm8 1.7 5.7 3.1v6.4L8 14.3l-5.7-3.1V4.8ZM2.5 4.9 8 8l5.5-3.1M8 8v6'],
  ui: ['UI', 'M2 3h12v10H2zm0 3.5h12M5.5 6.5v6'],
  camera: ['相机', 'M2 4.5h8v7H2zm8 2 3.5-2v7L10 9.5'],
  light: ['灯光', 'M5.5 10c0-1.5-1.5-1.8-1.5-4a4 4 0 1 1 8 0c0 2.2-1.5 2.5-1.5 4Zm.5 2h4m-3 2h2'],
  fx: [
    '特效',
    'm6 2 1.2 3.8L11 7l-3.8 1.2L6 12l-1.2-3.8L1 7l3.8-1.2Zm6 7 .7 2.3L15 12l-2.3.7L12 15l-.7-2.3L9 12l2.3-.7Z',
  ],
  canvas: ['画布', 'M2 2.5h12v10H2zm2 8L7 7l2 2 2-3 2 4'],
  node: ['节点', 'm8 2 6 6-6 6-6-6Z'],
};
function roles(node, adapter) {
  const components = Array.isArray(node.components)
    ? node.components.filter((s) => typeof s === 'string')
    : [];
  const found = new Map();
  function add(key, names) {
    if (Array.isArray(names) && names.length) found.set(key, [...new Set(names)].join('、'));
  }
  add('script', node.scripts);
  if (adapter === 'cocos') {
    add(
      'model',
      components.filter((s) => /(?:MeshRenderer|ModelComponent)$/.test(s)),
    );
    add(
      'ui',
      components.filter((s) => /^cc\.(?:UI|Canvas$|Sprite$|Label|Button$|RichText|ScrollView)/.test(s)),
    );
    add(
      'camera',
      components.filter((s) => s === 'cc.Camera'),
    );
    add(
      'light',
      components.filter((s) => /^cc\..*Light$/.test(s)),
    );
    add(
      'fx',
      components.filter((s) => /ParticleSystem|TrailModule/.test(s)),
    );
  } else if (adapter === 'dom') {
    const tag = components[0];
    if (node.kind === 'webgl-draw') add('model', components);
    else add(tag === 'canvas' || node.kind === 'canvas-draw' ? 'canvas' : 'ui', tag ? [tag] : []);
  } else {
    const kind = String(node.kind || '').toLowerCase();
    if (['mesh', 'model', 'camera', 'light', 'ui', 'canvas', 'sprite'].includes(kind)) {
      add({ mesh: 'model', sprite: 'ui' }[kind] || kind, [node.kind]);
    }
    for (const key of Array.isArray(node.roles) ? node.roles : []) {
      if (Object.hasOwn(icons, key) && !found.has(key)) add(key, [icons[key][0]]);
    }
  }
  if (!found.size) add('node', [node.name || '节点']);
  return found;
}
function glyph(key, detail) {
  const [name, d] = icons[key],
    svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', name);
  svg.dataset.role = key;
  const title = document.createElementNS(ns, 'title');
  title.textContent = name + ' · ' + detail;
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  svg.append(title, path);
  return svg;
}
function render(node, adapter) {
  const wrap = document.createElement('span');
  wrap.className = 'object-icons';
  const found = roles(node, adapter);
  for (const [key, detail] of found) wrap.append(glyph(key, detail));
  wrap.title = Array.from(found, ([key, detail]) => icons[key][0] + ' · ' + detail).join('\n');
  if (!found.has('script') && adapter === 'cocos') wrap.title += '\n未挂载项目脚本';
  return wrap;
}
function legend(host) {
  for (const key of ['script', 'model', 'ui']) {
    const item = document.createElement('span');
    item.className = 'object-icons';
    item.append(glyph(key, icons[key][0]), document.createTextNode(icons[key][0]));
    host.append(item);
  }
}
export const reviewHierarchyIcons = { render, roles, legend };
