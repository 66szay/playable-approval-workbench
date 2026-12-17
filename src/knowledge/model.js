import { extOf, nameOf, mediaType } from './manifest.js';
import { textDecoder } from './zip.js';

// Imported files never cause a network request. URL rewrites are restricted
// to the entries bundled with this model in the current project.
export async function createModel(canvas, lib, item, mode = 'material') {
  const T = ReviewThree,
    file = lib.files.get(item.file);
  const type = extOf(file.path);
  const bytes = await lib.data(item.file);
  const manager = new T.LoadingManager();
  const urls = new Map(),
    owned = new Set();
  let renderer, controls, object, wire, mixer;
  function dispose() {
    controls?.dispose();
    mixer?.stopAllAction();
    const disposed = new Set();
    const free = (v) => {
      if (v?.dispose && !disposed.has(v)) {
        disposed.add(v);
        v.dispose();
      }
    };
    object?.traverse((n) => {
      free(n.geometry);
      for (const m of [].concat(n.material || [])) {
        Object.values(m).forEach((v) => {
          if (v?.isTexture) free(v);
        });
        free(m);
      }
    });
    free(wire);
    if (renderer) {
      renderer.dispose();
      renderer.forceContextLoss();
    }
    for (const url of owned) URL.revokeObjectURL(url);
  }
  try {
    for (const id of new Set([...(item.files || []), ...(file.links || [])])) {
      const ref = lib.files.get(id);
      if (
        !ref ||
        ref.project !== file.project ||
        ref.missing ||
        !/^(png|jpe?g|webp|bmp|bin|gif|avif)$/i.test(extOf(ref.path))
      )
        continue;
      const u = URL.createObjectURL(new Blob([await lib.data(id)], { type: mediaType(ref.path) }));
      owned.add(u);
      const dir = file.path.slice(0, file.path.lastIndexOf('/') + 1);
      if (ref.path.startsWith(dir)) urls.set(ref.path.slice(dir.length), u);
      const name = nameOf(ref.path);
      if (!urls.has(name)) urls.set(name, u);
    }
    let unavailable = 0;
    manager.setURLModifier((raw) => {
      if (
        /^data:(?:image\/(?:png|jpeg|webp|gif|bmp|avif)|application\/(?:octet-stream|gltf-buffer));base64,/i.test(
          raw,
        )
      )
        return raw;
      if (raw.startsWith('blob:') && raw.startsWith('blob:' + location.origin + '/')) return raw;
      const path = decodeURIComponent(raw).replaceAll('\\', '/');
      if (urls.has(path)) return urls.get(path);
      if (urls.has(nameOf(path))) return urls.get(nameOf(path));
      if (/\.(png|jpe?g|bmp|webp|tga|tiff?)$/i.test(raw)) {
        unavailable++;
        return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8//8/AwAI/AL+KDvSAAAAAElFTkSuQmCC';
      }
      throw Error('模型引用了未登记的资源');
    });
    let clips = [];
    if (type === 'glb' || type === 'gltf') {
      const data = type === 'glb' ? bytes.slice().buffer : textDecoder.decode(bytes);
      const result = await new T.GLTFLoader(manager).parseAsync(data, '');
      object = result.scene;
      clips = result.animations;
    } else if (type === 'fbx') {
      object = new T.FBXLoader(manager).parse(bytes.slice().buffer, '');
      clips = object.animations || [];
    } else if (type === 'obj') {
      object = new T.OBJLoader(manager).parse(textDecoder.decode(bytes));
    } else throw Error('需要 GLB、glTF、FBX 或 OBJ 模型');
    const parts = [];
    let triangles = 0;
    wire = new T.MeshBasicMaterial({ wireframe: true, side: T.DoubleSide, color: 0x91ceff });
    object.traverse((n) => {
      if (!n.isMesh || !n.geometry?.getAttribute('position')) return;
      parts.push([n, n.material]);
      triangles += Math.floor((n.geometry.index?.count || n.geometry.getAttribute('position').count) / 3);
      if (!n.geometry.getAttribute('normal')) n.geometry.computeVertexNormals();
      for (const m of [].concat(n.material || [])) m.side = T.DoubleSide;
    });
    if (!parts.length) throw Error('模型内没有可独立显示的网格');
    const scene = new T.Scene(),
      camera = new T.PerspectiveCamera(33, 1, 0.001, 500);
    const sun = new T.DirectionalLight(0xfff4e1, 2.45),
      rim = new T.DirectionalLight(0xa6ceff, 1.2);
    sun.position.set(3, 5, 4);
    rim.position.set(-4, 3, -4);
    const bounds = new T.Box3().setFromObject(object);
    const radius = bounds.getSize(new T.Vector3()).length() / 2;
    if (!Number.isFinite(radius) || radius <= 0) throw Error('模型范围不可用');
    const center = bounds.getCenter(new T.Vector3());
    const group = new T.Group();
    group.add(object);
    group.scale.setScalar(1 / radius);
    group.position.copy(center).multiplyScalar(-1 / radius);
    scene.add(group, new T.HemisphereLight(0xffffff, 0xc7ceee, 2.1), sun, rim);
    renderer = new T.WebGLRenderer({
      canvas,
      antialias: true,
      preserveDrawingBuffer: true,
      alpha: true,
      powerPreference: 'low-power',
    });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    let zoom = 1;
    const draw = (time) => {
      const w = Math.max(1, canvas.clientWidth),
        h = Math.max(1, canvas.clientHeight);
      if (
        Math.round(w * renderer.getPixelRatio()) !== canvas.width ||
        Math.round(h * renderer.getPixelRatio()) !== canvas.height
      )
        renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.zoom = Math.min(1, w / h) * zoom;
      camera.updateProjectionMatrix();
      if (mixer && Number.isFinite(time)) mixer.setTime(time);
      renderer.render(scene, camera);
    };
    function reset() {
      camera.position.set(2.4, 1.6, 3);
      if (controls) {
        controls.target.set(0, 0, 0);
        controls.update();
      }
      camera.lookAt(0, 0, 0);
      draw();
    }
    reset();
    controls = new T.OrbitControls(camera, canvas);
    controls.addEventListener('change', () => draw());
    const select = (name) => {
      if (!clips.length) return;
      mixer ||= new T.AnimationMixer(object);
      mixer.stopAllAction();
      mixer.clipAction(clips.find((a) => a.name === name) || clips[0]).play();
    };
    let style = mode;
    function setStyle(next) {
      style = next;
      for (const [mesh, material] of parts) mesh.material = style === 'wire' ? wire : material;
      draw();
    }
    select();
    setStyle(mode);
    return {
      draw,
      reset,
      setStyle,
      select,
      animations: clips.map((c) => c.name),
      duration: Math.max(0, ...clips.map((c) => c.duration)),
      setZoom: (value) => {
        zoom = value;
        draw();
      },
      dispose() {
        for (const [mesh, m] of parts) mesh.material = m;
        dispose();
      },
      description:
        parts.length +
        ' 个网格 · ' +
        triangles.toLocaleString('zh-CN') +
        ' 个三角面' +
        (unavailable ? ' · 贴图缺失，显示几何' : '') +
        ' · 拖动旋转，滚轮缩放',
    };
  } catch (e) {
    dispose();
    throw e;
  }
}
