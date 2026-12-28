import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { upload, prepareAttachments, cacheThumbnails, download, thumbnail } from '../../companion/attachments.js';
import { createProject } from '../../companion/project.js';
import { Store } from '../../companion/store.js';
import { limit } from '../../companion/common.js';
import { decodeHtmlSource } from '../../src/collaboration/html-source.js';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const pixel = Buffer.from(png.split(',')[1], 'base64');
const html = Buffer.from('<html><script>secretMarker()</script></html>');

function scratch(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-files-'));
  const project = createProject({ dataDir });
  let store = new Store(project);
  t.after(() => {
    store.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 });
  });
  return {
    store,
    reopen() {
      store.close();
      store = new Store(project);
      return store;
    },
  };
}

test('chat uploads reject unsafe metadata, unsupported bytes and excess files', (t) => {
  const { store } = scratch(t);
  for (const [kind, bytes] of [
    ['html', Buffer.from([255, 254])], ['image', html], ['video', html],
    ['html', Buffer.concat([pixel, html])], ['html', Buffer.from('plain text')],
    ['audio', pixel], ['image', Buffer.alloc(0)], ['__proto__', pixel],
  ]) assert.throws(() => upload(store, kind, bytes));
  const file = { ...upload(store, 'html', html), kind: 'html', name: '测试.HTM' };
  assert.throws(() => prepareAttachments(store, Array(7).fill(file)), /最多添加 6/);
  for (const patch of [
    { name: '../another.html' }, { name: 'a\u202e.exe.html' }, { name: 'file.exe' },
    { path: 'outside' }, { id: '../another.html' }, { size: 1 }, { kind: 'image' }, { preview: png },
  ]) assert.throws(() => prepareAttachments(store, [{ ...file, ...patch }]));
  const photo = { ...upload(store, 'image', pixel), kind: 'image', name: '预览.png' };
  for (const preview of [null, 'data:image/png;base64,AA==', 'https://example.invalid/image', png.repeat(20000)])
    assert.throws(() => prepareAttachments(store, [{ ...photo, preview }]));
  const { files, images } = prepareAttachments(store, [file]);
  assert.deepEqual(images, []);
  assert(!JSON.stringify(files).includes('secretMarker'));
  writeFileSync(files[0].path, Buffer.alloc(file.size));
  assert.throws(() => prepareAttachments(store, [file]), /已变化/);
  truncateSync(files[0].path, limit.html + 1);
  assert.throws(() => prepareAttachments(store, [file]), /150 MiB/);
});

test('packed HTML and legacy encodings round-trip unchanged and preview as source', (t) => {
  const { store } = scratch(t);
  const packed = Buffer.from(
    '<!DOCTYPE html><meta charset=windows-1252><title>Caf\xe9</title>' +
      '<script type="application/octet-stream">\xcf\xff\xff\x00\x80</script>',
    'latin1',
  );
  const chinese = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
  const gbk = Buffer.concat([
    Buffer.from('<META http-equiv="Content-Type" content="text/html; charset=gb2312"><p>'),
    chinese,
  ]);
  const utf16 = Buffer.from('\ufeff<meta charset="utf-8"><title>中文</title>', 'utf16le');
  store.putThread('originals', '参考', 'read-only');
  const samples = [
    [packed, 'windows-1252', 'Café'],
    [gbk, 'gbk', '中文'],
    [Buffer.concat([Buffer.from('<p>'), chinese]), 'gb18030', '中文'],
    [utf16, 'utf-16le', '中文'],
    [Buffer.from(utf16).swap16(), 'utf-16be', '中文'],
    [utf16.subarray(2), 'utf-16le', '中文'],
    [Buffer.from('\ufeff<meta charset="gbk"><p>中文'), 'utf-8', '中文'],
    [Buffer.from('<meta charset="utf-16"><p>中文'), 'utf-8', '中文'],
  ];
  for (const [i, [bytes, expected, title]] of samples.entries()) {
    const { encoding, text } = decodeHtmlSource(new Uint8Array(bytes));
    assert.equal(encoding, expected);
    assert(text.includes(title));
    const input = { ...upload(store, 'html', bytes), kind: 'html', name: '素材.html' };
    const { files } = prepareAttachments(store, [input]);
    store.message('originals', { id: 'html-' + i, type: 'user', files });
    assert.deepEqual(download(store, 'originals', input.id).bytes, bytes);
  }
  assert.deepEqual(decodeHtmlSource(Buffer.from('<p>中文').subarray(0, -1), true), {
    encoding: 'utf-8', text: '<p>中',
  });
});

test('only the originating user thread can read a cached preview and original after restart', (t) => {
  const fixture = scratch(t);
  const { store } = fixture;
  const input = { ...upload(store, 'image', pixel), kind: 'image', name: '画面.png', preview: png };
  const { files } = prepareAttachments(store, [input]);
  store.putThread('first', 'A', 'read-only');
  store.putThread('second', 'B', 'read-only');
  cacheThumbnails(store, 'first', files);
  store.message('first', { id: 'message', type: 'user', files });
  store.message('second', { id: 'other', type: 'assistant', files });
  for (let i = 0; i < 101; i++) store.message('first', { id: String(i), type: 'assistant', text: 'test' });
  const restored = fixture.reopen();
  for (const action of [download, thumbnail]) {
    assert.deepEqual(action(restored, 'first', input.id).bytes, pixel);
    assert.throws(() => action(restored, 'second', input.id), /不属于/);
    assert.throws(() => action(restored, 'first', '../' + input.id), /不属于/);
    assert.throws(() => action(restored, null, input.id), /不属于/);
  }
  assert(!JSON.stringify(files).includes('base64'));
});
