// The host renders a copy, outside of the game and its pause clock.
export const reviewModels = (() => {
  const T = ReviewThree;
  function combine(assets, live) {
    const byKey = new Map(live.map((m) => [m.key, m])),
      matched = new Set();
    const groups = assets.map((asset) => {
      if (!asset.keys) return asset;
      const members = asset.keys.map((k) => byKey.get(k)).filter(Boolean);
      members.forEach((m) => matched.add(m.key));
      return { ...asset, members, users: members.flatMap((m) => m.users) };
    });
    for (const m of live)
      if (!matched.has(m.key) && (m.users.length || m.name !== m.key)) groups.push({ ...m, keys: [m.key] });
    return groups;
  }
  function dataBytes(url) {
    const raw = atob(url.slice(url.indexOf(',') + 1)),
      bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }
  async function glb(asset, w) {
    // Whole-file replacements are previewed before Apply. Embedded-texture models
    // still rebuild a temporary GLB from their staged image slots.
    const url = asset.asset ? w.current(asset.asset.i) : asset.previewURL(w.staged) || asset.url;
    const bytes = dataBytes(url);
    const jsonSize = new DataView(bytes.buffer).getUint32(12, true);
    const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonSize)));
    if ([...(doc.buffers || []), ...(doc.images || [])].some((item) => item.uri && !/^data:/i.test(item.uri)))
      throw Error('此 GLB 引用了外部资源。请先把贴图和缓冲区嵌入 GLB。');
    const manager = new T.LoadingManager();
    manager.setURLModifier((url) => {
      if (!/^(data:|blob:)/.test(url)) throw Error('预览仅支持内嵌资源');
      return url;
    });
    const file = await new T.GLTFLoader(manager).parseAsync(bytes.buffer, '');
    return { object: file.scene, clips: file.animations };
  }
  function hasFaces(g) {
    // Particle shaders sometimes expand triangles whose three source vertices
    // coincide. Their anchor points are meaningful even without the effect.
    const pos = g.getAttribute('position'),
      index = g.index;
    const a = new T.Vector3(),
      b = new T.Vector3(),
      c = new T.Vector3();
    const vertex = (out, i) => out.fromBufferAttribute(pos, index ? index.getX(i) : i);
    for (let i = 0; i + 2 < (index?.count ?? pos.count); i += 3) {
      vertex(a, i);
      vertex(b, i + 1).sub(a);
      vertex(c, i + 2).sub(a);
      if (b.cross(c).lengthSq() > 0) return true;
    }
    return false;
  }
  async function cocos(asset, w, get) {
    const { parts, images } = await get(asset.keys),
      object = new T.Group();
    const textures = new Map(),
      loader = new T.TextureLoader();
    await Promise.all(
      images.map(async ([id, src]) => {
        if (!/^data:image\/(?:png|jpeg|webp|bmp|gif|avif);base64,/i.test(src)) return;
        const replaced = w.items.find((item) => item.url === src);
        try {
          const tex = await loader.loadAsync(replaced ? w.current(replaced.i) : src);
          tex.colorSpace = T.SRGBColorSpace;
          tex.flipY = false;
          tex.wrapS = tex.wrapT = T.RepeatWrapping;
          textures.set(id, tex);
        } catch {
          /* Retain the geometry and material colour for unsupported encodings. */
        }
      }),
    );
    const hasActive = parts.some((part) => part.active);
    for (const part of parts) {
      const group = new T.Group();
      group.name = part.name;
      if (part.transform?.every(Number.isFinite)) {
        group.matrix.fromArray(part.transform);
        // Hidden variants can use zero scales. Show their unscaled geometry on isolation.
        if (Math.abs(group.matrix.determinant()) > 1e-12)
          group.matrix.decompose(group.position, group.quaternion, group.scale);
      }
      for (const p of part.primitives) {
        const g = new T.BufferGeometry(),
          mat = p.material;
        const count = p.positions.length / 3;
        g.setAttribute('position', new T.BufferAttribute(p.positions, 3));
        if (p.indices?.length) g.setIndex(new T.BufferAttribute(p.indices, 1));
        if (p.normals?.length === count * 3) g.setAttribute('normal', new T.BufferAttribute(p.normals, 3));
        else g.computeVertexNormals();
        if (p.uv?.length === count * 2) g.setAttribute('uv', new T.BufferAttribute(p.uv, 2));
        const map = textures.get(mat.texture) || null;
        const colors = p.colors?.length / count;
        // Custom effects can store masks in a_color, even all-zero alpha.
        // A textured mesh opts into vertex tint. Never use this mask as opacity.
        if ((mat.vertexColors ?? !map) && (colors === 3 || colors === 4)) {
          const rgb = colors === 3 ? p.colors : p.colors.filter((_, i) => i % 4 !== 3);
          g.setAttribute('color', new T.BufferAttribute(rgb, 3, rgb instanceof Uint8Array));
        }
        const faces = hasFaces(g);
        const material = faces
          ? new T.MeshStandardMaterial({
              map,
              vertexColors: !!g.getAttribute('color'),
              side: T.DoubleSide,
              roughness: 0.85,
              alphaTest: 0.12,
            })
          : new T.PointsMaterial({ size: 8, sizeAttenuation: false, color: 0x69bbff });
        if (mat.color && faces) material.color.setRGB(...mat.color, T.SRGBColorSpace);
        material.name = mat.name;
        const mesh = faces ? new T.Mesh(g, material) : new T.Points(g, material);
        mesh.name = part.name;
        mesh.userData.active = !hasActive || part.active;
        group.add(mesh);
      }
      object.add(group);
    }
    return { object, clips: [], missing: asset.keys.length - parts.length };
  }
  const templates =
    '<header class="mv-head"><h2 data-title></h2><div class="mv-tools" role="group" aria-label="模型视图">' +
    '<button data-refresh title="刷新预览" aria-label="刷新预览"><svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4v6h-6M4 20v-6h6M20 10a8.25 8.25 0 0 0-15-2m-1 6a8.25 8.25 0 0 0 15 2"/></svg></button>' +
    '<button data-reset title="复位视角 · 也可双击画面" aria-label="复位视角"><svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><circle cx="12" cy="12" r="4"/></svg></button>' +
    '<button data-rotate aria-pressed="false">自动旋转</button><button data-light aria-pressed="false">浅色背景</button>' +
    '<button data-help aria-expanded="false" aria-label="视角操作"><svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 5 2.2c-1 .8-2 1-2 2.8m0 3h.01"/></svg></button>' +
    '<button data-close title="关闭模型预览" aria-label="关闭模型预览" autofocus><svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg></button></div></header>' +
    '<div class="mv-layout"><section class="mv-main"><div class="mv-stage"><div class="mv-status" role="status"></div></div>' +
    '<div class="mv-animation" hidden><select aria-label="预览动画"></select><button data-play>播放</button>' +
    '<input type="range" min="0" max="1" step="0.001" value="0" aria-label="动画进度"><output></output></div>' +
    '<div class="mv-foot" hidden>左键旋转 · 右键平移 · 滚轮缩放 · 双击复位</div></section>' +
    '<section class="mv-info"><div class="mv-modes" role="group" aria-label="渲染模式"><button data-mode="material" aria-pressed="true">材质</button>' +
    '<button data-mode="solid" aria-pressed="false">实体</button><button data-mode="wire" aria-pressed="false">线框</button></div>' +
    '<div class="mv-stats"></div><h3>网格与材质</h3><div class="mv-parts"></div><p class="mv-caption"></p></section></div>';
  function dispose(root, entryList = []) {
    const materials = new Set(),
      textures = new Set();
    root?.traverse((node) => {
      node.geometry?.dispose();
      const material = entryList.find((e) => e.node === node)?.material || node.material;
      if (material) for (const m of [].concat(material)) materials.add(m);
      node.skeleton?.dispose();
    });
    for (const m of materials) {
      for (const t of Object.values(m)) if (t?.isTexture) textures.add(t);
      m.dispose();
    }
    for (const texture of textures) {
      texture.dispose();
      texture.image?.close?.();
    }
  }

  function illuminate(scene) {
    const sun = new T.DirectionalLight(0xfff3de, 1.96),
      rim = new T.DirectionalLight(0xe5f5ff, 0.7);
    sun.position.set(4, 7, 5);
    rim.position.set(-4, 3, -5);
    scene.add(new T.HemisphereLight(0xfffcf6, 0xb9bfcb, 1.9), sun, rim);
  }
  function frameObject(object, entryList, camera) {
    object.updateMatrixWorld(true);
    const box = new T.Box3();
    for (const { node } of entryList) if (node.visible) box.expandByObject(node, true);
    if (box.isEmpty() || !Number.isFinite(box.max.length())) throw Error('没有可显示的网格');
    const center = box.getCenter(new T.Vector3()),
      extent = box.getSize(new T.Vector3());
    const span = Math.max(0.001, extent.length());
    const direction =
      extent.z > 1.4 * extent.x ? new T.Vector3(1.2, 0.56, 0.66) : new T.Vector3(0.64, 0.55, 1.12);
    if (extent.y < Math.max(extent.x, extent.z) * 0.15) direction.y = 1.5;
    if (extent.z < extent.x * 0.1 && extent.y > extent.x * 0.2) direction.set(0.24, 0.18, 1);
    direction.normalize();
    const half = Math.tan(T.MathUtils.degToRad(camera.fov / 2));
    let distance = span * 0.1;
    const right = new T.Vector3().crossVectors(camera.up, direction).normalize();
    const up = new T.Vector3().crossVectors(direction, right);
    for (const x of [-0.5, 0.5])
      for (const y of [-0.5, 0.5])
        for (const z of [-0.5, 0.5]) {
          const corner = new T.Vector3(x * extent.x, y * extent.y, z * extent.z),
            depth = corner.dot(direction);
          distance = Math.max(
            distance,
            depth + Math.abs(corner.dot(right)) / (half * camera.aspect),
            depth + Math.abs(corner.dot(up)) / half,
          );
        }
    camera.near = span / 5000;
    camera.far = span * 150;
    camera.updateProjectionMatrix();

    camera.position.copy(center).addScaledVector(direction, distance * 1.13);
    camera.lookAt(center);
    return { center, span };
  }

  // Serialize visible thumbnails so a long list shares one WebGL context.
  let rendererForCards,
    queue = Promise.resolve();
  function thumbnail(button, asset, w, get) {
    queue = queue.then(async () => {
      if (!button.isConnected || !button.offsetWidth) return;
      let object;
      try {
        const result = asset.kind === 'GLB' ? await glb(asset, w) : await cocos(asset, w, get);
        object = result.object;
        if (!button.isConnected) return;
        const scene = new T.Scene(),
          camera = new T.PerspectiveCamera(34, 2);
        illuminate(scene);
        scene.add(object);
        const entries = [];
        object.traverse((node) => {
          if ((node.isMesh || node.isPoints) && node.geometry.getAttribute('position'))
            entries.push({ node });
        });
        frameObject(object, entries, camera);
        if (!rendererForCards || rendererForCards.getContext().isContextLost()) {
          rendererForCards = new T.WebGLRenderer({
            alpha: true,
            antialias: true,
            powerPreference: 'low-power',
          });
          rendererForCards.setSize(560, 280);
        }
        rendererForCards.render(scene, camera);
        const image = new Image();
        image.alt = asset.name;
        image.src = rendererForCards.domElement.toDataURL('image/webp', 0.9);
        button.replaceChildren(image);
      } catch {
        button.textContent = '缩略图不可用 · 点击打开 3D 预览';
      } finally {
        dispose(object);
      }
    });
  }
  let current = null;
  function open(asset, w, get) {
    current?.close();
    const dialog = document.createElement('dialog');
    current = dialog;
    dialog.className = 'model-viewer';
    dialog.setAttribute('aria-label', '3D 模型预览');
    dialog.innerHTML = templates;
    const $ = (sel) => dialog.querySelector(sel),
      all = (sel) => dialog.querySelectorAll(sel);
    const stage = $('.mv-stage'),
      status = $('.mv-status'),
      parts = $('.mv-parts'),
      stats = $('.mv-stats');
    const animation = $('.mv-animation'),
      select = $('select'),
      seek = $('input'),
      output = $('output'),
      play = $('[data-play]');
    $('[data-title]').textContent = asset.asset?.binding?.name || asset.name;
    const help = $('[data-help]'),
      foot = $('.mv-foot');
    help.title = foot.textContent;
    help.onclick = () => {
      foot.hidden = !foot.hidden;
      help.setAttribute('aria-expanded', String(!foot.hidden));
    };
    $('[data-close]').onclick = () => dialog.close();
    document.body.append(dialog);
    dialog.showModal();
    let renderer,
      controls,
      camera,
      scene,
      resize,
      object,
      mixer,
      action,
      raf,
      lastTime = 0,
      token = 0,
      mode = 'material',
      playing = false;
    let entryList = [],
      activeFilter = 'all';
    const solid = new T.MeshStandardMaterial({ side: T.DoubleSide, color: 0xb7cae3 });
    const wire = new T.MeshBasicMaterial({ side: T.DoubleSide, color: 0x419afc, wireframe: true });
    const render = () => {
      if (object) renderer.render(scene, camera);
    };
    function clear() {
      cancelAnimationFrame(raf);
      raf = null;
      mixer?.stopAllAction();
      mixer = null;
      action = null;
      playing = false;
      animation.hidden = true;
      if (object) {
        scene.remove(object);
        dispose(object, entryList);
        object = null;
      }
      parts.replaceChildren();
      stats.textContent = '';
      entryList = [];
    }
    dialog.onclose = () => {
      ++token;
      resize?.disconnect();
      clear();
      controls?.dispose();
      solid.dispose();
      wire.dispose();
      renderer?.dispose();
      renderer?.forceContextLoss();
      dialog.remove();
      if (current === dialog) current = null;
    };
    function fit() {
      if (!object) return;
      const { center, span } = frameObject(object, entryList, camera);
      controls.target.copy(center);
      controls.minDistance = span * 0.025;
      controls.maxDistance = span * 30;
      controls.update();
      render();
    }
    function animate(now) {
      const dt = Math.max(0, Math.min(0.1, (now - lastTime) / 1000));
      lastTime = now;
      if (controls.autoRotate) controls.update(dt);
      if (playing && action) {
        mixer.update(dt);
        seek.value = action.time;
        output.textContent = action.time.toFixed(2) + ' 秒';
        render();
      }
      raf = playing || controls.autoRotate ? requestAnimationFrame(animate) : null;
    }
    function tick() {
      if (raf == null) raf = requestAnimationFrame(animate);
    }
    function transport(active) {
      playing = active;
      play.textContent = playing ? '暂停' : '播放';
      if (playing) tick();
    }
    function setupClips(clips) {
      if (!clips.length) return;
      animation.hidden = false;
      select.replaceChildren(new Option('静止姿势', '-1'));
      clips.forEach((c, i) => select.add(new Option(c.name || '动画 ' + (i + 1), String(i))));
      mixer = new T.AnimationMixer(object);
      select.onchange = () => {
        mixer.stopAllAction();
        transport(false);
        action = null;
        const clip = clips[Number(select.value)];
        seek.disabled = play.disabled = !clip;
        seek.value = 0;
        output.textContent = '0.00 秒';
        if (clip) {
          action = mixer.clipAction(clip).reset().play();
          seek.max = clip.duration;
          mixer.update(0);
        }
        render();
      };
      play.onclick = () => transport(!playing);
      seek.oninput = () => {
        transport(false);
        mixer.setTime(+seek.value);
        output.textContent = (+seek.value).toFixed(2) + ' 秒';
        render();
      };
      select.onchange();
    }
    function display() {
      let triangles = 0,
        vertices = 0,
        count = 0;
      for (const [index, { node, material }] of entryList.entries()) {
        node.visible =
          activeFilter === 'all' ||
          (activeFilter === 'scene' && node.userData.active !== false) ||
          index === activeFilter;
        node.material = node.isPoints
          ? material
          : mode === 'wire'
            ? wire
            : mode === 'solid'
              ? solid
              : material;
        if (!node.visible) continue;
        const g = node.geometry,
          n = g.getAttribute('position').count;
        vertices += n;
        if (!node.isPoints) triangles += Math.floor((g.index?.count ?? n) / 3);
        count++;
      }
      stats.textContent =
        count +
        ' 个网格 · ' +
        vertices.toLocaleString() +
        ' 顶点 · ' +
        triangles.toLocaleString() +
        ' 三角面';
      for (const b of parts.children)
        b.setAttribute('aria-pressed', String(b.dataset.filter === String(activeFilter)));
      for (const b of all('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
      render();
    }
    function fillList() {
      const button = (label, filter, detail) => {
        const b = document.createElement('button');
        b.textContent = label;
        b.dataset.filter = filter;
        if (detail) {
          const small = document.createElement('small');
          small.textContent = detail;
          b.append(small);
        }
        b.onclick = () => {
          activeFilter = filter;
          display();
          fit();
        };
        parts.append(b);
      };
      button('全部网格', 'all');
      activeFilter = 'all';
      if (entryList.some((e) => e.node.userData.active === false)) {
        button('仅场景中显示的部件', 'scene');
        activeFilter = 'scene';
      }
      entryList.forEach(({ node, material }, i) => {
        const mats = [].concat(material);
        const detail = mats.map((m) => (m.name || '默认材质') + (m.map ? ' · 贴图' : '')).join('、');
        button(node.name || '网格 ' + (i + 1), i, detail);
      });
    }
    async function load() {
      const seq = ++token;
      clear();
      status.hidden = false;
      status.textContent = '正在读取模型与贴图…';
      dialog.dataset.state = 'loading';
      try {
        const result = asset.kind === 'GLB' ? await glb(asset, w) : await cocos(asset, w, get);
        if (seq !== token) {
          dispose(result.object);
          return;
        }
        object = result.object;
        object.traverse((node) => {
          if ((node.isMesh || node.isPoints) && node.geometry.getAttribute('position'))
            entryList.push({ node, material: node.material });
        });
        scene.add(object);
        fillList();
        setupClips(result.clips);
        display();
        fit();
        const caption =
          asset.kind === 'GLB'
            ? ''
            : '预览使用主贴图和绑定姿势，光照与着色以游戏为准。';
        const points = entryList.some((e) => e.node.isPoints)
          ? '点集按原始顶点展示，未展开的粒子不显示三角面。'
          : '';
        $('.mv-caption').textContent =
          (result.missing ? '当前关卡有 ' + result.missing + ' 个网格尚未载入。' : '') + points + caption;
        status.hidden = true;
        dialog.dataset.state = 'ready';
        tick();
      } catch (error) {
        if (seq !== token) return;
        clear();
        dialog.dataset.state = 'error';
        status.textContent = '模型预览失败 · ' + error.message;
      }
    }
    try {
      renderer = new T.WebGLRenderer({
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
        powerPreference: 'low-power',
      });
    } catch {
      dialog.dataset.state = 'error';
      status.textContent = '此浏览器无法初始化 WebGL 2，请启用硬件加速后重新打开预览。';
      return;
    }
    stage.append(renderer.domElement);
    scene = new T.Scene();
    camera = new T.PerspectiveCamera(34, 1, 0.01, 1000);
    controls = new T.OrbitControls(camera, renderer.domElement);
    controls.mouseButtons.MIDDLE = controls.mouseButtons.RIGHT;
    controls.autoRotateSpeed = 1.65;
    controls.addEventListener('change', render);
    illuminate(scene);
    function size() {
      const width = Math.max(1, stage.clientWidth),
        height = Math.max(1, stage.clientHeight);
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      fit();
    }
    size();
    resize = new ResizeObserver(size);
    resize.observe(stage);
    $('[data-refresh]').onclick = load;
    $('[data-reset]').onclick = stage.ondblclick = fit;
    $('[data-rotate]').onclick = (e) => {
      controls.autoRotate = !controls.autoRotate;
      e.currentTarget.setAttribute('aria-pressed', String(controls.autoRotate));
      tick();
    };
    $('[data-light]').onclick = (e) => {
      const light = stage.classList.toggle('mv-light');
      e.currentTarget.setAttribute('aria-pressed', String(light));
      e.currentTarget.textContent = light ? '深色背景' : '浅色背景';
    };
    for (const btn of all('[data-mode]'))
      btn.onclick = () => {
        mode = btn.dataset.mode;
        display();
      };
    load();
  }
  return { combine, open, thumbnail };
})();
