import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { isStageLink, stageLinkTarget, stagePreview, standaloneStage } from '../../src/source/stages.js';
import { scan, buildFiles, buildOrder } from '../../src/projects/import.js';
import { readPackages } from '../../src/packages/inputs.js';

const rows = [
  { id: 'repair', name: '修复', description: '先修好轮胎' },
  { id: 'travel', name: '旅行', description: '驾驶 <b>房车</b> $&' },
];
const html = (data) =>
  '<!doctype html><head><meta charset="utf-8"><script type="application/json" id="playable-stages">' +
  JSON.stringify(data).replace(/</g, '\\u003c') +
  '</script></head><body>test</body>';
const game = html({ version: 1, stages: rows });
const marker = '<meta name="playable-stage-link" content="1">';
const shortcut = (name) => '<!doctype html><meta charset="utf-8">' + marker +
  '<a href="../' + name + '#playable-stage=travel">进入</a><script>location.replace("unused")</script>';

test('renamed stage links use their inert marker and a single sibling filename', () => {
  const name = '房车 2.html';
  const link = shortcut(encodeURIComponent(name));
  for (const source of [link, new TextEncoder().encode(link)]) {
    assert.equal(isStageLink('index.html', source), true);
    assert.deepEqual(stageLinkTarget(source), { name, id: 'travel' });
  }
  for (const example of ['<!--' + marker + '-->', '<script>const sample=' + JSON.stringify(marker) +
    '</script>', '<template>' + marker + '</template>', '<body>' + marker]) {
    assert.equal(isStageLink('index.html', example), false);
  }
  for (const name of ['../a.html', '..%2Fa.html', '%5cmain.html', 'bad%.html', 'a.stage.html', 'a.zip!b.html'])
    assert.equal(stageLinkTarget(shortcut(name)), undefined);
  assert.equal(stageLinkTarget(link.replace('../', 'https://example.invalid/')), undefined);
  assert.equal(stageLinkTarget(link.replace(marker, '')), undefined);
});

test('stage defaults and explicit full play are distinct, and standalone export only edits metadata', () => {
  assert.deepEqual(stagePreview(game).stages, rows);
  assert.equal(stagePreview(game).id, '');
  assert.deepEqual(stagePreview(game, 'repair').active, rows[0]);
  const travel = standaloneStage(game, 'travel');
  assert.equal(travel, html({ version: 1, stages: rows, defaultStage: 'travel' }));
  assert.equal(stagePreview(travel).id, 'travel');
  assert.equal(stagePreview(travel, '').id, '');
  assert.equal(stagePreview(travel, 'unknown').id, '');
  assert.throws(() => standaloneStage(game, 'undeclared'));
});

test('broken or ambiguous manifests never expose partial launch choices', () => {
  for (const invalid of [
    { version: 2, stages: rows },
    { version: 1, stages: [rows[0]] },
    { version: 1, stages: rows, defaultStage: 'other' },
    ...[null, { id: 'repair' }, { name: ' 修复 ' }, { id: 'travel";' }, { id: 'con' },
      { description: 4 }, { description: '中'.repeat(161) }, { name: 'x'.repeat(49) }].map((patch) => ({
      version: 1, stages: [rows[0], patch && { ...rows[1], ...patch }],
    })),
  ]) {
    const preview = stagePreview(html(invalid), 'repair');
    assert.ok(preview.warning);
    assert.equal(preview.id, '');
    assert.equal(preview.stages.length, 0);
  }
  assert.ok(stagePreview(game.replace('"version"', 'broken')).warning);
  assert.ok(stagePreview(game.replace('</head>', () => game + '</head>')).warning);
  for (const plain of ['<canvas></canvas>', '<!--' + game + '-->', '<template>' + game + '</template>',
    '<script>const demo = ' + JSON.stringify(game) + ';</script>', '<body>' + game]) {
    assert.deepEqual(stagePreview(plain, 'repair'), { stages: [] });
  }
});

test('project scan, live build discovery and batch import keep only the shared game', async () => {
  globalThis.fflate = createRequire(import.meta.url)('../../vendor/fflate/fflate-0.8.2.min.js');
  const pack = {
    '房车.html': game,
    'index.html': shortcut('game.html'),
    'stage-previews/repair.stage.html': '<a>修复</a>',
    'stage-previews/travel.stage.html': '<a>旅行</a>',
  };
  const zip = fflate.zipSync(Object.fromEntries(
    Object.entries(pack).map(([path, text]) => [path, new TextEncoder().encode(text)]),
  ));
  const files = Object.entries(pack).map(([path, text]) => new File([text], path.split('/').at(-1)));
  for (const input of [files, [new File([zip], '作品.zip')]]) {
    const result = await scan(input);
    assert.deepEqual(result.files.map((f) => f.name), ['房车.html']);
    const { added, errors } = await readPackages(input, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(added.map((f) => f.html), [game]);
  }
  const folder = { name: '游戏', values: () => [...files, new File([game], '旅行.standalone.html')]
    .map((file) => ({ name: file.name, kind: 'file', getFile: () => file })) };
  const candidates = await buildFiles(folder, folder);
  assert.deepEqual(candidates.map((f) => f.name), ['房车.html', 'index.html']);
  assert.deepEqual((await scan(candidates)).files.map((f) => f.name), ['房车.html']);
});

test('the paired preview opens first even when its release was finalized later, but a newer game wins', async () => {
  const preview = game.replace('<script ', '<!--playable-stages:start--><script ')
    .replace('</script>', '</script><!--playable-stages:end-->');
  const release = '<!doctype html><head></head><body>test</body>';
  const file = (text, path, lastModified) => {
    const source = new File([text], 'index.html', { lastModified });
    Object.defineProperty(source, 'webkitRelativePath', { value: 'game/dist/' + path });
    return source;
  };
  const staged = file(preview, 'preview/index.html', 10);
  const original = file(release, 'index.html', 25);
  const fresh = file(release + '<!--update-->', 'index.html', 30);
  for (const [other, expected] of [[original, 'dist/preview/index.html'], [fresh, 'dist/index.html']]) {
    const { files } = await scan([staged, other]);
    assert.equal(files.length, 2);
    assert.equal(files.sort(buildOrder).at(-1).paths[0], expected);
  }
});
