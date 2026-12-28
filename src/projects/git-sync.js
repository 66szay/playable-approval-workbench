import { commit } from './storage.js';
import { addVersion, putContent } from './model.js';
import { basename, detectEngine } from './import.js';

// Only entry changes become playable versions. Ordinary commits live in the
// Git log, outside the manifest's package, delivery and review identifiers.
async function importCommits(c, ref, session, history) {
  const { commits, entry } = history;
  const linked = new Set(ref.doc.versions.map((v) => v.gitCommit).filter(Boolean));
  const known = new Set(ref.git?.commits?.map((item) => item.hash));
  const anchor = commits.findIndex((item) => linked.has(item.hash) || known.has(item.hash));
  const candidates = commits.filter((item, i) =>
    item.entryBlob && i > anchor && !linked.has(item.hash) && !known.has(item.hash));
  if (!candidates.length || ref.doc.archived) return;
  // On adoption, compare the most recent prior entry with existing originals.
  // Do not silently turn a repository's entire pre-workbench history into builds.
  const cutoff = anchor < 0 ? candidates.findLastIndex((item) =>
    Date.parse(item.at) < Date.parse(ref.doc.createdAt)) : -1;
  const doc = structuredClone(ref.doc), blobs = new Map();
  const parents = new Map(commits.map((item) => [item.hash, item.parent]));
  const versions = new Map(doc.versions.filter((v) => v.gitCommit).map((v) => [v.gitCommit, v]));
  let changed = false;
  for (const item of candidates.slice(Math.max(0, cutoff))) {
    let file;
    try {
      file = await session.request('-preview', { hash: item.hash });
      if (!session.active()) return;
    } catch (error) {
      if (error.code === 'GIT_NO_PREVIEW') continue;
      throw error;
    }
    const content = await putContent(blobs, new Uint8Array(await file.arrayBuffer()));
    if (ref.ignoredBuilds?.includes(content.sha256)) continue;
    const original = doc.versions.findLast((v) => !v.gitCommit &&
      v.packages.some((p) => p.sha256 === content.sha256));
    if (original) {
      original.gitCommit = item.hash;
      versions.set(item.hash, original);
    } else {
      if (doc.engine === 'auto') doc.engine = detectEngine(await file.text());
      // A reviewer can be playing an older package. Follow Git ancestry
      // through intermediate code-only commits instead of parenting to it.
      let ancestor = item.parent;
      while (ancestor && !versions.has(ancestor)) ancestor = parents.get(ancestor);
      const parent = versions.get(ancestor);
      const version = addVersion(doc, {
        title: item.title.slice(0, 120).trim() || '更新预览包',
        kind: 'git', source: 'Git · ' + entry, parentId: parent?.id, unknown: !parent && !!item.parent,
      }, [{ ...content, name: basename(entry), paths: [entry] }]);
      version.gitCommit = item.hash;
      version.at = item.at;
      versions.set(item.hash, version);
    }
    changed = true;
  }
  if (changed && session.active()) {
    await commit(ref, doc, blobs);
    c.refresh();
  }
}

export function gitSync(c) {
  async function refresh(force = false, initialize = false) {
    const ref = c.ref;
    const session = ref?.gitSession;
    if (!session?.active() || ref.doc.gitDisabled) return;
    const old = ref.git;
    try {
      const init = !ref.doc.archived && (initialize || !!session.initialIds);
      // Only script registrations made during this live connection may be
      // linked. Reopening, resuming or unpausing never submits older versions.
      const linkIds = init ? session.initialIds || [] :
        ref.doc.versions.slice(session.firstVersion).filter((v) => v.kind === 'script' && !v.gitCommit).map((v) => v.id);
      let history = await session.request('', { head: force ? '' : old?.head });
      if (!session.active()) return;
      if (init || (!ref.doc.archived && history.repository && linkIds.length)) {
        await commit(ref, structuredClone(ref.doc), new Map(), null, { init, linkIds });
        session.initialIds = null;
        c.refresh();
        if (!session.active()) return;
        history = await session.request('', {});
        if (!session.active()) return;
      }
      session.firstVersion = Math.max(session.firstVersion, ref.doc.versions.length);
      if (!history.commits) history.commits = old?.commits || [];
      if (!force && !init && old && !old.error && history.head === old.head &&
          history.repository === old.repository && history.branch === old.branch) return;
      if (history.repository) await importCommits(c, ref, session, history);
      if (!session.active()) return;
      ref.git = history;
      if (old?.error) c.refresh();
      c.refreshGitUI();
    } catch (error) {
      if (!session.active()) return;
      ref.git = { ...old, error: error.message };
      c.state('Git · ' + error.message, true);
      if (force || old?.error !== error.message) c.refreshGitUI();
      if (force) throw error;
    }
  }
  return refresh;
}
