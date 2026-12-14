// Run after packing the HTML. The manifest hashes the exact bytes distributed by Git.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {version} = require('./release-config.json');
const [htmlFile, manifestFile, liteFile] = process.argv.slice(2);

const paths = process.argv.slice(2).map(file => path.resolve(file).toLowerCase());
if (!htmlFile || !manifestFile || paths.length > 3 || new Set(paths).size !== paths.length) {
  throw new Error('用法：node make-release.cjs <完整版 HTML> <发行清单 JSON> [精简版 HTML]');
}
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
  throw new Error('version 须为稳定版三段数字版本号');
}
function digest(file, edition) {
  const bytes = fs.readFileSync(file);
  const header = bytes.subarray(0, 4096).toString('utf8');
  if (!header.includes(`<meta name="playable-review-version" content="${version}">`)) {
    throw new Error(file + ' 中的版本与 release-config.json 不匹配，请重新构建');
  }
  // Old, full-only workbenches have no edition marker.
  if ((liteFile || header.includes('name="playable-review-edition"')) &&
      !header.includes(`<meta name="playable-review-edition" content="${edition}">`)) {
    throw new Error(file + ' 的工作台类型应为 ' + edition);
  }
  return createHash('sha256').update(bytes).digest('hex');
}
const manifest = {version, sha256:digest(htmlFile,'full')};
if (liteFile) manifest.liteSha256 = digest(liteFile,'lite');
fs.mkdirSync(path.dirname(manifestFile), {recursive: true});
fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
console.log(`v${version}  SHA-256 ${manifest.sha256}`);
if (liteFile) console.log(`v${version}  Lite SHA-256 ${manifest.liteSha256}`);
