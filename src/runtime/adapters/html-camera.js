// Pure HTML renderers own their simulation and scene. Only call synchronous
// draw functions while the clock is stopped. Never replay an animation tick.
const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const xyz = ({ x, y, z }) => [x, y, z];
const point = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const offset = (a, b, k) => a.map((v, i) => v + b[i] * k);
const degrees = 180 / Math.PI;

function cameraView(eye, forward, fov, orthoHeight, target) {
  // Prefer a game-provided orbit target, then the ground under frame centre.
  const depth = -eye[1] / forward[1];
  const distance = depth > 0 && depth < 1000 ? depth : (orthoHeight || 5) * 2;
  return { eye, target: target || offset(eye, forward, distance), fov, orthoHeight };
}

function rvCamera(game) {
  const lens = game?.flow?.player?.sceneCamera;
  const node = lens?.node;
  const canvas = document.getElementById('stage');
  // The result screen no longer renders the 3D pass, even on draw().
  if (
    !node?.setWorldRotationFromEuler ||
    !node.setWorldPosition ||
    typeof game.draw !== 'function' ||
    game.flow.screen === 'result' ||
    !(canvas instanceof HTMLCanvasElement)
  )
    return;
  let observer;
  return {
    canvas,
    hud: document.getElementById('hud'),
    read: () =>
      cameraView(
        xyz(node.worldPosition),
        xyz(node.forward),
        lens.fov,
        lens.projection === 0 ? lens.orthoHeight : undefined,
      ),
    draw(view) {
      if (!view) return game.draw();
      observer ||= new node.constructor();
      observer.setWorldPosition(...view.eye);
      const [x, y, z] = offset(view.eye, view.target, -1);
      observer.setWorldRotationFromEuler(
        -Math.atan2(y, Math.hypot(x, z)) * degrees,
        Math.atan2(x, z) * degrees,
        0,
      );
      // This renderer closes over its lens. Swap only its pose source for
      // culling, shadows and drawing, including cameras parented to the car.
      const height = lens.orthoHeight;
      try {
        lens.node = observer;
        if (view.orthoHeight) lens.orthoHeight = view.orthoHeight;
        game.draw();
      } finally {
        lens.node = node;
        lens.orthoHeight = height;
        lens.update();
      }
    },
  };
}

function threeCamera(app) {
  const { renderer, scene, camera: main, controls } = app;
  if (
    !scene?.isScene ||
    !(main?.isPerspectiveCamera || main?.isOrthographicCamera) ||
    !main.clone ||
    !renderer?.render ||
    !(renderer.domElement instanceof HTMLCanvasElement)
  )
    return;
  let observer;
  return {
    canvas: renderer.domElement,
    read() {
      const eye = main.getWorldPosition(main.position.clone());
      const direction = main.getWorldDirection(main.position.clone());
      const height = main.isOrthographicCamera ? (main.top - main.bottom) / (2 * main.zoom) : undefined;
      return cameraView(
        xyz(eye),
        xyz(direction),
        main.getEffectiveFOV?.(),
        height,
        controls?.target?.isVector3 ? xyz(controls.target) : null,
      );
    },
    draw(view) {
      if (!view) return renderer.render(scene, main);
      observer ||= main.clone(false);
      observer.matrixAutoUpdate = observer.matrixWorldAutoUpdate = true;
      observer.position.set(...view.eye);
      observer.lookAt(...view.target);
      if (view.orthoHeight) observer.zoom = (main.top - main.bottom) / (2 * view.orthoHeight);
      else observer.aspect = main.aspect;
      observer.updateProjectionMatrix();
      renderer.render(scene, observer);
    },
  };
}

function findCamera() {
  // Public bridge for any renderer. The two automatic adapters cover existing
  // exports that already expose their scene but do not implement the bridge.
  try {
    const bridge = window.playableReviewCamera || window.playableReviewScene?.worldCamera;
    if (
      bridge?.canvas instanceof HTMLCanvasElement &&
      typeof bridge.read === 'function' &&
      typeof bridge.draw === 'function'
    )
      return bridge;
    if (bridge) return threeCamera(bridge);
    const known =
      rvCamera(window.rv) ||
      (window.game && threeCamera(window.game)) ||
      (window.playableReviewScene && threeCamera(window.playableReviewScene));
    if (known) return known;
    // Top-level const/let in a classic script aren't properties of window.
    if (typeof renderer !== 'undefined' && typeof scene !== 'undefined' && typeof camera !== 'undefined')
      return threeCamera({ renderer, scene, camera, controls: window.controls });
  } catch {
    // Global bindings can still be initializing during asynchronous startup.
  }
}

function readView(driver) {
  const view = driver.read();
  if (!point(view?.eye) || !point(view.target) || Math.hypot(...offset(view.eye, view.target, -1)) < 1e-6)
    throw Error('3D 相机需要有效的空间坐标和观察目标');
  return {
    eye: [...view.eye],
    target: [...view.target],
    fov: Number.isFinite(view.fov) && view.fov > 0 && view.fov < 180 ? view.fov : 50,
    orthoHeight: Number.isFinite(view.orthoHeight) && view.orthoHeight > 0 ? view.orthoHeight : undefined,
  };
}

function navigate(driver, view, { action, dx = 0, dy = 0, id }) {
  if (action === 'reset') return readView(driver);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw Error('无效的相机位移');
  let { eye, target, fov, orthoHeight } = view;
  const [x, y, z] = offset(eye, target, -1);
  let distance = Math.hypot(x, y, z);
  let yaw = Math.atan2(x, z);
  let pitch = Math.atan2(y, Math.hypot(x, z));
  if (action === 'orbit') {
    yaw -= Math.PI * dx;
    pitch = clamp(pitch + Math.PI * dy, -1.56, 1.56);
  } else if (action === 'pan') {
    const span = 2 * (orthoHeight || distance * Math.tan(fov / degrees / 2));
    const right = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const up = [-Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), -Math.cos(yaw) * Math.sin(pitch)];
    target = offset(offset(target, right, -dx * span), up, dy * span);
  } else if (action === 'zoom') {
    const scale = Math.exp(clamp(dy, -2, 2));
    if (orthoHeight) orthoHeight = clamp(orthoHeight * scale, 0.001, 1e6);
    else distance = clamp(distance * scale, 0.001, 1e6);
  } else if (action === 'focus') {
    const position = driver.focus?.(id);
    if (!point(position)) throw Error('所选对象未提供世界坐标');
    target = [...position];
  }
  const r = distance * Math.cos(pitch);
  eye = offset(target, [Math.sin(yaw) * r, Math.sin(pitch) * distance, Math.cos(yaw) * r], 1);
  return { eye, target, fov, orthoHeight };
}

function thumbnail(driver) {
  try {
    const copy = document.createElement('canvas');
    const { canvas, hud } = driver;
    const scale = Math.min(1, 360 / Math.max(canvas.width, canvas.height));
    copy.width = Math.max(1, Math.round(canvas.width * scale));
    copy.height = Math.max(1, Math.round(canvas.height * scale));
    const ctx = copy.getContext('2d');
    for (const layer of [canvas, hud]) if (layer) ctx.drawImage(layer, 0, 0, copy.width, copy.height);
    return copy.toDataURL('image/png');
  } catch {
    // A tainted canvas can still be navigated, without a thumbnail.
  }
}

export function createHtmlCamera(publish) {
  let driver, view;
  function close() {
    if (!view) return;
    view = null;
    publish({ active: false });
    driver.draw(null);
  }
  function render(refreshMain = false) {
    if (!view) return;
    try {
      let image;
      if (refreshMain) {
        driver.draw(null);
        image = thumbnail(driver);
      }
      driver.draw(view);
      if (refreshMain) publish({ active: true, image, focus: typeof driver.focus === 'function' });
    } catch (error) {
      close();
      throw error;
    }
  }
  return {
    discover() {
      if (!view) driver = findCamera();
      return !!driver;
    },
    close,
    render,
    capture() {
      if (!driver) return;
      driver.draw(view || null);
      return driver;
    },
    command(p, scene) {
      if (!driver) throw Error('当前试玩未提供可重绘的 3D 相机');
      if (p.action === 'close') return close();
      if (p.action === 'open') {
        view = readView(driver);
        return render(true);
      }
      if (!view) return;
      if (p.action === 'pick') {
        const x = p.u * innerWidth,
          y = p.v * innerHeight;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        return driver.pick ? driver.pick(x, y, view) : scene.pick(x, y);
      }
      view = navigate(driver, view, p);
      render();
    },
  };
}
