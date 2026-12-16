import test from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import {
  addVersion,
  project,
  createDelivery,
  ancestors,
  orderedTree,
  setParent,
  suggestBranch,
  restoreVersion,
  contents,
  validate,
  putContent,
  htmlText,
} from '../../src/projects/model.js';
import { scan, importRows } from '../../src/projects/import.js';
import { appendRecord } from '../../src/projects/records.js';
import { readPackages } from '../../src/packages/inputs.js';
import { hash, encode, makeZip } from '../../src/knowledge/zip.js';
import { unpackProject } from '../../src/projects/storage.js';

const globals = { Uint8Array, Uint16Array, Int32Array, Uint32Array, TextEncoder, TextDecoder, Date };
runInNewContext(
  readFileSync(new URL('../../vendor/fflate/fflate-0.8.2.min.js', import.meta.url), 'utf8'),
  globals,
);
globalThis.fflate = globals.fflate;
const games = ['原始版', '先行体验', '另一分支'].map((x) => encode('\uFEFF<html>' + x + '</html>\r\n'));
function newDoc() {
  return project({ name: '示例' });
}
const inputs = await Promise.all(
  games.map(async (data) => ({ name: 'index.html', sha256: await hash(data), size: data.length })),
);
test('branch lineage, reversible restoration, no filename identity or mutable deliveries', () => {
  const doc = newDoc();
  const a = addVersion(doc, { title: '初始' }, [inputs[0]]);
  const b = addVersion(doc, { title: '调整', parentId: a.id }, [inputs[1]]);
  const branch = suggestBranch(doc, a);
  assert.notEqual(branch, '主线');
  const c = addVersion(doc, { title: '另一版', branch, parentId: a.id }, [inputs[2]]);
  const d = createDelivery(doc, [a.packages[0].id, b.packages[0].id], '混合交付');
  const saved = JSON.stringify(d);
  const restored = restoreVersion(doc, b, c, '再比较');
  validate(doc);
  assert.deepEqual(
    ancestors(doc, restored).map((v) => v.title),
    ['另一版', '初始'],
  );
  assert.equal(restored.restoredFrom, b.id);
  assert.notEqual(restored.id, b.id);
  assert.equal(contents(doc).size, 3);
  assert.equal(JSON.stringify(d), saved);
  assert.equal(new Set(d.items.map((f) => f.name)).size, 2);
  assert.deepEqual(
    orderedTree(doc).map((x) => x.v.seq),
    [1, 3, 4, 2],
  );
  assert.throws(() => setParent(doc, a, restored.id, '试图产生环'), /循环/);
  assert.equal(a.parentId, null);
  assert.throws(() => setParent(doc, b, 'missing', '错误来源'), /不存在/);
  setParent(doc, b, null, '重新核对');
  assert.equal(b.origin, 'unknown');
  assert.match(doc.log.at(-1).text, /重新核对/);
  validate(doc);
});
test('invalid ids, orphan package, invalid delivery, tampered links and cycles are rejected', () => {
  const doc = newDoc();
  const a = addVersion(doc, { title: '初版' }, [inputs[0]]);
  addVersion(doc, { title: '修改', parentId: a.id }, [inputs[1]]);
  createDelivery(doc, [doc.current], '交付');
  for (const mutate of [
    (d) => (d.id = '../../xyz'),
    (d) => (d.versions[0].id = d.versions[1].id),
    (d) => (d.versions[1].parentId = d.versions[1].id),
    (d) => (d.versions[0].packages[0].name = '../../not-a-file.html'),
    (d) => (d.versions[1].packages[0].sha256 = '?'.repeat(64)),
    (d) => (d.versions[0].packages[0].inputs = ['not-here']),
    (d) => (d.current = 'nonexistent'),
    (d) => (d.deliveries[0].items[0].name = '../hi.html'),
    (d) => (d.deliveries[0].items[0].sha256 = inputs[0].sha256),
  ]) {
    const copy = structuredClone(doc);
    mutate(copy);
    assert.throws(() => validate(copy));
  }
});
test('same-name files remain separately selectable, identical content keeps aliases', async () => {
  const files = [
    new File([games[0]], 'index.html'),
    new File([games[1]], 'index.html'),
    new File([games[0]], '别名.html'),
  ];
  const scanResult = await scan(files);
  assert.equal(scanResult.files.length, 2);
  assert.equal(scanResult.aliases, 1);
  const doc = newDoc(),
    blobs = new Map();
  await importRows(doc, scanResult.files, { mode: 'one', title: '初版', focus: inputs[1].sha256 }, blobs);
  assert.equal(doc.current, doc.versions[0].packages[1].id);
  validate(doc);
  assert.equal(
    htmlText(new Uint8Array(await blobs.get(inputs[0].sha256).arrayBuffer())),
    '\uFEFF<html>原始版</html>\r\n',
  );
  const batch = await readPackages([...files, files[0]], []);
  assert.equal(batch.added.length, 3);
  assert.equal(batch.added[1].name, 'index (2).html');
  assert.match(batch.errors[0], /内容相同/);
});
test('static scan keeps tooling and multi-file builds out and uses a version label only to group', async () => {
  const zip = makeZip();
  zip.add('v33/A.html', games[0]);
  zip.add('v33/B.html', games[1]);
  zip.add('v34/A.html', games[2]);
  zip.add('index.html', encode('<script src="other.js"></script>'));
  zip.add('对照.html', games[0]);
  zip.add('package.json', encode('{"creator":{"version":"3.8.8"}}'));
  const result = await scan([new File([zip.finish()], '工程.zip')]);
  assert.equal(result.engine, 'cocos');
  assert.equal(result.files.length, 3);
  assert.equal(result.skipped, 2);
  const doc = newDoc();
  await importRows(doc, result.files, { mode: 'group', source: 'ZIP' }, new Map());
  assert.deepEqual(
    doc.versions.map((v) => v.packages.length),
    [2, 1],
  );
  assert.ok(doc.versions.every((v) => v.origin === 'unknown' && !v.parentId));
});
test('approval records bind to their original, cannot claim the draft or a sibling version', async () => {
  const doc = newDoc(),
    blobs = new Map();
  addVersion(doc, { title: '原始' }, [inputs[0], inputs[1]]);
  const report = {
    format: 'playable-workbench-approval',
    decision: 'approved',
    html_sha256: inputs[0].sha256,
  };
  await appendRecord(doc, blobs, doc.current, 'approval', 'approval.json', report);
  await assert.rejects(
    appendRecord(doc, blobs, doc.versions[0].packages[1].id, 'approval', 'approval.json', report),
    /指纹/,
  );
  doc.drafts.push({ at: new Date().toISOString(), packageId: doc.current, ...inputs[2] });
  await assert.rejects(
    appendRecord(doc, blobs, doc.current, 'approval', 'no.json', {
      ...report,
      html_sha256: inputs[2].sha256,
    }),
    /审批/,
  );
  validate(doc);
});
test('portable archives verify both the manifest and every object prior to restore', async () => {
  const blobs = new Map(),
    doc = newDoc();
  const f = await putContent(blobs, games[0]);
  addVersion(doc, { title: '原始' }, [{ ...f, name: '原始.html' }]);
  async function archive(badObject = false, badManifest = false) {
    const zip = makeZip(),
      raw = encode(JSON.stringify(doc));
    zip.add('project.json', raw, true);
    zip.add('project.sha256', encode(badManifest ? '0'.repeat(64) : await hash(raw)));
    zip.add('objects/' + f.sha256, badObject ? games[1] : games[0]);
    return zip.finish();
  }
  const ok = await unpackProject(await archive());
  assert.deepEqual(ok.doc, doc);
  await assert.rejects(unpackProject(await archive(true)), /指纹不匹配/);
  await assert.rejects(unpackProject(await archive(false, true)), /清单指纹/);
});
