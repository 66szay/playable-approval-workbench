import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  makeLibrary,
  pack,
  selectionReport,
  sourceZip,
  subset,
  libraryFromZip,
  validate,
} from '../../src/knowledge/manifest.js';
import { encode, hash, openZip, portablePath, seedSource } from '../../src/knowledge/zip.js';
import { parameterPreview, sceneGroups } from '../../src/knowledge/creator.js';
import { excerpt } from '../../src/knowledge/document.js';
import { outputName, writeNewFile } from '../../src/storage/exports.js';
globalThis.fflate = createRequire(import.meta.url)('../../vendor/fflate/fflate-0.8.2.min.js');

async function graph() {
  const data = new Map();
  const files = [];
  for (const id of ['image', 'meta', 'json', 'atlas', 'other']) {
    const raw = encode(id === 'other' ? 'image' : id),
      sha256 = await hash(raw);
    data.set(sha256, raw);
    files.push({ id, project: 'p', path: 'art/' + id + '.txt', sha256, size: raw.length });
  }
  files[0].links = ['meta'];
  files[1].links = ['image'];
  const doc = {
    id: 'k',
    format: 'playable-knowledge',
    version: 1,
    name: 'fixture',
    projects: [{ id: 'p', name: 'Test' }],
    files,
    entries: [
      { id: 'avatar', project: 'p', file: 'image', title: '头像', kind: 'image' },
      {
        id: 'rig',
        project: 'p',
        file: 'json',
        title: '骨骼',
        kind: 'spine',
        preview: {
          type: 'spine',
          format: 'json',
          version: '4.2',
          atlas: 'atlas',
          pages: [{ file: 'image', name: 'avatar.png' }],
        },
      },
      {
        id: 'hud',
        project: 'p',
        title: 'HUD',
        kind: 'hud',
        members: ['avatar'],
        preview: {
          type: 'layout',
          area: [0, 0, 80, 60],
          layers: [{ x: 0, y: 0, w: 20, h: 30, skeleton: 'rig' }],
        },
      },
      { id: 'plain', project: 'p', title: 'other', kind: 'doc', file: 'other' },
      { id: 'final', project: 'p', title: 'final', kind: 'settlement', members: ['hud', 'final'] },
    ],
  };
  return { doc, read: async (key) => data.get(key) };
}

test('selection follows dependencies, cyclic links, skeleton pages and layout layers without copying siblings', async () => {
  const { doc, read } = await graph();
  const lib = makeLibrary(doc, read);
  assert.equal(lib.hashes.size, 4);
  const picked = subset(lib, ['final']);
  assert.deepEqual(
    picked.entries.map((e) => e.id),
    ['avatar', 'rig', 'hud', 'final'],
  );
  assert.deepEqual(
    picked.files.map((f) => f.id),
    ['image', 'meta', 'json', 'atlas'],
  );
  assert.equal(selectionReport(lib, ['hud']).files.length, 4);
  const zip = await pack(picked, read);
  const roundTrip = await libraryFromZip(zip, () => {});
  assert.deepEqual(roundTrip.doc, JSON.parse(JSON.stringify(picked)));
  const exported = await openZip(await sourceZip(lib, ['hud']));
  assert.equal(exported.members.size, 5);
  assert.equal(new TextDecoder().decode(await exported.get('p/art/meta.txt')), 'meta');
});

test('unavailable references propagate across compound items and stay inspectable in a full archive', async () => {
  const { doc, read } = await graph();
  doc.files[1].missing = '原件未找到';
  const lib = makeLibrary(doc, read);
  assert.ok(lib.restricted.get('final').includes('原件未找到'));
  assert.ok(!lib.restricted.has('plain'));
  assert.throws(() => subset(lib, ['final']), /拒用或缺件/);
  assert.equal(subset(lib, ['final'], { whole: true }).files[1].missing, '原件未找到');
  assert.equal(subset(lib, ['plain']).files.length, 1);
});

test('malformed manifests cannot replace a valid library', async () => {
  const { doc, read } = await graph();
  const invalid = [
    (d) => (d.files[0].path = '../outside'),
    (d) => (d.files[0].links = ['unknown']),
    (d) => (d.entries[1].preview.pages[0].file = 'unknown'),
    (d) => (d.entries[2].preview.layers[0].skeleton = 'avatar'),
    (d) => (d.entries[2].preview.area[2] = -1),
    (d) => (d.entries[0].state = 'approved'),
    (d) => d.entries.push(d.entries[0]),
    (d) => (d.entries[0].preview = { type: 'particle', emitters: [{ texture: { file: 'absent' } }] }),
    (d) => (d.entries[0].preview = { type: 'clip', tracks: [{ frames: [{ file: 'absent' }] }] }),
  ];
  for (const change of invalid) {
    const d = structuredClone(doc);
    change(d);
    assert.throws(() => validate(d));
  }
  const lib = makeLibrary(doc, () => Promise.resolve(encode('wrong')));
  await assert.rejects(lib.data('image'), /校验失败/);
  const valid = await pack(doc, read);
  await assert.rejects(libraryFromZip(valid.slice(0, valid.size - 4)), /ZIP/);
  assert.equal(portablePath('a/con.txt'), 'a/_con.txt');
});

test('embedded sparse reads can cross three-byte and 3 MiB boundaries', async () => {
  const block = 3 * 1024 * 1024;
  const data = Buffer.alloc(block + 37);
  for (let i = 0; i < data.length; i++) data[i] = i % 251;
  const children = [data.subarray(0, block), data.subarray(block)].map((buf) => {
    const base64 = buf.toString('base64');
    return { firstChild: { data: base64, substringData: (i, n) => base64.slice(i, i + n) } };
  });
  const source = seedSource({ children, dataset: { size: data.length } });
  for (const [i, len] of [
    [1, 3],
    [2, 499],
    [block - 29, 42],
    [block - 1, 37],
    [block + 31, 6],
  ])
    assert.deepEqual(Buffer.from(await source.read(i, len)), data.subarray(i, i + len));
});

test('static animation uses source UUIDs while a missing sequence reports a reason', () => {
  const data = [
    { __type__: 'cc.AnimationClip', _tracks: [{ __id__: 1 }], _duration: 1 },
    {
      _binding: { path: { _paths: ['spriteFrame'] } },
      _channel: { _curve: { _times: [0], _values: [{ __uuid__: 'pic@frame' }] } },
    },
  ];
  const preview = parameterPreview(data, 'motion', (uid) => (uid === 'pic@frame' ? { file: 'img' } : null));
  assert.equal(preview.tracks[0].frames[0].file, 'img');
  assert.equal(parameterPreview(data, 'motion', () => null).type, 'unavailable');
});

test('source UI transform is evaluated relative to its design size and inactive children are excluded', () => {
  const scene = [
    {
      __type__: 'cc.Node',
      _name: 'Canvas',
      _components: [{ __type__: 'cc.UITransform', _contentSize: { width: 900, height: 1600 } }],
    },
    { __type__: 'cc.Node', _name: 'HUD', _parent: { __id__: 0 }, _children: [{ __id__: 2 }, { __id__: 3 }] },
    {
      __type__: 'cc.Node',
      _name: 'coin',
      _lpos: { x: 120, y: 350 },
      _components: [
        { __type__: 'cc.UITransform', _contentSize: { width: 90, height: 120 } },
        { __type__: 'cc.Sprite', _spriteFrame: { __uuid__: 'coin@image' } },
      ],
    },
    { _active: false, _children: [{ __id__: 0 }] },
  ];
  const entries = new Map([['a-coin', { id: 'a-coin', kind: 'image' }]]);
  const group = sceneGroups(
    scene,
    { id: 'source', path: 'scene.scene', project: 'p' },
    entries,
    () => 'coin',
  )[0];
  assert.deepEqual(group.preview.area, [0, 0, 900, 1600]);
  assert.equal(group.preview.layers.length, 1);
  assert.equal(group.preview.layers[0].x, 525);
  assert.equal(group.preview.layers[0].y, 390);
});

test('knowledge cards open at the requested case without including subsequent cases', () => {
  const source =
    '---\ntags: []\n---\n# Title\n<a id="first"></a>\n## First\n<a id="second"></a>\n## Second\n<a id="third"></a>\n## Third';
  assert.equal(excerpt(source, { case: { card: 'index.md#second' } }), '## Second');
  assert.ok(excerpt(source, {}).startsWith('# Title'));
});

test('default names stay readable, prevent directory traversal and reserve existing empty files', async () => {
  assert.equal(outputName('../a\\b:c?.json'), '_a_b_c_.json');
  assert.equal(outputName('CON.json'), '_CON.json');
  const existing = new Map([
    ['a.zip', ''],
    ['a (1).zip', 'old'],
  ]);
  const dir = {
    async getFileHandle(name, options) {
      if (!existing.has(name) && !options?.create) throw new DOMException('missing', 'NotFoundError');
      return {
        getFile: () => new Blob([existing.get(name) || '']),
        createWritable: () => ({
          write: async (blob) => existing.set(name, await blob.text()),
          close: () => {},
          abort: async () => {},
        }),
      };
    },
  };
  assert.equal(await writeNewFile(dir, 'a.zip', new Blob(['new'])), 'a (2).zip');
  assert.deepEqual([...existing.values()], ['', 'old', 'new']);
});
