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
  shareVersion,
  versionSummary,
  thumbnailLimit,
  contents,
  validate,
  putContent,
  htmlText,
} from '../../src/projects/model.js';
import { buildFiles, scan, importRows } from '../../src/projects/import.js';
import { appendRecord } from '../../src/projects/records.js';
import { readPackages } from '../../src/packages/inputs.js';
import { hash, encode, makeZip } from '../../src/knowledge/zip.js';
import { unpackProject } from '../../src/projects/storage.js';
import { createVersionInfo, versionInfo } from '../../src/projects/version-info.js';
import { hasPicture } from '../../src/projects/thumbnails.js';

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
test('each chat preview keeps its own build when later turns reuse the same entry name', () => {
  const doc = newDoc();
  addVersion(doc, { title: '初版', kind: 'starter' }, [inputs[0]]);
  const a = addVersion(doc, { title: '第一轮', kind: 'detected' }, [inputs[1]]);
  const b = addVersion(doc, { title: '第二轮', kind: 'script' }, [inputs[2]]);
  const [first, second] = [a.packages[0], b.packages[0]];
  assert.equal(first.name, second.name);
  for (const playing of [second, first]) {
    doc.current = playing.id;
    for (const item of [first, second]) {
      const card = versionInfo(doc, playing.id, item.sha256);
      assert.equal(card.packageId, item.id);
      assert.equal(card.playing, item === playing);
      assert.equal(card.latest, item === second);
    }
  }
});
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
    [1, 2, 3, 4],
  );
  assert.throws(() => setParent(doc, a, restored.id, '试图产生环'), /循环/);
  assert.equal(a.parentId, null);
  assert.throws(() => setParent(doc, b, 'missing', '错误来源'), /不存在/);
  setParent(doc, b, null, '重新核对');
  assert.equal(b.origin, 'unknown');
  assert.match(doc.log.at(-1).text, /重新核对/);
  validate(doc);
});
test('the starter, unlinked builds and interleaved branches follow registration order', () => {
  const doc = newDoc();
  const add = (title, info = {}) => addVersion(doc, { title, ...info }, [inputs[0]]);
  add('初始版本', { kind: 'starter' });
  let base = add('自动收录', { kind: 'detected', unknown: true });
  for (const title of ['阶段预览', '街区美术', '原包']) base = add(title, { parentId: base.id });
  const main = add('主线调整', { parentId: base.id });
  const fork = add('复验版', { parentId: base.id, branch: '上轮复验' });
  add('继续主线', { parentId: main.id });
  add('继续复验', { parentId: fork.id });
  const before = structuredClone(doc);
  const rows = orderedTree(doc);
  assert.deepEqual(rows.map(({ v }) => v.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(rows.map(({ depth }) => depth), [0, 0, 0, 0, 0, 0, 1, 0, 1]);
  assert.deepEqual(rows.filter(({ fork }) => fork).map(({ v }) => v.seq), [7]);
  assert.deepEqual(doc, before);
});
test('a corrected source appears before its descendants without renumbering them', () => {
  const doc = newDoc();
  const first = addVersion(doc, { title: '起点' }, [inputs[0]]);
  const branch = addVersion(doc, { title: '试验', branch: '试验', unknown: true }, [inputs[1]]);
  addVersion(doc, { title: '继续试验', parentId: branch.id }, [inputs[1]]);
  const base = addVersion(doc, { title: '补录基线', parentId: first.id }, [inputs[2]]);
  addVersion(doc, { title: '主线更新', parentId: base.id }, [inputs[2]]);
  setParent(doc, branch, base.id, '补录了父版');
  validate(doc);
  const rows = orderedTree(doc);
  assert.deepEqual(rows.map(({ v }) => v.seq), [1, 4, 2, 3, 5]);
  assert.deepEqual(rows.map(({ depth }) => depth), [0, 0, 1, 1, 0]);
  assert.deepEqual(doc.versions.map((v) => v.seq), [1, 2, 3, 4, 5]);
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
    (d) => (d.versions[1].parentId = 'missing'),
    (d) => (d.versions[0].starred = 'false'),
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
test('reference library folders inside a project stay out of build discovery and project import', async () => {
  const refs = '试玩参考-1234567890abcdef1234';
  const folder = { name: '工程', values: () => [
    { kind: 'directory', name: refs, values: () => assert.fail('should not enumerate references') },
    { kind: 'file', name: 'index.html', getFile: () => new File([games[0]], 'index.html') },
  ] };
  const candidates = await buildFiles(folder, folder);
  assert.deepEqual(candidates.map((file) => file.name), ['index.html']);
  const asset = new File([games[1]], '参考.html');
  Object.defineProperty(asset, 'webkitRelativePath', { value: '工程/' + refs + '/参考.html' });
  const imported = await scan([...candidates, asset]);
  assert.deepEqual(imported.files.map((file) => file.name), ['index.html']);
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
test('only edits to a tracked starter entry may keep the built-in workbench heading', async () => {
  const starter = readFileSync(new URL('../../distribution/blank-project.html', import.meta.url), 'utf8');
  const edited = starter.replace('</main>', '<p>🙂</p></main>');
  const entry = (html) => new File([html], 'index.html');
  const files = [
    entry(starter),
    entry(edited),
    new File([edited], 'copy.html'),
    entry('<meta name="playable-review-version" content="2">' + edited),
    entry('<title>工作台报告</title>' + edited),
    entry(edited + '<script src="external.js"></script>'),
  ];
  assert.equal((await scan(files)).files.length, 0);
  const result = await scan(files, undefined, starter);
  assert.equal(result.files.length, 1);
  assert.deepEqual(result.files[0].paths, ['index.html']);
  assert.equal(result.files[0].sha256, await hash(encode(edited)));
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

test('version covers reject dark lead-ins, compression noise and blank frames but keep visible detail', () => {
  const frame = (base, detail, area) =>
    Uint8ClampedArray.from({ length: 4000 }, (_, i) => (i % 4 === 3 ? 255 : (i < area * 4 ? detail : base)[i % 4]));
  assert.equal(hasPicture(frame([17, 18, 22], [34, 35, 39], 40)), false);
  assert.equal(hasPicture(frame([0, 0, 0], [255, 255, 255], 1)), false);
  assert.equal(hasPicture(frame([251, 250, 250], [255, 255, 255], 400)), false);
  assert.equal(hasPicture(frame([17, 18, 22], [130, 50, 20], 40)), true);
  assert.equal(hasPicture(frame([120, 40, 0], [0, 40, 120], 500)), true);
});
test('preview cards follow the active package across forks without borrowing a different hash', () => {
  const doc = newDoc();
  const first = addVersion(doc, { title: '开局', note: '演示积分领取' }, [inputs[0], inputs[1]]);
  const fork = addVersion(doc, { title: '同内容分支', parentId: first.id, kind: 'branch' }, [inputs[0]]);
  const image = 'data:image/jpeg;base64,/9j/2Q==';
  doc.thumbnails = { [inputs[0].sha256]: image };
  validate(doc);
  const atFork = versionInfo(doc, doc.current);
  assert.equal(atFork.thumbnail, image);
  assert.ok(atFork.playing && atFork.current && atFork.latest);
  assert.match(atFork.summary, /#0001/);
  doc.current = first.packages[0].id;
  const atFirst = versionInfo(doc, doc.current, inputs[0].sha256);
  assert.equal(atFirst.versionId, first.id);
  assert.equal(atFirst.summary, first.note);
  assert.ok(!atFirst.latest && atFirst.playing);
  const other = versionInfo(doc, doc.current, inputs[1].sha256);
  assert.ok(!other.playing && !other.current && !other.thumbnail);
  assert.equal(versionInfo(doc, doc.current, inputs[2].sha256), null);
  assert.equal(versionInfo(doc, null).playing, false);
  assert.equal(versionInfo(newDoc(), null), null);
  for (const thumbnails of [
    { [inputs[0].sha256]: 'https://example.com/private.jpg' },
    { [inputs[0].sha256]: 'data:image/svg+xml;base64,eA==' },
    { [inputs[0].sha256]: image + 'a'.repeat(thumbnailLimit) },
    { [inputs[2].sha256]: image },
  ]) assert.throws(() => validate({ ...doc, thumbnails }), /预览图/);
});

test('sharing isolates one saved version and preserves only its own thumbnails', () => {
  const doc = newDoc();
  const first = addVersion(doc, { title: '私有历史' }, [inputs[0]]);
  const next = addVersion(doc, { title: '可分享', note: '放大主界面按钮', parentId: first.id }, [
    { ...inputs[1], inputs: [first.packages[0].id], paths: ['私有目录/试做.html'] },
    inputs[2],
  ]);
  doc.thumbnails = {
    [inputs[0].sha256]: 'data:image/jpeg;base64,/9j/2Q==',
    [inputs[1].sha256]: 'data:image/jpeg;base64,/9j/2Q==',
  };
  createDelivery(doc, [doc.current], '私有交付');
  next.starred = true;
  doc.drafts.push({ at: next.at, packageId: doc.current, ...inputs[0] });
  const before = JSON.stringify(doc);
  const shared = validate(shareVersion(doc, next));
  assert.equal(JSON.stringify(doc), before);
  assert.notEqual(shared.id, doc.id);
  assert.equal(shared.versions.length, 1);
  assert.equal(shared.versions[0].note, next.note);
  assert.equal(shared.versions[0].starred, undefined);
  assert.deepEqual([...contents(shared).keys()], inputs.slice(1).map((f) => f.sha256));
  assert.deepEqual(Object.keys(shared.thumbnails), [inputs[1].sha256]);
  assert.doesNotMatch(JSON.stringify(shared), /私有/);
  assert.equal(shared.drafts.length + shared.records.length + shared.deliveries.length, 0);
});

test('agent summaries are project-scoped, deduplicated and respect user notes', async () => {
  const doc = newDoc();
  const auto = addVersion(doc, { title: '检测版本', kind: 'detected' }, [inputs[0]]);
  const manual = addVersion(doc, { title: '已整理', kind: 'detected', note: '保留我的说明' }, [inputs[1]]);
  assert.match(versionSummary(doc, auto), /自动收录/);
  const jobs = [];
  const c = { ref: { doc }, run: (task) => jobs.push(task), change: (task) => task(doc) };
  const versions = createVersionInfo(c);
  const item = { hash: inputs[0].sha256, summary: '按钮与底栏拉开间距' };
  versions.noteVersion(item);
  versions.noteVersion(item);
  versions.noteVersion({ ...item, hash: inputs[1].sha256 });
  assert.equal(jobs.length, 2);
  for (const job of jobs) await job();
  assert.equal(auto.note, item.summary);
  assert.equal(auto.author, 'Agent');
  assert.equal(manual.note, '保留我的说明');
  const pending = { ...item, hash: inputs[2].sha256 };
  versions.noteVersion(pending);
  assert.equal(c.ref.agentNotes.get(pending.hash), item.summary);
  c.ref = { doc: newDoc() };
  await jobs.at(-1)();
  assert.equal(c.ref.agentNotes, undefined);
});
