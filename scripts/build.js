import { buildSync } from 'esbuild';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, read, template, inject } from './templates.js';
import { filesForDistribution } from './skills.js';

const release = JSON.parse(read('src/release-config.json'));
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(release.version)) throw Error('无效的工作台版本');
const skills = filesForDistribution();
const practice = Buffer.from(read('src/skills/playable-parameter-shell/assets/supply.html')).toString(
  'base64',
);
const output = join(root, 'distribution');
const blank = template('projects/blank');
// Preserve the original preset bytes, including a BOM and line endings. No project settings are bundled.
const channelPresets = ['YC_打包预设.json', '合成希望_打包预设.json'].map((name) => [
  name,
  readFileSync(join(root, 'src/channels/builtin', name)).toString('base64'),
]);
const vendor = [
  ['fflate', 'fflate-0.8.2.min.js'],
  ['acorn', 'acorn-8.14.1.js'],
  ['three', 'preview-0.171.0.js'],
]
  .map(
    ([dir, file]) =>
      '/* ' + file + '\n' + read('vendor/' + dir + '/LICENSE') + '*/\n' + read('vendor/' + dir + '/' + file),
  )
  .join('\n;\n');
// Both vendor versions use the same namespace. Give them private scopes, keep
// the license in the HTML and initialize only the version a preview requires.
const spine =
  '/*\n' +
  read('vendor/spine/LICENSE-4.2') +
  '\n*/\n' +
  'window.reviewSpine = Object.freeze({' +
  ['3.8', '4.2']
    .map(
      (version) =>
        JSON.stringify(version) +
        ': function(){\n' +
        read('vendor/spine/spine-webgl-' + version + '.js').replace(/\/\/# sourceMappingURL=.*/g, '') +
        '\nreturn spine;\n}',
    )
    .join(',\n') +
  '});';

function bundle(entry) {
  // Exported playables serialize a small set of functions with toString().
  // Keep their bodies self-contained and free of transpiler helper references.
  const result = buildSync({
    absWorkingDir: root,
    entryPoints: ['src/' + entry + '.js'],
    write: false,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    banner: { js: "'use strict';" },
    charset: 'utf8',
    target: 'esnext',
    legalComments: 'inline',
  });
  return result.outputFiles[0].text;
}

// Runs only inside an opaque-origin reference frame, without the editor bridge.
const referenceCover = bundle('runtime/reference-cover');

function render(edition) {
  const full = edition === 'full';
  const styles = [
    'ui/theme',
    'ui/tokens',
    'ui/base',
    'ui/controls',
    ...(full ? ['editor/gizmo', 'editor/pick-preview'] : []),
    'workspace/panels',
    'files/drop',
    'ui/viewport',
    'ui/update',
    'ui/layout',
    full ? 'review/object-note' : 'ui/lite',
    'packages/panel',
    'channels/dialog',
    'approval/dialog',
    'approval/history-edits',
    'models/viewer',
    'timeline/panel',
    'storage/exports',
    'knowledge/panel',
    'projects/shell',
    'projects/pages',
    'projects/toolbar',
    'collaboration/panel',
    'collaboration/feedback',
    'collaboration/attachments',
    'collaboration/references',
    'collaboration/reference-preview',
    'collaboration/desktop',
    'projects/welcome',
    'ui/chrome',
    'ui/stage',
    'ui/autoplay',
    'workspace/tools',
    'assets/audio',
    'timeline/audio',
    'parameters/curve',
    'ui/motion',
  ]
    .map((file) => read('src/' + file + '.css'))
    .join('\n');
  const runtimeBase64 = Buffer.from(bundle('runtime/' + edition)).toString('base64');
  const config =
    'window.reviewVersionTool=' +
    JSON.stringify(read('scripts/project_versions.py')).replace(/</g, '\\u003c') +
    ';\n' +
    'window.reviewProjectRunner=' +
    JSON.stringify(read('scripts/kbtools/project_runner.py')).replace(/</g, '\\u003c') +
    ';\n' +
    'window.reviewPackage = ' +
    JSON.stringify({ edition, release, runtimeBase64, referenceCover, blank, channelPresets }).replace(/</g, '\\u003c') +
    ';';
  const host = bundle('host/' + edition).replace('{{PRACTICE_HTML}}', practice);
  const script = ['/*\n' + read('LICENSE') + '*/', vendor, spine, config, host].join('\n;\n');
  return inject(template('ui/' + edition), {
    '{{APPROVAL_DEMO}}': Buffer.from(read('examples/approval-demo.html')).toString('base64'),
    ...(full
      ? {
          '{{WORKBENCH_SKILL_ZIP}}': skills['playable-review-workbench'].toString('base64'),
          '{{DEVELOPMENT_SKILL_ZIP}}': skills['playable-workbench-dev'].toString('base64'),
          '{{PARAMETER_SKILL_ZIP}}': skills['playable-parameter-shell'].toString('base64'),
          '{{PRACTICE_HTML}}': practice,
        }
      : {}),
    '<!-- REVIEW_VERSION -->':
      '<meta name="playable-review-version" content="' +
      release.version +
      '">\n<meta name="playable-review-edition" content="' +
      edition +
      '">',
    '<!-- REVIEW_STYLES -->': '<style>\n' + styles + '\n</style>',
    '<!-- REVIEW_SCRIPTS -->': '<script>\n' + script.replace(/<\/script/gi, '<\\/script') + '\n</script>',
  });
}

const manifest = { version: release.version };
const files = new Map([['blank-project.html', blank]]);
// The thumbnail renderer runs solely in the local service's isolated browser.
// Neither workbench edition needs to download or initialize this entry point.
files.set('reference-cover.js', bundle('collaboration/cover-renderer'));
for (const edition of ['full', 'lite']) {
  const file = edition === 'full' ? 'playable-workbench.html' : 'playable-workbench-lite.html';
  if (existsSync(join(output, file))) {
    const prior = read('distribution/' + file);
    if (!prior.includes('window.reviewPackage = ') || !prior.includes('id="stage-well"'))
      throw Error('拒绝覆盖其他文件 ' + file);
  }
  const html = render(edition);
  manifest[edition === 'full' ? 'sha256' : 'liteSha256'] = createHash('sha256').update(html).digest('hex');
  files.set(file, html);
}
for (const [name, bytes] of Object.entries(skills)) files.set('skills/' + name + '.zip', bytes);
files.set('release.json', JSON.stringify(manifest, null, 2) + '\n');
mkdirSync(join(output, 'skills'), { recursive: true });
for (const [file, bytes] of files) {
  writeFileSync(join(output, file), bytes);
  console.log('distribution/' + file, Buffer.byteLength(bytes), 'bytes');
}
