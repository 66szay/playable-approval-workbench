import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkGlbReplacement, glbLayout } from '../../src/assets/playable-assets.js';

function triangle(edit = () => {}) {
  const doc = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: 42 }],
    bufferViews: [
      { buffer: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 },
    ],
    accessors: [
      { bufferView: 0, count: 3, type: 'VEC3', componentType: 5126 },
      { bufferView: 1, count: 3, type: 'SCALAR', componentType: 5123 },
    ],
    meshes: [{ name: '山', primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    nodes: [{ children: [1] }, { mesh: 0 }],
    scenes: [{ nodes: [0] }],
  };
  const bin = Buffer.alloc(44);
  bin.writeFloatLE(1, 12);
  bin.writeFloatLE(1, 28);
  bin.writeUInt16LE(1, 38);
  bin.writeUInt16LE(2, 40);
  edit(doc, bin);
  const json = Buffer.from(JSON.stringify(doc));
  const padding = Buffer.alloc((4 - (json.length % 4)) % 4, 32);
  const size = json.length + padding.length;
  const header = Buffer.alloc(20);
  header.write('glTF');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + size + bin.length, 8);
  header.writeUInt32LE(size, 12);
  header.write('JSON', 16);
  const chunk = Buffer.alloc(8);
  chunk.writeUInt32LE(bin.length, 0);
  chunk.write('BIN', 4);
  return Buffer.concat([header, json, padding, chunk, bin]);
}

test('GLB import keeps geometry edits but locks native subasset identity', () => {
  const original = triangle();
  checkGlbReplacement(original, triangle((_, bin) => bin.writeFloatLE(0.5, 12)), true);
  const renamed = triangle((d) => (d.meshes[0].name = '丘陵'));
  assert.throws(() => checkGlbReplacement(original, renamed, true), /子资源/);
  checkGlbReplacement(original, renamed, false);
  const animated = readFileSync(new URL('../browser/fixtures/triangle.glb', import.meta.url));
  assert.equal(glbLayout(animated).animations.length, 1);
  assert.throws(() => checkGlbReplacement(original, animated, false), /静态无贴图/);
  const external = triangle((d) => (d.images = [{ uri: 'map.png' }]));
  assert.throws(() => checkGlbReplacement(original, external, false), /自包含/);
});

test('GLB validates vertex spans, attribute types and finite positions', () => {
  for (const edit of [
    (d) => (d.accessors[0].type = 'VEC2'),
    (d) => (d.accessors[0].componentType = 5123),
    (d) => (d.accessors[0].normalized = true),
    (d) => (d.accessors[0].byteOffset = 1),
    (d) => (d.bufferViews[0].byteStride = 16),
    (d) => (d.accessors[0].count = 4),
    (d) => (d.accessors[0].bufferView = '0'),
    (d) => (d.accessors[0].min = [1, 2]),
    (d) => (d.meshes[0].primitives[0].attributes.NORMAL = 1),
    (_, bin) => bin.writeFloatLE(NaN, 8),
  ])
    assert.throws(() => glbLayout(triangle(edit)), /GLB/);
});

test('GLB reads actual indices including offsets and checks each primitive sharing a buffer', () => {
  for (const edit of [
    (d) => (d.accessors[1].componentType = 5122),
    (d) => (d.accessors[1].normalized = true),
    (d) => (d.accessors[1].type = 'VEC2'),
    (d) => (d.accessors[1].count = 2),
    (d) => (d.meshes[0].primitives[0].indices = -1),
    (_, bin) => bin.writeUInt16LE(3, 40),
    (_, bin) => bin.writeUInt16LE(65535, 40),
    (d) => {
      d.accessors.push({ ...d.accessors[0], count: 2 });
      d.meshes[0].primitives.push({ attributes: { POSITION: 2 }, indices: 1 });
    },
  ])
    assert.throws(() => glbLayout(triangle(edit)), /GLB/);
  const bytes = triangle((d, bin) => {
    Object.assign(d.accessors[1], { type: 'SCALAR', componentType: 5121, byteOffset: 3 });
    bin.set([255, 255, 255, 0, 1, 2], 36);
  });
  const slice = Buffer.concat([Buffer.alloc(13), bytes]).subarray(13);
  assert.equal(glbLayout(slice).accessors[1].componentType, 5121);
});

test('GLB rejects invalid node references and disconnected cycles', () => {
  for (const edit of [
    (d) => d.nodes.push({ children: [3] }, { children: [2] }),
    (d) => d.nodes.push({ children: [1] }),
    (d) => d.nodes[0].children.push(3),
    (d) => (d.nodes[1].mesh = 8),
    (d) => (d.scenes[0].nodes = [1]),
    (d) => (d.scenes[0].nodes = [0, 0]),
    (d) => (d.scene = 1),
  ])
    assert.throws(() => glbLayout(triangle(edit)), /GLB/);
});
