// [INPUT]: 本地诊断、翻译缓存、用量与术语表的版本化数据库结构。
// [OUTPUT]: 复用单一 IndexedDB 连接，保留旧数据作为只读种子并新增独立语言对术语存储。
// [POS]: 后台持久化组合边界；升级保留既有缓存和用户数据。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
function createVersionFiveStores(db: IDBDatabase): void {
  const summaries = db.createObjectStore("diagnosticSummaries", { keyPath: "id" });
  summaries.createIndex("byStart", ["at", "id"]);
  summaries.createIndex("byStateStart", ["state", "at", "id"]);
  summaries.createIndex("byBatchStart", ["batchId", "at", "id"]);
  db.createObjectStore("diagnosticPayloads", { keyPath: "id" });
  db.createObjectStore("cacheSources", { keyPath: "sourceId" });
  db.createObjectStore("cacheBatches", { keyPath: "id" }).createIndex("sourceId", "sourceId");
  db.createObjectStore("japaneseAnnotationRows", { keyPath: "cacheKey" }).createIndex("mediaId", "mediaId");
  db.createObjectStore("cues", { keyPath: ["identityKey", "cueId"] }).createIndex("identityKey", "identityKey");
  db.createObjectStore("meta", { keyPath: "key" });
}

function createDailyUsageStore(db: IDBDatabase): void {
  db.createObjectStore("dailyUsage", { keyPath: ["day", "providerId", "model"] }).createIndex("byDay", "day");
}

function createGlossaryAutomaticStore(db: IDBDatabase): IDBObjectStore {
  const store = db.createObjectStore("glossaryAutomatic", { keyPath: ["workId", "source", "language"] });
  store.createIndex("workId", "workId");
  return store;
}

function createGlossaryStores(db: IDBDatabase): void {
  db.createObjectStore("glossaryBindings", { keyPath: "mediaId" });
  db.createObjectStore("glossaryWorks", { keyPath: "workId" });
  createGlossaryAutomaticStore(db);
  db.createObjectStore("glossaryOverrides", { keyPath: ["workId", "entityId"] }).createIndex("workId", "workId");
  db.createObjectStore("glossaryModels", { keyPath: ["workId", "entityId", "language"] }).createIndex("workLanguage", ["workId", "language"]);
}

let opening: Promise<IDBDatabase> | null = null;
export function openBackgroundDb(): Promise<IDBDatabase> {
  if (opening) return opening;
  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("storage_unavailable")); return; }
    const request = indexedDB.open("bilayer-background", 11);
    let blocked = false;
    request.onupgradeneeded = (event) => {
      const db = request.result;
      if (event.oldVersion < 5) {
        for (const name of Array.from(db.objectStoreNames)) db.deleteObjectStore(name);
        createVersionFiveStores(db);
      }
      if (!db.objectStoreNames.contains("dailyUsage")) createDailyUsageStore(db);
      if (!db.objectStoreNames.contains("glossaryPairs")) {
        const pair = ["workId", "sourceLanguage", "targetLanguage"];
        db.createObjectStore("glossaryPairs", { keyPath: pair }).createIndex("workId", "workId");
        for (const [name, suffix] of [
          ["glossaryPairOverrides", ["entityId"]], ["glossaryPairModels", ["entityId", "language"]],
          ["glossaryPairSeen", ["entityId"]], ["glossaryPairInference", ["scopeKey"]],
        ] as const) {
          const store = db.createObjectStore(name, { keyPath: [...pair, ...suffix] });
          store.createIndex("workId", "workId");
          store.createIndex("pair", pair);
          if (name === "glossaryPairInference") store.createIndex("expiresAt", "expiresAt");
        }
      }
      const hadGlossary = db.objectStoreNames.contains("glossaryWorks");
      if (!hadGlossary) createGlossaryStores(db);
      if (!db.objectStoreNames.contains("glossaryLookupCache"))
        db.createObjectStore("glossaryLookupCache", { keyPath: "lookupKey" });
      if (hadGlossary && event.oldVersion < 9) {
        const automatic = request.transaction!.objectStore("glossaryAutomatic").getAll();
        automatic.onsuccess = () => {
          db.deleteObjectStore("glossaryAutomatic");
          const store = createGlossaryAutomaticStore(db);
          for (const row of automatic.result) store.put({ ...row, source: "wikidata" });
        };
      }
      if (!db.objectStoreNames.contains("glossarySeen"))
        db.createObjectStore("glossarySeen", { keyPath: ["workId", "entityId"] }).createIndex("workId", "workId");
      if (!db.objectStoreNames.contains("glossaryInference")) {
        const inference = db.createObjectStore("glossaryInference", { keyPath: ["workId", "scopeKey"] });
        inference.createIndex("workId", "workId");
        inference.createIndex("expiresAt", "expiresAt");
      }
      if (hadGlossary && event.oldVersion === 9) {
        const works = request.transaction!.objectStore("glossaryWorks"), rows = works.getAll();
        rows.onsuccess = () => {
          for (const row of rows.result) if (!row.generation) works.put({ ...row, generation: crypto.randomUUID() });
        };
      }
      for (const name of ["glossaryBindings", "glossaryAutomatic", "glossaryModels"]) {
        const store = request.transaction!.objectStore(name);
        if (!store.indexNames.contains("workId")) store.createIndex("workId", "workId");
      }
      if (hadGlossary && event.oldVersion < 9) {
        const works = request.transaction!.objectStore("glossaryWorks"), rows = works.getAll();
        rows.onsuccess = () => {
          for (const row of rows.result) {
            const qid = row.qid ?? (/^wikidata:(Q\d+)$/.exec(row.workId)?.[1]);
            works.put({ ...row, generation: row.generation ?? crypto.randomUUID(),
              ...(qid ? { links: { wikidata: qid, ...row.links } } : {}) });
          }
        };
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = () => { db.close(); if (opening === promise) opening = null; };
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("storage_unavailable"));
    request.onblocked = () => { blocked = true; reject(new Error("storage_blocked")); };
  });
  opening = promise;
  void promise.catch(() => { if (opening === promise) opening = null; });
  return promise;
}
