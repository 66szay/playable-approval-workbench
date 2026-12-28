// Only the first recorded Cocos tick runs here, in the replacement iframe.
// Components can dispatch Image.decode() from start(). Keep their own Promise
// and native timing, but don't fast-forward past the initial asynchronous work.
export function captureLaunchDecodes(tick, proto = globalThis.HTMLImageElement?.prototype) {
  const descriptor = proto && Object.getOwnPropertyDescriptor(proto, 'decode');
  if (!descriptor?.writable || typeof descriptor.value !== 'function') {
    tick();
    return;
  }
  const pending = new Set();
  function decode(...args) {
    const result = Reflect.apply(descriptor.value, this, args);
    pending.add(result);
    return result;
  }
  Object.defineProperty(proto, 'decode', { ...descriptor, value: decode });
  try {
    tick();
  } finally {
    if (proto.decode === decode) Object.defineProperty(proto, 'decode', descriptor);
  }
  if (pending.size) return Promise.allSettled(pending);
}
