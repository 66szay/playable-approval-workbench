import test from 'node:test';
import assert from 'node:assert/strict';
import { buildForm, channelLabel, loadPreset, scanPresets } from '../../src/channels/presets.js';

function preset(id = 'sample', engine = 'html') {
  return {
    schemaVersion: 1,
    id,
    name: '海外',
    engine,
    updatedAt: '2026-12-16T00:00:00Z',
    config: { packageName: '旧名', selectedChannels: ['appLovin', 'google'] },
    assets: { storeLinkLogos: [] },
  };
}
function file(path, data) {
  return Object.assign(new File([data], path.split('/').at(-1)), { webkitRelativePath: path });
}
const json = (doc, path = '预设/presets/' + doc.id) =>
  file(path + '/preset.json', '\uFEFF' + JSON.stringify(doc));
const game = new File(['<html>7</html>'], '积分练习.html', { type: 'text/html' });

async function load(doc, assets = []) {
  const { items, errors } = await scanPresets([json(doc), ...assets]);
  assert.deepEqual(errors, []);
  return loadPreset(items[0]);
}

test('read-only scan supports a single preset, loose children and a nested presets folder', async () => {
  const { items, errors } = await scanPresets([
    file('预设/manifest.json', 'outdated'),
    json(preset('预设'), '预设'),
    json(preset('loose', 'cocos'), '预设/loose'),
    json(preset('three', 'unity')),
    json(preset('ignore'), '预设/other/ignore'),
    json(preset('unsafe'), '预设/../unsafe'),
    json(preset('wrong'), '预设/bad'),
    json({ ...preset('future'), schemaVersion: 2 }),
    json(preset('dup'), '预设/dup'),
    json(preset('dup')),
    file('预设/nope/preset.json', '{'),
  ]);
  assert.deepEqual(
    items.map((i) => i.id),
    ['预设', 'loose', 'three'],
  );
  assert.equal(errors.length, 4);
  assert.match(errors.join(' '), /不一致.*版本.*重复.*解析/);
  assert.equal((await loadPreset(items[1])).engine, 'cocos');
  assert.equal((await scanPresets([])).items.length, 0);
});

test('native handles re-read config and assets, never touch siblings or write, and snapshot actual upload bytes', async () => {
  const calls = [];
  function dir(name, map) {
    return {
      kind: 'directory',
      name,
      async *entries() {
        for (const [k, v] of map) yield [k, v.kind === 'directory' ? v : { kind: 'file' }];
      },
      async getFileHandle(key, opts) {
        calls.push([name, key, opts]);
        assert.equal(opts, undefined);
        return { getFile: async () => map.get(key) };
      },
    };
  }
  const d = preset();
  d.assets.storeLinkLogos = [{ file: 'logo-0.png', name: 'icon.png' }];
  const files = new Map([
    ['preset.json', json(d)],
    ['logo-0.png', file('logo-0.png', 'one')],
    ['other.png', file('other.png', 'secret')],
  ]);
  const nested = dir('presets', new Map([['sample', dir('sample', files)]]));
  const root = dir('library', new Map([['presets', nested]]));
  const { items, errors } = await scanPresets(root);
  assert.deepEqual(errors, []);
  assert.deepEqual(calls, [['sample', 'preset.json', undefined]]);
  const first = await loadPreset(items[0]);
  assert.match(first.digest, /^[0-9a-f]{64}$/);
  assert.equal(first.digest, (await loadPreset(items[0])).digest);
  files.set('logo-0.png', file('logo-0.png', 'two'));
  const second = await loadPreset(items[0]);
  assert.notEqual(first.digest, second.digest);
  assert.equal(await buildForm(first, game, 'new', 'demo').get('storeLinkLogo_0').text(), 'one');
  d.config.orientation = 'landscape';
  files.set('preset.json', json(d));
  assert.notEqual(second.digest, (await loadPreset(items[0])).digest);
  d.engine = 'unity';
  files.set('preset.json', json(d));
  await assert.rejects(loadPreset(items[0]), /引擎已变化/);
  assert.ok(calls.every(([, key]) => key === 'preset.json' || key === 'logo-0.png'));
});

test('HTML form keeps source bytes and grouped store links, ignores stale package name, paths and scripts', async () => {
  const d = preset();
  Object.assign(d.config, {
    iosLink: 'old',
    androidLink: 'old',
    storeLinks: {
      enabled: true,
      groups: [
        { language: '', iosLink: ' ios ', androidLink: ' android ', logoSize: 40 },
        { language: 'en-US', iosLink: '', androidLink: ' english ', logoSize: 40 },
      ],
    },
    compressBody: true,
    enableCustomJs: true,
    customJs: 'unused',
    applovinTracking: false,
    forwardPassword: 'never use',
    folder: 'private',
    uploadHost: 'invalid',
  });
  d.assets.storeLinkLogos = [{ file: 'logo-0.png', name: 'demo-logo.png', type: 'image/png' }, null];
  d.assets.customJsFile = { file: 'unused.js' };
  const p = await load(d, [file('预设/presets/sample/logo-0.png', 'bytes')]);
  const data = buildForm(p, game, ' 测试调参-A ', ' temporary ');
  const { file: source, storeLinkLogo_0: logo, ...fields } = Object.fromEntries(data);
  assert.equal(source.name, 'file.html');
  assert.equal(await source.text(), await game.text());
  assert.equal(logo.name, 'demo-logo.png');
  assert.equal(await logo.text(), 'bytes');
  assert.deepEqual(fields, {
    sourceName: game.name,
    engine: 'html',
    channels: '["appLovin","google"]',
    compressionFormat: 'base64',
    packageName: '测试调参-A',
    iosLink: 'ios',
    androidLink: 'android',
    storeLinks: JSON.stringify({
      enabled: true,
      groups: [
        { language: '', iosLink: 'ios', androidLink: 'android', logoSize: 40 },
        { language: 'en-US', iosLink: '', androidLink: 'english', logoSize: 40 },
      ],
    }),
    forwardPassword: 'temporary',
    orientation: 'portrait',
    progressLayout: 'normal',
    progressBar: '',
    bottomOffset: '20',
    compressBody: 'false',
    compressImages: 'false',
    compressQuality: '80',
    useGameImage: 'false',
    enableCustomJs: 'false',
    customJs: '',
    wechatAppId: '',
    douyinAppId: '',
    applovinTracking: 'true',
    logoSize: '40',
  });
  assert.equal(channelLabel('appLovin'), 'AppLovin');
  assert.throws(() => buildForm(p, new File(['fake'], 'game.zip'), 'a', 'demo'), /引擎/);
});

test('language-specific logo indices follow kept groups, with inherited logos kept as blanks', async () => {
  const d = preset();
  d.config.storeLinks = {
    groups: [{ iosLink: 'abc' }, { language: 'de-DE' }, { language: 'en-US', logoSpacing: 0 }],
  };
  d.assets.storeLinkLogos = [null, null, { file: 'logo-2.webp', name: '图标-abc.webp' }];
  const p = await load(d, [file('预设/presets/sample/logo-2.webp', 'logo')]);
  const data = buildForm(p, game, 'abc', 'demo');
  assert.deepEqual(JSON.parse(data.get('storeLinks')).groups, [
    { language: '', iosLink: 'abc', androidLink: '', logoSpacing: 0, logoSize: 40 },
    { language: 'en-US', iosLink: '', androidLink: '', logoSpacing: 0, logoSize: 40 },
  ]);
  assert.equal(data.get('storeLinkLogo_0'), null);
  assert.equal(data.get('storeLinkLogo_1').name, 'abc.webp');
  assert.equal(data.get('logoSpacing'), '0');
});

test('Cocos and Luna preserve supported optimizer options, compression and custom JS as inert files', async () => {
  for (const engine of ['cocos', 'unity']) {
    const d = preset('sample', engine);
    Object.assign(d.config, {
      selectedChannels: engine === 'cocos' ? ['kwai', 'wechat-minigame'] : ['kwai'],
      iosLink: 'ios',
      progressBar: 'default',
      progressLayout: 'fullscreen',
      compressBody: true,
      compressionFormat: 'base122',
      enableMeshOptimizer: true,
      enableStartupOptimizer: false,
      enableCustomJs: true,
      customJs: ' fallback ',
      wechatAppId: engine === 'cocos' ? ' wx123 ' : '',
    });
    d.assets.customJsFile = { file: 'custom.js', name: 'custom.js' };
    d.assets.kwaiLoadingImage = { file: 'kwai-loading.jpg', name: 'loading.jpg' };
    d.assets.loadingImage = { file: 'loading.png' };
    const p = await load(
      d,
      ['custom.js', 'kwai-loading.jpg', 'loading.png'].map((name) =>
        file('预设/presets/sample/' + name, name),
      ),
    );
    const src = engine === 'cocos' ? new File(['zip'], 'web-mobile.zip') : game;
    const data = buildForm(p, src, 'abc', 'demo');
    assert.equal(data.get('enableMeshOptimizer'), engine === 'cocos' ? 'true' : null);
    assert.equal(data.get('enableStartupOptimizer'), engine === 'cocos' ? 'false' : null);
    assert.equal(data.get('wechatAppId'), engine === 'cocos' ? 'wx123' : '');
    assert.equal(data.get('iosLink'), 'ios');
    assert.equal(data.get('progressBar'), 'classic');
    assert.equal(data.get('compressBody'), 'true');
    assert.equal(data.get('customJs'), 'fallback');
    assert.equal(data.get('customJsFile').name, 'custom.js');
    assert.equal(data.get('kwaiLoadingImage').name, 'loading.jpg');
    assert.equal(data.get('loadingImage').name, 'loading.png');
  }
});

test('incompatible channels, bad paths, empty, missing and malformed assets fail before submission', async () => {
  for (const selectedChannels of [[], ['__proto__'], ['google', 'google'], ['wechat-minigame'], ['typo']])
    await assert.rejects(load({ ...preset(), config: { selectedChannels } }), /渠道/);
  for (const name of ['../logo.png', 'D:\\folder\\x.png', 'image.js', 'image\\x.png', 'secret.png', '']) {
    const d = preset();
    d.assets.storeLinkLogos = [{ file: name }];
    await assert.rejects(load(d, [file('预设/other/secret.png', 'hidden')]), /附件/);
  }
  const d = preset();
  d.assets.loadingImage = { file: 'empty.png' };
  await assert.rejects(load(d, [file('预设/presets/sample/empty.png', '')]), /为空/);
  d.assets = { storeLinkLogos: 'bad' };
  await assert.rejects(load(d), /清单/);
});
