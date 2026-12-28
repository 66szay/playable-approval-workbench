import { referenceKind, referenceMime } from './reference-types.js';
import { modelLibrary } from './reference-model.js';
import { createModel } from '../knowledge/model.js';
import { htmlCover } from './html-cover.js';

function surface(width, height, sample = false) {
  if (!width || !height) throw Error('无法读取参考作品尺寸。');
  const scale = Math.min(1, 400 / width, 300 / height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: sample });
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

function videoEvent(video, name, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    function finish(event) {
      video.removeEventListener(name, finish);
      video.removeEventListener('error', finish);
      signal.removeEventListener('abort', finish);
      if (event.type === name) resolve();
      else reject(Error('视频解码失败或超时。'));
    }
    video.addEventListener(name, finish);
    video.addEventListener('error', finish);
    signal.addEventListener('abort', finish);
  });
}

// Prefer visible detail over a black lead-in or a white transition frame.
function contrast({ data }) {
  let sum = 0,
    squares = 0,
    count = 0;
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
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const timeout = AbortSignal.timeout(6000);
  const signal = lifetime ? AbortSignal.any([lifetime, timeout]) : timeout;
  async function seek(time) {
    if (video.currentTime === time && video.readyState >= 2) return;
    const done = videoEvent(video, 'seeked', signal);
    video.currentTime = time;
    await done;
  }
  try {
    const loaded = videoEvent(video, 'loadeddata', signal);
    video.src = url;
    await loaded;
    const ctx = surface(video.videoWidth, video.videoHeight, true);
    const { width, height } = ctx.canvas;
    let best,
      score = -1;
    function sample() {
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(video, 0, 0, width, height);
      const frame = ctx.getImageData(0, 0, width, height);
      const rank = contrast(frame);
      if (rank > score) {
        score = rank;
        best = frame;
      }
    }
    sample();
    try {
      // Some MediaRecorder WebM streams only report duration after a seek.
      if (video.duration === Infinity) await seek(1e8);
      if (Number.isFinite(video.duration) && video.duration > 0) {
        for (const fraction of [0.24, 0.53, 0.78]) {
          await seek(video.duration * fraction);
          sample();
        }
      }
    } catch {
      lifetime?.throwIfAborted();
      // A decoded first frame is still useful for a non-seekable stream.
    }
    ctx.putImageData(best, 0, 0);
    return ctx.canvas;
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}

async function modelCover(blob, { item, items, read, signal }) {
  const lib = modelLibrary(item, items, blob, read);
  const source = document.createElement('canvas');
  // The renderer measures clientWidth and clientHeight even for a single frame.
  source.style.cssText = 'position:fixed;left:-500px;top:0;visibility:hidden;width:400px;height:300px';
  document.body.append(source);
  let model;
  try {
    model = await createModel(source, lib, { file: item.id }, 'material', {
      gltfLinks: lib.gltfLinks,
      signal,
    });
    signal?.throwIfAborted();
    model.setZoom(1.08);
    const ctx = surface(400, 300);
    const backdrop = ctx.createLinearGradient(0, 0, 0, 300);
    backdrop.addColorStop(0, '#293a50');
    backdrop.addColorStop(1, '#101a2a');
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, 400, 300);
    ctx.drawImage(source, 0, 0, 400, 300);
    return ctx.canvas;
  } finally {
    model?.dispose();
    source.remove();
  }
}

// Shared with the isolated service renderer for media and models.
export async function coverCanvas(options) {
  const { item, read, signal } = options;
  signal?.throwIfAborted();
  const kind = referenceKind(item.name);
  if (!['image', 'video', 'model'].includes(kind)) throw Error('此格式不支持生成封面。');
  const blob = await read(item.id);
  signal?.throwIfAborted();
  if (kind === 'model') return modelCover(blob, options);
  const mime = referenceMime[item.name.split('.').at(-1).toLowerCase()];
  const url = URL.createObjectURL(blob.slice(0, blob.size, mime));
  let image;
  const cancel = () => image.removeAttribute('src');
  try {
    if (kind === 'video') return await videoCover(url, signal);
    image = new Image();
    signal?.addEventListener('abort', cancel, { once: true });
    image.src = url;
    await image.decode();
    signal?.throwIfAborted();
    const ctx = surface(image.naturalWidth, image.naturalHeight);
    ctx.drawImage(image, 0, 0, ctx.canvas.width, ctx.canvas.height);
    return ctx.canvas;
  } finally {
    signal?.removeEventListener('abort', cancel);
    if (image) cancel();
    URL.revokeObjectURL(url);
  }
}

// Keep large mesh buffers and temporary WebGL contexts out of parallel jobs.
// Media thumbnails use object URLs so a video need not be copied into JS memory.
let modelQueue;
export async function localCover(options) {
  let canvas;
  const kind = referenceKind(options.item.name);
  if (kind === 'html') return htmlCover(options);
  if (kind === 'model') {
    const result = Promise.resolve(modelQueue).then(() => coverCanvas(options));
    modelQueue = result.then(() => {}, () => {});
    canvas = await result;
  } else canvas = await coverCanvas(options);
  options.signal?.throwIfAborted();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.86));
  options.signal?.throwIfAborted();
  if (!blob) throw Error('缩略图不可用');
  return blob;
}
