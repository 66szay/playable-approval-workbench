import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { htmlTable, playableAssets } from '../../src/assets/playable-assets.js';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const descriptor = (id) => ({id, name:'原图 ' + id, usedBy:['棋盘'], slot:'shared',
  bytes:1,sha256:digest('a'),mime:'image/png',category:'UI'});
const markup = (assets) => '<script id="pc-playable-assets" type="application/json">' +
  JSON.stringify({version:1,engine:'html',format:'playable-assets',assets}) + '</script>';
const data = '{const data={"shared":"data:image/png;base64,YQ=="};const names={"left":"shared","right":"shared"};globalThis.PLAYABLE_ASSETS=Object.freeze({})}';
const next = 'data:image/png;base64,YmM=';

test('A named HTML alias can be replaced independently, with v1 ID and byte identity preserved on reopen', async () => {
  const manifest = markup(['left','right'].map(descriptor));
  const c = playableAssets(manifest), slots = new Map(), items = [];
  const patch = htmlTable(data, (url, id) => {
    const asset = {url,mime:'image/png',i:items.length,path:['图片',id+'.png']};
    c.bind(asset,id);
    items.push(asset);
    return (changes) => changes.get(asset.i);
  }, slots);
  assert.equal(patch(new Map()),null);
  const changes = new Map([[0,next]]);
  const updated = patch(changes);
  assert.throws(() => c.render(manifest,changes,slots),/尚未通过/);
  await c.track(items[0],next,Buffer.from('bc'),digest);
  const tag = c.render(manifest,changes,slots);
  const rows = playableAssets(tag).doc.assets;
  assert.deepEqual(rows[1], descriptor('right'));
  assert.deepEqual(rows[0], {...descriptor('left'),bytes:2,slot:'skin_left',sha256:digest('bc')});
  const observed = {};
  htmlTable(updated, (url,id) => {observed[id]=url}, new Map());
  assert.deepEqual(observed, {left:next,right:'data:image/png;base64,YQ=='});
  assert.equal(c.render(manifest,new Map(),slots),manifest);
});

test('Old inputs have no contract and duplicate or malformed V2 descriptors are rejected', () => {
  assert.equal(playableAssets('<html></html>').doc,undefined);
  assert.throws(() => playableAssets(markup([descriptor('x'),descriptor('x')])),/重复/);
  assert.throws(() => playableAssets(markup([{...descriptor('x'),sha256:'broken'}])),/无效/);
});

test('Creator archive UUID suffix binds the correct logical model and child SpriteFrame', () => {
  const doc = playableAssets(markup([{...descriptor('abc'),slot:'11@f9941'},
    {...descriptor('xyz'),slot:'22',mime:'model/gltf-binary'}]));
  const a = {i:0,mime:'image/png',path:['图片','a.png']}, b={i:1,mime:'model/gltf-binary',path:['模型','m.glb']};
  doc.bind(a,'11@f9941');doc.bind(b,'execute.assets.22');
  assert.equal(a.binding.id,'abc');
  assert.equal(b.binding.id,'xyz');
  assert.equal(b.resource,'__playable__/xyz');
});
