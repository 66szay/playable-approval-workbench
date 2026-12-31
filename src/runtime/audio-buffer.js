// Observe native calls after they succeed. Never catch exceptions from the game
// or the browser, never add an output node, and never touch context state.
function after(proto, method, observe) {
  const original = proto?.[method];
  if (!original) return;
  proto[method] = function (...args) {
    const result = Reflect.apply(original, this, args);
    try {
      observe(this, args, result);
    } catch {}
    return result;
  };
}

function observeDecodes(digest) {
  const hashes = new WeakMap();
  const proto = window.BaseAudioContext?.prototype;
  const decode = proto?.decodeAudioData;
  if (decode) {
    proto.decodeAudioData = function (...args) {
      const hash = digest(args[0]);
      const identify = (buffer) => hashes.set(buffer, hash);
      const success = args[1];
      // Callback users can call start() synchronously inside the callback.
      if (typeof success === 'function') {
        args[1] = function (buffer) {
          identify(buffer);
          return Reflect.apply(success, this, arguments);
        };
      }
      const result = Reflect.apply(decode, this, args);
      if (typeof success !== 'function') result?.then(identify, () => {});
      return result;
    };
  }
  return hashes;
}

// Follow the game's own graph. Distinguish no route to the speakers from a
// connected but muted path. A branched mix can have several audible paths;
// return the first one, not an estimate of the mixed waveform's amplitude.
function observeRoutes(changed) {
  const links = new WeakMap(),
    media = new WeakMap();
  const proto = window.AudioNode?.prototype;
  after(window.AudioContext?.prototype, 'createMediaElementSource', (_, [element], node) => {
    media.set(element, node);
  });
  after(proto, 'connect', (node, [dest, out = 0, input = 0]) => {
    if (!(dest instanceof AudioNode)) return;
    if (node.mediaElement) media.set(node.mediaElement, node);
    const edges = links.get(node) || [];
    if (edges.some((e) => e.dest === dest && e.out === out && e.input === input)) return;
    edges.push({ dest, out, input });
    links.set(node, edges);
    changed(node);
  });
  after(proto, 'disconnect', (node, [dest, out, input]) => {
    const edges = links.get(node);
    if (!edges) return;
    if (dest == null) links.delete(node);
    else
      links.set(
        node,
        edges.filter((edge) => {
          if (typeof dest === 'number') return edge.out !== dest;
          return (
            edge.dest !== dest || (out != null && edge.out !== out) || (input != null && edge.input !== input)
          );
        }),
      );
    changed(node);
  });
  function gain(node) {
    const output = node.context.destination;
    const path = new Set();
    let budget = 128;
    function visit(point) {
      if (point === output) return 1;
      if (!budget-- || path.has(point)) return null;
      const edges = links.get(point);
      if (!edges?.length) return null;
      path.add(point);
      let value = null;
      for (const edge of edges) {
        const next = visit(edge.dest);
        if (next != null) value = next;
        if (value || budget <= 0) break;
      }
      path.delete(point);
      return value == null ? null : value * Math.abs(point.gain?.value ?? 1);
    }
    return visit(node);
  }
  return {
    gain,
    route(element) {
      const source = media.get(element);
      if (!source) return null;
      const level = source.context.state === 'running' ? gain(source) || 0 : 0;
      return { gain: level, muted: level < 0.00001 };
    },
  };
}

function speed(node) {
  return node.playbackRate.value * 2 ** ((node.detune?.value || 0) / 1200);
}

function position(node, offset) {
  const duration = node.buffer.duration;
  if (node.loop) {
    const start = Math.max(0, node.loopStart || 0);
    const end = Math.min(duration, node.loopEnd || duration);
    if (end > start && offset >= end) return start + ((offset - start) % (end - start));
  }
  return Math.min(duration, Math.max(0, offset));
}

export function observeBuffers({ now, digest, paused, watch }) {
  const hashes = observeDecodes(digest);
  const playing = new Map(),
    contexts = new WeakSet();
  const routes = observeRoutes((node) => {
    if (playing.has(node)) tick(playing.get(node));
    else if (!(node instanceof AudioBufferSourceNode)) sample(node.context);
  });
  function finish(state, at) {
    playing.delete(state.node);
    state.voice.pause(at);
  }
  function tick(state, ended = false) {
    const { node, voice } = state;
    const context = node.context;
    const at = now(),
      time = context.currentTime;
    if (context.state === 'closed' || state.stop <= state.begin) return finish(state, at);
    if (paused()) {
      state.held = true;
      if (ended) finish(state, at);
      return;
    }
    const running = context.state === 'running';
    if (!running && (state.held || state.stamp == null) && !ended) return;
    state.held = false;
    if (!node.buffer || time < state.begin) {
      if (ended) finish(state, at);
      return;
    }
    if (!state.identified) {
      state.identified = true;
      hashes.get(node.buffer)?.then((hash) => voice.identify({ hash }));
    }
    const duration = node.buffer.duration;
    const gain = routes.gain(node);
    const rate = speed(node);
    const describe = (offset) => ({
      duration,
      offset,
      rate,
      gain,
      loop: node.loop,
      muted: gain < 0.00001,
    });
    // A scheduled sound can begin AND finish between two animation frames.
    // Project both edges from AudioContext seconds onto the game clock.
    const first = state.stamp == null;
    if (first) {
      state.stamp = Math.max(state.created, at - (time - state.cursor) * 1000);
      state.position = position(node, state.position);
      state.rate = rate;
    }
    const available = node.loop ? Infinity : duration - state.position;
    const remaining = Math.min(state.remaining, available);
    const seconds = state.rate ? remaining / Math.abs(state.rate) : Infinity;
    const until = Math.min(state.stop, state.cursor + seconds);
    if (first && until > state.cursor && gain != null) voice.update(describe(state.position), state.stamp);
    const elapsed = Math.max(0, Math.min(time, until) - state.cursor);
    const played = elapsed * state.rate;
    state.position = position(node, state.position + played);
    state.remaining -= Math.abs(played);
    state.cursor += elapsed;
    state.stamp += elapsed * 1000;
    state.rate = rate;
    // A direct stop uses the game's instant, including after long loops where
    // the browser's audio clock may have drifted behind performance.now().
    if (time >= until && until === state.stop) return finish(state, at - (time - until) * 1000);
    if (ended || time >= until) return finish(state, Math.min(at, state.stamp));
    if (!running) state.stamp = null;
    if (!running || gain == null) voice.pause(at);
    else if (!first) voice.update(describe(state.position), at);
  }
  function sample(context) {
    for (const state of playing.values()) {
      if (!context || state.node.context === context) tick(state);
    }
  }

  const proto = window.AudioBufferSourceNode?.prototype;
  after(proto, 'start', (node, [when = 0, offset = 0, duration]) => {
    const context = node.context;
    if (!(context instanceof AudioContext) || playing.size >= 512) return;
    const begin = Math.max(context.currentTime, when);
    const state = {
      node,
      voice: watch(),
      created: now(),
      begin,
      cursor: begin,
      position: Number(offset),
      remaining: duration == null ? Infinity : Number(duration),
      stop: Infinity,
    };
    playing.set(node, state);
    if (!contexts.has(context)) {
      contexts.add(context);
      context.addEventListener('statechange', () => sample(context));
    }
    node.addEventListener(
      'ended',
      () => {
        if (playing.has(node)) tick(state, true);
      },
      { once: true },
    );
    tick(state);
  });
  after(proto, 'stop', (node, [when = 0]) => {
    const state = playing.get(node);
    if (!state) return;
    state.stop = Math.max(node.context.currentTime, when);
    tick(state);
  });

  return {
    sample,
    route: routes.route,
    reset() {
      for (const state of playing.values()) {
        state.stamp = null;
        state.created = now();
      }
    },
  };
}
