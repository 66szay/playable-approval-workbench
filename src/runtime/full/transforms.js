// Validate the whole group before writing. A rejection from any single target
// rolls back earlier targets and triggers one redraw after the batch.
export function applyTransforms(adapter, entries, { groups, validVector }) {
  const prepared = entries.map(({ id, ...changes }) => {
    const node = adapter.inspect(id);
    if (!node || !groups.every((key) => validVector(node[key]))) throw Error('选区中有对象无法编辑局部变换');
    const keys = Object.keys(changes);
    if (!keys.length || !keys.every((key) => groups.includes(key) && validVector(changes[key])))
      throw Error('变换参数无效');
    return { id, changes, before: Object.fromEntries(keys.map((key) => [key, node[key].slice()])) };
  });
  const applied = [];
  try {
    for (const item of prepared) {
      applied.push(item);
      adapter.transform(item.id, item.changes, true);
      const result = adapter.inspect(item.id);
      const differs = (a, b) => a.some((v, i) => Math.abs(v - b[i]) > 1e-6);
      if (
        !result ||
        Object.keys(item.changes).some(
          (key) =>
            !validVector(result[key]) ||
            (differs(item.changes[key], item.before[key]) && !differs(result[key], item.before[key])),
        )
      ) {
        throw Error('选区中的对象未接受变换');
      }
    }
  } catch (error) {
    for (const item of applied.reverse()) {
      try {
        adapter.transform(item.id, item.before, true);
      } catch {
        /* Continue restoring other objects. */
      }
    }
    throw error;
  } finally {
    adapter.redraw?.();
  }
}

export function applyTransform(adapter, request, { groups, validVector }) {
  if (
    !groups.some((key) => key in request) ||
    groups.some((key) => key in request && !validVector(request[key]))
  )
    throw Error('变换参数须为三个有限数值');
  if (!adapter.inspect(request.id)) throw Error('找不到要修改的对象');
  const changes = Object.fromEntries(
    groups.filter((key) => key in request).map((key) => [key, request[key]]),
  );
  adapter.transform(request.id, changes, false);
}
