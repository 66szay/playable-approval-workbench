import { limits, textDecoder } from '../src/knowledge/zip.js';
import { isStageLink, stagePreview } from '../src/source/stages.js';

export function validGitPreview(entry, bytes) {
  if (!bytes.length || bytes.length > limits.file || !/\.html?$/i.test(entry) ||
      /\.standalone\.html?$/i.test(entry) || /(?:^|\/)(?:\.git|\.workbench|stage-previews)\//i.test(entry)) return false;
  let html;
  try {
    html = textDecoder.decode(bytes);
  } catch {
    return false;
  }
  const stage = stagePreview(html);
  return /<[a-z][\s\S]*>/i.test(html) && !isStageLink(entry, html) && !stage.id && !stage.warning &&
    !/<meta\b[^>]*\bname\s*=\s*["']playable-review-version["']/i.test(html.slice(0, 8192)) &&
    !/<(?:script\b[^>]*?\bsrc|link\b[^>]*?\bhref)\s*=\s*["'](?!data:|blob:|#)[^"']+\.(?:m?js|css)(?:[?#][^"']*)?["']/i.test(html.slice(0, 65536));
}

// Preserve the exact checked-out bytes only when the sole difference is
// Windows line endings. Never map unrelated, uncommitted HTML to a commit.
export function sameCheckout(bytes, disk) {
  let offset = 0;
  for (let i = 0; i < disk.length; i++) {
    if (disk[i] === 13 && disk[i + 1] === 10 && bytes[offset] === 10) continue;
    if (disk[i] !== bytes[offset++]) return false;
  }
  return offset === bytes.length;
}
