import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { observeMedia } from '../../src/runtime/audio-media.js';

function fixture() {
  class Media extends EventTarget {
    volume = 1;
    playbackRate = 1;
    currentTime = 0;
    duration = 4;
    readyState = 4;
    paused = true;
    promise = Promise.resolve();
    play() {
      return this.promise;
    }
    fire(type, state) {
      Object.assign(this, state);
      this.dispatchEvent(new Event(type));
    }
  }
  const voices = [],
    reads = [],
    digests = [];
  const control = {};
  const sample = runInNewContext('(' + observeMedia + ')(options)', {
    HTMLMediaElement: Media,
    document: { addEventListener: (_, play) => (control.domPlay = (target) => play({ target })) },
    URL,
    fetch(src) {
      reads.push(src);
      return new Response('local', { headers: { 'Content-Length': '5' } });
    },
    options: {
      paused: () => control.held,
      route: () => control.path,
      digest: async (data) => {
        digests.push(data.byteLength);
        return 'a'.repeat(64);
      },
      watch() {
        const voice = { stops: 0 };
        voices.push(voice);
        return {
          update: (props) => (voice.props = props),
          identify: (id) => (voice.id = id),
          pause: () => voice.stops++,
        };
      },
    },
  });
  return { sample, control, voices, reads, digests, Media };
}

test('a detached play request has no voice until playing, even when blocked', async () => {
  const { Media, voices, reads, digests } = fixture();
  const a = new Media();
  a.src = 'data:audio/wav;base64,YWJj';
  a.promise = Promise.reject(Error('blocked'));
  assert.equal(a.play(), a.promise);
  await assert.rejects(a.promise, /blocked/);
  a.fire('volumechange', { volume: 0.2 });
  assert.equal(voices.length, 0);
  a.fire('playing', { paused: false });
  a.fire('pause', { paused: true });
  a.fire('playing', { paused: false, currentTime: 0.25 });
  a.fire('ended', { paused: true, ended: true });
  a.fire('playing', { paused: false, ended: false, currentTime: 0 });
  await setImmediate();
  assert.equal(voices.length, 2);
  assert.equal(voices[0].stops, 2);
  assert.equal(voices[0].props.offset, 0.25);
  assert.equal(voices[1].props.gain, 0.2);
  assert(voices.every((v) => v.id.hash === 'a'.repeat(64)));
  assert.equal(digests.length, 1);
  assert(!reads.some((src) => !src.startsWith('data:')));
});

test('DOM autoplay tracks routing, seek and source changes without fetching remote URLs', async () => {
  const { Media, voices, reads, control, sample } = fixture();
  const a = new Media();
  control.domPlay(a);
  a.fire('playing', { currentSrc: 'https://example.test/fx/%E9%92%9F.wav?token=hi', paused: false });
  a.fire('volumechange', { muted: true });
  assert.equal(voices[0].props.muted, true);
  a.fire('seeking', { seeking: true, currentTime: 1.5 });
  a.fire('seeked', { seeking: false, muted: false });
  a.fire('ratechange', { playbackRate: 2 });
  control.path = { gain: 0.5, muted: true };
  sample();
  assert.equal(voices[0].id.name, '钟.wav');
  assert.equal(voices[0].props.rate, 2);
  assert.equal(voices[0].props.gain, 0.5);
  assert.equal(voices[0].props.muted, true);
  assert.equal(voices[0].props.offset, 1.5);
  a.fire('emptied');
  a.fire('playing', { currentSrc: 'blob:null/local' });
  a.fire('error', { error: true });
  await setImmediate();
  assert.deepEqual(reads, ['blob:null/local']);
  assert.equal(voices[1].id.hash, 'a'.repeat(64));
  assert.deepEqual(
    voices.map((v) => v.stops),
    [2, 1],
  );
});

test('native loop wraps and clock holds do not split the playing interval', () => {
  const { Media, voices, control, sample } = fixture();
  const a = new Media();
  a.play();
  a.fire('playing', { paused: false, loop: true });
  a.fire('seeking', { seeking: true });
  a.fire('waiting');
  a.fire('seeked', { seeking: false });
  a.fire('playing');
  control.held = true;
  a.fire('pause', { paused: true });
  sample();
  control.held = false;
  a.fire('playing', { paused: false });
  assert.equal(voices.length, 1);
  assert.equal(voices[0].stops, 0);
  a.fire('waiting');
  assert.equal(voices[0].stops, 1);
});

test('video without an audio track does not create a false playback interval', () => {
  const { Media, voices, control, sample } = fixture();
  const video = new Media();
  control.domPlay(video);
  video.fire('playing', { localName: 'video', paused: false, webkitAudioDecodedByteCount: 0 });
  sample();
  assert(!voices.some((voice) => voice.props));
  video.webkitAudioDecodedByteCount = 512;
  sample();
  assert.equal(voices[0].props.rate, 1);
});
