// Same-topology Three scenes can redraw without reconstructing a WebGL
// context. Never mutate a shared GPU buffer or recreate a disposed mesh.
export function createThreeHistory(read) {
  let saved;
  function capture() {
    const app = read();
    if (!app) return null;
    const { scene, camera } = app;
    const list = [];
    let unsupported = false;
    scene.traverse((n) => {
      if (
        list.length >= 700 ||
        n.isSkinnedMesh ||
        n.isInstancedMesh ||
        n.morphTargetInfluences?.length ||
        n.matrixAutoUpdate === false ||
        n.material?.isShaderMaterial ||
        Array.isArray(n.material)
      )
        unsupported = true;
      else list.push(n);
    });
    if (unsupported) return null;
    if (!list.includes(camera)) list.push(camera);
    const values = new Float64Array(list.length * 15);
    const refs = list.map((n, i) => {
      const c = n.material?.color;
      values.set(
        [
          n.visible ? 1 : 0,
          n.position.x,
          n.position.y,
          n.position.z,
          n.quaternion.x,
          n.quaternion.y,
          n.quaternion.z,
          n.quaternion.w,
          n.scale.x,
          n.scale.y,
          n.scale.z,
          c?.r,
          c?.g,
          c?.b,
          n.material?.opacity,
        ],
        i * 15,
      );
      return [n.id, n.parent?.id, n.material?.id, n.geometry?.id];
    });
    const projection = camera.projectionMatrix.toArray();
    return { state: { refs, values, projection }, bytes: values.byteLength + list.length * 96 + 256 };
  }
  function apply(s) {
    const app = read();
    if (!app) return false;
    const { scene, camera, renderer } = app;
    const list = [];
    scene.traverse((n) => list.push(n));
    if (!list.includes(camera)) list.push(camera);
    if (
      list.length !== s.refs.length ||
      list.some((n, i) => {
        const [id, parent, material, geo] = s.refs[i];
        return (
          n.id !== id || n.parent?.id !== parent || n.material?.id !== material || n.geometry?.id !== geo
        );
      })
    )
      return false;
    const v = s.values;
    for (let i = 0; i < list.length; i++) {
      const n = list[i],
        k = i * 15;
      n.visible = !!v[k];
      n.position.fromArray(v, k + 1);
      n.quaternion.fromArray(v, k + 4);
      n.scale.fromArray(v, k + 8);
      if (n.material?.color && Number.isFinite(v[k + 11])) n.material.color.fromArray(v, k + 11);
      if (n.material && Number.isFinite(v[k + 14])) n.material.opacity = v[k + 14];
    }
    camera.projectionMatrix.fromArray(s.projection);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    if (app.reviewRender) app.reviewRender(scene, camera);
    else renderer.render(scene, camera);
    return true;
  }
  return {
    capture,
    show(state) {
      saved ||= capture()?.state;
      return !!saved && apply(state);
    },
    leave() {
      if (saved && !apply(saved)) throw Error('Three.js 场景结构已改变');
      saved = null;
    },
  };
}
