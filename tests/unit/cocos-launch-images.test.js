import test from 'node:test';
import assert from 'node:assert/strict';
import { captureLaunchDecodes } from '../../src/runtime/adapters/cocos-launch-images.js';

test('startup keeps the decode receiver and promise, and restores the prototype before waiting', async () => {
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const proto = { decode() { return this.pending; } };
  const image = Object.assign(Object.create(proto), { pending });
  const original = Object.getOwnPropertyDescriptor(proto, 'decode');
  const barrier = captureLaunchDecodes(() => {
    assert.strictEqual(image.decode(), pending);
    assert.strictEqual(image.decode(), pending);
  }, proto);
  assert.deepEqual(Object.getOwnPropertyDescriptor(proto, 'decode'), original);
  let done = false;
  barrier.then(() => { done = true; });
  await Promise.resolve();
  assert.equal(done, false);
  finish();
  assert.equal((await barrier).length, 1);
  assert.equal(done, true);
});

test('no decode, locked prototypes, and failed scene ticks leave nothing installed', () => {
  const proto = { decode() {} };
  const decode = proto.decode;
  assert.equal(captureLaunchDecodes(() => {}, proto), undefined);
  assert.throws(() => captureLaunchDecodes(() => { throw Error('scene failure'); }, proto), /scene failure/);
  assert.equal(proto.decode, decode);
  const locked = Object.freeze(proto);
  let count = 0;
  captureLaunchDecodes(() => count++, locked);
  captureLaunchDecodes(() => count++, {});
  assert.equal(count, 2);
});

test('a replacement installed by the game survives, failed decodes keep their rejection', async () => {
  const error = Error('decode failure');
  const proto = { decode() { return Promise.reject(error); } };
  const next = () => {};
  let result;
  const barrier = captureLaunchDecodes(() => {
    result = proto.decode();
    proto.decode = next;
  }, proto);
  await assert.rejects(result, error);
  assert.equal((await barrier)[0].status, 'rejected');
  assert.equal(proto.decode, next);
});
