import { readAll, readKey, writeKey, transaction } from '../storage/database.js';
import { libraryFromZip, makeLibrary, pack, subset, newID } from './manifest.js';
import { seedSource, independentArchive } from './zip.js';

const seedKey = 'embedded',
  activeKey = 'active-library:';
const emptyChanges = () => ({ hidden: [], selected: [], overrides: {}, groups: [] });
const count = (lib) => ({
  name: lib.doc.name,
  files: lib.doc.files.length,
  entries: lib.doc.entries.length,
  bytes: lib.total,
});
function editsFor(lib, changes) {
  const hidden = new Set(changes.hidden);
  const entries = [...lib.doc.entries, ...changes.groups].map((e) =>
    Object.hasOwn(changes.overrides, e.id) ? { ...e, ...changes.overrides[e.id] } : e,
  );
  const merged = makeLibrary({ ...lib.doc, entries }, lib.read, lib.original);
  merged.order = lib.order;
  const selected = new Set(
    changes.selected.filter((id) => merged.entries.has(id) && !merged.restricted.has(id) && !hidden.has(id)),
  );
  return { ...merged, hidden, selected, changes };
}

export function repository(onTemporary = () => {}) {
  const seed = document.getElementById('kb-seed');
  const scope = seed?.dataset.signature || 'standard';
  const embeddedKey = seedKey + ':' + scope;
  const hiddenKey = 'hide:' + scope;
  let seedLib,
    hiddenSeed = false,
    active,
    source,
    storage = true;
  const metadata = new Map(),
    memory = new Map(),
    changes = new Map();
  let saveTail = Promise.resolve();
  async function list() {
    if (seed && !seedLib) seedLib = await libraryFromZip(seedSource(seed));
    try {
      for (const record of await readAll('libraries')) metadata.set(record.key, record);
      if (seed) hiddenSeed = !!(await readKey('settings', hiddenKey));
      active = await readKey('settings', activeKey + scope);
    } catch {
      storage = false;
    }
    return all();
  }
  function all() {
    const rows = [...metadata.values()].sort((a, b) => b.savedAt - a.savedAt);
    if (seedLib && !hiddenSeed)
      rows.unshift({ key: embeddedKey, embedded: true, id: seedLib.doc.id, ...count(seedLib) });
    return rows;
  }
  async function open(id) {
    await saveTail;
    const key = all().find((v) => v.key === id)?.key || all()[0]?.key;
    if (!key) {
      active = source = null;
      return null;
    }
    const data =
      key === embeddedKey
        ? seedLib
        : await libraryFromZip(memory.get(key) || (await readKey('archives', key)));
    let update = changes.get(key);
    if (storage) {
      try {
        update ||= await readKey('changes', key);
        await writeKey('settings', activeKey + scope, key);
      } catch {
        storage = false;
      }
    }
    active = key;
    source = data;
    return editsFor(data, update || emptyChanges());
  }
  function persist(lib) {
    const key = active;
    const change = { ...lib.changes, hidden: [...lib.hidden], selected: [...lib.selected] };
    changes.set(key, change);
    // Metadata and ZIP data are not duplicated when an item is selected.
    saveTail = saveTail.then(async () => {
      if (storage)
        try {
          await writeKey('changes', key, change);
        } catch {
          storage = false;
          onTemporary();
        }
    });
    return saveTail;
  }
  async function commit(lib, blob, recordKey = newID(), local = emptyChanges()) {
    await saveTail;
    const merged = editsFor(lib, local);
    const meta = {
      key: recordKey,
      id: lib.doc.id,
      ...count(lib),
      savedAt: Date.now(),
      engine: lib.doc.engine,
    };
    if (storage) {
      try {
        await transaction(['libraries', 'archives', 'changes', 'settings'], 'readwrite', (get) => {
          get('archives').put(blob, recordKey);
          get('libraries').put(meta, recordKey);
          get('changes').put(local, recordKey);
          get('settings').put(recordKey, activeKey + scope);
        });
      } catch (error) {
        // Never overwrite a persistent record with a session-only replacement.
        if (metadata.has(recordKey)) throw Error('原库未变。存储不足或当前浏览器拒绝写入。');
        meta.temporary = true;
        memory.set(recordKey, blob);
      }
    } else {
      if (metadata.has(recordKey) && !metadata.get(recordKey).temporary)
        throw Error('存储不可用，原库未变。请另存为项目副本。');
      meta.temporary = true;
      memory.set(recordKey, blob);
    }
    if (!meta.temporary) memory.delete(recordKey);
    metadata.set(recordKey, meta);
    active = recordKey;
    source = lib;
    changes.set(active, local);
    return merged;
  }
  async function importPack(blob, progress) {
    if (blob instanceof File) blob = await independentArchive(blob, progress);
    const lib = await libraryFromZip(blob, progress);
    const prior = all().find((row) => row.id === lib.doc.id && !row.embedded);
    if (
      prior &&
      !confirm(
        '本机已存在同一标识的知识库「' + prior.name + '」。替换该副本及其本机编辑？原始 ZIP 保持不变。',
      )
    )
      return;
    return commit(lib, blob, prior?.key);
  }
  async function fromData(doc, read, progress) {
    const blob = await pack(doc, read, progress);
    return commit(await libraryFromZip(blob), blob);
  }
  async function append(lib, project, progress) {
    if (active === embeddedKey) throw Error('随附库需要先创建独立副本');
    const prev = source.doc,
      next = project.doc;
    const data = {
      ...prev,
      projects: [...prev.projects, ...next.projects],
      files: [...prev.files, ...next.files],
      entries: [...prev.entries, ...next.entries],
    };
    const read = (sha) => (project.hashes.has(sha) ? project.read(sha) : source.read(sha));
    const local = { ...lib.changes, selected: [...lib.selected], hidden: [...lib.hidden] };
    const blob = await pack(data, read, progress);
    return commit(await libraryFromZip(blob), blob, active, local);
  }
  async function remove(key) {
    await saveTail;
    if (key === embeddedKey) {
      if (storage) await writeKey('settings', hiddenKey, true);
      hiddenSeed = true;
    } else {
      if (!metadata.get(key)?.temporary)
        await transaction(['libraries', 'archives', 'changes'], 'readwrite', (get) => {
          for (const store of ['libraries', 'archives', 'changes']) get(store).delete(key);
        });
      memory.delete(key);
      metadata.delete(key);
      changes.delete(key);
    }
    return open(active === key ? null : active);
  }
  async function restoreSeed() {
    if (storage) await writeKey('settings', hiddenKey, false);
    hiddenSeed = false;
    return open(embeddedKey);
  }
  async function share(lib, progress) {
    const modified =
      lib.hidden.size || Object.keys(lib.changes.overrides).length || lib.changes.groups.length;
    if (!modified && lib.original instanceof Blob) return lib.original;
    if (!modified && lib.original?.blob) return lib.original.blob(progress);
    const doc = modified
      ? subset(
          lib,
          [...lib.entries.keys()].filter((k) => !lib.hidden.has(k)),
          {
            whole: true,
            id: lib.doc.id,
            name: lib.doc.name,
            hidden: lib.hidden,
          },
        )
      : lib.doc;
    if (lib.doc.workflow) doc.workflow = lib.doc.workflow;
    if (lib.doc.analysis) doc.analysis = lib.doc.analysis;
    return pack(doc, lib.read, progress);
  }
  function update(lib, change) {
    const config = structuredClone(lib.changes);
    config.selected = [...lib.selected];
    config.hidden = [...lib.hidden];
    change(config);
    const result = editsFor(source, config);
    persist(result);
    return result;
  }
  return {
    list,
    open,
    all,
    importPack,
    fromData,
    append,
    remove,
    restoreSeed,
    share,
    persist,
    update,
    get embedded() {
      return active === embeddedKey;
    },
    get seedHidden() {
      return hiddenSeed;
    },
    get active() {
      return active;
    },
    get last() {
      return active;
    },
    get temporary() {
      return !storage || !!metadata.get(active)?.temporary;
    },
    get startOpen() {
      return seed?.dataset.open === '1';
    },
  };
}
