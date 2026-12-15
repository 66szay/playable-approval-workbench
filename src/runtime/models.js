// Preview-frame adapter. Let the game's own loader resolve compressed bundles,
// deduplication and sub-assets. No geometry or textures cross the frame until requested.
export function createReviewModelReader() {
  const ids = new WeakMap();
  let nextId = 0;
  function id(mesh) {
    if (mesh.uuid || mesh._uuid) return mesh.uuid || mesh._uuid;
    if (!ids.has(mesh)) ids.set(mesh, 'mesh-' + ++nextId);
    return ids.get(mesh);
  }
  function inventory() {
    const cc = window.cc,
      scene = cc?.director?.getScene?.(),
      meshes = new Map();
    if (!scene) return meshes;
    function register(mesh, renderer, live = false) {
      if (!mesh?.readAttribute) return;
      const key = id(mesh);
      const record = meshes.get(key) || { mesh, users: [], key };
      if (renderer && !record.renderer) {
        record.renderer = renderer;
        record.name = mesh.name || renderer.node.name;
      }
      if (live && record.users.length < 500) {
        const node = renderer.node;
        record.users.push({ node: node.uuid, path: node.getPathInHierarchy?.() || node.name });
      }
      meshes.set(key, record);
    }
    function visit(root, live) {
      for (const r of root?.getComponentsInChildren?.('cc.MeshRenderer') || []) register(r.mesh, r, live);
    }
    visit(scene, true);
    // Prefabs supply material bindings even for the next scene's cached meshes.
    cc.assetManager?.assets?.forEach?.((asset) => {
      if (cc.Prefab && asset instanceof cc.Prefab) visit(asset.data, false);
      else if (cc.Mesh && asset instanceof cc.Mesh) register(asset);
    });
    return meshes;
  }
  function readMaterial(material, images) {
    const props = material?._props?.[0] || {};
    const texture =
      props.mainTexture ||
      props.albedoMap ||
      props.baseColorMap ||
      Object.values(props).find((t) => t?.image?.data);
    const image = texture?.image,
      bitmap = image?.data;
    const key = image?.uuid || texture?.uuid;
    if (key && bitmap && !images.has(key)) {
      try {
        let src = bitmap.src;
        // Some Cocos adapters decode into ImageBitmap and revoke the blob URL.
        if (!src?.startsWith('data:image/')) {
          const c = document.createElement('canvas');
          const factor = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
          c.width = Math.max(1, bitmap.width * factor);
          c.height = Math.max(1, bitmap.height * factor);
          c.getContext('2d').drawImage(bitmap, 0, 0, c.width, c.height);
          src = c.toDataURL();
        }
        images.set(key, src);
      } catch {
        /* A protected or compressed GPU texture can still use solid mode. */
      }
    }
    const c = props.mainColor || props.albedo || props.baseColor;
    const color = c?.r != null ? [c.r, c.g, c.b].map((v) => v / 255) : null;
    return {
      name: material?.name || '默认材质',
      color,
      texture: images.has(key) ? key : null,
      vertexColors: material?._defines?.[0]?.USE_VERTEX_COLOR,
    };
  }
  function read(keys, meshes) {
    const images = new Map(),
      parts = [];
    let vertices = 0;
    for (const key of keys) {
      const record = meshes.get(key);
      if (!record) continue;
      const { mesh, renderer } = record;
      const matrix = renderer?.node?.worldMatrix;
      const transform = matrix
        ? Array.from({ length: 16 }, (_, i) => matrix['m' + String(i).padStart(2, '0')])
        : null;
      const primitives = [];
      for (const [i, primitive] of mesh.struct.primitives.entries()) {
        const attr = (name) => mesh.readAttribute(i, name);
        const positions = attr('a_position');
        if (!positions?.length) continue;
        vertices += positions.length / 3;
        if (vertices > 2000000) throw Error('当前模型超过 200 万顶点，请选择单个网格查看');
        primitives.push({
          positions,
          indices: mesh.readIndices(i),
          normals: attr('a_normal'),
          uv: attr('a_texCoord'),
          colors: attr('a_color'),
          material: readMaterial(
            renderer?.sharedMaterials?.[primitive.materialIdx ?? i] || renderer?.sharedMaterials?.[0],
            images,
          ),
        });
      }
      if (primitives.length)
        parts.push({
          key,
          name: record.name || mesh.name || key,
          transform,
          primitives,
          active: !!renderer?.node?.activeInHierarchy && renderer.enabled !== false,
        });
    }
    if (!parts.length) throw Error('场景尚未载入这个网格。进入对应关卡，刷新模型列表后再试。');
    return { parts, images: Array.from(images) };
  }
  return (p) => {
    const meshes = inventory();
    if (p.action === 'previewModels') return read(p.keys, meshes);
    return [...meshes.values()].map(({ name, key, mesh, users }) => ({
      key,
      name: name || mesh.name || key,
      kind: users.length ? 'Cocos 场景网格' : 'Cocos 缓存网格',
      refs: [],
      users,
    }));
  };
}
