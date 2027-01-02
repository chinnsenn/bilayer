// [INPUT]: 本地诊断、翻译缓存、用量与术语表的版本化数据库结构，以及服务规范化端点与默认风格常量。
// [OUTPUT]: 复用单一 IndexedDB v12 连接，创建 cacheScopes/cueEntries 并为旧 cues 建立 Read-Repair 索引。
// [POS]: 后台持久化组合边界；升级删除旧 cacheSources/cacheBatches，保留旧 cues 供无感读修。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { canonicalProviderEndpoint } from "../providerIdentity";
import { DEFAULT_STYLE_GUIDE_KEY, LEGACY_DEFAULT_STYLE_GUIDE_HASHES } from "../translationCacheKey";
import type { ApiKind } from "../settingsTypes";

function createVersionFiveStores(db: IDBDatabase): void {
  const summaries = db.createObjectStore("diagnosticSummaries", { keyPath: "id" });
  summaries.createIndex("byStart", ["at", "id"]);
  summaries.createIndex("byStateStart", ["state", "at", "id"]);
  summaries.createIndex("byBatchStart", ["batchId", "at", "id"]);
  db.createObjectStore("diagnosticPayloads", { keyPath: "id" });
  db.createObjectStore("japaneseAnnotationRows", { keyPath: "cacheKey" }).createIndex("mediaId", "mediaId");
  const cues = db.createObjectStore("cues", { keyPath: ["identityKey", "cueId"] });
  cues.createIndex("identityKey", "identityKey");
  cues.createIndex("byLegacyScope", ["legacyScopeKey", "sourceVersion"]);
  cues.createIndex("mediaId", "mediaId");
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

function createCacheV12Stores(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains("cacheScopes")) {
    const scopes = db.createObjectStore("cacheScopes", { keyPath: "scopeKey" });
    scopes.createIndex("mediaId", "mediaId");
    scopes.createIndex("lastUsedAt", "lastUsedAt");
  }
  if (!db.objectStoreNames.contains("cueEntries")) {
    const entries = db.createObjectStore("cueEntries", { keyPath: ["scopeKey", "contentKey"] });
    entries.createIndex("scopeKey", "scopeKey");
    entries.createIndex("mediaId", "mediaId");
  }
}

function legacyScopeKeyFromRow(identity: Record<string, unknown>): string | null {
  if (typeof identity.mediaId !== "string" || typeof identity.sourceTrackKey !== "string"
    || typeof identity.sourceLanguage !== "string" || typeof identity.targetLanguage !== "string"
    || typeof identity.model !== "string" || typeof identity.modelParametersKey !== "string"
    || typeof identity.promptVersion !== "string") return null;
  const apiKind: ApiKind = identity.apiKind === "responses" ? "responses" : "chat_completions";
  const endpoint = canonicalProviderEndpoint(identity.endpoint, apiKind);
  if (!endpoint) return null;
  const rawStyle = typeof identity.styleGuideKey === "string" ? identity.styleGuideKey : "";
  const styleGuideKey = !rawStyle || LEGACY_DEFAULT_STYLE_GUIDE_HASHES.has(rawStyle)
    ? DEFAULT_STYLE_GUIDE_KEY
    : rawStyle;
  return JSON.stringify([
    identity.mediaId,
    identity.sourceTrackKey,
    identity.sourceLanguage,
    identity.targetLanguage,
    endpoint,
    apiKind,
    identity.model,
    identity.modelParametersKey,
    identity.promptVersion,
    styleGuideKey,
  ]);
}

let opening: Promise<IDBDatabase> | null = null;
export function openBackgroundDb(): Promise<IDBDatabase> {
  if (opening) return opening;
  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("storage_unavailable")); return; }
    const request = indexedDB.open("bilayer-background", 12);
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
      if (event.oldVersion < 12) {
        if (db.objectStoreNames.contains("cacheSources")) db.deleteObjectStore("cacheSources");
        if (db.objectStoreNames.contains("cacheBatches")) db.deleteObjectStore("cacheBatches");
        createCacheV12Stores(db);
        if (db.objectStoreNames.contains("cues")) {
          const cuesStore = request.transaction!.objectStore("cues");
          if (!cuesStore.indexNames.contains("byLegacyScope")) {
            cuesStore.createIndex("byLegacyScope", ["legacyScopeKey", "sourceVersion"]);
          }
          if (!cuesStore.indexNames.contains("mediaId")) {
            cuesStore.createIndex("mediaId", "mediaId");
          }
          if (event.oldVersion >= 5) {
            const existing = cuesStore.getAll();
            existing.onsuccess = () => {
              for (const row of existing.result) {
                const identity = row?.identity;
                if (!identity || typeof identity !== "object") continue;
                const legacyScopeKey = legacyScopeKeyFromRow(identity as Record<string, unknown>);
                if (!legacyScopeKey || typeof identity.sourceVersion !== "string" || typeof identity.mediaId !== "string") continue;
                cuesStore.put({
                  ...row,
                  legacyScopeKey,
                  sourceVersion: identity.sourceVersion,
                  mediaId: identity.mediaId,
                });
              }
            };
          }
        }
        if (event.oldVersion > 0 && db.objectStoreNames.contains("meta")) {
          request.transaction!.objectStore("meta").delete("translationCacheTotalBytes");
        }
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
