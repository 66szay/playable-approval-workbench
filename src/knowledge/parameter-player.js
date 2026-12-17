import {
  sampleCurve,
  sampleRange,
  particleBirths,
  seeded,
  clamp,
  estimateExtent,
  clipTime,
  particleFrame,
} from './preview-math.mjs';
const image = (url) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(Error('纹理无法解码：' + url));
    img.src = url;
  });
function drawSprite(ctx, img, record, width, height, frame) {
  const c = record?.crop;
  if (frame) {
    const sw = img.width / frame.x,
      sh = img.height / frame.y;
    ctx.drawImage(
      img,
      (frame.index % frame.x) * sw,
      Math.floor(frame.index / frame.x) * sh,
      sw,
      sh,
      -width / 2,
      -height / 2,
      width,
      height,
    );
  } else if (c && c.width > 0 && c.height > 0)
    ctx.drawImage(img, c.trimX, c.trimY, c.width, c.height, -width / 2, -height / 2, width, height);
  else ctx.drawImage(img, -width / 2, -height / 2, width, height);
}
export async function createParameterPlayer(canvas, payload) {
  const ctx = canvas.getContext('2d'),
    textures = new Map();
  let zoom = 1;
  const records =
    payload.kind === 'clip'
      ? payload.tracks.flatMap((t) => t.frames || []).filter(Boolean)
      : payload.emitters.map((e) => e.texture);
  await Promise.all(
    [...new Map(records.map((r) => [r.url, r])).values()].map(async (r) =>
      textures.set(r.url, await image(r.url)),
    ),
  );
  let lastVisible = 0;
  const emitters =
    payload.emitters?.map((e, index) => {
      const limit = Math.min(1800, Math.ceil(18000 / payload.emitters.length));
      let births = particleBirths(e, limit);
      const perUnit = sampleRange(e.rateOverDistance);
      if (!births.length && perUnit > 0) {
        e.distancePreview = true;
        births = particleBirths({ ...e, rateOverTime: { constant: perUnit * 150 } }, limit);
      }
      for (const [i, at] of births.entries()) {
        const life = sampleRange(
          e.startLifetime,
          at / (e.duration || 5),
          seeded(i * 19 + index * 10001 + 1),
          1,
        );
        lastVisible = Math.max(
          lastVisible,
          (at + Math.max(0.01, life)) / Math.max(0.01, e.simulationSpeed ?? 1),
        );
      }
      return { data: e, births, index };
    }) || [];
  if (payload.kind === 'particle' && !lastVisible) throw Error('未发现可独立演示的发射量，需在源场景触发。');
  if (
    payload.kind === 'clip' &&
    payload.tracks.length &&
    payload.tracks.every((t) => t.property === 'spriteFrame' && !t.frames?.some(Boolean))
  )
    throw Error('缺少源动画的序列帧纹理，可在文件与依赖中查看原始曲线。');
  const groups = new Map();
  for (const t of payload.tracks || []) {
    if (!groups.has(t.target)) groups.set(t.target, []);
    groups.get(t.target).push(t);
  }
  const extent = estimateExtent(payload);
  function prepare() {
    const ratio = Math.min(devicePixelRatio || 1, 2),
      width = Math.max(1, Math.round(canvas.clientWidth * ratio)),
      height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const scale = (Math.min(width, height) / (extent * 2.3)) * zoom;
    ctx.translate(width / 2, height / 2);
    ctx.scale(scale, scale);
    return scale;
  }
  function clip(time) {
    time = clipTime(time, payload.duration, payload.wrap_mode);
    const scale = prepare();
    let group = 0;
    for (const [name, tracks] of groups) {
      let x = 0,
        y = 0,
        sx = 1,
        sy = 1,
        rotation = 0,
        opacity = 1,
        sprite = null,
        width = 105,
        height = 105,
        color = null;
      for (const t of tracks) {
        const values = t.channels.map((c) => sampleCurve(c, time, t.property === 'scale' ? 1 : 0));
        switch (t.property) {
          case 'position':
            [x, y] = values;
            break;
          case 'scale':
            [sx, sy] = values;
            break;
          case 'eulerAngles':
            rotation = values[2] || 0;
            break;
          case 'rotation': {
            const c = t.channels[0],
              times = c._times || [];
            let i = 0;
            while (i + 1 < times.length && times[i + 1] <= time) i++;
            const q = c._values?.[i]?.value;
            if (q) rotation = (2 * Math.atan2(q.z, q.w) * 180) / Math.PI;
            break;
          }
          case 'opacity':
            opacity = values[0] / 255;
            break;
          case 'contentSize':
            [width, height] = values;
            break;
          case 'color':
            color = values;
            break;
          case 'spriteFrame': {
            const times = t.channels[0]._times;
            let i = 0;
            while (i + 1 < times.length && times[i + 1] <= time) i++;
            sprite = t.frames?.[i];
            break;
          }
        }
      }
      ctx.save();
      ctx.translate(x, -y);
      ctx.rotate((-rotation * Math.PI) / 180);
      ctx.scale(sx ?? 1, sy ?? 1);
      ctx.globalAlpha = clamp(opacity);
      if (sprite && textures.has(sprite.url)) {
        const img = textures.get(sprite.url),
          aspect = (sprite.crop?.width || img.width) / (sprite.crop?.height || img.height);
        drawSprite(ctx, img, sprite, width, width / aspect);
      } else if (!tracks.some((t) => t.property === 'spriteFrame')) {
        ctx.fillStyle = color
          ? `rgb(${color
              .slice(0, 3)
              .map((v) => clamp(v, 0, 255))
              .join(',')})`
          : '#71957b';
        ctx.fillRect(-width / 2, -height / 2, width, height);
        ctx.lineWidth = 1 / scale;
        ctx.strokeStyle = '#39644b';
        ctx.strokeRect(-width / 2, -height / 2, width, height);
        ctx.fillStyle = '#fff';
        ctx.font = '13px Microsoft YaHei';
        ctx.textAlign = 'center';
        ctx.fillText('节点示意', 0, -3);
        ctx.font = '10px Microsoft YaHei';
        ctx.fillText(name.slice(-12), 0, 15);
      }
      ctx.restore();
      group++;
    }
  }
  function particles(time) {
    const pixelScale = prepare();
    const minPixels = Math.min(canvas.width, canvas.height) * 0.032;
    for (const { data: e, births, index } of emitters) {
      const img = textures.get(e.texture.url),
        t = time * (e.simulationSpeed ?? 1),
        duration = e.duration || 5;
      for (let i = 0; i < births.length; i++) {
        const random = (n) => seeded(i * 19 + index * 10001 + n),
          life = Math.max(0.01, sampleRange(e.startLifetime, births[i] / duration, random(1), 1)),
          age = t - births[i];
        if (age < 0 || age >= life) continue;
        const progress = age / life,
          shape = e._shapeModule || {},
          angle = random(2) * Math.PI * 2,
          radius = shape._enable ? (shape.radius || 0) * Math.sqrt(random(3)) : 0,
          speed = sampleRange(e.startSpeed, 0, random(4)),
          gravity = sampleRange(e.gravityModifier, 0, random(5));
        let x = Math.cos(angle) * (radius + speed * age),
          y = Math.sin(angle) * (radius + speed * age) - 4.9 * gravity * age * age;
        const velocity = e._velocityOvertimeModule;
        if (velocity?._enable) {
          x += sampleRange(velocity.x, progress, random(11)) * age;
          y += sampleRange(velocity.y, progress, random(12)) * age;
        }
        let size = sampleRange(e.startSize || e.startSizeX, 0, random(6), 30);
        const over = e._sizeOvertimeModule;
        if (over?._enable) size *= sampleRange(over.size || over.x, progress, random(7), 1);
        const start = e.startColor?.color || e.startColor?.colorMin || { r: 255, g: 255, b: 255, a: 255 };
        let alpha = (start.a ?? 255) / 255;
        const colorOver = e._colorOverLifetimeModule;
        if (colorOver?._enable) {
          const grad = colorOver.color?.gradient || colorOver.color;
          const alphas = grad?.alphaKeys || grad?._alphaKeys;
          if (alphas?.length) {
            let j = 0;
            while (j + 1 < alphas.length && alphas[j + 1].time < progress) j++;
            const a = alphas[j],
              b = alphas[Math.min(j + 1, alphas.length - 1)],
              f = clamp((progress - a.time) / Math.max(0.001, b.time - a.time));
            alpha *= ((a.alpha ?? 255) + ((b.alpha ?? 255) - (a.alpha ?? 255)) * f) / 255;
          }
        }
        ctx.save();
        const trail = e.distancePreview ? ((births[i] * 150) % 240) - 120 : 0;
        ctx.translate(
          x * (e.scale?.x || 1) + (e.position?.x || 0) + trail,
          -y * (e.scale?.y || 1) - (e.position?.y || 0),
        );
        ctx.scale(e.scale?.x || 1, e.scale?.y || 1);
        let rotation = sampleRange(e.startRotation || e.startRotationZ, 0, random(8));
        if (e._rotationOvertimeModule?._enable)
          rotation += sampleRange(e._rotationOvertimeModule.z, progress, random(9)) * age;
        ctx.rotate(-rotation);
        ctx.globalAlpha = clamp(alpha);
        const sheet = e._textureAnimationModule;
        const frame = sheet?._enable ? particleFrame(sheet, progress, random(10)) : null;
        if (Number.isFinite(size) && size > 0) {
          // Small world-space particles otherwise vanish at card resolution.
          // Keep the original path and image aspect, with a screen-space floor.
          const visible = Math.max(
            size,
            minPixels / (pixelScale * Math.max(0.001, Math.abs(e.scale?.x || 1), Math.abs(e.scale?.y || 1))),
          );
          drawSprite(ctx, img, e.texture, visible, visible, frame);
        }
        ctx.restore();
      }
    }
  }
  const ping = payload.kind === 'clip' && (payload.wrap_mode & 22) === 22;
  return {
    duration: emitters.length
      ? Math.max(0.14, Math.min(60, lastVisible + 0.07))
      : (payload.duration || 1) * (ping ? 2 : 1),
    speed: payload.speed ?? 1,
    draw: payload.kind === 'clip' ? clip : particles,
    setZoom: (value) => (zoom = value),
    description:
      payload.kind === 'clip'
        ? `${payload.tracks.length} 条原始轨道 · 源速度 ${payload.speed ?? 1}× · ${ping ? '往返周期' : '单程'} · 节点示意 / 序列帧`
        : `${emitters.length} 个发射器 · 二维示意，微粒适度放大${emitters.some((d) => d.data.distancePreview) ? ' · 按直线移动演示距离发射' : ''}`,
    dispose() {
      textures.clear();
    },
  };
}
