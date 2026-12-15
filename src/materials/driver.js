// Shared by the preview and exported games. Only the preview asks for inspection.
export function createReviewMaterials(shaders, rawOnly = false) {
  const groups = new Map(),
    edits = new Map(),
    originals = new Map(),
    originalTextures = new Map();
  let engine = '',
    textures = new Map(),
    typeNames = new Map();
  const api = () => window.项目材质;
  const keyFor = (group, key) => JSON.stringify([group, key]);
  const bindings = new Map(),
    createdInstances = new Map();
  function scan(selectedNode, selectedElement, elementId) {
    groups.clear();
    bindings.clear();
    if (!rawOnly && api()?.schema) {
      engine = 'project';
      for (const [id, spec] of Object.entries(api().schema))
        groups.set(id, { id, label: id, info: spec.能力 + ' · 共享项目参数', usage: spec.说明 });
    } else if (!rawOnly && window.cc?.director?.getScene()) {
      engine = 'cocos';
      typeNames = new Map(
        Object.entries(cc.gfx.Type)
          .filter(([, n]) => typeof n === 'number')
          .map(([name, n]) => [n, name]),
      );
      const seen = new Map(),
        root = cc.director.getScene();
      function visit(node, path, inSelection) {
        inSelection ||= node.uuid === selectedNode;
        for (const [index, component] of node.components.entries()) {
          if (typeof component.getRenderMaterial !== 'function') continue;
          const slots = component.sharedMaterials?.length || 1;
          for (let slot = 0; slot < slots; slot++) {
            const mat = component.getRenderMaterial(slot);
            if (!mat?.passes?.length) continue;
            const ref = path + ' @' + index + '[' + slot + ']',
              target = 'slot/' + ref;
            const stable = mat.uuid && !mat.parent && !/^\w+\.\d+$/.test(mat.uuid) ? mat.uuid : ref;
            let id = seen.get(mat);
            if (!id) {
              id =
                createdInstances.get(target)?.instance === mat
                  ? target
                  : !groups.has('cc/' + stable)
                    ? 'cc/' + stable
                    : 'cc/' + ref;
              seen.set(mat, id);
              groups.set(id, {
                id,
                label: (mat.parent?.name || mat.name || node.name) + (mat.parent ? ' · 对象实例' : ''),
                info: mat.effectAsset?.name || 'Effect',
                mat,
                users: [],
                owners: [],
              });
            }
            const owner = {
              node: node.uuid,
              path: decodeURIComponent(path),
              type: cc.js?.getClassName?.(component) || component.constructor.name,
              index,
              slot,
              target,
              selected: inSelection,
            };
            const group = groups.get(id);
            group.owners.push(owner);
            group.users.push(component);
            bindings.set(target, { component, slot, owner, label: group.label });
          }
        }
        const positions = new Map();
        for (const child of node.children) {
          const n = positions.get(child.name) || 0;
          positions.set(child.name, n + 1);
          visit(child, path + '/' + encodeURIComponent(child.name) + (n ? '#' + n : ''), inSelection);
        }
      }
      visit(root, encodeURIComponent(root.name), false);
      for (const [id, b] of createdInstances)
        if (!b.component.isValid || !b.instance.isValid) createdInstances.delete(id);
      textures = new Map();
      cc.assetManager?.assets?.forEach((tex) => {
        if (tex?.uuid && typeof tex.getGFXTexture === 'function' && tex.getGFXTexture())
          textures.set(tex.uuid, tex);
      });
    } else {
      engine = 'webgl';
      for (const group of shaders?.groups() || []) {
        const canvas = group.gl.canvas,
          context = group.id.split('/')[1];
        const path = (canvas?.id ? 'canvas#' + canvas.id : '画布') + ' · WebGL 上下文 ' + context;
        const node = canvas?.isConnected && elementId ? elementId(canvas) : 'webgl-context/' + context;
        groups.set(group.id, {
          ...group,
          usage: '参数作用于使用此程序的绘制调用。',
          owners: [
            { node, path, target: group.id, selected: !!selectedElement && canvas === selectedElement },
          ],
        });
      }
    }
    return {
      engine,
      groups: Array.from(groups.values(), ({ id, label, info, usage, owners = [] }) => ({
        id,
        label,
        info,
        usage,
        owners,
      })),
    };
  }
  function resolveGroup(id) {
    const b = bindings.get(id);
    if (!b) return groups.get(id);
    if (!b.component.isValid) return;
    const mat = b.component.getRenderMaterial(b.slot);
    if (mat) return { id, label: b.label, mat, users: [b.component] };
  }
  function isolate(id) {
    const b = bindings.get(id);
    if (!b) return;
    const { component, slot } = b,
      current = component.getRenderMaterial(slot);
    if (current?.parent) {
      if (
        [...bindings.values()].some(
          (other) => other !== b && other.component.getRenderMaterial(other.slot) === current,
        )
      )
        throw Error('此实例由多个材质槽共用，无法独立写入');
      return;
    }
    const instance = component.getMaterialInstance?.(slot);
    if (!instance || instance === current) throw Error('此组件没有提供独立材质实例');
    createdInstances.set(id, { component, slot, parent: current, instance });
  }
  function release(id) {
    const b = createdInstances.get(id);
    if (!b) return;
    if (b.component.isValid && b.component.getRenderMaterial(b.slot) === b.instance)
      b.component.setSharedMaterial(b.parent, b.slot, true);
    createdInstances.delete(id);
  }
  const shape = {
    INT: 1,
    INT2: 2,
    INT3: 3,
    INT4: 4,
    FLOAT: 1,
    FLOAT2: 2,
    FLOAT3: 3,
    FLOAT4: 4,
    MAT3: 9,
    MAT4: 16,
  };
  function cocosFields(group) {
    const result = [];
    group.mat.passes.forEach((pass, i) => {
      const props = pass.properties || {};
      const names = new Set(Object.keys(props));
      // Some effects omit editor properties for members of material-owned uniform blocks.
      for (const block of pass.shaderInfo?.blocks || []) {
        if (!pass._blocks?.[block.binding] || block.set !== 1) continue;
        for (const member of block.members || []) {
          if (!Object.values(props).some((p) => p.handleInfo?.[0] === member.name)) names.add(member.name);
        }
      }
      for (const name of names) {
        const handle = pass.getHandle(name);
        if (!handle) continue;
        const type = typeNames.get((handle >>> 26) & 63),
          count = (handle >>> 12) & 255;
        const meta = props[name] || {},
          size = shape[type],
          binding = (handle >>> 20) & 63;
        const field = {
          key: i + '/' + name,
          label: name,
          info: 'Pass ' + (i + 1) + ' · ' + type,
          pass,
          name,
          handle,
          type,
          count,
          size,
          i,
        };
        if (size) {
          if (!pass._blocks?.[binding]) continue;
          field.kind = size === 1 && count === 1 ? 'number' : 'vector';
          field.integer = type.startsWith('INT');
          field.color = size === 4 && count === 1 && (meta.linear || /color|tone|tint/i.test(name));
          field.linear = !!meta.linear;
          field.value = readUniform(field);
          field.range = meta.editor?.range;
        } else if (type?.startsWith('SAMPLER') && count === 1) {
          field.kind = 'select';
          const bound = pass.descriptorSet?.getTexture(binding);
          const token = keyFor(group.id, field.key);
          const tracked = originalTextures.get(token);
          const loaded = Array.from(textures).find(([, t]) => t.getGFXTexture() === bound)?.[0];
          if (bound && !loaded && !tracked)
            originalTextures.set(token, { tex: bound, sampler: pass.descriptorSet.getSampler(binding) });
          const current = loaded || (bound ? '@input' : '');
          const compatible = Array.from(textures).filter(([, t]) => t.getGFXTexture()?.type === bound?.type);
          field.options = [['', 'Effect 默认纹理'], ...compatible.map(([id, t]) => [id, t.name || id])];
          if (originalTextures.has(token)) field.options.push(['@input', '源试玩绑定纹理']);
          field.original = originalTextures.get(token);
          field.value = current;
        } else {
          field.kind = 'readonly';
          field.value = '当前引擎未提供此类型的材质写入接口';
        }
        result.push(field);
      }
      for (const def of pass.shaderInfo?.defines || []) {
        if (def.name.startsWith('CC_') || def.name === 'USE_INSTANCING') continue;
        const options = def.type === 'boolean' ? [false, true] : def.options;
        if (!options && !def.range) continue;
        const raw = pass.defines[def.name] ?? options?.[0] ?? def.range[0];
        result.push({
          i,
          pass,
          group,
          macro: def,
          key: i + '/#' + def.name,
          label: def.name,
          info: 'Pass ' + (i + 1) + ' · Shader 宏',
          kind: options ? 'select' : 'number',
          options: options?.map((v) => [String(v), v === true ? '开启' : v === false ? '关闭' : String(v)]),
          value: options ? String(raw) : raw,
          range: def.range,
          integer: !options,
        });
      }
    });
    return result;
  }
  function readUniform(f) {
    const values = [];
    for (let j = 0; j < f.count; j++) {
      const cls = f.size <= 4 ? 'Vec' + f.size : 'Mat' + Math.sqrt(f.size);
      const v = f.pass.getUniform(f.handle + j * f.size, f.size === 1 ? 0 : new cc[cls]());
      if (f.size === 1) values.push(v);
      else cc[cls].toArray(values, v, values.length);
    }
    return values.length === 1 ? values[0] : values;
  }
  function fields(id) {
    const group = resolveGroup(id);
    if (!group) throw Error('材质已离开场景，请刷新');
    if (engine === 'cocos') return cocosFields(group);
    if (engine === 'webgl') return shaders.fields(id);
    return Object.entries(api().schema[id].属性).map(([key, a]) => ({
      key,
      label: key,
      info: a.说明,
      kind: a.类型 === '颜色' ? 'color' : 'number',
      value: api().get(id)[key],
      defaultValue: a.默认值,
      range: a.类型 === '颜色' ? null : [a.最小值, a.最大值, a.步长],
    }));
  }
  function describe(id) {
    return fields(id).map(({ pass, handle, group, macro, original, ...f }) => f);
  }
  function validate(f, value) {
    if (f.kind === 'color' && /^#[0-9a-f]{6}$/i.test(value)) return;
    if (f.kind === 'select' && f.options.some(([k]) => k === value)) return;
    const arr = f.kind === 'vector' ? value : [value];
    if (
      ['number', 'vector'].includes(f.kind) &&
      Array.isArray(arr) &&
      arr.length === (f.value.length || 1) &&
      arr.every(
        (v) =>
          Number.isFinite(v) &&
          (!f.integer || Number.isInteger(v)) &&
          (!f.range || (v >= f.range[0] && v <= f.range[1])),
      )
    )
      return;
    throw Error(f.label + ' 的数值、分量或范围无效');
  }
  function writeCocos(f, value) {
    if (f.macro) {
      const name = f.macro.name,
        before = f.pass.defines[name];
      const val =
        f.macro.type === 'boolean' ? value === 'true' : f.macro.type === 'number' ? Number(value) : value;
      f.pass.defines[name] = val;
      if (!f.pass.tryCompile()) {
        if (before === undefined) delete f.pass.defines[name];
        else f.pass.defines[name] = before;
        f.pass.tryCompile();
        throw Error('Shader 变体未能编译 · ' + name);
      }
      for (const component of f.group.users)
        for (const sub of component.model?.subModels || [])
          if (sub.passes.includes(f.pass)) sub.onPipelineStateChanged();
      return;
    }
    if (f.kind === 'select') {
      const tex = textures.get(value);
      if (value === '@input' && f.original) {
        f.pass.bindTexture((f.handle >>> 20) & 63, f.original.tex);
        if (f.original.sampler) f.pass.bindSampler((f.handle >>> 20) & 63, f.original.sampler);
      } else if (tex) {
        f.pass.bindTexture((f.handle >>> 20) & 63, tex.getGFXTexture());
        f.pass.bindSampler((f.handle >>> 20) & 63, tex.getGFXSampler());
      } else f.pass.resetTexture(f.name);
      return;
    }
    const values = Array.isArray(value) ? value : [value];
    for (let j = 0; j < f.count; j++) {
      const cls = f.size <= 4 ? 'Vec' + f.size : 'Mat' + Math.sqrt(f.size);
      const v = f.size === 1 ? values[j] : cc[cls].fromArray(new cc[cls](), values, j * f.size);
      f.pass.setUniform(f.handle + j * f.size, v);
    }
  }
  function set(id, key, value) {
    let f = fields(id).find((p) => p.key === key);
    if (!f) throw Error('未知参数 ' + key);
    validate(f, value);
    if (engine === 'project') {
      api().set(id, key, value);
      return;
    }
    const wasShared =
      bindings.has(id) && !bindings.get(id).component.getRenderMaterial(bindings.get(id).slot)?.parent;
    if (bindings.has(id)) {
      const existing = createdInstances.has(id);
      try {
        isolate(id);
        f = fields(id).find((p) => p.key === key);
        if (!f) throw Error('对象实例缺少参数 ' + key);
        validate(f, value);
        writeCocos(f, value);
      } catch (e) {
        if (!existing) release(id);
        throw e;
      }
    }
    const token = keyFor(id, key);
    if (!originals.has(token)) originals.set(token, f.value);
    if (engine === 'webgl') shaders.set(id, key, value);
    else if (!bindings.has(id)) writeCocos(f, value);
    edits.set(token, { group: id, key, value });
    return wasShared;
  }
  function reset(id) {
    if (engine === 'project') {
      api().reset(id);
      return;
    }
    for (const [token, row] of edits) {
      if (id !== undefined && row.group !== id) continue;
      if (resolveGroup(row.group) && !createdInstances.has(row.group)) {
        if (engine === 'webgl') shaders.reset(row.group, row.key);
        else set(row.group, row.key, originals.get(token));
      }
      edits.delete(token);
      originals.delete(token);
      originalTextures.delete(token);
    }
    for (const target of [...createdInstances.keys()]) if (id === undefined || id === target) release(target);
  }
  function snapshot() {
    return engine === 'project'
      ? api().snapshot()
      : { version: 1, engine, overrides: Array.from(edits.values()) };
  }
  function apply(config) {
    if (engine === 'project') return api().importSnapshot(config);
    if (config?.version !== 1 || config.engine !== engine || !Array.isArray(config.overrides))
      throw Error('配置与当前材质类型不符');
    const rows = config.overrides;
    for (const { group, key, value } of rows) {
      const f = fields(group).find((f) => f.key === key);
      if (!f) throw Error('找不到参数 ' + key);
      validate(f, value);
    }
    const previous = snapshot();
    try {
      reset();
      for (const r of rows) set(r.group, r.key, r.value);
    } catch (e) {
      reset();
      for (const r of previous.overrides) set(r.group, r.key, r.value);
      throw e;
    }
  }
  return {
    scan,
    describe,
    set,
    reset,
    snapshot,
    apply,
    hasGroup: (id) => !!resolveGroup(id),
    prime: (rows) => shaders?.prime(rows),
  };
}
