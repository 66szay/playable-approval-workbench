import test from 'node:test';
import assert from 'node:assert/strict';
import { buildForm, channelLabel, loadPreset, scanPresets } from '../../src/channels/presets.js';

function preset(id = 'sample', changes = {}) {
  return {
    format: 'osupload-forward-preset',
    schemaVersion: 3,
    id,
    name: '海外',
    engine: 'universal',
    channels: ['appLovin', 'unity', 'futureChannel'],
    ...changes,
  };
}

function json(doc, name = '示例_打包预设.json', folder = '') {
  const bytes = '\uFEFF' + JSON.stringify(doc, null, 2) + '\r\n';
  const file = new File([bytes], name, { type: 'application/json' });
  return folder ? Object.assign(file, { webkitRelativePath: folder + '/' + name }) : file;
}

test('file picks allow alternate JSON names while folders only match top-level *_打包预设.json', async () => {
  const files = [
    json(preset('a'), '另存为.json'),
    json(preset('b'), 'B_打包预设.json', '预设'),
    json(preset('c'), 'C_打包预设.JSON', '预设'),
    json(preset('other'), '预设.json', '预设'),
    json(preset('nested'), 'D_打包预设.json', '预设/其他项目'),
    json(preset('private'), '.web-game-pack.local.json', '预设'),
    json(preset('traversal'), 'E_打包预设.json', '..'),
  ];
  const { items, errors } = await scanPresets(files);
  assert.deepEqual(errors, []);
  assert.deepEqual(
    items.map((i) => [i.id, i.filename]),
    [
      ['a', '另存为.json'],
      ['b', 'B_打包预设.json'],
      ['c', 'C_打包预设.JSON'],
    ],
  );
  assert.equal(items[1].engine, 'universal');
  assert.equal((await loadPreset(items[1], 'unity')).file.name, files[1].name);
  assert.equal((await scanPresets([json({ channels: ['google'] })])).items[0].name, '示例');
});

test('only the original two files and explicit engine are submitted, including BOM and opaque fields', async () => {
  const doc = preset('a', {
    customJs: 'throw Error("inert")',
    enableCustomJs: true,
    customJsFile: { name: 'demo.js', base64: 'AQ==' },
    packageName: 'preserve',
    uploadHost: 'https://unused.invalid',
    futureOption: { nested: true },
    storeLinks: {
      groups: [
        { logoName: 'shared.webp', iosLink: 'https://example.invalid' },
        { logoName: 'shared.webp', language: 'en-US' },
      ],
    },
    assets: { storeLinkLogos: [{ name: 'shared.webp', base64: 'AQ==' }] },
  });
  const file = json(doc);
  const { items, errors } = await scanPresets([file]);
  assert.deepEqual(errors, []);
  await assert.rejects(loadPreset(items[0]), /来源/);
  await assert.rejects(loadPreset(items[0], 'universal'), /来源/);
  for (const engine of ['html', 'unity', 'cocos']) {
    const p = await loadPreset(items[0], engine);
    assert.equal(p.engine, engine);
    assert.equal(items[0].engine, 'universal');
    assert.deepEqual(p.config.selectedChannels, doc.channels);
    assert.equal(p.config.storeLinks.groups[0].iosLink, '已设置');
    assert.equal(p.assets.storeLinkLogos[1].name, 'shared.webp');
    assert.equal(p.assets.customJsFile.name, 'demo.js');
    assert.ok(!/unused|inert|base64|example.invalid/.test(JSON.stringify(p)));
    assert.match(p.digest, /^[0-9a-f]{64}$/);
    const source = new File(['\uFEFF测试\r\n'], engine === 'cocos' ? '打包.zip' : '示例.htm');
    const form = buildForm(p, source);
    assert.deepEqual([...form.keys()], ['engine', 'file', 'preset']);
    assert.equal(form.get('engine'), engine);
    assert.equal(form.get('file').name, source.name);
    assert.equal(form.get('preset').name, file.name);
    assert.deepEqual(await form.get('file').bytes(), await source.bytes());
    assert.deepEqual(await form.get('preset').bytes(), await file.bytes());
  }
  assert.equal(channelLabel('appLovin'), 'AppLovin');
  assert.equal(channelLabel('futureChannel'), 'futureChannel');
});

test('directory handles only reread the selected preset and preserve bytes already queued', async () => {
  const calls = [],
    name = '项目_打包预设.json';
  let original = json(preset(), name);
  const initial = await original.bytes();
  const root = {
    kind: 'directory',
    async *entries() {
      yield ['subfolder', { kind: 'directory' }];
      yield ['example.json', { kind: 'file' }];
      yield ['.web-game-pack.local.json', { kind: 'file' }];
      yield [name, { kind: 'file' }];
    },
    async getFileHandle(key, opts) {
      calls.push([key, opts]);
      return { getFile: async () => original };
    },
  };
  const { items, errors } = await scanPresets(root);
  assert.deepEqual(errors, []);
  assert.deepEqual(calls, [[name, undefined]]);
  const first = await loadPreset(items[0], 'cocos');
  assert.equal(first.digest, (await loadPreset(items[0], 'cocos')).digest);
  original = json(preset('sample', { channels: ['google'] }), name);
  const second = await loadPreset(items[0], 'cocos');
  assert.notEqual(first.digest, second.digest);
  assert.deepEqual(second.config.selectedChannels, ['google']);
  assert.deepEqual(await first.file.bytes(), initial);
  original = json(preset('other'), name);
  await assert.rejects(loadPreset(items[0], 'cocos'), /已变化/);
  assert.ok(calls.every(([key, opts]) => key === name && opts === undefined));
});

test('engine-specific presets do not change the source or accept incompatible extensions', async () => {
  const { items } = await scanPresets([json(preset('a', { engine: 'unity' }))]);
  await assert.rejects(loadPreset(items[0], 'html'), /不匹配/);
  const p = await loadPreset(items[0], 'unity');
  assert.throws(() => buildForm(p, new File(['data'], 'a.zip')), /引擎/);
  assert.throws(() => buildForm(p, new File([], 'a.html')), /为空/);
});

test('rejects account files, duplicate ids, broken input and directory presets with external assets', async () => {
  const invalid = await scanPresets([
    json(preset(), '.osupload.local.json'),
    json(preset(), '.web-game-pack.local.json'),
    json(preset(), 'a.json'),
    json(preset(), 'b.json'),
    json({ id: 'v1', schemaVersion: 1, config: {} }, 'preset.json'),
    json({ mode: 'anonymous' }, 'settings.json'),
    new File(['{"secret-text'], 'broken.json'),
  ]);
  assert.equal(invalid.items.length, 0);
  assert.equal(invalid.errors.length, 6);
  assert.match(invalid.errors.join(' '), /账号配置.*重复.*重新导出.*解析/);
  assert.doesNotMatch(invalid.errors.join(' '), /secret-text/);
  const old = await scanPresets([json({}, 'preset.json', '旧库/presets/a')]);
  assert.match(old.errors[0], /重新导出.*打包预设\.json/);
});
