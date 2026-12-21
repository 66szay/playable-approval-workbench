// A recorded static draw may outlive its model or renderer. Retain only the
// native source assets, never the old component, node, model or a material
// instance (its owner points back into the game). The engine still controls
// resource disposal. No addRef/decRef or GPU copies are needed on eviction.
const fields = [
  'visibility',
  'priority',
  'shadowCastingMode',
  'receiveShadow',
  'shadowBias',
  'shadowNormalBias',
];

function rendererType(cc) {
  // Tree-shaken Creator builds can register the class without exporting it.
  return cc.js?.getClassByName?.('cc.MeshRenderer') || cc.MeshRenderer;
}

function alive(cc, value) {
  return !!value && value.isValid !== false && cc.isValid?.(value, true) !== false;
}

function asset(cc, value, type) {
  return (
    typeof type === 'function' &&
    value?.constructor === type &&
    alive(cc, value) &&
    !value.node &&
    !value.owner &&
    !value._owner &&
    !value.parent &&
    !value._parent &&
    !Object.keys(value._callbackTable || {}).length
  );
}

function geometry(cc, mesh) {
  if (
    !asset(cc, mesh, cc.Mesh) ||
    mesh._initialized === false ||
    mesh.struct?.dynamic ||
    mesh.struct?.morph ||
    mesh.morphRendering
  )
    return null;
  return mesh.renderingSubMeshes;
}

// Called only for a new recorded model binding. Reuse this description with
// that binding until its owner, submeshes, or material passes change.
export function captureMesh(model) {
  try {
    const cc = window.cc;
    const Type = rendererType(cc);
    const node = model?.node;
    if (
      typeof Type !== 'function' ||
      model?.type !== 0 ||
      !alive(cc, model) ||
      !alive(cc, node) ||
      (model.transform && model.transform !== node)
    )
      return null;
    const source = node.getComponent(Type);
    if (
      source?.constructor !== Type ||
      source.model !== model ||
      !alive(cc, source) ||
      source.enabledInHierarchy === false ||
      source.isGlobalStandardSkinObject ||
      source.bakeSettings?.texture ||
      source.bakeSettings?.useLightProbe ||
      source.bakeSettings?.reflectionProbe
    )
      return null;
    const mesh = source.mesh;
    const parts = geometry(cc, mesh);
    if (!parts?.length || parts.length !== model.subModels?.length) return null;
    // Reading .materials or .material here would allocate owner-bound instances.
    const shared = source.sharedMaterials;
    const slots = [];
    let bytes = 256;
    for (let i = 0; i < parts.length; i++) {
      const material = shared[i],
        sub = model.subModels[i];
      if (
        !asset(cc, material, cc.Material) ||
        source.getRenderMaterial(i) !== material ||
        !alive(cc, parts[i]) ||
        sub.subMesh !== parts[i] ||
        !material.passes?.length ||
        material.passes.length !== sub.passes?.length ||
        !material.passes.every((p, j) => alive(cc, p) && sub.passes[j] === p)
      )
        return null;
      const passes = material.passes.map((p) => new WeakRef(p));
      slots.push(Object.freeze({ material, part: new WeakRef(parts[i]), passes: Object.freeze(passes) }));
      bytes += 96 + 32 * passes.length;
    }
    const settings = {};
    for (const name of fields) {
      const value = source[name];
      if (Number.isFinite(value) || typeof value === 'boolean') settings[name] = value;
    }
    return Object.freeze({ mesh, slots: Object.freeze(slots), settings: Object.freeze(settings), bytes });
  } catch {
    // A missing or private renderer still permits recorded bounds and notes.
    return null;
  }
}

// The caller owns this disposable, inactive node, including cleanup if adding
// the component fails. Activation will create its model in the render scene.
export function restoreMesh(node, descriptor) {
  const cc = window.cc;
  const Type = rendererType(cc);
  if (typeof Type !== 'function' || !alive(cc, node) || node.activeInHierarchy || node.components?.length)
    throw Error('历史网格需要独立的未激活节点');
  const { mesh, slots, settings } = descriptor;
  const parts = geometry(cc, mesh);
  if (!parts?.length || parts.length !== slots.length) throw Error('历史网格已不可用');
  // Validate every slot before creating a component. A disposed material would
  // otherwise be silently replaced with the engine's missing-material shader.
  const materials = slots.map(({ material, part, passes }, i) => {
    if (
      !alive(cc, parts[i]) ||
      part.deref() !== parts[i] ||
      !asset(cc, material, cc.Material) ||
      passes.length !== material.passes?.length ||
      !passes.every((p, j) => alive(cc, material.passes[j]) && p.deref() === material.passes[j])
    )
      throw Error('历史子网格或材质已不可用');
    return material;
  });
  const renderer = node.addComponent(Type);
  if (renderer?.constructor !== Type || !alive(cc, renderer)) throw Error('无法创建历史网格渲染器');
  for (const name of fields) if (Object.hasOwn(settings, name)) renderer[name] = settings[name];
  renderer.sharedMaterials = materials;
  renderer.mesh = mesh;
  if (renderer.mesh !== mesh || !materials.every((m, i) => renderer.getRenderMaterial(i) === m))
    throw Error('历史网格绑定失败');
  return renderer;
}
