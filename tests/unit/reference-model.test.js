import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelLibrary, modelExtensions } from '../../src/collaboration/reference-model.js';

const file = (id, name, dir = '作品') => ({ id, name, path: 'D:\\资料\\' + dir + '\\' + name });
const item = file('model', '桌子.gltf');
const items = [
  item,
  file('mesh', '桌子.bin'),
  file('map', '木纹 1%.PNG'),
  file('extra', '无关素材.jpg'),
  file('other', '桌子.bin', '历史版本'),
  file('html', '示例.html'),
  { ...file('gone', '丢失.bin'), missing: true },
];

test('reference model loads only local glTF sidecars named in the parsed document', async () => {
  const reads = [];
  const lib = modelLibrary(item, items, new Blob(['abc']), (id) => reads.push(id));
  for (const extension of ['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply', 'dae'])
    assert(modelExtensions.includes(extension));
  assert.equal(new TextDecoder().decode(await lib.data(item.id)), 'abc');
  const json = {
    buffers: [{ uri: './桌子.bin' }, { uri: 'data:application/octet-stream;base64,YWJj' }],
    images: [{ bufferView: 1 }, { uri: 'maps/木纹%201%25.png' }, { uri: '木纹%201%25.PNG' }],
  };
  const ids = lib.gltfLinks(json);
  assert.deepEqual(reads, []);
  assert.deepEqual([...ids], ['mesh', 'map']);
  assert.equal(decodeURIComponent(json.images[1].uri), '木纹 1%.PNG');
  for (const id of ids) await lib.data(id);
  assert.deepEqual(reads, ['mesh', 'map']);
});

test('model previews reject external URIs and never read missing, non-media or unrelated registered files', async () => {
  const lib = modelLibrary(item, items, new Blob(), () => assert.fail('unexpected file read'));
  for (const uri of [
    'file:///D:/资料/作品/桌子.bin',
    'https://example.invalid/桌子.bin',
    '//example.invalid/桌子.bin',
    'blob:null/abc',
    'D:\\其他目录\\桌子.bin',
    '..\\桌子.bin',
    '%2e%2e/桌子.bin',
    '/桌子.bin',
  ])
    assert.throws(() => lib.gltfLinks({ buffers: [{ uri }] }), /同目录/);
  assert.throws(() => lib.gltfLinks({ buffers: [{ uri: '丢失.bin' }] }), /丢失.bin/);
  for (const id of ['gone', 'html', 'other', '../桌子.bin']) await assert.rejects(lib.data(id), /未登记/);
});

test('local model sidecars stay in their chosen folder even when display paths coincide', () => {
  const source = { ...item, directoryId: 'first' };
  const files = ['first', 'second'].map((directoryId) => ({
    ...file(directoryId, '桌子.bin'), directoryId,
  }));
  const lib = modelLibrary(source, files, new Blob(), () => assert.fail('unexpected file read'));
  assert.deepEqual([...lib.gltfLinks({ buffers: [{ uri: '桌子.bin' }] })], ['first']);
});
