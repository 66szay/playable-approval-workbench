// Live game elements only. A play request can be rejected, or spend a long time
// buffering. Open an interval on "playing", without touching the play promise.
export function observeMedia({ watch, digest, paused, route }) {
  if (typeof HTMLMediaElement === 'undefined') return () => {};
  const seen = new WeakSet(),
    voices = new WeakMap(),
    active = new Set(),
    hashes = new Map();
  const readLocal = globalThis.fetch?.bind(globalThis);
  const maxSize = 16 * 1024 * 1024;
  let cachedChars = 0;

  // Never request a game's external media again. Only read inline data and
  // local object URLs, once per source, within a bounded cache of hash promises.
  async function localHash(src) {
    if (/^data:[^,]*;base64,/i.test(src) && Uint8Array.fromBase64) {
      return digest(Uint8Array.fromBase64(src.slice(src.indexOf(',') + 1)).buffer);
    }
    const response = await readLocal(src);
    const length = Number(response.headers.get('Content-Length'));
    if (!response.ok || length > maxSize || (!length && /^blob:/i.test(src))) return '';
    return digest(await response.arrayBuffer());
  }
  function identify(voice, src) {
    if (!src) return;
    if (!/^(data|blob):/i.test(src)) {
      try {
        const file = new URL(src).pathname.split('/').pop();
        const name = decodeURIComponent(file)
          .replace(/[\x00-\x1f\x7f/\\]/g, '')
          .slice(0, 120);
        if (name) voice.identify({ name, hash: '' });
      } catch {}
      return;
    }
    if (src.length > maxSize) return;
    if (!hashes.has(src)) {
      while (hashes.size >= 128 || (hashes.size && cachedChars + src.length > 8 * 1024 * 1024)) {
        const first = hashes.keys().next().value;
        hashes.delete(first);
        cachedChars -= first.length;
      }
      hashes.set(
        src,
        localHash(src).catch(() => ''),
      );
      cachedChars += src.length;
    }
    hashes.get(src).then((hash) => {
      if (hash) voice.identify({ hash, name: '' });
    });
  }

  function stop(el, forget) {
    if (active.delete(el)) voices.get(el).voice.pause();
    if (forget) voices.delete(el);
  }
  function update(el) {
    if (el.paused || el.ended || el.error) return stop(el, el.ended || el.error);
    // Chrome exposes decoded audio bytes, including for muted video. Wait for
    // that evidence before assigning an audio interval to a video-only clip.
    if (el.localName === 'video' && !el.srcObject && el.webkitAudioDecodedByteCount === 0) return;
    const path = route?.(el);
    const gain = el.volume * (path?.gain ?? 1);
    voices.get(el).voice.update({
      loop: el.loop,
      muted: el.muted || !!path?.muted || gain === 0 || el.playbackRate === 0,
      gain,
      rate: el.playbackRate,
      offset: el.currentTime,
      duration: Number.isFinite(el.duration) ? el.duration : 0,
    });
  }
  function changed({ type, currentTarget: el }) {
    // The workbench clock holds media and game time together. Its own
    // pause/play pair should not split a continuous soundtrack.
    if (paused()) return;
    if (type === 'ended' || type === 'emptied' || type === 'error') return stop(el, true);
    if (type === 'pause' && el.paused) return stop(el, el.ended);
    if (type === 'seeking' || type === 'waiting') {
      // Native forward loops produce seeking/waiting/playing at every wrap.
      if (el.loop && el.seeking && el.currentTime === 0) return;
      return stop(el);
    }
    if (type === 'playing' && !el.paused && !el.ended && !el.error) {
      if (active.size >= 512 && !active.has(el)) return;
      if (el.srcObject?.getAudioTracks?.().length === 0 || el.audioTracks?.length === 0) return;
      const src = el.currentSrc || el.src;
      if (!voices.has(el) || voices.get(el).src !== src) {
        stop(el, true);
        const voice = watch();
        voices.set(el, { voice, src });
        if (!/^data:video\//i.test(src)) identify(voice, src);
      }
      active.add(el);
    }
    if (type === 'seeked' && voices.has(el) && el.readyState >= 3 && !el.paused) active.add(el);
    if (active.has(el)) update(el);
  }
  const events = [
    'playing',
    'pause',
    'ended',
    'emptied',
    'error',
    'waiting',
    'seeking',
    'seeked',
    'volumechange',
    'ratechange',
    'durationchange',
  ];
  function listen(el) {
    if (!(el instanceof HTMLMediaElement) || seen.has(el)) return;
    seen.add(el);
    for (const type of events) el.addEventListener(type, changed, true);
  }
  // DOM autoplay and detached new Audio() have different event paths.
  document.addEventListener('play', (e) => listen(e.target), true);
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    const result = Reflect.apply(play, this, args);
    try {
      listen(this);
    } catch {}
    return result;
  };
  return () => {
    if (!paused()) for (const el of active) update(el);
  };
}
