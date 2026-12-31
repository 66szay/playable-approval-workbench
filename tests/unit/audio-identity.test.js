import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { audioNames } from '../../src/assets/audio-identity.js';
import { reviewAssets } from '../../src/assets/workspace.js';

const require = createRequire(import.meta.url);
globalThis.acorn = require('../../vendor/acorn/acorn-8.14.1.js');
const scan = (html) => reviewAssets.create(html, 'sample.html');
const silence = 'data:audio/wav;base64,UklGRgAAAABXQVZF';
const changed = 'data:audio/wav;base64,UklGRgEAAABXQVZF';

test('Creator display names hide native paths but retain their independent slots after export', () => {
  const paths = [
    '音效/原声/场景.mp3 (assets/main/native/aa/aaa.mp3)',
    '音效/动作/点射.wav (assets/main/native/bb/bbb.wav)',
    '音效/低码率/场景.mp3 (assets/main/native/cc/ccc.mp3)',
  ];
  const values = Object.fromEntries(paths.map((path) => [path, silence]));
  const source = '<script>const manifest=' + JSON.stringify({ values }) + '</script>';
  const assets = scan(source);
  const labels = ['场景 · 原声', '点射', '场景 · 低码率'];
  assert.deepEqual([...audioNames(assets.items).values()], labels);
  assert.equal(assets.render(new Map()), source);
  const reopened = scan(assets.render(new Map([[2, changed]])));
  assert.deepEqual([...audioNames(reopened.items).values()], labels);
  assert.deepEqual(reopened.items.map((a) => a.raw), paths);
  assert.deepEqual(reopened.items.map((a) => a.url), [silence, silence, changed]);
});

test('HTML and static JS labels remain display hints, even with repeated src or url keys', () => {
  const assets = scan(
    '<audio id="score" aria-label="配乐 #1"><source src="' + silence + '"></audio>' +
      '<audio src="' + silence + '" title="风声"></audio>' +
      '<audio src="' + silence + '"></audio>' +
      '<script>const clips=[{name:"钱币",url:"' + silence + '"}, {title:"确认",src:"' + silence + '"}]</script>',
  );
  assert.deepEqual([...audioNames(assets.items).values()], ['配乐 #1', '风声', '音频', '钱币', '确认']);
  assert.deepEqual(assets.items.map((a) => a.raw), ['src', 'src', 'src', 'clips', 'src']);
  const reopened = scan(assets.render(new Map([[1, changed]])));
  assert.equal(reopened.items[1].url, changed);
  assert.deepEqual(audioNames(reopened.items), audioNames(assets.items));
});

test('Distinct HTML aliases stay editable when two logical names initially share bytes', () => {
  const source = '<script>{const data={"key":"' + silence +
    '"};const names={"left":"key","right":"key"};globalThis.PLAYABLE_ASSETS={}}</script>';
  const assets = scan(source);
  assert.deepEqual([...audioNames(assets.items).values()], ['left', 'right']);
  const reopened = scan(assets.render(new Map([[0, changed]])));
  assert.deepEqual(reopened.items.map((a) => a.url), [changed, silence]);
  assert.deepEqual(audioNames(reopened.items), audioNames(assets.items));
});

test('Use unambiguous descriptor labels for hash keys, never pick an arbitrary alias', () => {
  const hash = 'a'.repeat(64);
  const labels = (names) => {
    const rows = names.map((name) => ({ name, sha256: hash }));
    const html = '<script>const rows=' + JSON.stringify(rows) + ', audio=' +
      JSON.stringify({ [hash]: silence }) + '</script>';
    return [...audioNames(scan(html).items).values()];
  };
  assert.deepEqual(labels(['开门']), ['开门']);
  assert.deepEqual(labels(['开门', '关门']), ['音频 · aaaaaaaa']);
});

test('Manifest names take priority over hints, repeated names use IDs and images are skipped', () => {
  const items = [{ mime: 'image/png', i: 0 }, ...['ok', 'back'].map((id, i) => ({
    i: i + 1, mime: 'audio/ogg', name: id, audioLabel: 'hint', binding: { name: '提示音', id },
  }))];
  assert.deepEqual([...audioNames(items)], [[1, '提示音 · ok'], [2, '提示音 · back']]);
});
