// R7 draws the rack into an offscreen stage. Its transparent DOM buttons are hit
// targets only. Bind their CSS edits to the matching draw calls in the sandbox.
window.prepareSandPreview = (() => {
  function mount({ game, view, rack, boxes, buttons, machineBox, portrait, paint, draw, layout }) {
    const layers = new Map();
    const targets = [];
    const logo = game.querySelector('#logo');
    const rackGroup = { name: '候桶架', element: rack, kind: '候桶架', rack: true };
    const bucketColors = ['青绿', '奶油', '珊瑚', '琥珀', '海蓝', '可可'];
    layers.set(rack, rackGroup);

    function surface(name, kind, box) {
      const element = document.createElement('div');
      element.setAttribute('aria-hidden', 'true');
      element.style.cssText = 'position:absolute;pointer-events:none';
      game.insertBefore(element, rack);
      layers.set(element, { name, kind, box, element });
      targets.push(element);
      return element;
    }
    const board = surface('沙画区域', 'SandSurface', portrait);
    const belt = surface('输送机', 'ConveyorView', machineBox);
    if (logo) targets.push(logo);

    function resize() {
      const { wide, w, h, rackScale } = layout();
      const cssScale = parseFloat(game.style.width) / w || 1;
      for (const layer of layers.values()) {
        const { element, box } = layer;
        if (layer.rack) {
          layer.unit = cssScale * (wide ? rackScale : 1);
          // R7 crops two strips from the same stage in its landscape layout.
          layer.cx = box ? box.x + box.w / 2 : wide ? (w / 2 - 852) / rackScale : w / 2;
          layer.cy = box ? box.y + box.h / 2 : wide ? (h / 2 - 330) / rackScale + 1212 : h / 2;
        } else {
          layer.unit = cssScale;
          layer.cx = box.x + box.w / 2;
          layer.cy = box.y + box.h / 2;
          element.style.left = (box.x / w) * 100 + '%';
          element.style.top = ((box.y - (wide ? 157 : 0)) / h) * 100 + '%';
          element.style.width = (box.w / w) * 100 + '%';
          element.style.height = (box.h / h) * 100 + '%';
        }
      }
    }
    function bindButtons(colors) {
      Object.assign(rack.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
      buttons.forEach((element, index) => {
        element.style.pointerEvents = 'auto';
        const color = bucketColors[colors[index]] || '';
        const name = '沙桶 ' + (Math.floor(index / 6) + 1) + '排' + ((index % 6) + 1) + '列 · ' + color;
        layers.set(element, { name, kind: 'PailViews', element, box: boxes[index], rack: true });
      });
      resize();
    }
    function project(layer) {
      const m = layer.matrix;
      if (!m) return;
      paint.translate(layer.cx, layer.cy);
      paint.transform(m.a, m.b, m.c, m.d, m.e / layer.unit, m.f / layer.unit);
      paint.translate(-layer.cx, -layer.cy);
    }
    function render(element, paintOriginal) {
      const layer = layers.get(element);
      if (!layer) return paintOriginal();
      const group = layer.rack && element !== rack ? rackGroup : null;
      if (layer.hidden || group?.hidden) return;
      if (!layer.matrix && !group?.matrix) return paintOriginal();
      paint.save();
      try {
        if (group) project(group);
        project(layer);
        return paintOriginal();
      } finally {
        paint.restore();
      }
    }
    function changed(element, defer) {
      const layer = layers.get(element);
      if (!layer) return;
      layer.hidden = element.style.display === 'none';
      layer.matrix = element.style.transform ? new DOMMatrix(element.style.transform) : null;
      if (!defer) draw();
    }
    function pick(element, x, y) {
      if (element !== view && element !== game) return element;
      // These visual layers never intercept gameplay. Ask the browser for the
      // actual transformed hit once, including rotations, clipping and stacking.
      const previous = targets.map((t) => t.style.pointerEvents);
      try {
        for (const t of targets) t.style.pointerEvents = 'auto';
        return document.elementFromPoint(x, y) || element;
      } finally {
        targets.forEach((t, i) => {
          t.style.pointerEvents = previous[i];
        });
      }
    }
    window.reviewSandLayers = { describe: (el) => layers.get(el), changed, pick, redraw: draw };
    return { board, belt, render, resize, bindButtons };
  }

  // Only adapt an intact draw pipeline. A different build or a game with a
  // native scene bridge keeps the normal DOM / custom scene path.
  function instrument(code) {
    if (
      !code.includes('SandStageLayout') ||
      !code.includes('PailViews.create') ||
      !code.includes('ConveyorView.create') ||
      !code.includes('rackPose')
    )
      return code;
    let tree;
    try {
      tree = acorn.parse(code, { ecmaVersion: 'latest' });
    } catch {
      return code;
    }
    const body = tree.body[0]?.expression?.callee?.body?.body;
    if (!Array.isArray(body)) return code;
    const functions = new Map(
      body.filter((n) => n.type === 'FunctionDeclaration').map((n) => [n.id.name, n]),
    );
    const locals = new Set(
      body
        .filter((n) => n.type === 'VariableDeclaration')
        .flatMap((n) => n.declarations.map((d) => d.id.name)),
    );
    if (
      !['game', 'view', 'rack', 'boxes', 'buttons', 'machineBox', 'geom', 'paint', 'layout', 'hintId'].every(
        (k) => locals.has(k),
      )
    )
      return code;
    const boot = functions.get('boot');
    if (!boot || !functions.has('draw') || !functions.has('drawRack') || !functions.has('resize'))
      return code;
    const replacements = [];
    const hooks = [
      ['drawRack', 'pails.draw', 'buttons[b.id]', 1],
      ['draw', 'imageBox', '__sandLayers.board', 2],
      ['draw', 'conveyor.drawBack', '__sandLayers.belt', 1],
      ['draw', 'conveyor.drawFront', '__sandLayers.belt', 1],
      ['draw', 'paint.drawImage', 'buttons[hintId]', 1, 'gfx.hand'],
    ];
    const text = (node) => code.slice(node.start, node.end);
    function callsWithin(root) {
      const calls = [],
        stack = [root];
      while (stack.length) {
        const node = stack.pop();
        if (node.type === 'CallExpression') calls.push(node);
        for (const value of Object.values(node)) {
          if (Array.isArray(value)) stack.push(...value.filter((v) => v?.type));
          else if (value?.type) stack.push(value);
        }
      }
      return calls;
    }
    for (const [name, callee, key, count, arg] of hooks) {
      const calls = callsWithin(functions.get(name)).filter(
        (n) => text(n.callee) === callee && (!arg || (n.arguments[0] && text(n.arguments[0]) === arg)),
      );
      if (calls.length !== count) return code;
      for (const call of calls) {
        if (name === 'drawRack' && !text(call).includes('b.color')) return code;
        replacements.push({
          start: call.start,
          end: call.end,
          value: '__sandLayers.render(' + key + ',()=>' + text(call) + ')',
        });
      }
    }
    const launch = boot.body.body.find(
      (n) => n.type === 'ExpressionStatement' && text(n).startsWith('initRound('),
    );
    const resize = functions
      .get('resize')
      .body.body.find((n) => n.type === 'IfStatement' && text(n.test) === 'model');
    if (
      !launch ||
      !resize ||
      !text(boot).includes('geom.initialColors.flat()') ||
      code.includes('__sandLayers')
    )
      return code;
    if (
      !text(boot)
        .slice(0, launch.start - boot.start)
        .includes('resize()')
    )
      return code;
    const setup =
      '__sandLayers=(' +
      mount.toString() +
      ')({game,view,rack,boxes,buttons,machineBox,portrait:geom.portrait,paint,draw,layout:()=>layout});';
    // Initialize in boot after the assets, layout and input buttons exist.
    replacements.push({ start: boot.start, end: boot.start, value: 'let __sandLayers;\n' });
    replacements.push({
      start: launch.start,
      end: launch.start,
      value: setup + '__sandLayers.bindButtons(geom.initialColors.flat());\n',
    });
    replacements.push({ start: resize.start, end: resize.start, value: '__sandLayers?.resize();\n' });
    for (const { start, end, value } of replacements.sort((a, b) => b.start - a.start)) {
      code = code.slice(0, start) + value + code.slice(end);
    }
    return code;
  }
  return (html) => {
    if (!html.includes('SandStageLayout') || html.includes('playableReviewScene')) return html;
    return html.replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)/gi, (all, start, code, end) => {
      const result = instrument(code);
      return result === code ? all : start + result + end;
    });
  };
})();
