import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readArchive, saveArchive } from '../../src/channels/archive.js';
import { executeTask } from '../../src/channels/jobs.js';

globalThis.fflate = createRequire(import.meta.url)('../../vendor/fflate/fflate-0.8.2.min.js');
const bytes = new TextEncoder().encode('<html>演示</html>');
const nested = fflate.zipSync({ 'web-mobile/index.html': bytes });
const zip = (entries) => new Blob([fflate.zipSync(entries)]);
const bundle = zip({ 'demo.html': bytes, '渠道.zip': nested });

// A small File System Access implementation. Presence and file size are independent.
function directory(name = '工程') {
  const entries = new Map();
  const child = (name, kind, create) => {
    if (!entries.has(name)) {
      if (!create) throw new DOMException('', 'NotFoundError');
      const file = {
        name,
        kind: 'file',
        contents: new Uint8Array(0),
        writes: 0,
        getFile: async () => new Blob([file.contents]),
        createWritable: async ({ mode }) => {
          assert.equal(mode, 'exclusive');
          return {
            async write(chunk) {
              file.contents = chunk.slice();
              file.writes++;
            },
            async close() {},
            async abort() {},
          };
        },
      };
      entries.set(name, kind === 'file' ? file : directory(name));
    }
    if (entries.get(name).kind !== kind) throw new DOMException('', 'TypeMismatchError');
    return entries.get(name);
  };
  return {
    name,
    kind: 'directory',
    entries: () => entries.entries(),
    queryPermission: async ({ mode }) => (mode === 'readwrite' ? 'granted' : 'denied'),
    getDirectoryHandle: async (name, opts) => child(name, 'directory', opts?.create),
    getFileHandle: async (name, opts) => child(name, 'file', opts?.create),
    child: (name) => entries.get(name),
    remove: (name) => entries.delete(name),
  };
}

const save = (dir, job, checkpoint = () => {}, signal = new AbortController().signal) =>
  saveArchive(bundle, dir, job, signal, () => {}, checkpoint);

test('archive rejects nested or unsafe paths, links, device names and normalized collisions before writing', async () => {
  const dir = directory();
  const invalid = [
    'sub/',
    'sub/name.zip',
    '..\\x.html',
    '../x',
    'a/b',
    '/abs',
    'aux.htm',
    'com².html',
    'NUL .zip',
    'name:stream',
    'name.',
    'name ',
    'a\x00.htm',
    'a%2Fbad.html',
    'bad\u202e.html',
    'a／b.html',
  ];
  for (const name of invalid) {
    await assert.rejects(saveArchive(zip({ 'ok.htm': bytes, [name]: bytes }), dir, {}));
  }
  assert.equal(dir.child('打包结果'), undefined);
  await assert.rejects(readArchive(zip({ 'A.html': bytes, 'Ａ.HTML': bytes })), /重复/);
  await assert.rejects(readArchive(zip({ 'empty.zip': new Uint8Array() })), /为空/);
  for (const attr of [0xa1ff0000, 0x40000000, 0x10000000, 0x400, 0x10, 0x8]) {
    const unsafe = zip({ 'link.htm': [bytes, { os: 3, attrs: attr }] });
    await assert.rejects(readArchive(unsafe), /普通文件/);
  }
  const changed = fflate.zipSync({ 'name.html': bytes });
  changed[30] = 47; // Local and central directory name disagree.
  await assert.rejects(readArchive(new Blob([changed])), /不符/);
});

test('all engines share a sequence, colliding paths are skipped and child ZIP bytes stay intact', async () => {
  const dir = directory();
  const root = await dir.getDirectoryHandle('打包结果', { create: true });
  await root.getDirectoryHandle('v998_unity', { create: true });
  const reserved = await root.getFileHandle('v999_cocos', { create: true });
  const job = { engine: 'cocos', files: [] };
  assert.equal(await save(dir, job), '工程/打包结果/v1000_cocos');
  assert.equal(reserved.writes, 0);
  const folder = root.child('v1000_cocos');
  assert.deepEqual(folder.child('demo.html').contents, bytes);
  assert.deepEqual(folder.child('渠道.zip').contents, nested);
  assert.equal(job.files.length, 2);
  assert.equal(job.files[1].path, '工程/打包结果/v1000_cocos/渠道.zip');
  assert.equal(job.files[1].sha256, undefined);
  assert.equal(await save(dir, { engine: 'html', files: [] }), '工程/打包结果/v1001_html');
  await assert.rejects(save(dir, { engine: '../x', files: [] }), /引擎/);
  await assert.rejects(save({ ...dir, queryPermission: () => 'denied' }, job), /授权/);
});

test('interrupted directory output resumes in place and restores a missing file without overwrites', async () => {
  const dir = directory();
  const job = { engine: 'html', files: [] };
  const stop = new AbortController();
  await assert.rejects(
    save(dir, job, () => stop.abort(), stop.signal),
    { name: 'AbortError' },
  );
  const folder = dir.child('打包结果').child('v001_html');
  assert.equal(job.files[0].path, '工程/打包结果/v001_html/demo.html');
  assert.equal(folder.child('渠道.zip'), undefined);
  assert.equal(await save(dir, structuredClone(job)), '工程/打包结果/v001_html');
  assert.equal(folder.child('demo.html').writes, 1);
  assert.deepEqual(folder.child('渠道.zip').contents, nested);
  folder.remove('demo.html');
  assert.equal(await save(dir, job), '工程/打包结果/v002_html');
  const current = dir.child('打包结果').child('v002_html');
  current.remove('demo.html');
  assert.equal(await save(dir, job), '工程/打包结果/v002_html');
  assert.equal(current.child('渠道.zip').writes, 1);
  assert.deepEqual(current.child('demo.html').contents, bytes);
});

test('an existing empty file in a partial version is preserved and forces a fresh complete version', async () => {
  const dir = directory();
  const job = { engine: 'html', files: [] };
  const stop = new AbortController();
  await assert.rejects(
    save(dir, job, () => stop.abort(), stop.signal),
    { name: 'AbortError' },
  );
  const root = dir.child('打包结果');
  const file = await root.child('v001_html').getFileHandle('渠道.zip', { create: true });
  assert.equal(await save(dir, job), '工程/打包结果/v002_html');
  assert.equal(file.writes, 0);
  assert.deepEqual(root.child('v002_html').child('渠道.zip').contents, nested);
  assert.deepEqual(root.child('v002_html').child('demo.html').contents, bytes);
});

test('a single archive request preserves a legacy folder and saves a complete version using the API count', async () => {
  const dir = directory();
  const legacy = await dir.getDirectoryHandle('sample', { create: true });
  const existing = await legacy.getFileHandle('demo.html', { create: true });
  const job = {
    id: 'prev',
    engine: 'html',
    files: [{ name: 'demo.html', path: 'sample/demo.html' }, { name: 'other.zip' }, { name: 'test.html' }],
  };
  const calls = [];
  const result = await executeTask({
    job,
    dir,
    client: {
      async download(id, file) {
        calls.push([id, file]);
        return bundle;
      },
    },
    signal: new AbortController().signal,
    update() {},
    checkpoint() {},
  });
  assert.equal(result, undefined);
  assert.deepEqual(calls, [['prev', null]]);
  assert.equal(existing.writes, 0);
  assert.equal(job.state, 'saved');
  assert.match(job.detail, /3 份产物/);
  assert.deepEqual(
    job.files.map((file) => file.path),
    ['工程/打包结果/v001_html/demo.html', '工程/打包结果/v001_html/渠道.zip'],
  );
});
