// Installed inside the game's window. Also serialized into a tuned HTML export.
export function installReviewParams(overrides = {}, changed) {
  const existing = window.__playableReviewParamsRuntime;
  if (existing) {
    existing.overlay(overrides);
    return existing;
  }
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
  function jsonValue(value) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
    if (Array.isArray(value)) return value.every(jsonValue);
    if (typeof value === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(value))) {
      return Object.entries(value).every(([key, v]) => !forbidden.has(key) && jsonValue(v));
    }
    return Number.isFinite(value);
  }
  const changes = Object.create(null),
    bindings = new Map();
  let input = window.__PC_PARAMS__,
    current = input,
    report = null,
    observedScene,
    latestReport;
  function combine() {
    current = input;
    if (!Object.keys(changes).length || input?.压缩参数) return;
    current = { ...input, values: { ...input?.values, ...changes } };
  }
  function overlay(values) {
    Object.assign(changes, values);
    combine();
  }
  // A previously exported game can set (and decompress) its own startup values
  // later in the head. Layer edited keys onto those values before game startup.
  Object.defineProperty(window, '__PC_PARAMS__', {
    configurable: true,
    get: () => current,
    set: (value) => {
      input = value;
      combine();
    },
  });
  overlay(overrides);

  function accept(data) {
    if (data?.version !== 2 || !Array.isArray(data.descriptors)) return;
    latestReport = data;
    const fields = data.descriptors.filter((field) => field && typeof field.path === 'string' && field.path);
    report = {
      descriptors: copy(fields).map((d) =>
        d.target?.injector && d.target.injector !== 'head-script' ? { ...d, readonly: true } : d,
      ),
      values: copy(data.values || {}),
    };
    changed?.();
  }
  if (changed || typeof window.__PARAMS_BRIDGE__ !== 'function') {
    const previous = window.__PARAMS_BRIDGE__;
    window.__PARAMS_BRIDGE__ = function (data) {
      accept(data);
      if (typeof previous === 'function') return previous.call(this, data);
    };
  }

  const dimensions = {
    vector2: ['x', 'y'],
    vector3: ['x', 'y', 'z'],
    vector4: ['x', 'y', 'z', 'w'],
    size: ['width', 'height'],
    rect: ['x', 'y', 'width', 'height'],
  };
  const classes = {
    quat: 'Quat',
    color: 'Color',
    vector4: 'Vec4',
    vector3: 'Vec3',
    vector2: 'Vec2',
    size: 'Size',
    rect: 'Rect',
  };
  const simple = new Set(['number', 'integer', 'range', 'percent', 'boolean', 'string', 'textarea', 'enum']);
  const aliases = {
    float: 'number',
    int: 'integer',
    bool: 'boolean',
    vec2: 'vector2',
    vec3: 'vector3',
    vec4: 'vector4',
    text: 'string',
    multiline: 'textarea',
    array: 'list',
  };
  function infer(value, engine) {
    for (const [type, name] of Object.entries(classes)) {
      if (typeof engine?.[name] === 'function' && value instanceof engine[name]) return type;
    }
    if (Array.isArray(value)) return value.length && value.every(Array.isArray) ? 'matrix' : 'list';
    return typeof value;
  }
  function supported(value, type, engine) {
    if (simple.has(type) || own(classes, type)) return true;
    if (type === 'curve') return Array.isArray(value) && jsonValue(value);
    return (
      (type === 'list' || type === 'matrix') &&
      Array.isArray(value) &&
      value.every((item) => supported(item, infer(item, engine), engine))
    );
  }
  function encode(value, type, engine) {
    if (type === 'color')
      return (
        '#' + ['r', 'g', 'b', 'a'].map((k) => Math.round(value[k]).toString(16).padStart(2, '0')).join('')
      );
    if (type === 'quat') {
      const v = engine.Quat.toEuler(new engine.Vec3(), value);
      return [v.x, v.y, v.z].join(',');
    }
    if (own(dimensions, type)) return dimensions[type].map((k) => value[k]).join(',');
    if (type === 'curve') return copy(value);
    if (Array.isArray(value)) return value.map((item) => encode(item, infer(item, engine), engine));
    return value;
  }
  function decode(value, type, sample, engine, options = {}) {
    type = own(aliases, type) ? aliases[type] : type;
    const invalid = () => {
      throw Error('参数值与声明类型不符 · ' + type);
    };
    if (type === 'color') {
      if (typeof value !== 'string' || !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value))
        invalid();
      if (!engine) return value;
      const hex = value.length < 6 ? Array.from(value.slice(1), (n) => n + n).join('') : value.slice(1);
      const parts = hex.match(/../g).map((pair) => parseInt(pair, 16));
      return new engine.Color(parts[0], parts[1], parts[2], parts[3] ?? 255);
    }
    if (type === 'quat' || own(dimensions, type)) {
      const keys = type === 'quat' ? ['x', 'y', 'z'] : dimensions[type];
      const vector = Array.isArray(value)
        ? value
        : typeof value === 'string'
          ? value.split(',')
          : value && typeof value === 'object'
            ? keys.map((key) => value[key])
            : [];
      const parts = vector.map((n) =>
        typeof n === 'number' || (typeof n === 'string' && n.trim()) ? Number(n) : NaN,
      );
      if (parts.length !== (type === 'quat' ? 3 : dimensions[type].length) || !parts.every(Number.isFinite))
        invalid();
      if (!engine) return value;
      if (type === 'quat') return engine.Quat.fromEuler(new engine.Quat(), ...parts);
      return new engine[classes[type]](...parts);
    }
    if (type === 'curve') {
      if (
        !Array.isArray(value) ||
        !value.every((k) => Number.isFinite(k?.time) && Number.isFinite(k?.value) && jsonValue(k))
      )
        invalid();
      return copy(value);
    }
    if (type === 'list' || type === 'matrix') {
      // Some Cocos HTML Shell builds serialize array overrides as JSON strings.
      // Only decode at the typed engine boundary, never coerce arbitrary text fields.
      if (engine && typeof value === 'string') {
        try {
          value = JSON.parse(value);
        } catch {
          invalid();
        }
      }
      if (!Array.isArray(value)) invalid();
      if (type === 'matrix' && value.some((row) => !Array.isArray(row) || row.length !== value[0].length))
        invalid();
      function item(v, old, declared) {
        const kind = !declared || declared === 'auto' ? infer(engine ? (old ?? v) : v, engine) : declared;
        return decode(v, kind, old, engine, options.itemOptions || options.column);
      }
      return value.map((v, i) =>
        type === 'matrix'
          ? v.map((cell, j) =>
              item(cell, sample?.[i]?.[j] ?? sample?.[0]?.[j], options.columnTypes?.[j] ?? options.itemType),
            )
          : item(v, sample?.[i] ?? sample?.[0], options.itemType ?? options.column?.type),
      );
    }
    if (['integer', 'range', 'number', 'percent'].includes(type)) {
      if (
        !Number.isFinite(value) ||
        (type === 'integer' && !Number.isInteger(value)) ||
        (type === 'percent' && (value < 0 || value > 1)) ||
        (options.min != null && value < options.min) ||
        (options.max != null && value > options.max)
      )
        invalid();
    } else if (type === 'enum') {
      if (
        options.items?.length &&
        !options.items.some((item) => (typeof item === 'object' ? item?.value : item) === value)
      )
        invalid();
    } else if (!engine && !simple.has(type)) {
      if (
        !jsonValue(value) ||
        typeof value !== typeof sample ||
        Array.isArray(value) !== Array.isArray(sample)
      )
        invalid();
    } else if (
      type === 'boolean'
        ? typeof value !== 'boolean'
        : !['string', 'textarea'].includes(type) || typeof value !== 'string'
    )
      invalid();
    return value;
  }
  const escapePath = (name) =>
    String(name).replace(/[%/@.\[\]]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
  function scan(scene, engine, key) {
    if (!scene || observedScene === scene) return;
    observedScene = scene;
    bindings.clear();
    function walk(node, path) {
      const counts = new Map();
      for (const component of node.components || node._components || []) {
        const name = engine.getClassName?.(component) || component.constructor.name;
        const index = counts.get(name) || 0;
        counts.set(name, index + 1);
        const chain = [];
        for (let proto = Object.getPrototypeOf(component); proto; proto = Object.getPrototypeOf(proto)) {
          if (own(proto, key) && proto[key] instanceof Map) chain.unshift(proto[key]);
        }
        const metadata = new Map(chain.flatMap((item) => [...item]));
        for (const [field, declaration] of metadata) {
          if (!(field in component)) continue;
          const id = path + '@' + escapePath(name) + '[' + index + '].' + escapePath(field);
          try {
            const spec = typeof declaration === 'string' ? { label: declaration } : declaration || {};
            const base = component[field],
              options = { ...spec.options };
            const attrs = component.constructor.__attrs__;
            const enumItems = attrs?.[field + '$_$enumList'];
            if (!options.items && Array.isArray(enumItems))
              options.items = enumItems.map((item) => ({ label: item.name, value: item.value }));
            const type = spec.type || (options.items?.length ? 'enum' : infer(base, engine));
            const editable =
              supported(base, type, engine) &&
              !spec.readonly &&
              !spec.hidden &&
              (!spec.target?.injector || spec.target.injector === 'head-script');
            const initial = supported(base, type, engine) ? copy(encode(base, type, engine)) : null;
            const descriptor = {
              ...spec,
              path: id,
              label: spec.label || field,
              type,
              options,
              default: initial,
              readonly: !editable,
            };
            const binding = {
              descriptor,
              read: () => (supported(base, type, engine) ? encode(component[field], type, engine) : null),
              convert: (value) => decode(value, type, base, engine, options),
              write: (value) => {
                component[field] = value;
              },
            };
            bindings.set(id, binding);
            if (editable && current?.values && own(current.values, id))
              binding.write(binding.convert(current.values[id]));
          } catch (error) {
            console.warn('工作台无法读取或应用参数', id, error);
          }
        }
      }
      counts.clear();
      for (const child of node.children || []) {
        const index = counts.get(child.name) || 0;
        counts.set(child.name, index + 1);
        walk(child, path + '/' + escapePath(child.name) + '[' + index + ']');
      }
    }
    walk(scene, escapePath(scene.name || 'Scene'));
    changed?.();
  }
  // Creator projects can call this synchronously in their startup component.
  // Auto-discovery also covers declared fields when there is no manager.
  const externalRuntime = window.__PC_RUNTIME__;
  if (!externalRuntime || externalRuntime.用途 === '正式参数')
    window.__PC_RUNTIME__ = { version: 2, 应用: scan };
  function discover(cc = window.cc) {
    if (window.__PC_RUNTIME__?.应用 !== scan) return;
    const scene = cc?.director?.getScene?.();
    if (scene)
      scan(
        scene,
        {
          Color: cc.Color,
          Vec2: cc.Vec2,
          Vec3: cc.Vec3,
          Vec4: cc.Vec4,
          Quat: cc.Quat,
          Size: cc.Size,
          Rect: cc.Rect,
          getClassName: cc.js?.getClassName,
        },
        '__pcParamMetaList__',
      );
  }
  function list() {
    discover();
    const published = window.PcParamsReport;
    if (published && published !== latestReport) accept(published);
    const values = { ...report?.values },
      descriptors = new Map((report?.descriptors || []).map((d) => [d.path, d]));
    for (const [path, binding] of bindings) {
      descriptors.set(path, binding.descriptor);
      values[path] = copy(binding.read());
    }
    const scene = window.playableReviewScene;
    const runtimeNodes =
      document.getElementById('playable-workbench') && typeof scene?.nodes === 'function'
        ? scene
            .nodes()
            .filter((n) => n.bound !== false)
            .map((n) => n.id)
        : [];
    return { descriptors: Array.from(descriptors.values()), values, runtimeNodes };
  }
  async function apply(values) {
    if (!values || typeof values !== 'object' || Array.isArray(values) || !jsonValue(values))
      throw Error('参数方案包含无效值');
    const snapshot = list(),
      fields = new Map(snapshot.descriptors.map((d) => [d.path, d]));
    const pending = [],
      pure = Object.create(null);
    for (const [path, value] of Object.entries(values)) {
      const d = fields.get(path);
      if (
        !d ||
        path.split(/[./@\[\]]/).some((part) => forbidden.has(part)) ||
        d.readonly ||
        d.hidden ||
        (d.target?.injector && d.target.injector !== 'head-script')
      ) {
        throw Error('此参数无法在工作台中写入 · ' + path);
      }
      const binding = bindings.get(path);
      if (binding) pending.push([binding, binding.convert(value), binding.convert(binding.read())]);
      else {
        const base = own(snapshot.values, path) ? snapshot.values[path] : d.default;
        decode(value, d.type || infer(base), base, null, d.options);
        pure[path] = value;
      }
    }
    let reloadRequired = false,
      written = 0,
      setterCalled = false;
    try {
      for (const [binding, value] of pending) {
        written++;
        binding.write(value);
      }
      if (Object.keys(pure).length) {
        if (typeof window.playableReviewParams?.apply === 'function') {
          setterCalled = true;
          reloadRequired = (await window.playableReviewParams.apply(copy(pure))) === false;
          if (!reloadRequired && report) Object.assign(report.values, pure);
        } else reloadRequired = true;
      }
    } catch (error) {
      while (written) {
        const [binding, , before] = pending[--written];
        try {
          binding.write(before);
        } catch {}
      }
      if (setterCalled) {
        const previous = Object.fromEntries(
          Object.keys(pure).map((k) => [k, snapshot.values[k] ?? fields.get(k).default]),
        );
        try {
          await window.playableReviewParams.apply(previous);
        } catch {}
      }
      throw error;
    }
    overlay(values);
    return { reloadRequired };
  }
  const controller = { overlay, list, apply, discover };
  window.__playableReviewParamsRuntime = controller;
  // Independent exports need the same discovery even if no inspector is open.
  function onLoad() {
    let attempts = 0;
    const attach = (cc) => {
      if (!cc?.director) return false;
      discover(cc);
      cc.director.on?.(cc.Director?.EVENT_AFTER_SCENE_LAUNCH || 'director_after_scene_launch', () =>
        discover(cc),
      );
      return true;
    };
    const timer = setInterval(() => {
      if (++attempts > 120 || attach(window.cc)) {
        clearInterval(timer);
        return;
      }
      if (window.System?.has?.('cc')) {
        const cc = window.System.get('cc');
        if (attach(cc)) clearInterval(timer);
      }
    }, 250);
    if (attach(window.cc)) clearInterval(timer);
  }
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', onLoad, { once: true });
  else onLoad();
  return controller;
}
