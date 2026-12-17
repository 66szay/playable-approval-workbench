const runtimes = Object.create(null);
const fetchText = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw Error('资源读取失败 ' + r.status);
  return r.text();
};
const loadImage = (url) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(Error('Spine纹理解码失败'));
    img.src = url;
  });

export async function createSpine(canvas, payload) {
  if (!Object.hasOwn(window.reviewSpine, payload.version)) throw Error('需要 Spine 3.8 或 4.2 运行库');
  const s = (runtimes[payload.version] ||= window.reviewSpine[payload.version]()),
    old = payload.version === '3.8',
    w = old ? s.webgl : s;
  const ctx = new w.ManagedWebGLRenderingContext(canvas, {
    alpha: true,
    premultipliedAlpha: false,
    preserveDrawingBuffer: true,
  });
  try {
    const binary = payload.spine.format === 'binary';
    const input = binary
      ? fetch(payload.file.url)
          .then((r) => r.arrayBuffer())
          .then((buf) => new Uint8Array(buf))
      : fetchText(payload.file.url);
    const [raw, atlasText, images] = await Promise.all([
      input,
      fetchText(payload.atlas_url),
      Promise.all(payload.pages.map(async (p) => [p.name, await loadImage(p.url)])),
    ]);
    const textures = new Map(images.map(([name, img]) => [name, new w.GLTexture(ctx, img, false)]));
    const atlas = old
      ? new s.TextureAtlas(atlasText, (name) => textures.get(name))
      : new s.TextureAtlas(atlasText);
    if (!old)
      for (const page of atlas.pages) {
        const texture = textures.get(page.name);
        if (!texture) throw Error('缺少图集页 ' + page.name);
        page.setTexture(texture);
      }
    if (old) {
      // 3.8覆盖page尺寸后产生的UV偏差按每一页独立校正，保留源atlas和纹理字节。
      const declared = new Map();
      for (const block of atlasText.split(/\r?\n\s*\r?\n/)) {
        const lines = block.trim().split(/\r?\n/);
        const size = /^size:\s*(\d+)\s*,\s*(\d+)/m.exec(block);
        if (lines.length && size) declared.set(lines[0].trim(), [+size[1], +size[2]]);
      }
      for (const page of atlas.pages) {
        const size = declared.get(page.name);
        if (!size) continue;
        const sx = page.width / size[0],
          sy = page.height / size[1];
        for (const r of atlas.regions)
          if (r.page === page) {
            r.u *= sx;
            r.u2 *= sx;
            r.v *= sy;
            r.v2 *= sy;
          }
        page.width = size[0];
        page.height = size[1];
      }
    }
    const loader =
      payload.spine.format === 'binary'
        ? new s.SkeletonBinary(new s.AtlasAttachmentLoader(atlas))
        : new s.SkeletonJson(new s.AtlasAttachmentLoader(atlas));
    const data = loader.readSkeletonData(raw),
      skeleton = new s.Skeleton(data);
    const shader = w.Shader.newTwoColoredTextured(ctx),
      batch = new w.PolygonBatcher(ctx),
      renderer = new w.SkeletonRenderer(ctx),
      matrix = new (w.Matrix4 || s.Matrix4)();
    const world = () =>
      old ? skeleton.updateWorldTransform() : skeleton.updateWorldTransform(s.Physics.update);
    let animation = data.animations[0]?.name,
      skin = data.skins[0]?.name,
      state,
      duration = 0,
      lastTime = 0,
      bounds,
      zoom = 1;
    const pma = /^\s*pma:\s*true\s*$/m.test(atlasText);
    function reset() {
      state = new s.AnimationState(new s.AnimationStateData(data));
      skeleton.setToSetupPose();
      if (skin) skeleton.setSkinByName(skin);
      if (animation) state.setAnimation(0, animation, false);
      state.apply(skeleton);
      world();
      lastTime = 0;
    }
    function step(dt) {
      state.update(dt);
      state.apply(skeleton);
      if (!old) skeleton.update(dt);
      world();
    }
    function select(name = animation, skinName = skin) {
      animation = name;
      skin = skinName;
      duration = animation ? data.findAnimation(animation)?.duration || 0 : 0;
      reset();
      if (!Number.isFinite(duration) || duration < 0 || duration > 3600) throw Error('动画时长超出预览范围');
      // A serialized UI transform uses the source setup bounds, not the
      // envelope swept by every hidden attachment across the whole animation.
      if (payload.inLayout && data.width > 0 && data.height > 0) {
        bounds = { x: data.x || 0, y: data.y || 0, w: data.width, h: data.height };
        return duration;
      }
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      const count = Math.max(1, Math.min(180, Math.ceil(duration * 30)));
      for (let i = 0; i <= count; i++) {
        if (i) step(duration / count);
        const offset = new s.Vector2(),
          size = new s.Vector2(),
          order = skeleton.drawOrder;
        try {
          skeleton.drawOrder = order.filter((slot) => (slot.color?.a ?? 1) > 0.045);
          skeleton.getBounds(offset, size, []);
        } finally {
          skeleton.drawOrder = order;
        }
        if ([offset.x, offset.y, size.x, size.y].every(Number.isFinite) && size.x >= 0 && size.y >= 0) {
          minX = Math.min(minX, offset.x);
          minY = Math.min(minY, offset.y);
          maxX = Math.max(maxX, offset.x + size.x);
          maxY = Math.max(maxY, offset.y + size.y);
        }
      }
      bounds = Number.isFinite(minX)
        ? { x: minX, y: minY, w: Math.max(maxX - minX, 1), h: Math.max(maxY - minY, 1) }
        : { x: -100, y: -100, w: 200, h: 200 };
      reset();
      return duration;
    }
    function draw(time) {
      if (time < lastTime) reset();
      const delta = Math.max(0, time - lastTime);
      if (delta > 0.15) {
        for (let t = 0; t < delta; ) {
          const d = Math.min(1 / 30, delta - t);
          step(d);
          t += d;
        }
      } else step(delta);
      lastTime = time;
      const ratio = Math.min(devicePixelRatio || 1, 2),
        width = Math.max(1, Math.round(canvas.clientWidth * ratio)),
        height = Math.max(1, Math.round(canvas.clientHeight * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const scale = (Math.max(bounds.w / width, bounds.h / height) * (payload.inLayout ? 1 : 1.12)) / zoom,
        viewW = width * scale,
        viewH = height * scale;
      matrix.ortho2d(bounds.x + bounds.w / 2 - viewW / 2, bounds.y + bounds.h / 2 - viewH / 2, viewW, viewH);
      const gl = ctx.gl;
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      shader.bind();
      shader.setUniformi(w.Shader.SAMPLER, 0);
      shader.setUniform4x4f(w.Shader.MVP_MATRIX, matrix.values);
      batch.begin(shader);
      renderer.premultipliedAlpha = pma;
      renderer.draw(batch, skeleton);
      batch.end();
      shader.unbind();
    }
    select();
    return {
      get duration() {
        return duration;
      },
      speed: 1,
      animations: data.animations.map((x) => x.name),
      skins: data.skins.map((x) => x.name),
      select,
      draw,
      setZoom: (value) => (zoom = value),
      description: `Spine ${payload.spine.export_version} · ${skeleton.bones.length} 骨骼 · ${atlas.pages.length} 纹理页 · ${pma ? 'PMA' : 'straight alpha'}`,
      dispose() {
        batch.dispose();
        shader.dispose();
        for (const t of textures.values()) t.dispose();
        ctx.gl.getExtension('WEBGL_lose_context')?.loseContext();
      },
    };
  } catch (err) {
    ctx.gl.getExtension('WEBGL_lose_context')?.loseContext();
    throw err;
  }
}
