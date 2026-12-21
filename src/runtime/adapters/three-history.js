import { historyOverrides } from './history-overrides.js';

// Same-topology Three scenes can redraw without reconstructing a WebGL
// context. Never mutate a shared GPU buffer or recreate a disposed mesh.
export function createThreeHistory(read) {
  let saved, shown, ids, overrides;
  function capture(backup = false) {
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
    const state = { refs, values, projection };
    // Only the one live backup owns references. If an asynchronous loader
    // adds or detaches a mesh during inspection, undo on the original objects
    // and materials, without applying the old pose to a replacement.
    if (backup) state.live = { app, list, materials: list.map((n) => n.material) };
    return { state, bytes: values.byteLength + list.length * 96 + 256 };
  }
  function apply(s, changes) {
    const app = s.live?.app || read();
    if (!app) return false;
    const { scene, camera, renderer } = app;
    const list = s.live?.list || [];
    if (!s.live) {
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
    }
    const v = s.values;
    for (let i = 0; i < list.length; i++) {
      const n = list[i],
        k = i * 15;
      const edit = changes?.get('three:' + n.id);
      n.visible = edit?.localVisible ?? !!v[k];
      if (edit?.position) n.position.fromArray(edit.position);
      else n.position.fromArray(v, k + 1);
      if (edit?.rotation) {
        const [x, y, z] = edit.rotation.map((a) => (a * Math.PI) / 180);
        n.rotation.set(x, y, z, n.rotation.order);
      } else n.quaternion.fromArray(v, k + 4);
      if (edit?.scale) n.scale.fromArray(edit.scale);
      else n.scale.fromArray(v, k + 8);
      const material = s.live ? s.live.materials[i] : n.material;
      if (material?.color && Number.isFinite(v[k + 11])) material.color.fromArray(v, k + 11);
      if (material && Number.isFinite(v[k + 14])) material.opacity = v[k + 14];
    }
    camera.projectionMatrix.fromArray(s.projection);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    if (app.reviewRender) app.reviewRender(scene, camera);
    else renderer.render(scene, camera);
    return true;
  }
  function render(state, changes) {
    try {
      return apply(state, changes);
    } catch {
      return false;
    }
  }
  function leave() {
    shown = ids = overrides = null;
    if (saved && !render(saved)) return false;
    saved = null;
    return true;
  }
  return {
    capture: () => (saved ? null : capture()),
    show(state) {
      saved ||= capture(true)?.state;
      if (!saved || !render(state)) {
        leave();
        return false;
      }
      shown = state;
      ids = overrides = null;
      return true;
    },
    edit(edits) {
      if (!shown) return false;
      ids ||= new Set(shown.refs.map(([id]) => 'three:' + id));
      const next = historyOverrides(edits, ids);
      if (!next) return false;
      if (!render(shown, next)) {
        // A render hook may throw after the transforms have been applied.
        if (!render(shown, overrides)) leave();
        return false;
      }
      overrides = next;
      return true;
    },
    leave,
  };
}
