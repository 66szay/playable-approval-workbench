import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProject } from '../../companion/project.js';
import { Store } from '../../companion/store.js';
import { listReferences, removeReference, setReferenceDirectory, uploadReference } from '../../companion/references.js';
import { project } from '../../src/projects/model.js';
import { migrateReferences } from '../../scripts/migrate_references.js';

const raw = Buffer.from('<meta charset="windows-1252"><p>Caf\xe9</p>', 'latin1');

function setup(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-ref-migration-')));
  const root = join(base, '工程');
  const dataDir = join(base, '旧数据 #1%');
  const meta = join(root, '.workbench');
  const destination = join(meta, 'references');
  const manifest = join(meta, 'project.json');
  mkdirSync(meta, { recursive: true });
  writeFileSync(manifest, JSON.stringify(project({ name: '参考迁移' })));
  const store = new Store(createProject({ project: root, dataDir }));
  const { home } = store.project;
  t.after(() => {
    if (store.db.isOpen) store.close();
    rmSync(base, { recursive: true, force: true, maxRetries: 4 });
  });
  return {
    base, root, dataDir, meta, manifest, destination, store, home,
    add: (name, bytes = raw) => uploadReference(store, name, bytes, listReferences(store).destination).item,
    run: (apply = true) => migrateReferences({ project: root, dataDir, apply }),
  };
}

test('CLI defaults to a read-only plan and copies registered originals once without touching the old database', async (t) => {
  const f = setup(t);
  const html = f.add('场景.htm');
  const removed = f.add('移除.zip', Buffer.from([1]));
  removeReference(f.store, removed.id);
  setReferenceDirectory(f.store, f.base);
  const image = f.add('图片.png', Buffer.from([1, 2, 3]));
  f.store.close();
  const oldFiles = readdirSync(f.home);
  const db = join(f.home, 'workbench.sqlite');
  const before = readFileSync(db);
  const manifest = readFileSync(f.manifest);
  const cli = (...extra) => JSON.parse(execFileSync(process.execPath, [
    'scripts/migrate_references.js', '--project', f.root, '--data-dir', f.dataDir, ...extra,
  ], { encoding: 'utf8' }));
  const plan = cli();
  assert.equal(plan.mode, 'dry-run');
  assert.equal(plan.planned, 2);
  assert.equal(plan.copied, 0);
  assert.equal(existsSync(f.destination), false);
  const applied = cli('--apply');
  assert.equal(applied.copied, 2);
  assert.equal(applied.bytes, raw.length + 3);
  assert.deepEqual(readFileSync(join(f.destination, html.name)), raw);
  assert.deepEqual(readFileSync(join(f.destination, image.name)), readFileSync(image.path));
  assert.deepEqual(readFileSync(html.path), raw);
  assert.equal(existsSync(removed.path), true);
  assert.equal(existsSync(join(f.destination, removed.name)), false);
  const again = await f.run();
  assert.equal(again.skipped, 2);
  assert.equal(again.copied, 0);
  assert.deepEqual(readFileSync(f.manifest), manifest);
  assert.deepEqual(readdirSync(f.home), oldFiles);
  assert.deepEqual(readFileSync(db), before);
});

test('a running service can keep writing its WAL, and matching project files are skipped', async (t) => {
  const f = setup(t);
  for (const [i, folder] of ['docs/参考', 'references', 'docs/references'].entries()) {
    const bytes = Buffer.from('<title>参考' + i + '</title>');
    const item = f.add(i + '.html', bytes);
    mkdirSync(join(f.root, folder), { recursive: true });
    writeFileSync(join(f.root, folder, item.name), bytes);
  }
  assert.equal(existsSync(join(f.home, 'workbench.sqlite-wal')), true);
  const report = await f.run();
  assert.equal(report.indexed, 3);
  assert.equal(report.skipped, 3);
  assert.equal(existsSync(f.destination), false);
  f.add('后来.html');
  assert.equal((await f.run()).copied, 1);
  assert.deepEqual(readdirSync(f.destination), ['后来.html']);
});

test('wrong markers, invalid manifests and mismatched service project IDs cannot import another library', async (t) => {
  const f = setup(t);
  f.add('作品.html');
  f.store.set('projectId', 'different');
  await assert.rejects(f.run(), /projectId/);
  f.store.set('projectId', f.store.project.id);
  writeFileSync(join(f.home, 'workbench.id'), 'different');
  await assert.rejects(f.run(), /工程标识/);
  writeFileSync(f.manifest, '{}');
  await assert.rejects(f.run(), /工程清单/);
  assert.equal(existsSync(f.destination), false);
});

test('a different hash or conflicting target stops the plan before the first write', async (t) => {
  const f = setup(t);
  const first = f.add('A.htm');
  f.add('B.html');
  mkdirSync(f.destination);
  const old = join(f.destination, first.name);
  writeFileSync(old, 'existing');
  await assert.rejects(f.run(), /不同内容/);
  assert.equal(readFileSync(old, 'utf8'), 'existing');
  assert.deepEqual(readdirSync(f.destination), [first.name]);
  const rows = f.store.get('referenceFiles');
  rows[0].hash = '0'.repeat(64);
  f.store.set('referenceFiles', rows);
  await assert.rejects(f.run(), /已变化/);
  assert.deepEqual(readdirSync(f.destination), [first.name]);
});

test('reject linked originals, foreign directories and destination junctions', async (t) => {
  const f = setup(t);
  const item = f.add('作品.html');
  const rows = f.store.get('referenceFiles');
  f.store.set('referenceFiles', [{ ...rows[0], path: join(f.base, item.name) }]);
  await assert.rejects(f.run(), /不属于/);
  f.store.set('referenceFiles', rows);
  const target = join(f.base, 'unrelated');
  mkdirSync(target);
  symlinkSync(target, f.destination, 'junction');
  await assert.rejects(f.run(), /链接/);
  assert.deepEqual(readdirSync(target), []);
  unlinkSync(f.destination);
  linkSync(item.path, join(target, item.name));
  await assert.rejects(f.run(), /链接/);
  assert.equal(existsSync(f.destination), false);
});
