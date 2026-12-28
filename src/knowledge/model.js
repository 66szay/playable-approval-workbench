import { extOf, nameOf, mediaType } from './manifest.js';
import { textDecoder } from './zip.js';

// Imported files never cause a network request. URL rewrites are restricted
// to the entries bundled with this model in the current project.
export async function createModel(canvas, lib, item, mode = 'material', { signal, gltfLinks } = {}) {
  const T = ReviewThree,
    file = lib.files.get(item.file);
  const type = extOf(file.path);
  signal?.throwIfAborted();
  const bytes = await lib.data(item.file);
  signal?.throwIfAborted();
  const manager = new T.LoadingManager();
  const urls = new Map(),
    owned = new Set();
  let renderer, controls, object, wire, mixer;
  function releaseUrls() {
    for (const url of owned) URL.revokeObjectURL(url);
    owned.clear();
  }
  signal?.addEventListener('abort', releaseUrls, { once: true });
  function dispose() {
    signal?.removeEventListener('abort', releaseUrls);
    manager.onLoad = undefined;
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
      free(n.skeleton);
      for (const m of [].concat(n.material || [])) {
        Object.values(m).forEach((v) => {
          if (v?.isTexture && !disposed.has(v)) {
            free(v);
            v.image?.close?.();
          }
        });
        free(m);
      }
    });
    free(wire);
    if (renderer) {
      renderer.dispose();
      renderer.forceContextLoss();
    }
    releaseUrls();
  }
  async function registerFiles(ids) {
    for (const id of new Set(ids)) {
      const ref = lib.files.get(id);
      if (
        !ref ||
        ref.project !== file.project ||
        ref.missing ||
        !/^(png|jpe?g|webp|bmp|bin|gif|avif)$/i.test(extOf(ref.path))
      )
        continue;
      signal?.throwIfAborted();
      const data = await lib.data(id);
      signal?.throwIfAborted();
      const u = URL.createObjectURL(new Blob([data], { type: mediaType(ref.path) }));
      owned.add(u);
      const dir = file.path.slice(0, file.path.lastIndexOf('/') + 1);
      if (ref.path.startsWith(dir)) urls.set(ref.path.slice(dir.length), u);
      const name = nameOf(ref.path);
      if (!urls.has(name)) urls.set(name, u);
    }
  }
  try {
    await registerFiles([...(item.files || []), ...(file.links || [])]);
    signal?.throwIfAborted();
    let unavailable = 0;
    manager.setURLModifier((raw) => {
      signal?.throwIfAborted();
      if (
        /^data:(?:image\/(?:png|jpeg|webp|gif|bmp|avif)|application\/(?:octet-stream|gltf-buffer));base64,/i.test(
          raw,
        )
      )
        return raw;
      if (type === 'dae' && /[:\x00-\x1f]|^[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(decodeURIComponent(raw)))
        throw Error('DAE 模型不能引用外部地址。');
      if (
        raw.startsWith('blob:' + location.origin + '/') ||
        (location.protocol === 'file:' && raw.startsWith('blob:null/'))
      ) {
        // GLTFLoader normally revokes generated image URLs itself. FBXLoader
        // leaves them to the consumer, including when a preview is cancelled.
        if (type === 'fbx') owned.add(raw);
        return raw;
      }
      const path = decodeURIComponent(raw).replaceAll('\\', '/');
      if (urls.has(path)) return urls.get(path);
      if (urls.has(nameOf(path))) return urls.get(nameOf(path));
      if (/\.(png|jpe?g|bmp|webp|gif|avif|tga|tiff?)$/i.test(raw)) {
        unavailable++;
        return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8//8/AwAI/AL+KDvSAAAAAElFTkSuQmCC';
      }
      throw Error('模型引用了未登记的资源');
    });
    let clips = [];
    if (type === 'glb' || type === 'gltf') {
      const data = type === 'glb' ? bytes.slice().buffer : textDecoder.decode(bytes);
      const loader = new T.GLTFLoader(manager);
      if (gltfLinks) {
        // Resolve only declared sidecars from this preview's library. The
        // loader has decoded the JSON here but has not requested any URIs.
        loader.register(({ json }) => ({
          name: 'workbench-local-files',
          beforeRoot: () => registerFiles(gltfLinks(json)),
        }));
      }
      const result = await loader.parseAsync(data, '');
      object = result.scene;
      clips = result.animations;
    } else if (type === 'fbx') {
      object = new T.FBXLoader(manager).parse(bytes.slice().buffer, '');
      clips = object.animations || [];
    } else if (type === 'obj') {
      object = new T.OBJLoader(manager).parse(textDecoder.decode(bytes));
    } else if (type === 'dae') {
      const text = textDecoder.decode(bytes);
      if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text)) throw Error('DAE 模型不能引用外部文档。');
      object = new T.ColladaLoader(manager).parse(text, '')?.scene;
      if (!object) throw Error('无法识别 DAE 模型。');
      clips = object.animations || [];
    } else if (type === 'stl' || type === 'ply') {
      // Never allocate STLLoader's vertex arrays from an unchecked face count.
      if (type === 'stl') {
        const faces =
          bytes.length >= 84 ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true) : 0;
        if (
          bytes.length < 84 ||
          (84 + 50 * faces !== bytes.length &&
            !/^solid/.test(new TextDecoder().decode(bytes.subarray(0, 10))))
        )
          throw Error('STL 网格长度与面数不一致。');
      } else {
        const head = new TextDecoder().decode(bytes.subarray(0, 65536));
        const end = head.search(/^end_header[\r\n]/m);
        const header = head.slice(0, end);
        if (end < 0 || !/^ply\s/.test(header)) throw Error('无法识别 PLY 头部。');
        for (const field of header.matchAll(/^element\s+\S+\s+(\d+)/gm)) {
          if (Number(field[1]) > bytes.length) throw Error('PLY 元素数量与文件长度不一致。');
        }
        if (!/^element\s+face\s+[1-9]\d*\s/m.test(header))
          throw Error('需要含三角面或四边形面的 PLY 网格，暂不支持纯点云。');
      }
      const Loader = type === 'stl' ? T.STLLoader : T.PLYLoader;
      const geometry = new Loader(manager).parse(bytes.slice().buffer);
      object = new T.Mesh(
        geometry,
        new T.MeshStandardMaterial({
          vertexColors: !!geometry.getAttribute('color'),
          roughness: 0.72,
        }),
      );
    } else throw Error('不支持的模型格式。');
    signal?.throwIfAborted();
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
    // FBX and COLLADA scenes can arrive before their images finish decoding.
    if (type === 'fbx' || type === 'dae') manager.onLoad = () => draw();
    const select = (name) => {
      if (!clips.length) return;
      mixer ||= new T.AnimationMixer(object);
      mixer.stopAllAction();
      const clip = typeof name === 'number' ? clips[name] : clips.find((a) => a.name === name);
      mixer.clipAction(clip || clips[0]).play();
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
