// A first Alt-click skips the foreground. Continue from the primary selection
// so moving to another point or editing the scene never reuses a stale stack.
export function pickLayerIndex(ids, selected, cycle, bottom) {
  if (ids.length < 2) return 0;
  if (cycle) return (Math.max(0, ids.indexOf(selected)) + 1) % ids.length;
  return bottom ? ids.length - 1 : 0;
}

// A layout group may span the entire viewport. Keep it accessible by Alt,
// but let a direct through pick stop on its lowest matching child.
export function hitContainers(ids, parentOf) {
  const containers = new Set();
  for (const id of ids) {
    let parent = parentOf(id);
    while (parent != null && !containers.has(parent)) {
      containers.add(parent);
      parent = parentOf(parent);
    }
  }
  return containers;
}
