function keyToken(key) { return JSON.stringify(key); }
function primaryKey(row, keyPath) { return Array.isArray(keyPath) ? keyPath.map(part => row[part]) : row[keyPath]; }
function compare(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const order = compare(a[i], b[i]); if (order) return order; }
    return a.length - b.length;
  }
  return a === b ? 0 : a < b ? -1 : 1;
}
export const IDBKeyRange = {
  bound(lower, upper, lowerOpen = false, upperOpen = false) { return { lower, upper, lowerOpen, upperOpen }; },
  upperBound(upper, upperOpen = false) { return { upper, upperOpen }; },
  only(value) { return { lower: value, upper: value }; }
};
function matches(key, query) {
  if (query === undefined || query === null) return true;
  if (typeof query !== "object" || Array.isArray(query)) return compare(key, query) === 0;
  return (query.lower === undefined || compare(key, query.lower) >= (query.lowerOpen ? 1 : 0)) &&
    (query.upper === undefined || compare(key, query.upper) <= (query.upperOpen ? -1 : 0));
}

export function createIndexedDBHarness({ beforeTransaction = null } = {}) {
  const databases = new Map();
  const clone = (value) => value === undefined ? undefined : structuredClone(value);
  const api = {
    deleteDatabase(name) {
      const request = {};
      queueMicrotask(() => { databases.delete(name); request.result = undefined; request.onsuccess?.(); });
      return request;
    },
    open(name, version) {
      const request = {};
      queueMicrotask(() => {
        let db = databases.get(name);
        const oldVersion = db?.version ?? 0;
        const upgrade = !db || version > db.version;
        if (!db) { db = { name, version: 0, stores: new Map(), writeQueue: Promise.resolve() }; databases.set(name, db); }
        if (version < oldVersion) { request.error = new Error("VersionError"); request.onerror?.(); return; }
        if (upgrade) {
          const previous = structuredClone(db.stores);
          db.version = version;
          request.result = makeDb(db);
          request.transaction = { db, objectStore(name) {
            const store = db.stores.get(name);
            if (!store) throw new Error(`missing object store ${name}`);
            return makeStoreFactory(store, null, null, true);
          } };
          try { request.onupgradeneeded?.({ oldVersion, newVersion: version }); }
          catch (error) { db.stores = previous; db.version = oldVersion; request.error = error; request.onerror?.(); return; }
        } else request.result = makeDb(db);
        request.onsuccess?.();
      });
      return request;
    }
  };
  function makeDb(state) {
    return {
      get objectStoreNames() {
        const names = [...state.stores.keys()];
        return { contains: (name) => names.includes(name), [Symbol.iterator]: () => names[Symbol.iterator]() };
      },
      get version() { return state.version; },
      deleteObjectStore(name) { state.stores.delete(name); },
      createObjectStore(name, options = {}) {
        const store = { name, keyPath: options.keyPath ?? null, indexes: new Map(), rows: new Map() };
        state.stores.set(name, store);
        return makeStoreFactory(store, null, null, true);
      },
      transaction(names, mode = "readonly") {
        const stores = Array.isArray(names) ? names : [names];
        const gate = beforeTransaction?.({ database: state.name, mode, stores });
        return makeTransaction(state, stores, mode, gate);
      },
      close() {}
    };
  }
  function makeStoreFactory(store, tx, working, upgrade = false) {
    const rows = working ?? store.rows;
    const request = (execute) => {
      const req = { result: undefined, error: null, onsuccess: null, onerror: null };
      if (tx && !upgrade) tx.queueRequest(req, execute);
      else queueMicrotask(() => runRequest(req, execute));
      return req;
    };
    const keyForIndex = (row, path) => path.length === 1 ? row[path[0]] : path.map((part) => row[part]);
    const indexedRows = (indexName, query) => {
      const index = store.indexes.get(indexName);
      if (!index) throw new Error(`missing index ${indexName}`);
      return [...rows.values()].filter((row) => matches(keyForIndex(row, index.keyPath), query))
        .sort((a, b) => compare(keyForIndex(a, index.keyPath), keyForIndex(b, index.keyPath)) || compare(primaryKey(a, store.keyPath), primaryKey(b, store.keyPath)));
    };
    const openCursor = (indexName, query, direction = "next") => {
      let list, position = 0;
      const req = { result: undefined, error: null };
      const step = () => {
        list ??= indexName ? indexedRows(indexName, query) : [...rows.values()].filter(row => matches(primaryKey(row, store.keyPath), query)).sort((a, b) => compare(primaryKey(a, store.keyPath), primaryKey(b, store.keyPath)));
        if (position === 0 && direction === "prev") list.reverse();
        const row = list[position++];
        if (!row) return null;
        const primaryKeyValue = primaryKey(row, store.keyPath);
        return { value: clone(row), primaryKey: primaryKeyValue, key: indexName ? keyForIndex(row, store.indexes.get(indexName).keyPath) : primaryKeyValue,
          continue() { enqueue(); },
          delete() { return request(() => rows.delete(keyToken(primaryKeyValue))); },
          update(value) { return request(() => rows.set(keyToken(primaryKeyValue), clone(value))); } };
      };
      const enqueue = () => {
        if (tx && !upgrade) tx.queueRequest(req, step);
        else queueMicrotask(() => runRequest(req, step));
      };
      enqueue();
      return req;
    };
    return {
      indexNames: { contains: (name) => store.indexes.has(name) },
      createIndex(name, keyPath, options = {}) { store.indexes.set(name, { keyPath: Array.isArray(keyPath) ? keyPath : [keyPath], unique: options.unique === true }); return this; },
      index(name) { return { getAll: (query) => request(() => clone(indexedRows(name, query))), openCursor: (query, direction) => openCursor(name, query, direction), count: (query) => request(() => indexedRows(name, query).length) }; },
      openCursor: (query, direction) => openCursor(null, query, direction),
      count(query) { return request(() => [...rows.values()].filter(row => matches(primaryKey(row, store.keyPath), query)).length); },
      get(key) { return request(() => clone(rows.get(keyToken(key)))); },
      getAll(query) { return request(() => clone([...rows.values()].filter(row => matches(primaryKey(row, store.keyPath), query)))); },
      put(value) {
        if (!upgrade && tx?.mode !== "readwrite") throw new Error("readonly transaction");
        const copy = clone(value);
        const key = store.keyPath ? primaryKey(copy, store.keyPath) : copy.id;
        return request(() => { rows.set(keyToken(key), copy); return key; });
      },
      delete(key) {
        if (!upgrade && tx?.mode !== "readwrite") throw new Error("readonly transaction");
        return request(() => { rows.delete(keyToken(key)); return undefined; });
      },
      clear() {
        if (!upgrade && tx?.mode !== "readwrite") throw new Error("readonly transaction");
        return request(() => { rows.clear(); return undefined; });
      }
    };
  }
  function runRequest(request, execute, tx = null) {
    try { request.result = execute(); }
    catch (error) { request.error = error; request.onerror?.(); if (tx) tx.abort(); return; }
    try { request.onsuccess?.(); }
    catch (error) { request.error = error; if (tx) tx.abort(); else request.onerror?.(); }
  }
  function makeTransaction(db, names, mode, gate) {
    let completeHandler = null, abortHandler = null, errorHandler = null;
    let requestCount = 0, started = false, finished = false, completionScheduled = false, pumping = false;
    let working = new Map(), active = false;
    const pending = [];
    const tx = {
      mode, error: null, aborted: false,
      get oncomplete() { return completeHandler; },
      set oncomplete(callback) { completeHandler = callback; if (finished && !tx.aborted) callback?.(); },
      get onabort() { return abortHandler; },
      set onabort(callback) { abortHandler = callback; if (finished && tx.aborted) callback?.(); },
      get onerror() { return errorHandler; },
      set onerror(callback) { errorHandler = callback; }
    };
    for (const name of names) working.set(name, new Map());
    const snapshot = () => {
      if (!working) working = new Map();
      for (const name of names) {
        const store = db.stores.get(name);
        if (!store) throw new Error(`missing object store ${name}`);
        let rows = working.get(name);
        if (!rows) { rows = new Map(); working.set(name, rows); }
        rows.clear();
        for (const [key, row] of store.rows) rows.set(key, clone(row));
      }
    };
    const maybeComplete = () => {
      if (completionScheduled || finished || tx.aborted || !active || !started || requestCount || pending.length) return;
      completionScheduled = true;
      queueMicrotask(() => {
        completionScheduled = false;
        if (finished || tx.aborted || !active || requestCount || pending.length) return;
        if (mode === "readwrite") for (const [name, rows] of working) db.stores.get(name).rows = rows;
        finished = true;
        completeHandler?.();
        tx._release?.();
      });
    };
    const pump = () => {
      if (pumping || !active || finished || tx.aborted) return;
      const next = pending.shift();
      if (!next) { maybeComplete(); return; }
      pumping = true;
      queueMicrotask(() => {
        if (!tx.aborted) runRequest(next.request, next.execute, tx);
        requestCount--;
        pumping = false;
        if (tx.aborted) return;
        if (pending.length) pump();
        else maybeComplete();
      });
    };
    tx.queueRequest = (request, execute) => {
      if (finished || tx.aborted) throw new Error("transaction_inactive");
      requestCount++;
      started = true;
      pending.push({ request, execute });
      pump();
    };
    tx.objectStore = (name) => {
      if (!working?.has(name)) throw new Error("store_not_in_transaction");
      return makeStoreFactory(db.stores.get(name), tx, working.get(name));
    };
    tx.abort = () => {
      if (finished || tx.aborted) return;
      tx.aborted = true;
      if (mode === "readwrite") for (const rows of working.values()) rows.clear();
      queueMicrotask(() => { finished = true; abortHandler?.(); tx._release?.(); });
    };
    const previous = db.writeQueue;
    let release;
    db.writeQueue = new Promise((resolve) => { release = resolve; });
    tx._release = release;
    previous.then(() => {
      const activate = () => {
        if (tx.aborted) { tx._release?.(); return; }
        snapshot();
        active = true;
        if (!started) started = true;
        pump();
      };
      if (gate && typeof gate.then === "function") gate.then(activate, (error) => { tx.error = error; tx.abort(); });
      else activate();
    });
    return tx;
  }
  return {
    indexedDB: api,
    reset(name) { if (name === undefined) databases.clear(); else databases.delete(name); },
    snapshot(name) {
      const db = databases.get(name);
      if (!db) return null;
      return Object.fromEntries([...db.stores].map(([storeName, store]) => [storeName, [...store.rows.values()].map(clone)]));
    }
  };
}
