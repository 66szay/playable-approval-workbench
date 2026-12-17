// Only the host uses this database. Library archives remain Blobs for lazy
// seeking. A transaction completes before the UI reports a successful change.
let connection;
function database() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open('playable-workbench-data-v1', 1);
      request.onupgradeneeded = () => {
        for (const name of ['settings', 'libraries', 'archives', 'changes'])
          request.result.createObjectStore(name);
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          connection = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(Error('请关闭较旧的工作台标签后再试'));
    });
    connection.catch(() => {
      connection = null;
    });
  }
  return connection;
}

export async function transaction(stores, mode, run) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error || Error('本机存储操作已中止'));
    try {
      result = run((name) => tx.objectStore(name));
    } catch (err) {
      try {
        tx.abort();
      } catch {}
      reject(err);
    }
  });
}
export const readKey = (store, key) => transaction([store], 'readonly', (get) => get(store).get(key));
export const readAll = (store) => transaction([store], 'readonly', (get) => get(store).getAll());
export const writeKey = (store, key, value) =>
  transaction([store], 'readwrite', (get) =>
    value === undefined ? get(store).delete(key) : get(store).put(value, key),
  );
