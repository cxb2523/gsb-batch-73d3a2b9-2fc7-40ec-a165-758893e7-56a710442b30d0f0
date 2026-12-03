/**
 * Minimal in-memory IndexedDB double for the local thumbnail verification.
 * Implements just the surface used by src/utils/imageCache.ts:
 * indexedDB.open(name, version) with onupgradeneeded/onsuccess,
 * db.transaction(store, mode).objectStore(name).get/put/delete,
 * request.onsuccess/onerror and request.result.
 */

export const DB_NAME = 'lumina-image-cache';
export const STORE_NAME = 'images';

function makeRequest(exec) {
  const req = { result: undefined, error: null, onsuccess: null, onerror: null };
  queueMicrotask(() => {
    try {
      req.result = exec();
      if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
    } catch (err) {
      req.error = err;
      if (typeof req.onerror === 'function') req.onerror({ target: req });
    }
  });
  return req;
}

export function createFakeIndexedDB() {
  /** name -> { version: number, stores: Map<storeName, Map<key, row>> } */
  const databases = new Map();

  function getDB(name) {
    let db = databases.get(name);
    if (!db) {
      db = { version: 1, stores: new Map() };
      databases.set(name, db);
    }
    return db;
  }

  function createFakeDB(db) {
    return {
      version: db.version,
      close() {},
      createObjectStore(storeName) {
        if (!db.stores.has(storeName)) db.stores.set(storeName, new Map());
        return { name: storeName };
      },
      transaction(storeName) {
        const store = db.stores.get(storeName);
        if (!store) throw new Error(`FakeIndexedDB: unknown store ${storeName}`);
        return {
          objectStore(name) {
            const s = db.stores.get(name) ?? store;
            return {
              get(key) {
                return makeRequest(() => s.get(key) ?? undefined);
              },
              put(row) {
                return makeRequest(() => {
                  s.set(row.path, row);
                  return row;
                });
              },
              delete(key) {
                return makeRequest(() => {
                  s.delete(key);
                  return undefined;
                });
              },
            };
          },
        };
      },
    };
  }

  function open(name, version) {
    const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => {
      const existed = databases.has(name);
      const db = getDB(name);
      if (typeof version === 'number') db.version = version;
      const fakeDb = createFakeDB(db);
      req.result = fakeDb;
      if (!existed) {
        if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
      }
      if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
    });
    return req;
  }

  /** Test helper: direct access to the underlying object store. */
  function store(storeName = STORE_NAME) {
    const db = getDB(DB_NAME);
    if (!db.stores.has(storeName)) db.stores.set(storeName, new Map());
    return db.stores.get(storeName);
  }

  return { open, store, databases };
}
