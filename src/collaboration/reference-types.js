// The picker and local service share this allowlist. Originals stay on disk.
// Only explicit previews read them, with HTML confined to a separate sandbox.
const extensions = new Set(
  [
    'html htm zip 7z rar',
    'png jpg jpeg webp gif apng avif svg bmp ico tga tif tiff psd ai exr hdr ktx ktx2 pvr dds',
    'mp3 ogg wav m4a aac flac opus mp4 mov webm m4v avi mkv',
    'glb gltf bin fbx obj mtl dae blend usd usdz ply stl',
    'json atlas skel spine plist xml anim prefab scene effect particle bytes moc3 txt csv',
    'ttf otf ttc woff woff2 fnt',
  ].flatMap((group) => group.split(' ')),
);

export const referenceAccept = [...extensions].map((ext) => '.' + ext).join(',');
export const maxSelected = 32;
export const modelExtensions = ['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply', 'dae'];
export const referenceMime = {
  png: 'image/png',
  apng: 'image/apng',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  opus: 'audio/ogg; codecs=opus',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/mp4',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
};
export const isReferenceFile = (name) =>
  typeof name === 'string' &&
  name.lastIndexOf('.') > 0 &&
  extensions.has(name.split('.').at(-1).toLowerCase());

export function referenceKind(name) {
  const ext = name.split('.').at(-1).toLowerCase();
  if (ext === 'html' || ext === 'htm') return 'html';
  if (modelExtensions.includes(ext)) return 'model';
  return Object.hasOwn(referenceMime, ext) ? referenceMime[ext].split('/')[0] : null;
}

// Filters also include source assets that are available for citation only.
export function referenceCategory(name) {
  if (/\.(tga|tiff?|psd|ai|exr|hdr|ktx2?|pvr|dds)$/i.test(name)) return 'image';
  if (/\.(blend|usd|usdz|mtl)$/i.test(name)) return 'model';
  if (/\.(ttf|otf|ttc|woff2?|fnt)$/i.test(name)) return 'font';
  if (/\.(zip|7z|rar)$/i.test(name)) return 'archive';
  return referenceKind(name) || 'other';
}
