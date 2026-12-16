import test from 'node:test';
import assert from 'node:assert/strict';
import {
  saveChannelFile,
  getExportFolder,
  pickExportFolder,
  mountExports,
} from '../../src/storage/exports.js';

test('queued channel writes preserve existing files and return actual names', async () => {
  const files = new Map([
    ['渠道.zip', 'first'],
    ['渠道 (1).zip', ''],
  ]);
  const dir = {
    queryPermission: ({ mode }) => (mode === 'readwrite' ? 'granted' : 'denied'),
    async getDirectoryHandle(name, options) {
      assert.equal(name, '练习..v1');
      assert.deepEqual(options, { create: true });
      return {
        async getFileHandle(name, options) {
          if (!files.has(name) && !options?.create) throw new DOMException('', 'NotFoundError');
          return {
            getFile: () => new Blob([files.get(name) || '']),
            createWritable({ mode }) {
              assert.equal(mode, 'exclusive');
              return {
                async write(blob) {
                  files.set(name, await blob.text());
                },
                close: async () => {},
                abort: async () => {},
              };
            },
          };
        },
      };
    },
  };
  const revoked = { ...dir, queryPermission: () => 'prompt' };
  await assert.rejects(saveChannelFile(revoked, '练习..v1', '渠道.zip', new Blob(['x'])), /重新授权/);
  const paths = await Promise.all(
    ['A', 'B'].map((text) => saveChannelFile(dir, '练习..v1', '渠道.zip', new Blob([text]))),
  );
  assert.deepEqual(paths, ['练习..v1/渠道 (2).zip', '练习..v1/渠道 (3).zip']);
  assert.deepEqual([...files.values()], ['first', '', 'A', 'B']);
});

test('invalid path segments and empty outputs are rejected before creating a package directory', async () => {
  for (const part of ['..', '../parent', 'a/b', 'C:\\outside', 'bad\0name']) {
    await assert.rejects(saveChannelFile({}, part, 'ok.zip', new Blob(['x'])), /文件名无效/);
    await assert.rejects(saveChannelFile({}, 'ok', part, new Blob(['x'])), /文件名无效/);
  }
  await assert.rejects(saveChannelFile({}, 'ok', 'a.zip', new Blob()), /为空/);
});

test('preset reads and output writes persist separately and only changes notify', async (t) => {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, { dataset: {} });
    return elements.get(id);
  };
  const events = [];
  const host = new EventTarget();
  host.addEventListener('workbench-folders-changed', (e) => events.push(e.detail.kind));
  globalThis.window = host;
  globalThis.document = { getElementById: element };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  host.showDirectoryPicker = async ({ id, mode }) => {
    const kind = id.slice('review-'.length);
    assert.equal(mode, kind === 'presets' ? 'read' : 'readwrite');
    return {
      name: kind,
      kind: 'directory',
      queryPermission: (options) => (options.mode === mode ? 'prompt' : 'denied'),
      requestPermission: (options) => (options.mode === mode ? 'granted' : 'denied'),
    };
  };
  // With no IndexedDB the current page still needs a working set of handles.
  mountExports();
  const presets = await pickExportFolder('presets');
  const channel = await pickExportFolder('channel');
  const pkg = await pickExportFolder('package');
  assert.equal(await getExportFolder('presets'), presets);
  assert.equal(element('folder-channel').textContent, 'channel');
  host.showDirectoryPicker = async () => {
    throw new DOMException('', 'AbortError');
  };
  assert.equal(await pickExportFolder('channel'), undefined);
  assert.equal(await getExportFolder('channel'), channel);
  await element('clear-folder-presets').onclick();
  assert.equal(await getExportFolder('presets'), undefined);
  assert.equal(await getExportFolder('package'), pkg);
  assert.deepEqual(events, ['presets', 'channel', 'package', 'presets']);
});
