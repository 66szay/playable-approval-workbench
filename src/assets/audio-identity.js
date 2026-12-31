// Labels are presentation only. The original path, slot, UUID and source
// offsets remain intact for search, replacement and re-export.
function parts(asset) {
  const explicit = asset.binding?.name || asset.audioLabel;
  const label = (explicit || asset.name || asset.raw || '').slice(-512);
  // Creator keys often contain both the source name and the native UUID path.
  const file = label.replace(/\s+\([^()]*[\\/]native[\\/][^()]*\)$/i, '');
  const path = file.split(/[\\/]/);
  let name = path.pop().replace(/\.(?:mp3|aac|ogg|oga|opus|wav|m4a|mp4|flac|webm)(?:[?#].*)?$/i, '').trim();
  if (/^(?:[a-f0-9]{32,64}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(name))
    name = '音频 · ' + name.slice(0, 8);
  if (!name || (!explicit && /^(?:media|src|data|url|base64|\d+)$/i.test(name))) name = '音频';
  return { name, folder: path.pop() || asset.binding?.id };
}

export function audioNames(items) {
  const labels = new Map(),
    groups = new Map();
  for (const asset of items) {
    if (!asset.mime.startsWith('audio/')) continue;
    const { name, folder } = parts(asset);
    labels.set(asset.i, name);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push({ i: asset.i, folder });
  }
  for (const [name, group] of groups) {
    if (group.length === 1) continue;
    const distinct = new Set(group.map((a) => a.folder)).size === group.length;
    group.forEach(({ i, folder }, n) => {
      const suffix = distinct && folder ? folder : '#' + (n + 1);
      labels.set(i, name + ' · ' + suffix);
    });
  }
  return labels;
}
