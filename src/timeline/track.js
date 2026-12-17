// The trace contains boot, gaps and checkpoints that can only restore logic.
// The presentation track contains only states that can be displayed in-place.
export function nearestState(list, ms) {
  if (!list.length) return;
  let lo = 0,
    hi = list.length - 1;
  while (lo < hi) {
    const i = (lo + hi) >>> 1;
    if (list[i].ms < ms) lo = i + 1;
    else hi = i;
  }
  return lo && ms - list[lo - 1].ms < list[lo].ms - ms ? list[lo - 1] : list[lo];
}

export function createPresentationTrack(frames) {
  const local = [];
  const rejected = new Set();
  const usable = (f) => !f.stateOnly || (!!f.localState && !rejected.has(f.serial));
  function added(frame) {
    if (usable(frame)) local.push(frame);
  }
  function rebuild(reset = false) {
    if (reset) rejected.clear();
    local.length = 0;
    for (const frame of frames) added(frame);
  }
  function resolve(frame) {
    if (!frame || usable(frame) || !local.length) return frame;
    return nearestState(local, frame.ms);
  }
  return {
    added,
    rebuild,
    resolve,
    reject(frame) {
      rejected.add(frame.serial);
      rebuild();
    },
    get points() {
      return local.length ? local : frames;
    },
    get available() {
      return local.length > 0;
    },
    get rejected() {
      return rejected.size > 0;
    },
    usable,
  };
}
