import { readKey, writeKey } from '../storage/database.js';
import { desktop, hashText } from './client.js';

export function createSync({ client, capture, current, notice, refresh }) {
  let previous = null,
    revision = 0,
    accepted = -1,
    dirty = false,
    sequence = Promise.resolve(),
    timer;
  let projectId,
    exporter,
    queue = [],
    outboxTask = Promise.resolve(),
    retry,
    localOnly = false;
  let lastSource,
    lastSourceHash,
    heldSource,
    detached = false,
    switchingProject = false;
  function changeProject() {
    detach();
    switchingProject = true;
    heldSource = current();
  }
  function canQueue() {
    return !switchingProject && !held() && (client.paired || (desktop && !!projectId));
  }
  function detach() {
    detached = true;
    revision++;
    clearTimeout(timer);
    clearTimeout(retry);
  }
  function held() {
    if (heldSource && heldSource !== current()) heldSource = null;
    return !!heldSource;
  }

  const storage = () => 'collab.outbox.' + projectId;
  async function persist() {
    try {
      await writeKey('settings', storage(), queue);
    } catch {
      localOnly = true;
      notice('浏览器无法保存待同步队列，请保留本机导出的 JSON。');
    }
  }
  async function drain() {
    if (!projectId || !client.online || detached) {
      if (desktop && projectId && queue.length && !switchingProject)
        notice('协同服务已停，' + queue.length + ' 条记录已暂存，重连原开发目录后同步。', true);
      return;
    }
    while (queue.length) {
      try {
        await client.request('report', queue[0]);
      } catch (e) {
        if (e.status === 400 || e.status === 409 || e.status === 413) {
          // A malformed/oversized record must not block all later approvals.
          const rejected = queue.shift();
          await writeKey('settings', storage() + '.rejected', rejected).catch(() => {});
          await persist();
          notice('这条记录未被接收，请保留导出的 JSON · ' + e.message, true);
          continue;
        }
        if (detached) return;
        notice('有 ' + queue.length + ' 条记录等待同步 · ' + e.message);
        clearTimeout(retry);
        retry = setTimeout(() => addToOutbox(), 5000);
        return;
      }
      queue.shift();
      await persist();
    }
    refresh();
  }
  function addToOutbox(data) {
    const flush = async () => {
      if (!projectId) {
        if (data) queue.push(data);
        return;
      }
      if (!localOnly) {
        try {
          queue = (await readKey('settings', storage())) || [];
        } catch {
          localOnly = true;
        }
      }
      if (data) {
        queue.push(data);
        await persist();
      }
      await drain();
    };
    outboxTask = outboxTask
      .catch(() => {})
      .then(() =>
        navigator.locks?.request && projectId ? navigator.locks.request(storage(), flush) : flush(),
      )
      .catch((error) => notice(error.message));
    return outboxTask;
  }
  function report(data) {
    if (!canQueue()) return;
    addToOutbox(structuredClone(data));
  }
  function record(row, session) {
    if (!canQueue() || !['annotation', 'historyProposal', 'rewind'].includes(row.kind)) return;
    const original = capture.original();
    if (!original) return;
    const copy = structuredClone(row);
    const sessionId = session.id;
    const target = projectId;
    // A note can be queued before the browser's session fingerprint resolves.
    if (original !== lastSource) {
      lastSource = original;
      lastSourceHash = hashText(original);
    }
    lastSourceHash
      .then(
        (hash) =>
          target === projectId &&
          report({ format: 'workbench-note', version: 1, hash, sessionId, row: copy }),
      )
      .catch((e) => notice(e.message));
  }
  function serialize(task) {
    const result = sequence.then(task, task);
    sequence = result.catch(() => {});
    return result;
  }
  function changed() {
    revision++;
    if (!client.online || detached || held()) return;
    if (previous && !dirty) {
      dirty = true;
      serialize(async () => {
        if (previous) await client.request('dirty', { previous });
      }).catch((e) => notice(e.message));
    }
    schedule();
  }
  function schedule() {
    clearTimeout(timer);
    if (client.online && !detached && !held())
      timer = setTimeout(() => {
        if (capture.busy) return schedule();
        sync().catch((e) => notice(e.message));
      }, 350);
  }
  function sync(force = false) {
    clearTimeout(timer);
    return serialize(async () => {
      if (!client.online || detached) throw Error('请重新连接本地协同服务');
      if (held()) throw Error('已切换开发目录，请打开新工程入口或先点击「同步」确认使用当前预览。');
      if (!current()?.ready) {
        if (current()) throw Error('请等待试玩加载完成');
        return null;
      }
      if (!force && accepted === revision && !dirty) return previous;
      const marker = revision;
      const { entries, baseIndex, params, changes } = await capture.snapshot();
      if (marker !== revision) throw Error('工作副本已改变，正在重新同步');
      const blobs = new Map(),
        items = [];
      for (const { name, html, originalHTML } of entries) {
        const hash = await hashText(originalHTML);
        const working = html === originalHTML ? hash : await hashText(html);
        blobs.set(hash, originalHTML);
        blobs.set(working, html);
        items.push({ name, hash, working });
      }
      const { hashes } = await client.request('missing', { hashes: [...blobs.keys()] });
      for (const hash of hashes) {
        if (marker !== revision) throw Error('包体已变化，正在重新同步');
        await client.request('blob/' + hash, new Blob([blobs.get(hash)]));
      }
      if (marker !== revision) throw Error('导出参数已变化，正在重新同步');
      const data = await client.request('snapshot', {
        edition: window.reviewPackage.edition,
        previous,
        exporterSha256: exporter,
        entries: items,
        baseIndex,
        params: { descriptors: params.descriptors, values: params.values },
        changes,
      });
      previous = data.id;
      if (marker !== revision) {
        dirty = true;
        await client.request('dirty', { previous });
        throw Error('同步期间试玩有变化，请稍后重试');
      }
      dirty = false;
      accepted = marker;
      refresh();
      return previous;
    });
  }
  async function bind(state) {
    if (projectId && state.project.id !== projectId && detached) {
      await Promise.all([sequence, outboxTask]);
      projectId = state.project.id;
      heldSource = current();
      localOnly = false;
      queue = [];
      lastSource = lastSourceHash = null;
      dirty = false;
      accepted = -1;
      if (heldSource) notice('已切换开发目录。当前预览尚未关联，请打开新入口或点击「同步」。', true);
    }
    detached = false;
    switchingProject = false;
    if (!projectId) {
      projectId = state.project.id;
      for (const held of queue.splice(0)) addToOutbox(held);
    }
    if (state.project.id !== projectId) throw Error('工程已切换，请重新配对');
    exporter = state.exporters[window.reviewPackage.edition];
    previous = state.snapshot?.id || null;
    addToOutbox();
    if (current()?.ready) {
      accepted = -1;
      schedule();
    }
  }
  function clear() {
    clearTimeout(timer);
    revision++;
    lastSource = lastSourceHash = null;
    if (!client.online || detached || heldSource) {
      heldSource = null;
      return;
    }
    serialize(async () => {
      if (previous) await client.request('clear', { previous });
      previous = null;
      dirty = false;
      accepted = -1;
      refresh();
    }).catch((e) => notice(e.message));
  }
  async function resync(state) {
    if (held() && !confirm('确认把当前预览同步到「' + state.project.name + '」？'))
      throw Error('尚未关联当前预览');
    heldSource = null;
    notice('');
    previous = state.snapshot?.id || null;
    return sync(true);
  }
  return {
    sync,
    bind,
    detach,
    changeProject,
    get held() {
      return held();
    },
    changed,
    schedule,
    clear,
    report,
    record,
    resync,
    get previous() {
      return previous;
    },
    get pending() {
      return queue.length;
    },
    get dirty() {
      return dirty || accepted !== revision;
    },
  };
}
