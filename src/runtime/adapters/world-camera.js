import { drawPausedScene } from './cocos-history.js';

// Both views use the paused scene. Render the game composition on edits, then
// render the observer alone to the same swapchain before the browser presents.
window.createReviewWorldCamera = function (publish, projectPoint) {
  let observer = null,
    main = null,
    pivot = null,
    distance = 1;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  function projectCamera() {
    const scene = cc.director.getScene();
    const ui = new Set(scene.getComponentsInChildren('cc.Canvas').map((c) => c.cameraComponent));
    const uiMask = cc.Layers.Enum.UI_2D | cc.Layers.Enum.UI_3D;
    const cameras = scene
      .getComponentsInChildren('cc.Camera')
      .filter(
        (c) =>
          c !== observer &&
          c.enabledInHierarchy &&
          c.camera?.window?.swapchain &&
          !c.targetTexture &&
          c.visibility & ~uiMask,
      );
    return (
      cameras.find((c) => !ui.has(c) && /main|主相机/i.test(c.node.name)) ||
      cameras.find((c) => !ui.has(c)) ||
      cameras[0]
    );
  }
  function reset() {
    const { Vec3 } = cc,
      eye = main.node.worldPosition,
      forward = main.node.forward;
    const ground = -eye.y / forward.y;
    const size = main.projection === 0 ? main.orthoHeight : 10;
    const depth = ground > main.near && ground < Math.min(main.far, size * 15) ? ground : size * 2;
    pivot = Vec3.scaleAndAdd(new Vec3(), eye, forward, depth * 0.8);
    distance = Math.max(depth * 1.75, size * 3);
    observer.node.setWorldRotation(main.node.worldRotation);
    orbit(0.52, -0.15);
  }
  function orbit(yawDelta, pitchDelta) {
    const forward = observer.node.forward;
    const yaw = Math.atan2(-forward.x, -forward.z) + yawDelta;
    const pitch = clamp(Math.asin(clamp(-forward.y, -1, 1)) + pitchDelta, -1.54, 1.54);
    const r = distance * Math.cos(pitch);
    observer.node.setWorldPosition(
      pivot.x + Math.sin(yaw) * r,
      pivot.y + Math.sin(pitch) * distance,
      pivot.z + Math.cos(yaw) * r,
    );
    observer.node.lookAt(pivot);
  }
  function close() {
    if (!observer) return;
    const node = observer.node;
    observer = main = pivot = null;
    node.removeFromParent();
    node.destroy();
    publish({ active: false });
  }
  function suspend() {
    if (!observer) return;
    const camera = main,
      center = pivot,
      radius = distance,
      position = observer.node.worldPosition.clone(),
      rotation = observer.node.worldRotation.clone();
    close();
    return () => {
      if (observer || projectCamera() !== camera || !open(true)) return false;
      pivot = center;
      distance = radius;
      observer.node.setWorldPosition(position);
      observer.node.setWorldRotation(rotation);
      return true;
    };
  }
  function open(optional = false) {
    if (observer) return true;
    main = projectCamera();
    if (!main && optional) return false;
    if (!main) throw Error('当前场景没有启用的世界相机');
    const node = new cc.Node('审阅台编辑器相机');
    try {
      cc.director.getScene().addChild(node);
      observer = node.addComponent(cc.Camera);
      for (const key of ['clearColor', 'aperture', 'shutter', 'iso']) observer[key] = main[key];
      observer.clearFlags = cc.Camera.ClearFlag.SOLID_COLOR;
      observer.visibility = main.visibility & ~cc.Layers.Enum.UI_2D;
      observer.projection = 1;
      observer.fov = 48;
      observer.near = Math.min(main.near, 0.1);
      observer.far = Math.max(main.far, 1000);
      observer.camera.enabled = false;
      reset();
      return true;
    } catch (error) {
      if (observer) close();
      else {
        node.removeFromParent();
        node.destroy();
      }
      throw error;
    }
  }
  function navigate(action, dx, dy, target) {
    if (!observer) return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw Error('无效的相机位移');
    if (action === 'reset') return reset();
    if (action === 'focus' && target) {
      pivot.set(target.worldPosition);
    } else if (action === 'pan') {
      const span = 2 * distance * Math.tan((observer.fov * Math.PI) / 360);
      cc.Vec3.scaleAndAdd(pivot, pivot, observer.node.right, -dx * span);
      cc.Vec3.scaleAndAdd(pivot, pivot, observer.node.up, dy * span);
    } else if (action === 'zoom') {
      distance = clamp(distance * Math.exp(clamp(dy, -2, 2)), 0.1, observer.far * 0.85);
    } else if (action === 'orbit') return orbit(-dx * Math.PI, dy * Math.PI);
    orbit(0, 0);
  }
  function thumbnail(canvas, rotated) {
    const image = document.createElement('canvas');
    const scale = Math.min(1, 360 / Math.max(canvas.width, canvas.height));
    const w = Math.max(1, Math.round(canvas.width * scale)),
      h = Math.max(1, Math.round(canvas.height * scale));
    image.width = rotated ? h : w;
    image.height = rotated ? w : h;
    const ctx = image.getContext('2d');
    if (rotated) {
      ctx.translate(h, 0);
      ctx.rotate(Math.PI / 2);
    }
    ctx.drawImage(canvas, 0, 0, w, h);
    return image.toDataURL('image/png');
  }
  function outline(view) {
    if (!main.enabledInHierarchy) return [];
    const eye = main.node.worldPosition;
    const project = (p) => projectPoint(p, observer, view);
    const size = main.projection === 0 ? main.orthoHeight : Math.max(1, distance * 0.13);
    const rect = main.rect,
      cam = main.camera;
    cam.update();
    const rays = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ].map(([u, v]) => {
      const ray = main.screenPointToRay(
        (rect.x + u * rect.width) * cam.width,
        (rect.y + v * rect.height) * cam.height,
      );
      return { start: project(ray.o), end: project(cc.Vec3.scaleAndAdd(new cc.Vec3(), ray.o, ray.d, size)) };
    });
    const lines = [];
    function line(a, b) {
      if (a && b) lines.push([a, b]);
    }
    rays.forEach(({ start, end }, i) => {
      const next = rays[(i + 1) % 4];
      line(start, end);
      line(end, next.end);
      if (main.projection === 0) line(start, next.start);
    });
    line(project(eye), project(cc.Vec3.scaleAndAdd(new cc.Vec3(), eye, main.node.forward, size)));
    return lines;
  }
  function render(view, refreshGame) {
    const director = cc.director;
    if (!observer?.isValid || !main?.isValid || observer.node.scene !== director.getScene()) {
      close();
      drawPausedScene(director);
      return;
    }
    const cam = observer.camera;
    let image;
    if (refreshGame) {
      drawPausedScene(director);
      image = thumbnail(cc.game.canvas, view.rotated);
    }
    // Keep the project components enabled, including Canvas cameras and scripts.
    // Only swap the low-level render list during this synchronous observer pass.
    const enabled = cam.window.cameras.filter((c) => c.enabled);
    try {
      for (const c of enabled) c.enabled = false;
      cam.enabled = true;
      drawPausedScene(director);
    } finally {
      cam.enabled = false;
      for (const c of enabled) c.enabled = true;
    }
    publish({ active: true, id: main.node.uuid, name: main.node.name, image, lines: outline(view) });
  }
  return {
    get observer() {
      return observer;
    },
    open,
    suspend,
    close,
    navigate,
    render,
  };
};
