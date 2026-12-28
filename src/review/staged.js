import { readKey, transaction } from '../storage/database.js';
import { hashText } from '../collaboration/client.js';

// Drafts are private to this browser and project. They are never outbox
// entries. Use one key per draft so two tabs saving different notes coexist.
export function createStagedReviews({ toast, changed }) {
  const items = new Map();
  let prefix, ready, writes = Promise.resolve();
  const notify = () => changed([...items.values()].reverse());
  const inFlight = new Map();
  function select(scope) {
    const next = 'review.drafts.' + encodeURIComponent(scope) + '/';
    if (prefix === next) return;
    prefix = next;
    items.clear();
    notify();
    ready = writes.then(() => transaction(['settings'], 'readonly', (get) =>
      get('settings').getAll(IDBKeyRange.bound(next, next + '\uffff')),
    )).then((list) => {
      if (prefix !== next) return;
      for (const item of list.sort((a, b) => a.at.localeCompare(b.at))) items.set(item.id, item);
      notify();
    }).catch(() => toast('无法读取本机审批草稿，请检查浏览器存储权限。'));
  }
  async function save(item, remove = false, scope = prefix) {
    const id = scope + item.id;
    // Check the stored revision and update it in the same IndexedDB transaction.
    const next = { ...item, at: new Date().toISOString(), version: crypto.randomUUID() };
    let conflict = false;
    const task = writes.then(() => transaction(['settings'], 'readwrite', (get) => {
      const store = get('settings');
      const request = store.get(id);
      request.onsuccess = () => {
        if (request.result?.version !== item.version) {
          conflict = true;
          return;
        }
        if (remove) store.delete(id);
        else store.put(next, id);
      };
    }));
    writes = task.catch(() => {});
    await task;
    if (conflict) {
      const error = Error('草稿已在其他窗口更新或提交，请保留文字并重新打开。');
      error.code = 'DRAFT_CONFLICT';
      throw error;
    }
    if (scope === prefix) {
      items.delete(item.id);
      if (!remove) items.set(item.id, next);
      notify();
    }
    return next;
  }
  function stage(row, session, original, attachment) {
    const scope = prefix;
    const id = 'note/' + session.id + '/' + row.id;
    const task = Promise.all([hashText(original), attachment, ready]).then(async ([hash]) => {
      if (row.supersededBy != null) return;
      const data = { format: 'workbench-note', version: 1, hash, sessionId: session.id, row: structuredClone(row) };
      await save({ id, hash, name: session.source.name, data }, false, scope);
    }).finally(() => inFlight.delete(scope + id));
    inFlight.set(scope + id, task);
    return task;
  }
  return {
    select,
    save,
    stage,
    remove: (item) => save(item, true),
    list: () => [...items.values()].reverse(),
    async get(id) {
      const scope = prefix;
      await Promise.all([ready, writes, inFlight.get(scope + id)]);
      const item = await readKey('settings', scope + id).catch(() => items.get(id));
      if (prefix !== scope) throw Error('工程已切换，请重新打开草稿。');
      if (items.get(id)?.version !== item?.version) {
        if (item) items.set(id, item);
        else items.delete(id);
        notify();
      }
      return item;
    },
  };
}
