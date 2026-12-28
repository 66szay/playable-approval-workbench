import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../companion/store.js';
import { createProject } from '../../companion/project.js';
import { listReferences, uploadReference, removeReference } from '../../companion/references.js';
import { createCoverPool, discardReferenceCover } from '../../companion/reference-covers.js';
import { referenceCategory, referenceKind } from '../../src/collaboration/reference-types.js';

const webp = 'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoCAAIAAUAmJaQAA3AA/v02aAA=';
test('the cover queue is lazy, coalesces duplicate reads and reuses the project cache after restart', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-cover-'));
  const project = createProject({ dataDir });
  let store = new Store(project),
    launches = 0,
    renders = 0,
    active = 0;
  let stall;
  const pool = createCoverPool(async () => {
    launches++;
    return {
      isConnected: () => true,
      async close() {},
      async newContext(options) {
        assert.equal(options.offline, true);
        assert.equal(++active, 1);
        return {
          async newPage() {
            if (stall) {
              stall.resolve();
              return new Promise(() => {});
            }
            return {
              setDefaultTimeout() {},
              async goto() {},
              async addScriptTag() {},
              async evaluate() {
                renders++;
                return webp;
              },
            };
          },
          async route() {},
          async routeWebSocket() {},
          async close() {
            active--;
          },
        };
      },
    };
  });
  t.after(async () => {
    await pool.close();
    store.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 });
  });
  const { destination } = listReferences(store);
  const add = (name) => uploadReference(store, name, Buffer.from(name), destination).item;
  const one = add('图.png'),
    two = add('图二.png'),
    sound = add('声音.wav');
  assert.equal(launches, 0);
  const get = (item, controller = new AbortController()) => pool.request(store, item.id, controller.signal);
  assert.throws(() => get(sound), /没有封面/);
  const cancel = new AbortController();
  const same = [get(one, cancel), get(one), get(two)];
  cancel.abort();
  await Promise.all(same);
  assert.deepEqual([launches, renders, active], [1, 2, 0]);
  store.close();
  store = new Store(project);
  assert.equal((await get(one)).hit, true);
  assert.equal(renders, 2);
  const skip = new AbortController();
  const canceled = get(add('跳过.png'), skip);
  skip.abort();
  await assert.rejects(canceled, { name: 'AbortError' });
  assert.equal(renders, 2);
  stall = Promise.withResolvers();
  const leaving = new AbortController();
  const busy = get(add('中途离开.png'), leaving);
  await stall.promise;
  leaving.abort();
  await assert.rejects(busy, { name: 'AbortError' });
  stall = null;
  assert.equal((await get(add('可继续.png'))).hit, false);
  assert.deepEqual([renders, active], [3, 0]);
  writeFileSync(two.path, 'changed');
  assert.throws(() => get(two), /变化/);
  removeReference(store, one.id);
  discardReferenceCover(store, one.id);
  assert.throws(() => get(one), /已移除/);
  assert.equal(
    store.db.prepare('SELECT count(*) AS total FROM reference_covers WHERE id=?').get(one.id).total,
    0,
  );
});

test('source assets keep their categories without requesting unsupported previews', () => {
  for (const [name, group] of [
    ['icon.PSD', 'image'],
    ['font.woff2', 'font'],
    ['textures.ZIP', 'archive'],
    ['skin.blend', 'model'],
    ['mesh.bin', 'other'],
  ]) {
    assert.equal(referenceCategory(name), group);
    assert.equal(referenceKind(name), null);
  }
});
