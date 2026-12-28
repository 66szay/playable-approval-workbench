// Only package files required for editing, rebuilding, running and testing the workbench.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './templates.js';
const { zipSync } = createRequire(import.meta.url)('../vendor/fflate/fflate-0.8.2.min.js');
const name = 'playable-approval-workbench';
const files = Object.create(null);
function add(path) {
  files[name + '/' + path] = readFileSync(join(root, path));
}
function walk(folder) {
  const entries = readdirSync(join(root, folder), { withFileTypes: true });
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (entry.name === 'node_modules' || entry.name === '__pycache__' || entry.name.startsWith('.')) continue;
    if (folder === 'desktop' && ['bin', 'obj'].includes(entry.name)) continue;
    if (folder === 'tests/browser' && entry.isDirectory() && entry.name !== 'fixtures') continue;
    const path = folder + '/' + entry.name;
    if (entry.isDirectory()) walk(path);
    else if (entry.isFile() && !/\.(?:pyc|log)$/.test(entry.name)) add(path);
  }
}
for (const file of [
  '.gitattributes',
  '.gitignore',
  '.prettierrc.json',
  'README.md',
  'LICENSE',
  '试玩审批工作台.code-workspace',
  'package.json',
  'package-lock.json',
])
  add(file);
for (const folder of ['src', 'vendor', 'scripts', 'examples', 'docs', 'tests', 'companion', 'desktop'])
  walk(folder);
for (const file of [
  'playable-workbench.html',
  'playable-workbench-lite.html',
  'reference-cover.js',
  'release.json',
  'skills/playable-review-workbench.zip',
  'skills/playable-workbench-dev.zip',
  'skills/playable-parameter-shell.zip',
])
  add('distribution/' + file);
mkdirSync(join(root, 'artifacts'), { recursive: true });
const runtime = process.argv.includes('--runtime');
if (runtime) {
  // Include only exact production packages from the lockfile. Never include
  // machine-local CLI profiles, builder binaries, cached test data or logs.
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  for (const [path, meta] of Object.entries(lock.packages)) {
    if (!path || meta.dev || !path.startsWith('node_modules/')) continue;
    const manifest = join(root, path, 'package.json');
    if (meta.optional && !existsSync(manifest)) continue;
    const version = JSON.parse(readFileSync(manifest, 'utf8')).version;
    if (version !== meta.version) throw Error('依赖版本与锁文件不符 · ' + path);
    walk(path);
  }
}
const version = JSON.parse(readFileSync(join(root, 'src/release-config.json'), 'utf8')).version;
const path = join(
  root,
  'artifacts',
  runtime ? '试玩审批工作台-v' + version + '-开发环境.zip' : '试玩审批工作台-独立工程.zip',
);
const data = zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
writeFileSync(path, data);
console.log(path, Object.keys(files).length, 'files', data.length, 'bytes');
