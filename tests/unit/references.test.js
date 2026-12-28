import assert from 'node:assert/strict';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProject } from '../../companion/project.js';
import { Store } from '../../companion/store.js';
import { limit, sha } from '../../companion/common.js';
import {
  getReferenceDirectory,
  listReferences,
  prepareReferences,
  removeReference,
  setReferenceDirectory,
  uploadReference,
} from '../../companion/references.js';
import { isReferenceFile, referenceAccept } from '../../src/collaboration/reference-types.js';

const html = Buffer.from(
  '<meta charset="windows-1252"><p>code:\x80</p><script>secretMarker()</script>',
  'latin1',
);

function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-references-'));
  const stores = [];
  const open = (project) => {
    const store = new Store(createProject({ dataDir, project }));
    stores.push(store);
    return store;
  };
  const store = open();
  const parent = join(dataDir, '美术素材');
  mkdirSync(parent);
  t.after(() => {
    for (const store of stores) if (store.db.isOpen) store.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 });
  });
  return { store, parent, open, ...listReferences(store) };
}

test('a project keeps a path index across changes of folder and restarts, without embedding assets', (t) => {
  const { store, parent, open, directory, destination } = fixture(t);
  assert.equal(directory, join(store.project.home, 'references'));
  assert.equal(destination, sha(directory));
  const { item } = uploadReference(store, '作品.HTM', html, destination);
  assert.equal(item.path, join(directory, item.name));
  assert.deepEqual(readFileSync(item.path), html);
  const custom = setReferenceDirectory(store, parent);
  assert.equal(custom.directory, join(parent, '试玩参考-' + store.project.id));
  assert.equal(custom.custom, true);
  assert.throws(() => uploadReference(store, '模型.glb', html, destination), /存放目录已切换/);
  const model = uploadReference(store, '模型.glb', Buffer.from('glTF...'), custom.destination).item;
  assert.equal(model.path, join(custom.directory, '模型.glb'));
  assert.equal(JSON.stringify(store.get('referenceFiles')).includes('secretMarker'), false);
  assert.equal(JSON.stringify(store.get('referenceFiles')).includes(html.toString('base64')), false);
  const other = open(parent);
  assert.deepEqual(listReferences(other).items, []);
  assert.throws(() => prepareReferences(other, [item.id]), /不属于/);
  assert.throws(() => removeReference(other, model.id), /不属于/);
  store.close();
  const reopened = open();
  assert.equal(getReferenceDirectory(reopened), custom.directory);
  assert.deepEqual(setReferenceDirectory(reopened, null), {
    directory,
    destination,
    custom: false,
    items: [model, item],
  });
  assert.deepEqual(prepareReferences(reopened, [model.id, item.id]), [model.path, item.path]);
  assert.deepEqual(prepareReferences(reopened), []);
  for (const ids of [
    null,
    item.id,
    [item.id, item.id],
    [item.path],
    [{ path: item.path }],
    Array(33).fill(model.id),
  ])
    assert.throws(() => prepareReferences(reopened, ids));
});

test('same bytes deduplicate, changed names do not overwrite, and removing a reference retains its file', (t) => {
  const { store, destination } = fixture(t);
  const upload = (name, bytes) => uploadReference(store, name, bytes, destination);
  const { item } = upload('试玩.html', html);
  assert.deepEqual(upload('副本.HTML', html), { item, duplicate: true });
  const other = upload('试玩.html', Buffer.from('<body>v2</body>')).item;
  assert.equal(other.name, '试玩 (2).html');
  assert.deepEqual(readFileSync(item.path), html);
  assert.deepEqual(removeReference(store, item.id).items, [other]);
  assert.throws(() => prepareReferences(store, [item.id]), /已移除/);
  assert.deepEqual(readFileSync(item.path), html);
  const again = upload('试玩.html', html).item;
  assert.notEqual(again.id, item.id);
  assert.equal(again.path, item.path);
  unlinkSync(again.path);
  writeFileSync(other.path, 'changed');
  assert(listReferences(store).items.every((f) => f.missing));
  assert.throws(() => prepareReferences(store, [again.id]), /缺失/);
  assert.throws(() => prepareReferences(store, [other.id]), /变化/);
  const restored = upload('试玩.html', html).item;
  assert.deepEqual(
    listReferences(store).items.filter((f) => !f.missing),
    [restored],
  );
});

test('reference names, upload limits and format checks prevent unsafe originals and arbitrary paths', (t) => {
  const { store, parent, destination } = fixture(t);
  for (const ext of ['html', 'png', 'wav', 'mp4', 'fbx', 'atlas', 'skel', 'ttf', 'zip', 'json']) {
    assert(referenceAccept.split(',').includes('.' + ext));
    assert(isReferenceFile('参考.' + ext.toUpperCase()));
  }
  for (const name of [
    'a.exe',
    'a.lnk',
    'a.cmd',
    'a.js',
    '../a.html',
    '..\\a.htm',
    'a:b.html',
    'a\u202e.exe.htm',
    'con.png',
    '.hidden.png',
  ])
    assert.throws(() => uploadReference(store, name, html, destination));
  for (const file of [Buffer.alloc(0), Buffer.alloc(1), Buffer.allocUnsafe(limit.html + 1)])
    assert.throws(() => uploadReference(store, '无效.html', file, destination));
  assert.throws(() => uploadReference(store, 'a.html', html, parent), /存放目录已切换/);
  assert.equal(existsSync(join(parent, 'a.html')), false);
  assert.deepEqual(listReferences(store).items, []);
});

test('replacing a file by a hardlink or an ancestor by a junction revokes access', (t) => {
  const { store, parent, directory, destination } = fixture(t);
  const { item } = uploadReference(store, '作品.htm', html, destination);
  linkSync(item.path, join(parent, 'linked.htm'));
  assert.throws(() => prepareReferences(store, [item.id]), /变化/);
  assert.throws(() => uploadReference(store, '作品.htm', html, destination), /链接/);
  const custom = setReferenceDirectory(store, parent);
  const asset = uploadReference(store, '模型.glb', Buffer.from([1]), custom.destination).item;
  const moved = parent + '-moved';
  renameSync(parent, moved);
  symlinkSync(moved, parent, 'junction');
  assert.throws(() => getReferenceDirectory(store), /目录链接/);
  assert.throws(() => prepareReferences(store, [asset.id]), /变化/);
  assert.throws(() => uploadReference(store, '写入.htm', html, custom.destination), /目录链接/);
  assert.equal(existsSync(join(custom.directory, '写入.htm')), false);
  assert.equal(setReferenceDirectory(store, null).directory, directory);
});
