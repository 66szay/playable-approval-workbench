((web) => {
  'use strict';

  // Keep native cc.Material identity in TS and one GPU state per material/scene.
  const createBase = web.createMaterials;
  const scenes = new WeakMap();

  function stateFor(config) {
    if (!scenes.has(config)) scenes.set(config, {materials:new Map(), effects:new Map()});
    return scenes.get(config);
  }

  function channels(value, spec, key) {
    const width = spec.width;
    const axes = spec.color ? 'rgba' : 'xyzw';
    const entries = width === 1 ? [value] : Array.isArray(value) ? value :
      Array.from(axes.slice(0, width), axis => value?.[axis]);
    if (entries.length !== width || !entries.every(v => Number.isFinite(v) && Number.isFinite(Math.fround(v))))
      throw Error('材质属性值无效 ' + key);
    if (spec.color && entries.some(v => v < 0 || v > 255))
      throw Error('颜色分量应为 0 到 255 ' + key);
    return entries;
  }
  function srgb(v) {
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }

  function paintState(cc, id, config) {
    const scene = stateFor(config);
    if (scene.materials.has(id)) return scene.materials.get(id);
    if (!Object.hasOwn(config.materials, id)) throw Error('未定义材质 ' + id);
    const data = config.materials[id], effect = config.programs[data.effect];
    if (!effect) throw Error('未定义 Effect ' + data.effect);
    if (!scene.effects.has(data.effect)) {
      const asset = new cc.EffectAsset();
      asset._uuid = data.effect;
      asset.name = data.effectName;
      scene.effects.set(data.effect, asset);
    }
    const material = new cc.Material();
    material._uuid = id;
    material.name = data.name;
    Object.defineProperty(material, 'effectAsset', {value:scene.effects.get(data.effect), configurable:true});
    const values = new Map(), uniforms = Object.create(null);
    for (const [name, width] of Object.entries(effect.uniforms)) uniforms[name] = new Float32Array(width);
    material.setProperty = (key, value, pass) => {
      if (!Object.hasOwn(effect.properties, key) || (pass != null && pass !== 0))
        throw Error('无此材质属性或 Pass ' + material.name + '.' + key);
      const spec = effect.properties[key];
      const entries = channels(value ?? spec.default, spec, key);
      const [target, suffix] = spec.target.split('.');
      const offset = suffix ? 'xyzw'.indexOf(suffix) : 0;
      const field = uniforms[target];
      entries.forEach((v, i) => {
        if (spec.color) v = v / 255;
        field[offset + i] = spec.linear && i < 3 ? srgb(v) : v;
      });
      values.set(key, spec.color ? new cc.Color(...entries) : spec.width === 1 ? entries[0] :
        new cc['Vec' + spec.width](...entries));
    };
    material.getProperty = (key, pass) => pass == null || pass === 0 ? values.get(key) : undefined;
    for (const [key, value] of Object.entries(data.props)) material.setProperty(key, value);
    const obj = {material, uniforms};
    scene.materials.set(id, obj);
    return obj;
  }

  web.localMaterial = (cc, id, config) => paintState(cc, id, config).material;

  web.createMaterials = async function (context, gpu) {
    const {cc, config} = context;
    const {gl, pipeline, report} = gpu;
    const fallback = await createBase({...context, config:{...config, materials:{}}}, gpu);
    const programs = new Map(), paints = new Map();
    for (const [id, data] of Object.entries(config.materials)) {
      const {uniforms} = paintState(cc, id, config);
      const effect = config.programs[data.effect];
      const defines = Object.keys(data.defines).sort().map(k => '#define ' + k + ' ' + Number(data.defines[k]) + '\n').join('');
      const variant = data.effect + ':' + defines;
      if (!programs.has(variant)) {
        try {
          const vertex = defines + effect.vertex;
          const depth = pipeline(vertex, 'void main(){}');
          const lit = pipeline(vertex, defines + effect.fragment);
          programs.set(variant, {lit, depth});
        } catch (e) {
          throw Error('着色器编译失败 ' + effect.name + ' · ' + data.name + ' · ' + e.message);
        }
      }
      paints.set(id, {uniforms, program:programs.get(variant), blend:false});
    }
    report.shaderVariants = programs.size;
    report.materials = paints.size;

    function resolve(item) {
      if (item == null) return null;
      if (Array.isArray(item)) return item.map(resolve);
      const id = typeof item === 'object' ? item._uuid ?? item.uuid ?? item.__uuid__ : item;
      if (!paints.has(id)) throw Error('找不到原生材质 ' + id);
      return paints.get(id);
    }

    let camera, light, elapsed = 0, delta = 0;
    function frame(view, sun, dt) {
      camera = view;
      light = sun;
      delta = dt;
      elapsed += dt;
    }
    function bindView(u, shadow) {
      if (u.cc_matViewProj) gl.uniformMatrix4fv(u.cc_matViewProj, false, shadow ? light.vp : camera.vp);
      if (u.cc_mainLitDir) gl.uniform4f(u.cc_mainLitDir,
        -light.direction[0], -light.direction[1], -light.direction[2], 0);
      if (u.cc_cameraPos) gl.uniform4f(u.cc_cameraPos, ...camera.eye, 1);
      if (u.cc_time) gl.uniform4f(u.cc_time, elapsed, delta, report.frames, 0);
    }
    function apply(u, paint, shadow) {
      if (!paint.program) return fallback.apply(u, paint, shadow);
      for (const name in paint.uniforms) {
        const v = paint.uniforms[name];
        if (u[name]) gl['uniform' + v.length + 'fv'](u[name], v);
      }
    }
    return {...fallback, resolve, apply, frame, bindView};
  };
})(window.CocosWeb);
