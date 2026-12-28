'use strict';
(() => {
  // src/source/prologue.js
  var prologue = /^\uFEFF?(?:(?:\s+)|(?:<!--(?!wb-autoplay:start-->)[\s\S]*?-->)|(?:<!doctype\b[^>]*>))*(?:<html(?:\s[^>]*)?>\s*)?(?:(?:<!--(?!wb-autoplay:start-->)[\s\S]*?-->)\s*)*(?:<head(?:\s[^>]*)?>)?/i;

  // src/source/preview.js
  var virtualBase = "https://playable.invalid/";
  function sessionStorageFallback() {
    for (const key of ["localStorage", "sessionStorage"]) {
      try {
        if (window[key]) continue;
      } catch {
      }
      const values = /* @__PURE__ */ new Map();
      const api = {
        get length() {
          return values.size;
        },
        key: (index) => Array.from(values.keys())[Number(index) >>> 0] ?? null,
        getItem: (name) => values.get(String(name)) ?? null,
        setItem: (name, value) => {
          values.set(String(name), String(value));
        },
        removeItem: (name) => {
          values.delete(String(name));
        },
        clear: () => values.clear()
      };
      const store = new Proxy(api, {
        get: (obj, name) => name in obj ? obj[name] : values.get(String(name)),
        set: (obj, name, value) => {
          values.set(String(name), String(value));
          return true;
        },
        deleteProperty: (obj, name) => {
          values.delete(String(name));
          return true;
        },
        ownKeys: () => Array.from(values.keys()),
        getOwnPropertyDescriptor: (obj, name) => values.has(name) ? { enumerable: true, configurable: true } : void 0
      });
      try {
        Object.defineProperty(window, key, { value: store, configurable: true });
      } catch {
      }
    }
  }
  function usePreviewBase() {
    const NativeURL = window.URL;
    window.URL = class URL extends NativeURL {
      constructor(input, base) {
        super(input, base === location.href || base === location ? document.baseURI : base);
      }
    };
  }
  function prepareReference(html, coverRuntime = "") {
    const head = html.slice(0, 16384).split(/<script\b|<\/head\b|<body\b/i, 1)[0];
    const ownBase = /<base\b[^>]*?\shref\s*=/i.test(head.replace(/<!--[\s\S]*?-->/g, ""));
    return sandboxDocument(html, coverRuntime, ownBase);
  }
  function sandboxDocument(html, code, ownBase = false) {
    const setup = "(" + sessionStorageFallback.toString() + ")();\n(" + usePreviewBase.toString() + ")();\n";
    const policy = "default-src data: blob:; script-src 'unsafe-inline' 'unsafe-eval' blob: data:; style-src 'unsafe-inline' blob: data:; connect-src blob: data:; form-action 'none'";
    const tag = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' + (ownBase ? "" : '<base href="' + virtualBase + '">') + "<script>" + (setup + code).replace(/<\/script/gi, "<\\/script") + "<\/script>";
    return html.replace(prologue, (prefix) => prefix + tag);
  }

  // src/collaboration/html-source.js
  function declaredEncoding(bytes) {
    const [a, b, c, d] = bytes;
    if (a === 239 && b === 187 && c === 191) return "utf-8";
    if (a === 255 && b === 254) return "utf-16le";
    if (a === 254 && b === 255) return "utf-16be";
    if (a && b === 0 && c && d === 0) return "utf-16le";
    if (a === 0 && b && c === 0 && d) return "utf-16be";
    const head = new TextDecoder().decode(bytes.subarray(0, 4096)).replace(/<!--[\s\S]*?(?:-->|$)/g, "");
    const label = head.match(/<meta\b[^>]*?[\s;]charset\s*=\s*["']?\s*([\w.:-]+)/i)?.[1];
    return /^utf-16(?:be|le)?$/i.test(label) ? "utf-8" : label;
  }
  function decodeHtmlSource(bytes, truncated = false) {
    const declared = declaredEncoding(bytes);
    for (const label of [declared, "utf-8", "gb18030"]) {
      if (!label) continue;
      try {
        const decoder2 = new TextDecoder(label, { fatal: label !== declared });
        return { encoding: decoder2.encoding, text: decoder2.decode(bytes, { stream: truncated }) };
      } catch {
      }
    }
    const decoder = new TextDecoder("windows-1252");
    return { encoding: decoder.encoding, text: decoder.decode(bytes) };
  }

  // src/collaboration/reference-types.js
  var extensions = new Set(
    [
      "html htm zip 7z rar",
      "png jpg jpeg webp gif apng avif svg bmp ico tga tif tiff psd ai exr hdr ktx ktx2 pvr dds",
      "mp3 ogg wav m4a aac flac opus mp4 mov webm m4v avi mkv",
      "glb gltf bin fbx obj mtl dae blend usd usdz ply stl",
      "json atlas skel spine plist xml anim prefab scene effect particle bytes moc3 txt csv",
      "ttf otf ttc woff woff2 fnt"
    ].flatMap((group) => group.split(" "))
  );
  var referenceAccept = [...extensions].map((ext) => "." + ext).join(",");
  var modelExtensions = ["glb", "gltf", "fbx", "obj", "stl", "ply", "dae"];
  var referenceMime = {
    png: "image/png",
    apng: "image/apng",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    avif: "image/avif",
    bmp: "image/bmp",
    ico: "image/x-icon",
    svg: "image/svg+xml",
    mp3: "audio/mpeg",
    ogg: "audio/ogg",
    wav: "audio/wav",
    m4a: "audio/mp4",
    aac: "audio/aac",
    flac: "audio/flac",
    opus: "audio/ogg; codecs=opus",
    mp4: "video/mp4",
    mov: "video/quicktime",
    m4v: "video/mp4",
    webm: "video/webm",
    avi: "video/x-msvideo",
    mkv: "video/x-matroska"
  };
  function referenceKind(name) {
    const ext = name.split(".").at(-1).toLowerCase();
    if (ext === "html" || ext === "htm") return "html";
    if (modelExtensions.includes(ext)) return "model";
    return Object.hasOwn(referenceMime, ext) ? referenceMime[ext].split("/")[0] : null;
  }

  // src/knowledge/zip.js
  var MiB = 1024 * 1024;
  var limits = { file: 128 * MiB, total: 1024 * MiB, manifest: 48 * MiB, files: 5e4 };
  var textDecoder = new TextDecoder("utf-8", { fatal: true });

  // src/knowledge/manifest.js
  var extOf = (path) => path.split("/").at(-1).split(".").at(-1).toLowerCase();
  var nameOf = (path) => path.split("/").at(-1);
  function mediaType(path) {
    const ext = extOf(path);
    const kinds = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      bmp: "image/bmp",
      webp: "image/webp",
      gif: "image/gif",
      avif: "image/avif",
      wav: "audio/wav",
      ogg: "audio/ogg",
      mp3: "audio/mpeg",
      m4a: "audio/mp4",
      aac: "audio/aac",
      flac: "audio/flac",
      opus: "audio/ogg",
      mp4: "video/mp4",
      webm: "video/webm",
      mov: "video/quicktime",
      m4v: "video/mp4"
    };
    return Object.hasOwn(kinds, ext) ? kinds[ext] : "application/octet-stream";
  }

  // src/knowledge/model.js
  async function createModel(canvas, lib, item, mode = "material", { signal, gltfLinks } = {}) {
    const T = ReviewThree, file = lib.files.get(item.file);
    const type = extOf(file.path);
    signal?.throwIfAborted();
    const bytes = await lib.data(item.file);
    signal?.throwIfAborted();
    const manager = new T.LoadingManager();
    const urls = /* @__PURE__ */ new Map(), owned = /* @__PURE__ */ new Set();
    let renderer, controls, object, wire, mixer;
    function releaseUrls() {
      for (const url of owned) URL.revokeObjectURL(url);
      owned.clear();
    }
    signal?.addEventListener("abort", releaseUrls, { once: true });
    function dispose() {
      signal?.removeEventListener("abort", releaseUrls);
      manager.onLoad = void 0;
      controls?.dispose();
      mixer?.stopAllAction();
      const disposed = /* @__PURE__ */ new Set();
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
        if (!ref || ref.project !== file.project || ref.missing || !/^(png|jpe?g|webp|bmp|bin|gif|avif)$/i.test(extOf(ref.path)))
          continue;
        signal?.throwIfAborted();
        const data = await lib.data(id);
        signal?.throwIfAborted();
        const u = URL.createObjectURL(new Blob([data], { type: mediaType(ref.path) }));
        owned.add(u);
        const dir = file.path.slice(0, file.path.lastIndexOf("/") + 1);
        if (ref.path.startsWith(dir)) urls.set(ref.path.slice(dir.length), u);
        const name = nameOf(ref.path);
        if (!urls.has(name)) urls.set(name, u);
      }
    }
    try {
      let reset = function() {
        camera.position.set(2.4, 1.6, 3);
        if (controls) {
          controls.target.set(0, 0, 0);
          controls.update();
        }
        camera.lookAt(0, 0, 0);
        draw();
      }, setStyle = function(next) {
        style = next;
        for (const [mesh, material] of parts) mesh.material = style === "wire" ? wire : material;
        draw();
      };
      await registerFiles([...item.files || [], ...file.links || []]);
      signal?.throwIfAborted();
      let unavailable = 0;
      manager.setURLModifier((raw) => {
        signal?.throwIfAborted();
        if (/^data:(?:image\/(?:png|jpeg|webp|gif|bmp|avif)|application\/(?:octet-stream|gltf-buffer));base64,/i.test(
          raw
        ))
          return raw;
        if (type === "dae" && /[:\x00-\x1f]|^[\\/]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(decodeURIComponent(raw)))
          throw Error("DAE 模型不能引用外部地址。");
        if (raw.startsWith("blob:" + location.origin + "/") || location.protocol === "file:" && raw.startsWith("blob:null/")) {
          if (type === "fbx") owned.add(raw);
          return raw;
        }
        const path = decodeURIComponent(raw).replaceAll("\\", "/");
        if (urls.has(path)) return urls.get(path);
        if (urls.has(nameOf(path))) return urls.get(nameOf(path));
        if (/\.(png|jpe?g|bmp|webp|gif|avif|tga|tiff?)$/i.test(raw)) {
          unavailable++;
          return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8//8/AwAI/AL+KDvSAAAAAElFTkSuQmCC";
        }
        throw Error("模型引用了未登记的资源");
      });
      let clips = [];
      if (type === "glb" || type === "gltf") {
        const data = type === "glb" ? bytes.slice().buffer : textDecoder.decode(bytes);
        const loader = new T.GLTFLoader(manager);
        if (gltfLinks) {
          loader.register(({ json }) => ({
            name: "workbench-local-files",
            beforeRoot: () => registerFiles(gltfLinks(json))
          }));
        }
        const result = await loader.parseAsync(data, "");
        object = result.scene;
        clips = result.animations;
      } else if (type === "fbx") {
        object = new T.FBXLoader(manager).parse(bytes.slice().buffer, "");
        clips = object.animations || [];
      } else if (type === "obj") {
        object = new T.OBJLoader(manager).parse(textDecoder.decode(bytes));
      } else if (type === "dae") {
        const text = textDecoder.decode(bytes);
        if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text)) throw Error("DAE 模型不能引用外部文档。");
        object = new T.ColladaLoader(manager).parse(text, "")?.scene;
        if (!object) throw Error("无法识别 DAE 模型。");
        clips = object.animations || [];
      } else if (type === "stl" || type === "ply") {
        if (type === "stl") {
          const faces = bytes.length >= 84 ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true) : 0;
          if (bytes.length < 84 || 84 + 50 * faces !== bytes.length && !/^solid/.test(new TextDecoder().decode(bytes.subarray(0, 10))))
            throw Error("STL 网格长度与面数不一致。");
        } else {
          const head = new TextDecoder().decode(bytes.subarray(0, 65536));
          const end = head.search(/^end_header[\r\n]/m);
          const header = head.slice(0, end);
          if (end < 0 || !/^ply\s/.test(header)) throw Error("无法识别 PLY 头部。");
          for (const field of header.matchAll(/^element\s+\S+\s+(\d+)/gm)) {
            if (Number(field[1]) > bytes.length) throw Error("PLY 元素数量与文件长度不一致。");
          }
          if (!/^element\s+face\s+[1-9]\d*\s/m.test(header))
            throw Error("需要含三角面或四边形面的 PLY 网格，暂不支持纯点云。");
        }
        const Loader = type === "stl" ? T.STLLoader : T.PLYLoader;
        const geometry = new Loader(manager).parse(bytes.slice().buffer);
        object = new T.Mesh(
          geometry,
          new T.MeshStandardMaterial({
            vertexColors: !!geometry.getAttribute("color"),
            roughness: 0.72
          })
        );
      } else throw Error("不支持的模型格式。");
      signal?.throwIfAborted();
      const parts = [];
      let triangles = 0;
      wire = new T.MeshBasicMaterial({ wireframe: true, side: T.DoubleSide, color: 9555711 });
      object.traverse((n) => {
        if (!n.isMesh || !n.geometry?.getAttribute("position")) return;
        parts.push([n, n.material]);
        triangles += Math.floor((n.geometry.index?.count || n.geometry.getAttribute("position").count) / 3);
        if (!n.geometry.getAttribute("normal")) n.geometry.computeVertexNormals();
        for (const m of [].concat(n.material || [])) m.side = T.DoubleSide;
      });
      if (!parts.length) throw Error("模型内没有可独立显示的网格");
      const scene = new T.Scene(), camera = new T.PerspectiveCamera(33, 1, 1e-3, 500);
      const sun = new T.DirectionalLight(16774369, 2.45), rim = new T.DirectionalLight(10931967, 1.2);
      sun.position.set(3, 5, 4);
      rim.position.set(-4, 3, -4);
      const bounds = new T.Box3().setFromObject(object);
      const radius = bounds.getSize(new T.Vector3()).length() / 2;
      if (!Number.isFinite(radius) || radius <= 0) throw Error("模型范围不可用");
      const center = bounds.getCenter(new T.Vector3());
      const group = new T.Group();
      group.add(object);
      group.scale.setScalar(1 / radius);
      group.position.copy(center).multiplyScalar(-1 / radius);
      scene.add(group, new T.HemisphereLight(16777215, 13094638, 2.1), sun, rim);
      renderer = new T.WebGLRenderer({
        canvas,
        antialias: true,
        preserveDrawingBuffer: true,
        alpha: true,
        powerPreference: "low-power"
      });
      renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
      let zoom = 1;
      const draw = (time) => {
        const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
        if (Math.round(w * renderer.getPixelRatio()) !== canvas.width || Math.round(h * renderer.getPixelRatio()) !== canvas.height)
          renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.zoom = Math.min(1, w / h) * zoom;
        camera.updateProjectionMatrix();
        if (mixer && Number.isFinite(time)) mixer.setTime(time);
        renderer.render(scene, camera);
      };
      reset();
      controls = new T.OrbitControls(camera, canvas);
      controls.addEventListener("change", () => draw());
      if (type === "fbx" || type === "dae") manager.onLoad = () => draw();
      const select = (name) => {
        if (!clips.length) return;
        mixer ||= new T.AnimationMixer(object);
        mixer.stopAllAction();
        const clip = typeof name === "number" ? clips[name] : clips.find((a) => a.name === name);
        mixer.clipAction(clip || clips[0]).play();
      };
      let style = mode;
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
        description: parts.length + " 个网格 · " + triangles.toLocaleString("zh-CN") + " 个三角面" + (unavailable ? " · 贴图缺失，显示几何" : "") + " · 拖动旋转，滚轮缩放"
      };
    } catch (e) {
      dispose();
      throw e;
    }
  }

  // src/collaboration/reference-model.js
  function modelLibrary(item, items, blob, read2) {
    const directory = (entry) => entry.directoryId ?? entry.path.slice(0, -entry.name.length);
    const project = directory(item);
    const files = /* @__PURE__ */ new Map([[item.id, { path: item.name, project }]]);
    const byName = /* @__PURE__ */ new Map();
    for (const entry of items) {
      if (entry.missing || directory(entry) !== project || !/\.(bin|png|jpe?g|webp|gif|bmp|avif)$/i.test(entry.name))
        continue;
      files.set(entry.id, { path: entry.name, project });
      byName.set(entry.name.toLowerCase(), entry.id);
    }
    function gltfLinks(json) {
      const ids = /* @__PURE__ */ new Set();
      for (const ref of [...json.buffers || [], ...json.images || []]) {
        if (!ref.uri || /^data:/i.test(ref.uri)) continue;
        const path = decodeURIComponent(ref.uri.split(/[?#]/)[0]).replaceAll("\\", "/");
        if (/[:\x00-\x1f]|^\/|(?:^|\/)\.\.(?:\/|$)/.test(path))
          throw Error("模型预览只支持内嵌数据或同目录的参考文件。");
        const name = path.split("/").at(-1);
        const id = byName.get(name.toLowerCase());
        if (!id && /\.bin$/i.test(name)) throw Error("请将 " + name + " 与模型上传到同一参考目录。");
        if (id) ids.add(id);
        ref.uri = encodeURIComponent(files.get(id)?.path || name);
      }
      return ids;
    }
    return {
      files,
      gltfLinks,
      async data(id) {
        if (id === item.id) return new Uint8Array(await blob.arrayBuffer());
        if (!files.has(id)) throw Error("模型引用了未登记的文件。");
        return read2(id);
      }
    };
  }

  // src/collaboration/html-cover.js
  var queue = Promise.resolve();

  // src/collaboration/local-cover.js
  function surface(width, height, sample = false) {
    if (!width || !height) throw Error("无法读取参考作品尺寸。");
    const scale = Math.min(1, 400 / width, 300 / height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d", { willReadFrequently: sample });
    ctx.imageSmoothingQuality = "high";
    return ctx;
  }
  function videoEvent(video, name, signal) {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      function finish(event) {
        video.removeEventListener(name, finish);
        video.removeEventListener("error", finish);
        signal.removeEventListener("abort", finish);
        if (event.type === name) resolve();
        else reject(Error("视频解码失败或超时。"));
      }
      video.addEventListener(name, finish);
      video.addEventListener("error", finish);
      signal.addEventListener("abort", finish);
    });
  }
  function contrast({ data }) {
    let sum = 0, squares = 0, count = 0;
    for (let i = 0; i < data.length; i += 16) {
      const value = (data[i] + 2 * data[i + 1] + data[i + 2]) / 4;
      sum += value;
      squares += value * value;
      count++;
    }
    const mean = sum / count;
    return Math.sqrt(Math.max(0, squares / count - mean * mean)) + Math.min(mean, 255 - mean) / 16;
  }
  async function videoCover(url, lifetime) {
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    const timeout = AbortSignal.timeout(6e3);
    const signal = lifetime ? AbortSignal.any([lifetime, timeout]) : timeout;
    async function seek(time) {
      if (video.currentTime === time && video.readyState >= 2) return;
      const done = videoEvent(video, "seeked", signal);
      video.currentTime = time;
      await done;
    }
    try {
      let sample = function() {
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(video, 0, 0, width, height);
        const frame = ctx.getImageData(0, 0, width, height);
        const rank = contrast(frame);
        if (rank > score) {
          score = rank;
          best = frame;
        }
      };
      const loaded = videoEvent(video, "loadeddata", signal);
      video.src = url;
      await loaded;
      const ctx = surface(video.videoWidth, video.videoHeight, true);
      const { width, height } = ctx.canvas;
      let best, score = -1;
      sample();
      try {
        if (video.duration === Infinity) await seek(1e8);
        if (Number.isFinite(video.duration) && video.duration > 0) {
          for (const fraction of [0.24, 0.53, 0.78]) {
            await seek(video.duration * fraction);
            sample();
          }
        }
      } catch {
        lifetime?.throwIfAborted();
      }
      ctx.putImageData(best, 0, 0);
      return ctx.canvas;
    } finally {
      video.removeAttribute("src");
      video.load();
    }
  }
  async function modelCover(blob, { item, items, read: read2, signal }) {
    const lib = modelLibrary(item, items, blob, read2);
    const source = document.createElement("canvas");
    source.style.cssText = "position:fixed;left:-500px;top:0;visibility:hidden;width:400px;height:300px";
    document.body.append(source);
    let model;
    try {
      model = await createModel(source, lib, { file: item.id }, "material", {
        gltfLinks: lib.gltfLinks,
        signal
      });
      signal?.throwIfAborted();
      model.setZoom(1.08);
      const ctx = surface(400, 300);
      const backdrop = ctx.createLinearGradient(0, 0, 0, 300);
      backdrop.addColorStop(0, "#293a50");
      backdrop.addColorStop(1, "#101a2a");
      ctx.fillStyle = backdrop;
      ctx.fillRect(0, 0, 400, 300);
      ctx.drawImage(source, 0, 0, 400, 300);
      return ctx.canvas;
    } finally {
      model?.dispose();
      source.remove();
    }
  }
  async function coverCanvas(options) {
    const { item, read: read2, signal } = options;
    signal?.throwIfAborted();
    const kind = referenceKind(item.name);
    if (!["image", "video", "model"].includes(kind)) throw Error("此格式不支持生成封面。");
    const blob = await read2(item.id);
    signal?.throwIfAborted();
    if (kind === "model") return modelCover(blob, options);
    const mime = referenceMime[item.name.split(".").at(-1).toLowerCase()];
    const url = URL.createObjectURL(blob.slice(0, blob.size, mime));
    let image;
    const cancel = () => image.removeAttribute("src");
    try {
      if (kind === "video") return await videoCover(url, signal);
      image = new Image();
      signal?.addEventListener("abort", cancel, { once: true });
      image.src = url;
      await image.decode();
      signal?.throwIfAborted();
      const ctx = surface(image.naturalWidth, image.naturalHeight);
      ctx.drawImage(image, 0, 0, ctx.canvas.width, ctx.canvas.height);
      return ctx.canvas;
    } finally {
      signal?.removeEventListener("abort", cancel);
      if (image) cancel();
      URL.revokeObjectURL(url);
    }
  }

  // src/collaboration/cover-renderer.js
  async function read(path) {
    const response = await fetch(path, { credentials: "omit", redirect: "error", cache: "no-store" });
    if (!response.ok) throw Error("封面所需的文件不可用。");
    return response.blob();
  }
  async function render({ name, dependencies = [] }) {
    const canvas = await coverCanvas({
      item: { id: "asset", path: name, name },
      items: dependencies.map(({ id, name: name2 }) => ({ id, name: name2, path: name2 })),
      read: (id) => read(id === "asset" ? "/asset" : "/deps/" + encodeURIComponent(id))
    });
    return canvas.toDataURL("image/webp", 0.86);
  }
  window.referenceCover = {
    html: (buffer) => prepareReference(decodeHtmlSource(new Uint8Array(buffer)).text),
    render
  };
})();
