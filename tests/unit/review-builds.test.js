import test from 'node:test';
import assert from 'node:assert/strict';
import { project, addVersion } from '../../src/projects/model.js';
import { appendRecord } from '../../src/projects/records.js';
import { newStore, commit } from '../../src/projects/storage.js';
import { hash, encode } from '../../src/knowledge/zip.js';

// A script registers its package before the next watch tick, just as a
// reviewer saves a record on the previous, still-visible package.
async function fixture() {
  const base = project({ name: '预览保持', engine: 'html' });
  const pkg = (digit) => ({ name: 'index.html', sha256: digit.repeat(64), size: 100 });
  const first = addVersion(base, { title: '正在审批' }, [pkg('1')]);
  base.generation = 1;
  const external = structuredClone(base);
  addVersion(external, { title: '脚本登记', kind: 'script', parentId: first.id }, [pkg('2')]);
  external.generation++;
  const disk = new Map();
  const folder = {
    async getDirectoryHandle() { return folder; },
    async getFileHandle(name) {
      if (name === '.registering') throw new DOMException('', 'NotFoundError');
      return {
        getFile: async () => name === 'project.json' && !disk.has(name)
          ? new File([JSON.stringify(external)], name)
          : disk.get(name) || new File([], name),
        createWritable: async () => ({
          async write(bytes) { disk.set(name, new File([bytes], name)); },
          async close() {},
        }),
      };
    },
  };
  const ref = newStore(base, folder);
  ref.stamp = await hash(encode(JSON.stringify(base)));
  const local = structuredClone(base), blobs = new Map();
  await appendRecord(local, blobs, base.current, 'changes', '意见.json', {
    html_sha256: first.packages[0].sha256,
    scene_note: '只针对第一版',
  });
  return { base, local, external, ref, disk, save: () => commit(ref, local, blobs) };
}

test('a concurrent script registration keeps both the latest package and the previous review target', async () => {
  const { base, external, ref, save, disk } = await fixture();
  await save();
  const result = JSON.parse(await disk.get('project.json').text());
  assert.equal(result.generation, 3);
  assert.equal(result.current, external.current);
  assert.deepEqual(result.versions, external.versions);
  assert.deepEqual(result.log, external.log);
  assert.equal(result.records[0].packageId, base.current);
  assert.equal(result.records[0].subject, '1'.repeat(64));
  assert.ok(disk.has(result.records[0].sha256));
  assert.equal(ref.stamp, await hash(new Uint8Array(await disk.get('project.json').arrayBuffer())));
});

test('only a clean script append can be reconciled with a review save', async () => {
  for (const change of [
    ({ external }) => { external.versions[0].title = '其他人修改'; },
    ({ external }) => { external.versions[1].kind = 'import'; },
    ({ local }) => { local.name = '同时修改工程信息'; },
  ]) {
    const state = await fixture();
    change(state);
    await assert.rejects(state.save(), /工程已在其他窗口或工具中更改/);
    assert.equal(state.disk.size, 0);
    assert.equal(state.ref.doc, state.base);
  }
});
