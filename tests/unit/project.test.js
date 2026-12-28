import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { Script } from 'node:vm';
import { buildSync } from 'esbuild';
import { root, read, template, inject } from '../../scripts/templates.js';

test('all source modules are reachable, without circular imports or host code in the iframe', () => {
  const renderer = 'src/collaboration/cover-renderer.js';
  const entryPoints = ['host/full', 'host/lite', 'runtime/full', 'runtime/lite', 'runtime/reference-cover'].map(
    (name) => 'src/' + name + '.js',
  );
  const { inputs } = buildSync({
    entryPoints: [...entryPoints, renderer],
    absWorkingDir: root,
    metafile: true,
    bundle: true,
    outdir: 'virtual',
    write: false,
    platform: 'browser',
  }).metafile;
  const done = new Set();
  function visit(file, parents = []) {
    assert.ok(!parents.includes(file), [...parents, file].join(' → '));
    if (done.has(file)) return;
    for (const ref of inputs[file].imports) visit(ref.path, [...parents, file]);
    done.add(file);
  }
  for (const file of entryPoints.slice(2)) visit(file);
  for (const file of done)
    assert.doesNotMatch(file, /^src\/(host|editor|ui|workspace|approval|packages|channels|projects|collaboration)\//);
  for (const file of entryPoints.slice(0, 2)) visit(file);
  assert(!done.has(renderer), 'cover rendering must stay out of both workbench startup bundles');
  visit(renderer);
  for (const file of readdirSync(join(root, 'src'), { recursive: true })) {
    if (file.endsWith('.js')) assert.ok(done.has('src/' + file.replaceAll('\\', '/')), file);
  }
});

test('both shells contain each control once and the same approval dialog', () => {
  for (const edition of ['full', 'lite']) {
    const html = template('ui/' + edition);
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(
      ids.filter((id, i) => ids.indexOf(id) !== i),
      [],
    );
    for (const key of [
      'file-input',
      'pkg-check',
      'pkg-approval',
      'ch-open',
      'ch-dialog',
      'ch-preset',
      'ch-submit',
      'ch-dest',
      'pkg-reviewer',
      'pkg-param-note',
      'pkg-scene-note',
    ])
      assert.ok(ids.includes(key));
    assert.equal(ids.includes('hierarchy-panel'), edition === 'full');
    assert.doesNotMatch(html, /\{\{include:/);
    assert.doesNotMatch(html, /<script[^>]*\bsrc=|<link[^>]*\brel="stylesheet"/i);
  }
  assert.throws(() => inject('slot slot', { slot: 'x' }), /唯一/);
  assert.throws(() => inject('no token', { slot: 'x' }), /唯一/);
});

test('both distributions have a valid edition, digest, embedded runtime and offline approval demo', () => {
  const renderer = read('distribution/reference-cover.js');
  assert.match(renderer, /window\.referenceCover\s*=/);
  new Script(renderer);
  const manifest = JSON.parse(read('distribution/release.json'));
  assert.equal(manifest.version, JSON.parse(read('src/release-config.json')).version);
  const demo = Buffer.from(read('examples/approval-demo.html')).toString('base64');
  for (const edition of ['full', 'lite']) {
    const lite = edition === 'lite';
    const html = readFileSync(
      join(root, 'distribution', 'playable-workbench' + (lite ? '-lite' : '') + '.html'),
      'utf8',
    );
    assert.equal(
      createHash('sha256').update(html).digest('hex'),
      lite ? manifest.liteSha256 : manifest.sha256,
    );
    const config = JSON.parse(html.match(/window\.reviewPackage = (.+?);\n/)[1]);
    assert.equal(config.edition, edition);
    assert.match(config.referenceCover, /workbench-reference-cover/);
    assert.doesNotMatch(config.referenceCover, /playable-review-v1|\/api\/references/);
    new Script(config.referenceCover);
    assert.equal(config.release.version, manifest.version);
    assert.ok(html.includes('data:text/html;base64,' + demo));
    const code = Buffer.from(config.runtimeBase64, 'base64').toString('utf8');
    assert.ok(code.includes('playable-review-v1'));
    assert.equal(code.includes('reviewDOMScripts'), !lite);
    new Script(code);
    new Script(html.slice(html.lastIndexOf('<script>\n') + 9, html.lastIndexOf('</script>')));
  }
});
