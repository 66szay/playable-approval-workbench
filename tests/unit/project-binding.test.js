import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { createDiscovery, resolveBinding } from '../../companion/binding.js';
import { createProject } from '../../companion/project.js';
import { project } from '../../src/projects/model.js';

const needsPicker = { status: 409, code: 'PICK_REQUIRED' };
function setup(t) {
  const base = mkdtempSync(join(tmpdir(), 'wb-binding-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  const options = {
    dataDir: join(base, 'data'),
    projectParents: [],
    pickProject: () => assert.fail('Unexpected directory picker'),
  };
  const demo = createProject(options);
  const bind = (data) => resolveBinding(demo, data, options);
  return { options, base, bind, demo };
}
function folder(root, doc = project({ name: '工程显示名称' })) {
  const meta = join(root, '.workbench');
  const manifest = join(meta, 'project.json');
  mkdirSync(meta, { recursive: true });
  writeFileSync(manifest, JSON.stringify(doc));
  const data = { folderName: basename(root), id: doc.id, nonce: randomUUID(), pick: false };
  const marker = join(meta, 'bind-' + data.nonce + '.request');
  writeFileSync(marker, '');
  return { root, data, doc, marker, manifest };
}

test('resolve the exact open handle, even for identical names and copied project ids', async (t) => {
  const { options, base, bind } = setup(t);
  const a = folder(join(base, 'A', '空工程'));
  const b = folder(join(base, 'B', '空工程'), a.doc);
  options.projectParents = [dirname(a.root), dirname(b.root)];
  assert.equal(await bind(a.data), a.root);
  assert.equal(await bind(b.data), b.root);
  // A directory copied during verification is ambiguous.
  writeFileSync(join(dirname(b.marker), basename(a.marker)), '');
  await assert.rejects(bind(a.data), needsPicker);
  options.projectParents = [];
  assert.equal(await resolveBinding(createProject({ ...options, project: a.root }), a.data, options), a.root);
});

test('only explicit native selection remembers a validated root and finds direct siblings', async (t) => {
  const { options, base, bind } = setup(t);
  const a = folder(join(base, 'elsewhere', '自选 & 中文'));
  const b = folder(join(base, 'elsewhere', '另一个目录'));
  const child = folder(join(a.root, '子级'));
  const select = () => bind({ ...a.data, pick: true });
  await assert.rejects(bind(a.data), needsPicker);
  options.pickProject = async () => null;
  await assert.rejects(select(), { code: 'PICK_CANCELLED' });
  options.pickProject = async () => b.root;
  await assert.rejects(select(), { code: 'PICK_MISMATCH' });
  await assert.rejects(bind(b.data), needsPicker);
  options.pickProject = async () => a.root;
  assert.equal(await select(), a.root);
  options.pickProject = () => assert.fail('Unexpected directory picker');
  assert.equal(await bind(a.data), a.root);
  assert.equal(await bind(b.data), b.root);
  await assert.rejects(bind(child.data), needsPicker);
  unlinkSync(a.marker);
  await assert.rejects(bind(a.data), needsPicker);
});

test('reject paths and unknown fields before invoking the native picker', async (t) => {
  const { base, bind } = setup(t);
  const { data } = folder(join(base, '未授权'));
  const inputs = [
    ...['.', '..', '', 'a/b', 'a\\b', 'C:root', 'aux', 'x.', 'nul.txt', 'a\n', base].map((folderName) => ({ folderName })),
    { id: '../abc' }, { nonce: '../abc' }, { path: base }, { root: base }, { pick: 1 },
  ];
  for (const bad of inputs)
    await assert.rejects(bind({ ...data, pick: true, ...bad }), { code: 'INVALID_ARGUMENT' });
});

test('require a fresh empty marker and a valid workbench manifest for the same project', async (t) => {
  const { options, base, bind } = setup(t);
  options.projectParents = [base];
  const { data, marker, doc, manifest } = folder(join(base, '双重验证'));
  await assert.rejects(bind({ ...data, id: randomUUID() }), needsPicker);
  await assert.rejects(bind({ ...data, nonce: randomUUID() }), needsPicker);
  writeFileSync(marker, 'non-empty');
  await assert.rejects(bind(data), needsPicker);
  writeFileSync(marker, '');
  utimesSync(marker, 1, 1);
  await assert.rejects(bind(data), needsPicker);
  writeFileSync(marker, '');
  assert.equal(await bind(data), join(base, '双重验证'));
  for (const text of ['{', JSON.stringify({ id: doc.id }), JSON.stringify({ ...doc, current: 'missing' })]) {
    writeFileSync(manifest, text);
    await assert.rejects(bind(data), needsPicker);
  }
});

test('never follow linked roots, metadata or hardlinked files, or bind private service data', async (t) => {
  const { options, base, bind } = setup(t);
  const parent = join(base, 'approved');
  mkdirSync(parent);
  options.projectParents = [parent, options.dataDir];
  const a = folder(join(base, 'outside', '链接目录'));
  symlinkSync(a.root, join(parent, a.data.folderName), 'junction');
  await assert.rejects(bind(a.data), needsPicker);
  const alias = join(parent, '链接元数据');
  mkdirSync(alias);
  symlinkSync(dirname(a.marker), join(alias, '.workbench'), 'junction');
  await assert.rejects(bind({ ...a.data, folderName: basename(alias) }), needsPicker);
  const b = folder(join(parent, '普通目录'));
  for (const file of [b.marker, b.manifest]) {
    const link = join(base, basename(file));
    linkSync(file, link);
    await assert.rejects(bind(b.data), needsPicker);
    unlinkSync(link);
  }
  const hidden = folder(join(options.dataDir, 'private'));
  await assert.rejects(bind(hidden.data), needsPicker);
  options.projectParents = [realpathSync.native(options.dataDir)];
  await assert.rejects(bind(hidden.data), needsPicker);
  const link = join(base, 'linked-parent');
  symlinkSync(dirname(a.root), link, 'junction');
  options.projectParents = [link];
  await assert.rejects(bind(a.data), needsPicker);
});

test('in-page binding uses a known root directly, rejecting extra paths and pickers', async (t) => {
  const { options, base, demo } = setup(t);
  const a = folder(join(base, '当前项目'));
  options.projectParents = [base];
  const discovery = createDiscovery(demo, options);
  t.after(() => discovery.close());
  const bind = (extra) => discovery.resolve({ ...a.data, ...extra }, 'local session');
  for (const bad of [{ pick: true }, { path: a.root }, { nonce: 'fake' }])
    await assert.rejects(bind(bad), { code: 'INVALID_ARGUMENT' });
  assert.equal(await bind(), a.root);
  discovery.close();
  await assert.rejects(bind(), { code: 'OFFLINE' });
});

const windows = { skip: process.platform !== 'win32' };
test('Windows discovers two copies by their exact handles and remembers paths without a picker', windows, async (t) => {
  const { options, base, demo } = setup(t);
  const a = folder(join(realpathSync.native(base), '甲', '中文 & 空格'));
  const b = folder(join(realpathSync.native(base), '乙', a.data.folderName), a.doc);
  const discovery = createDiscovery(demo, options);
  t.after(() => discovery.close());
  const first = () => discovery.resolve(a.data, 'session A');
  const second = () => discovery.resolve(b.data, 'session B');
  const retry = { code: 'RETRY_PROOF', status: 409 };
  await Promise.all([assert.rejects(first(), retry), assert.rejects(second(), retry)]);
  await assert.rejects(discovery.resolve(a.data, 'other session'), { code: 'CONFLICT' });
  await assert.rejects(discovery.resolve({ ...a.data, id: 'different' }, 'session A'), { code: 'CONFLICT' });
  for (const { marker } of [b, a]) {
    unlinkSync(marker);
    writeFileSync(marker, '');
  }
  assert.deepEqual(await Promise.all([first(), second()]), [a.root, b.root]);
  for (const copy of [a, b]) {
    const nonce = randomUUID();
    writeFileSync(join(dirname(copy.marker), 'bind-' + nonce + '.request'), '');
    assert.equal(await discovery.resolve({ ...copy.data, nonce }, 'next session'), copy.root);
  }
  assert.equal(existsSync(join(options.dataDir, 'browser-bindings.json')), false);
});

test('Windows notifications alone cannot bind a different or changed project', windows, async (t) => {
  const { options, base, demo } = setup(t);
  const a = folder(join(realpathSync.native(base), '工程'));
  const discovery = createDiscovery(demo, options);
  t.after(() => discovery.close());
  const bind = () => discovery.resolve(a.data, 'local session');
  await assert.rejects(bind(), { code: 'RETRY_PROOF' });
  unlinkSync(a.marker);
  writeFileSync(a.marker, '');
  writeFileSync(a.manifest, JSON.stringify(project({ name: '替换过的工程' })));
  await assert.rejects(bind(), { code: 'BIND_FAILED' });
  await assert.rejects(bind(), { code: 'RETRY_PROOF' });
  discovery.close();
  await assert.rejects(bind(), { code: 'OFFLINE' });
});

test('Windows refuses a proof observed under more than one project root', windows, async (t) => {
  const { options, base, demo } = setup(t);
  const a = folder(join(base, 'source', '复制工程'));
  const b = folder(join(base, 'copy', a.data.folderName), a.doc);
  const discovery = createDiscovery(demo, options);
  t.after(() => discovery.close());
  const bind = () => discovery.resolve(a.data, 'local session');
  await assert.rejects(bind(), { code: 'RETRY_PROOF' });
  unlinkSync(a.marker);
  writeFileSync(a.marker, '');
  writeFileSync(join(dirname(b.marker), basename(a.marker)), '');
  await assert.rejects(bind(), { code: 'BIND_FAILED' });
});
