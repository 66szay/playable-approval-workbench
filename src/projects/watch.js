import { scan, importRows, buildFiles, buildOrder } from './import.js';
import { scriptUpdate } from './storage.js';

// Keep only file metadata between checks. Unchanged builds need no additional reads.
export function watchBuilds(c, dialog) {
  let owner,
    busy = false;
  const reset = (ref) => (owner = { ref, seen: new Map(), pending: new Map() });
  async function inspect(state, initial) {
    const { ref, seen, pending } = state;
    const roots = [ref.folder, ref.sourceFolder].filter(Boolean);
    const updates = [];
    const present = new Set();
    for (const [index, root] of roots.entries()) {
      let files;
      try {
        files = await buildFiles(root, ref.folder);
      } catch (e) {
        c.state('无法扫描 ' + root.name + '，请在工程设置中重新关联 · ' + e.message, true);
        continue;
      }
      const changed = [];
      for (const file of files) {
        const path = file.webkitRelativePath;
        const key = index + '/' + path;
        const stamp = file.size + '-' + file.lastModified;
        present.add(key);
        if (seen.get(key) === stamp) {
          pending.delete(key);
          continue;
        }
        // Wait for two matching observations while a build tool may still be writing.
        if (!initial && pending.get(key) !== stamp) {
          pending.set(key, stamp);
          continue;
        }
        changed.push(file);
        updates.push([key, stamp]);
      }
      if (changed.length) {
        const times = new Map(
          changed.map((f) => [f.webkitRelativePath.slice(root.name.length + 1), f.lastModified]),
        );
        const starter =
          root === ref.folder && (!ref.doc.current || ref.doc.versions[0]?.kind === 'starter')
            ? window.reviewPackage.blank
            : null;
        const result = await scan(changed, undefined, starter);
        for (const row of result.files) {
          if (row.kind !== '可试玩') continue;
          row.modified = Math.max(...row.paths.map((p) => times.get(p.split('!')[0]) || 0));
          row.directory = root.name;
          row.engine = result.engine;
          state.rows.push(row);
        }
      }
    }
    for (const map of [seen, pending]) for (const key of map.keys()) if (!present.has(key)) map.delete(key);
    return updates;
  }

  async function check(state, initial = false) {
    const { ref } = state;
    if (!ref?.folder || ref.doc.archived) return;
    state.rows = [];
    const updates = await inspect(state, initial);
    if (owner !== state) return;
    const before = ref.stamp;
    const external = !initial && (await scriptUpdate(ref, state.manifest));
    if (!initial && !external.doc) state.manifest = external.stamp;
    if (!updates.length && !external.doc && (!ref.gitSession?.active() || ref.doc.gitDisabled)) return;
    const accept = () => {
      for (const [key, stamp] of updates) {
        state.seen.set(key, stamp);
        state.pending.delete(key);
      }
    };
    const apply = async () => {
      if (owner !== state || ref !== c.ref || (!initial && blocked())) return;
      if (before !== ref.stamp) return;
      // An unpaused game can be halfway through a review. Follow only the
      // first build replacing an untouched starter or an empty preview.
      const firstBuild = !c.bound || c.host.projects.starter;
      const prior = ref.doc.current;
      if (external.doc) {
        ref.doc = external.doc;
        ref.stamp = external.digest;
        state.manifest = external.stamp;
        c.refresh();
      }
      // Reconcile committed entry changes first, including all the builds
      // made while this page was closed. The file scan only sees the last one.
      if (ref.gitSession?.active() && !ref.doc.gitDisabled) await c.syncGit();
      const known = new Set(ref.doc.versions.flatMap((v) => v.packages.map((p) => p.sha256)));
      for (const hash of ref.ignoredBuilds || []) known.add(hash);
      const unique = new Map();
      for (const row of state.rows) {
        const prior = unique.get(row.sha256);
        if (!known.has(row.sha256) && (!prior || prior.modified < row.modified)) unique.set(row.sha256, row);
      }
      const rows = [...unique.values()];
      rows.sort(buildOrder);
      if (rows.length && initial && ref.pairing && !ref.doc.gitDisabled) return;
      // Never finalize a note, close a dialog or reset a timeline just to
      // register a build. The normal edit queue keeps saving to c.bound.
      if (rows.length) {
        await c.change(async (doc, blobs) => {
          for (const row of rows) {
            if (doc.engine === 'auto') doc.engine = row.engine;
            const note = ref.agentNotes?.get(row.sha256);
            await importRows(
              doc,
              [row],
              {
                focus: row.sha256,
                source: '自动检测 · ' + row.directory + '/' + row.paths[0],
                kind: 'detected',
                note,
                author: note ? 'Agent' : '',
              },
              blobs,
            );
          }
        });
      }
      accept();
      const target = ref.doc.current;
      if (initial || !target || prior === target || target === c.bound) return;
      if (dialog.open && c.page === 'versions') c.redraw(true);
      const canOpen = () =>
        firstBuild &&
        !blocked() &&
        !document.querySelector('dialog[open], #pkg-approval[data-pending], #note-text:focus, #brush-layer:not([hidden])') &&
        !document.getElementById('note-text').value &&
        !c.api.reviewBusy();
      if (canOpen()) await c.editing.launch(target, canOpen);
      if (target === c.bound) c.notice('已自动打开 ' + c.host.current().name);
      else c.notice('新版本已登记，当前试玩保持不变。可在顶部点击「打开新版」。');
    };
    if (initial) await apply();
    else await c.run(apply, true);
  }
  const blocked = () =>
    (dialog.open && c.page !== 'versions') ||
    document.hidden ||
    c.host.packageBusy ||
    c.host.multiple ||
    c.unsaved ||
    c.host.current()?.workspace.pending();
  async function tick() {
    if (!owner?.ref || busy || c.busy || blocked()) return;
    busy = true;
    try {
      await check(owner);
    } catch (e) {
      c.state('自动检查失败 · ' + e.message, true);
    } finally {
      busy = false;
    }
  }
  setInterval(tick, 2500);
  window.addEventListener('focus', tick);
  document.addEventListener('visibilitychange', tick);
  return async (ref) => check(reset(ref), true);
}
