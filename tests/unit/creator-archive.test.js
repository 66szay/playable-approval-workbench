import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import { creatorArchive } from '../../src/assets/creator-archive.js';

globalThis.fflate = createRequire(import.meta.url)('../../vendor/fflate/fflate-0.8.2.min.js');

// Generated using the Python packer's gzip.compress(..., mtime=0) and
// b85encode(..., pad=True), including "." digits and one byte of padding.
const packed =
  'ABzY8000000{;P60H^.FY;R&=Y*c7zb1rUWc4cx>b#6T|JMX){V{dMAbRcJJZ+AT+WMOn+I%#cTXJs#N' +
  'Zf84UVRL0RG%P_uJv|~jdm\x60kxyXm5sB03\x60Gxt8U!n.9Mx{{om1vEgM{00000';
const project = 'assets/main/project.js';
const hud = 'src/chunks/bundle.js';
const settings = 'src/settings.json';
const binary = 'src/effect.bin';
const logo = 'ui/logo.png';
const original = {
  resources: {
    [project]: [0, 22, 'text/javascript'],
    [hud]: [22, 43, 'text/javascript'],
    [settings]: [65, 19, 'application/json'],
    [binary]: [84, 4, 'application/octet-stream'],
    [logo]: 'data:image/png;base64,AA==',
  },
  aliases: { 'ui/copy.png': logo },
  bytes: 111,
  expanded: 88,
};
const prefix =
  '<!--<script type="ignored" id="creator-files">--><script>const unused="creator-bytes"</script>';
const suffix = '<script id="pc-playable-assets" type="application/json">{"keep":true}</script>';
const fixture = (doc = original, body = packed) =>
  prefix +
  '<script id="creator-files" type="application/json">' +
  JSON.stringify(doc) +
  '</script>\r\n<script type="application/octet-stream" id="creator-bytes">' +
  body +
  '</script>' +
  suffix;
function unpack(html) {
  const doc = JSON.parse(/<script id="creator-files" type="application\/json">(.*?)<\/script>/.exec(html)[1]);
  const data = /id="creator-bytes">(.*?)<\/script>/.exec(html)[1];
  const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;.=>?@^_\x60{|}~';
  const zip = Buffer.alloc((data.length / 5) * 4);
  for (let i = 0; i < data.length; i += 5) {
    const n = Array.from(data.slice(i, i + 5)).reduce((n, char) => n * 85 + digits.indexOf(char), 0);
    zip.writeUInt32BE(n, (i / 5) * 4);
  }
  const raw = gunzipSync(zip.subarray(0, doc.bytes));
  assert.equal(raw.length, doc.expanded);
  return { doc, raw };
}

test('Creator archive stays inert, preserves BOM and skips ordinary HTML', () => {
  assert.equal(creatorArchive(prefix + suffix), null);
  const html = fixture();
  const archive = creatorArchive(html);
  assert.deepEqual(
    [...archive.files],
    [
      [project, 'globalThis.neverRun=1;'],
      [hud, '\ufeffconst glow="data:image/png;base64,AA==";'],
      [settings, '{"主题":"湖岛"}'],
    ],
  );
  assert.equal(globalThis.neverRun, undefined);
  assert.equal(archive.render(new Map()), html);
  assert.equal(archive.render(archive.files), html);
  assert.throws(() => archive.render(new Map([[binary, 'data']])), /只能更新/);
  assert.throws(() => archive.render(new Map([[logo, 'data']])), /只能更新/);
  assert.equal(archive.render(), html);
});

test('repack recalculates UTF-8 byte offsets, preserves binary data, media URIs, aliases and outer markup', () => {
  const html = fixture();
  const archive = creatorArchive(html);
  const edits = new Map([
    [project, '// 楼房🛖\n'],
    [hud, 'const msg="</script>";'],
    [settings, ''],
  ]);
  const output = archive.render(edits);
  assert.equal(archive.render(edits), output);
  assert.equal(archive.render(), html);
  assert.ok(output.startsWith(prefix) && output.endsWith(suffix));
  const { doc, raw } = unpack(output);
  assert.deepEqual(doc.aliases, original.aliases);
  assert.equal(doc.resources[logo], original.resources[logo]);
  assert.deepEqual(doc.resources[binary], [raw.length - 4, 4, 'application/octet-stream']);
  assert.deepEqual([...raw.subarray(-4)], [0, 255, 2, 152]);
  assert.deepEqual(creatorArchive(output).files, edits);
  const outer = html.replace('AA==', 'AQIDBA==').replace('keep', 'changed');
  const combined = archive.render(edits, outer);
  assert.ok(combined.endsWith(suffix.replace('keep', 'changed')));
  assert.equal(unpack(combined).doc.resources[logo], 'data:image/png;base64,AQIDBA==');
  assert.throws(() => archive.render(edits, html.replace(packed, 'bad')), /原件已变化/);
});

test('bad archive metadata, encodings and CRC are rejected before applying any edit', () => {
  const html = fixture();
  for (const input of [
    html.replace('id="creator-bytes"', ''),
    html + html,
    html.replace('111', '9000000000'),
    html.replace('"expanded":88', '"expanded":990000000'),
    html.replace('[22,43', '[23,43'),
    html.replace('[22,43', '[21,43'),
    html.replace('[22,43', '[22,-10'),
    html.replace('[22,43', '[22,42.5'),
    html.replace('"ui/copy.png":"ui/logo.png"', '"ui/copy.png":"missing.png"'),
    html.replace(project, '../escape.js'),
    html.replace(packed, '~~~~~' + packed.slice(5)),
    html.replace(packed, ' ' + packed.slice(1)),
    html.replace(packed, packed.slice(0, -1) + '1'),
    html.replace('1vEgM{00000', '*0001300000'),
  ])
    assert.throws(() => creatorArchive(input));
});
