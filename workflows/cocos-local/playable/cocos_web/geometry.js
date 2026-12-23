((web) => {
  'use strict';

  // These models participate in Cocos' own scene graph, visibility and world-bound queries.
  // The custom pipeline below owns vertex buffers, so the engine needs no imported .mesh file.
  function surfaceType(cc) {
    const name = 'CocosWebSurface';
    return cc.js.getClassByName(name) || cc._decorator.ccclass(name)(class extends cc.Component {
      bind(scene, parts) {
        const model = this.model = cc.director.root.createModel(cc.renderer.scene.Model);
        model.node = model.transform = this.node;
        const low = [Infinity, Infinity, Infinity], high = low.map(v => -v);
        for (const p of parts) for (let i = 0; i < 3; ++i) {
          low[i] = Math.min(low[i], p.min[i]);
          high[i] = Math.max(high[i], p.max[i]);
        }
        model.createBoundingShape(new cc.Vec3(...low), new cc.Vec3(...high));
        model.updateWorldBound();
        model.enabled = this.enabledInHierarchy;
        scene.renderScene.addModel(model);
      }
      onEnable() { if (this.model) this.model.enabled = true; }
      onDisable() { if (this.model) this.model.enabled = false; }
      release() {
        if (this.model) cc.director.root.destroyModel(this.model);
        this.model = null;
      }
      onDestroy() { this.release(); }
    });
  }

  web.createGeometry = async function ({cc, scene, asset, config}, gpu, materials) {
    const {gl, make, buffer, attribute} = gpu;
    const Surface = surfaceType(cc);
    const meshes = new Map(), objects = new Map();
    const builtins = new Map([
      ['box', () => cc.primitives.box()],
      ['sphere', () => cc.primitives.sphere(0.5, {segments:24})],
      ['plane', () => cc.primitives.plane({width:1, length:1, widthSegments:1, lengthSegments:1})],
      ['cylinder', () => cc.primitives.cylinder(0.5, 0.5, config.creatorGraph ? 2 : 1)],
      ['cone', () => cc.primitives.cone(0.5, 1)]
    ]);
    function primitive(shape) {
      const vao = make('VertexArray');
      gl.bindVertexArray(vao);
      [shape.positions, shape.normals, shape.uvs].forEach((values, i) => {
        buffer(gl.ARRAY_BUFFER, new Float32Array(values));
        attribute(i, i === 2 ? 2 : 3, gl.FLOAT);
      });
      buffer(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(shape.indices));
      const xyz = v => [v.x, v.y, v.z];
      return {vao, min:xyz(shape.minPos), max:xyz(shape.maxPos), material:materials.white,
        count:shape.indices.length, type:gl.UNSIGNED_SHORT, offset:0};
    }

    // POSITION values are little-endian float32. Honor interleaved buffer strides as well
    // as accessor offsets when computing bounds for exporters that omit min/max.
    function bounds(bytes, position, stride) {
      if (position.min && position.max) return {min:position.min, max:position.max};
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const min = [Infinity, Infinity, Infinity], max = min.map(v => -v);
      for (let k = 0; k < position.count; ++k) {
        const base = (position.byteOffset || 0) + k * (stride || 12);
        for (let axis = 0; axis < 3; ++axis) {
          const v = view.getFloat32(base + 4 * axis, true);
          min[axis] = Math.min(min[axis], v);
          max[axis] = Math.max(max[axis], v);
        }
      }
      return {min, max};
    }

    async function glb(id) {
      const {bytes} = asset(id);
      const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const u32 = off => header.getUint32(off, true);
      if (u32(0) !== 0x46546c67 || u32(4) !== 2 || u32(8) !== bytes.length || u32(16) !== 0x4e4f534a)
        throw Error('GLB 2.0 文件格式错误 ' + id);
      const end = 20 + u32(12);
      const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, end)));
      if (u32(end + 4) !== 0x004e4942) throw Error('GLB 缺少内嵌二进制数据 ' + id);
      function slice(index) {
        const v = doc.bufferViews[index];
        const start = end + 8 + (v.byteOffset || 0);
        return bytes.subarray(start, start + v.byteLength);
      }
      const paints = await materials.fromGLB(doc, slice);
      // One GPU buffer per view, even when several attributes or primitives share it.
      const buffers = new Map();
      function bind(target, index) {
        const key = target + '/' + index;
        if (!buffers.has(key)) buffers.set(key, buffer(target, slice(index)));
        else gl.bindBuffer(target, buffers.get(key));
      }
      const parts = doc.meshes.map(mesh => mesh.primitives.map((p, slot) => {
        const vao = make('VertexArray');
        gl.bindVertexArray(vao);
        ['POSITION', 'NORMAL', 'TEXCOORD_0', 'COLOR_0'].forEach((key, slot) => {
          const a = doc.accessors[p.attributes[key]];
          if (!a) return;
          bind(gl.ARRAY_BUFFER, a.bufferView);
          const stride = doc.bufferViews[a.bufferView].byteStride || 0;
          attribute(slot, Number(a.type.at(-1)), a.componentType, !!a.normalized, stride, a.byteOffset || 0);
        });
        const pos = doc.accessors[p.attributes.POSITION], idx = doc.accessors[p.indices];
        if (idx) bind(gl.ELEMENT_ARRAY_BUFFER, idx.bufferView);
        const extents = bounds(slice(pos.bufferView), pos, doc.bufferViews[pos.bufferView].byteStride);
        return {vao, slot, ...extents, count:idx?.count ?? pos.count, type:idx?.componentType,
          offset:idx?.byteOffset || 0, material:paints[p.material] || materials.white};
      }));
      let roots = doc.scenes?.[doc.scene ?? 0]?.nodes;
      if (!roots) {
        const children = new Set(doc.nodes.flatMap(n => n.children || []));
        roots = doc.nodes.map((_, i) => i).filter(i => !children.has(i));
      }
      return {roots, nodes:doc.nodes, parts};
    }
    for (const id of config.models || []) meshes.set(id, await glb(id));
    gl.bindVertexArray(null);

    function attach(node, {mesh, meshIndex, material, castShadow = true}) {
      if (objects.has(node)) throw Error('节点已挂载模型 ' + node.name);
      if (!meshes.has(mesh) && builtins.has(mesh)) {
        meshes.set(mesh, {builtin:[primitive(builtins.get(mesh)())]});
        gl.bindVertexArray(null);
      }
      const source = meshes.get(mesh);
      if (!source) throw Error('未载入模型 ' + mesh);
      const entry = {surfaces:[], roots:[], castShadow, override:materials.resolve(material)};
      objects.set(node, entry);
      function add(n, parts) {
        const component = n.addComponent(Surface);
        component.bind(scene, parts);
        entry.surfaces.push({component, parts, matrix:new Float32Array(16)});
      }
      function visit(index, parent) {
        const raw = source.nodes[index], n = new cc.Node(raw.name || mesh + '-' + index);
        parent.addChild(n);
        if (parent === node) entry.roots.push(n);
        if (raw.matrix) n.matrix = cc.Mat4.fromArray(new cc.Mat4(), raw.matrix);
        else {
          if (raw.translation) n.setPosition(...raw.translation);
          if (raw.rotation) n.setRotation(new cc.Quat(...raw.rotation));
          if (raw.scale) n.setScale(...raw.scale);
        }
        if (raw.mesh !== undefined) add(n, source.parts[raw.mesh]);
        for (const child of raw.children || []) visit(child, n);
      }
      if (source.builtin) add(node, source.builtin);
      else if (meshIndex != null) {
        if (!source.parts[meshIndex]) throw Error('GLB 子网格不存在 ' + mesh + '/' + meshIndex);
        add(node, source.parts[meshIndex]);
      } else for (const index of source.roots) visit(index, node);
      return entry.surfaces[0]?.component.model;
    }
    function detach(node) {
      const object = objects.get(node);
      if (!object) return;
      objects.delete(node);
      for (const {component} of object.surfaces) {
        if (!cc.isValid(component)) continue;
        component.release();
        component.destroy();
      }
      for (const root of object.roots) if (cc.isValid(root)) root.destroy();
    }
    function setMaterial(node, id) {
      const entry = objects.get(node);
      if (!entry) throw Error('节点没有模型 ' + node.name);
      entry.override = materials.resolve(id);
    }
    function dispose() {
      for (const node of objects.keys()) detach(node);
    }
    return {objects, attach, detach, setMaterial, dispose};
  };
})(window.CocosWeb);
