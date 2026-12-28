((web) => {
  'use strict';

  // Use the engine's actual projection, including edits made while the director is paused.
  web.createCamera = function ({cc, camera, config}) {
    const {Vec3, Mat4, Camera} = cc;
    const node = camera.node;
    const settings = {position:[0, 3, 8], target:[0, 0, 0], projection:'perspective', fov:45,
      orthoHeight:5, near:0.1, far:100, ...config.camera};
    const view = {vp:new Float32Array(16), eye:new Float32Array(3),
      right:new Float32Array(3), up:new Float32Array(3)};
    const sun = {vp:new Float32Array(16), direction:new Float32Array(3)};
    function upAxis(direction) {
      return Math.abs(direction.y) > 0.999 ? new Vec3(0,0,-1) : new Vec3(0,1,0);
    }
    function setCamera(patch) {
      Object.assign(settings, patch);
      if ('projection' in patch) camera.projection = patch.projection === 'orthographic'
        ? Camera.ProjectionType.ORTHO : Camera.ProjectionType.PERSPECTIVE;
      for (const key of ['near','far','fov','orthoHeight']) {
        if (key in patch) camera[key] = patch[key];
      }
      if (patch.position) node.setWorldPosition(new Vec3(...patch.position));
      if (patch.target || patch.position) {
        const target = new Vec3(...settings.target);
        const axis = Vec3.subtract(new Vec3(), node.worldPosition, target);
        if (!axis.length()) throw Error('相机位置与目标不能重合');
        node.lookAt(target, upAxis(axis.normalize()));
      }
    }
    setCamera(settings);

    function update(width, height) {
      const native = camera.camera;
      if (native.width !== width || native.height !== height) native.resize(width, height);
      native.update(true);
      Mat4.toArray(view.vp, native.matViewProj);
      const m = native.matView;
      view.right.set([m.m00, m.m04, m.m08]);
      view.up.set([m.m01, m.m05, m.m09]);
      const p = node.worldPosition;
      view.eye.set([p.x, p.y, p.z]);
      return view;
    }

    // The directional light's orthographic volume is centered on the configured focus.
    function updateLight(render) {
      const target = new Vec3(...settings.target);
      const light = new Vec3(...render.light);
      if (!light.length()) throw Error('方向光向量不能为零');
      light.normalize();
      const span = render.shadowSize ?? Math.max(8, Vec3.distance(node.worldPosition, target));
      const eye = Vec3.scaleAndAdd(new Vec3(), target, light, span * 2);
      const v = Mat4.lookAt(new Mat4(), eye, target, upAxis(light));
      const p = Mat4.ortho(new Mat4(), -span, span, -span, span, 0.01, span * 4);
      Mat4.toArray(sun.vp, Mat4.multiply(p, p, v));
      sun.direction.set([light.x, light.y, light.z]);
      return sun;
    }
    return {setCamera, update, updateLight};
  };
})(window.CocosWeb);
