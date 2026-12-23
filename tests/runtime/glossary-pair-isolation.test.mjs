import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";

async function load(idb = createIndexedDBHarness()) {
  const { modules } = await loadModuleGraph({ modules: {
    store: new URL("../../extension/src/background/glossary_store.ts", import.meta.url),
    database: new URL("../../extension/src/background/background_db.ts", import.meta.url),
    service: new URL("../../extension/src/background/glossary_service.ts", import.meta.url),
  }, globals: { indexedDB: idb.indexedDB, IDBKeyRange } });
  return modules;
}
const entry = (view, id) => view.entries.find(row => row.entityId === id);
async function transact(db, stores, action) {
  await new Promise((resolve, reject) => {
    const tx = db.transaction(stores, "readwrite");
    tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
    action(tx);
  });
}
async function rows(db, name) {
  return await new Promise((resolve, reject) => {
    const request = db.transaction(name).objectStore(name).getAll();
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
}
async function legacy(idb) {
  const db = await new Promise((resolve, reject) => {
    const request = idb.indexedDB.open("bilayer-background", 10);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("glossaryWorks", { keyPath: "workId" });
      db.createObjectStore("glossaryBindings", { keyPath: "mediaId" }).createIndex("workId", "workId");
      for (const [name, keyPath] of [
        ["glossaryAutomatic", ["workId", "source", "language"]],
        ["glossaryOverrides", ["workId", "entityId"]], ["glossaryModels", ["workId", "entityId", "language"]],
        ["glossarySeen", ["workId", "entityId"]], ["glossaryInference", ["workId", "scopeKey"]],
      ]) db.createObjectStore(name, { keyPath }).createIndex("workId", "workId");
    };
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  await transact(db, ["glossaryWorks", "glossaryBindings", "glossaryAutomatic", "glossaryOverrides", "glossaryModels", "glossarySeen", "glossaryInference"], tx => {
    tx.objectStore("glossaryWorks").put({ workId: "legacy", title: "Saved", generation: "generation" });
    tx.objectStore("glossaryBindings").put({ workId: "legacy", mediaId: "youtube:legacy", manual: true });
    for (const language of ["ja", "en"]) tx.objectStore("glossaryAutomatic").put({ workId: "legacy", source: "wikidata", language,
      title: "Saved", fetchedAt: 1, entries: [{ entityId: "Q1", kind: "character", name: { label: `Automatic ${language}`, source: "wikidata" } },
        { entityId: "Q2", kind: "person", name: { label: `Deleted ${language}`, source: "wikidata" } }] });
    tx.objectStore("glossaryOverrides").put({ workId: "legacy", entityId: "Q1", kind: "character", names: {
      ja: { label: "旧名", aliases: ["別名"], reading: "きゅうめい", source: "user" }, en: { label: "Legacy", source: "user" },
    } });
    tx.objectStore("glossaryOverrides").put({ workId: "legacy", entityId: "Q2", kind: "person", names: {}, deleted: true });
    for (const [language, label] of [["zh", "旧译"], ["ko", "옛 이름"]])
      tx.objectStore("glossaryModels").put({ workId: "legacy", entityId: "Q1", language, label });
    tx.objectStore("glossarySeen").put({ workId: "legacy", entityId: "Q1", firstSeenAt: 3, seenAt: 7 });
    tx.objectStore("glossaryInference").put({ workId: "legacy", scopeKey: "old", expiresAt: 999999,
      candidates: [{ candidateId: "old-candidate", sourceLanguage: "ja", source: "月の社", kind: "org", occurrences: 2 }] });
  });
  db.close();
}

test("manual names, models, deletion and sightings are independent for every ordered language pair", async () => {
  const { store } = await load(), workId = "work", mediaId = "youtube:pair";
  await store.bind(mediaId, { workId, title: "Pair work" }, true);
  const generation = (await store.work(workId)).generation;
  await store.refresh(["ja", "en"].map(language => ({ workId, source: "wikidata", language, title: "Pair work", fetchedAt: 1,
    entries: [{ entityId: "Q1", kind: "character", name: { label: `Automatic ${language}`, source: "wikidata" } }] })), generation);
  await store.upsert(workId, "Q1", "ja", "zh", "独立原名", "独立译名", ["別名"], "よみ");
  await store.saveModel(workId, "Q1", "en", "ko", "ko", "Independent model", generation);
  await store.markSeen(mediaId, workId, "ja", "zh", ["Q1"], 20, generation);
  const japanese = entry(await store.view(workId, "ja", "zh", false), "Q1");
  assert.equal(japanese.names.ja.label, "独立原名"); assert.equal(japanese.seenAt, 20);
  const english = entry(await store.view(workId, "en", "ko", false), "Q1");
  assert.equal(english.names.en.label, "Automatic en"); assert.equal(english.names.ko.label, "Independent model");
  assert.equal(english.seenAt, undefined);
  assert.equal(entry(await store.view(workId, "en", "zh", false), "Q1").names.zh, undefined);
  assert.equal(entry(await store.view(workId, "ja", "ko", false), "Q1").names.ja.label, "Automatic ja");
  await store.upsert(workId, "user:custom", "ja", "zh", "新語", "新词");
  assert.equal(entry(await store.view(workId, "en", "ko", true), "user:custom"), undefined);
  await store.remove(workId, "Q1", "ja", "zh");
  assert.equal(entry(await store.view(workId, "ja", "zh", false), "Q1"), undefined);
  assert.equal(entry(await store.view(workId, "en", "ko", false), "Q1").names.ko.label, "Independent model");
  await store.restore(workId, "Q1", "ja", "zh");
  assert.equal(entry(await store.view(workId, "ja", "zh", false), "Q1").names.ja.label, "Automatic ja");
  assert.equal(entry(await store.view(workId, "en", "ko", false), "Q1").names.ko.label, "Independent model");
});

test("v10 seeds two pairs atomically on concurrent first reads and never overwrites initialized pairs", async () => {
  const idb = createIndexedDBHarness(); await legacy(idb);
  const { store, database } = await load(idb), workId = "legacy";
  const [a, duplicate, b] = await Promise.all([store.view(workId, "ja", "zh", true), store.view(workId, "ja", "zh", true), store.view(workId, "en", "ko", true)]);
  for (const view of [a, duplicate]) {
    assert.equal(entry(view, "Q1").names.ja.label, "旧名");
    assert.deepEqual([...entry(view, "Q1").names.ja.aliases], ["別名"]);
    assert.equal(entry(view, "Q1").names.ja.reading, "きゅうめい");
    assert.equal(entry(view, "Q1").names.zh.label, "旧译");
    assert.equal(entry(view, "Q1").firstSeenAt, 3); assert.equal(entry(view, "Q1").seenAt, 7);
    assert.equal(entry(view, "Q2").deleted, true);
  }
  assert.equal(entry(b, "Q1").names.en.label, "Legacy"); assert.equal(entry(b, "Q1").names.ko.label, "옛 이름");
  assert.equal(entry(b, "Q2").deleted, true);
  const db = await database.openBackgroundDb(); assert.equal(db.version, 11);
  assert.equal((await rows(db, "glossaryPairs")).length, 2);
  assert.equal((await rows(db, "glossaryPairModels")).length, 2);
  const original = structuredClone(await rows(db, "glossaryOverrides"));
  await store.upsert(workId, "Q1", "ja", "zh", "新名", "新译");
  await store.restore(workId, "Q2", "ja", "zh", false);
  assert.equal(entry(await store.view(workId, "en", "ko", true), "Q1").names.en.label, "Legacy");
  assert.equal(entry(await store.view(workId, "en", "ko", true), "Q2").deleted, true);
  assert.equal(entry(await store.view(workId, "ja", "zh", true), "Q1").names.zh.label, "新译");
  assert.deepEqual(await rows(db, "glossaryOverrides"), original);
  assert.deepEqual(structuredClone(await store.listInferenceCandidates(workId, "ja", "zh", 10)), []);
  assert.equal((await rows(db, "glossaryInference"))[0].candidates[0].candidateId, "old-candidate");
});

test("a failure after queuing legacy override copies rolls back the marker and every pair record, then retries", async () => {
  const idb = createIndexedDBHarness(); await legacy(idb);
  const { store, database } = await load(idb), db = await database.openBackgroundDb();
  const transaction = db.transaction.bind(db);
  let armed = true;
  db.transaction = (names, mode) => {
    const tx = transaction(names, mode);
    if (armed && names.includes("glossaryPairs") && mode === "readwrite") {
      const objectStore = tx.objectStore.bind(tx);
      tx.objectStore = name => {
        const value = objectStore(name);
        if (name === "glossaryPairModels") value.put = () => { armed = false; throw new Error("disk full during migration"); };
        return value;
      };
    }
    return tx;
  };
  await assert.rejects(store.view("legacy", "ja", "zh", true), /storage_unavailable/);
  for (const name of ["glossaryPairs", "glossaryPairOverrides", "glossaryPairModels", "glossaryPairSeen"])
    assert.deepEqual(await rows(db, name), []);
  assert.equal(entry(await store.view("legacy", "ja", "zh", false), "Q1").names.zh.label, "旧译");
  assert.equal((await rows(db, "glossaryPairs")).length, 1);
});

test("inference decisions and one-use undo tokens never cross pair or generation boundaries", async () => {
  const { store } = await load(), workId = "work", mediaId = "youtube:review";
  await store.bind(mediaId, { workId, title: "Review" }, true);
  const generation = (await store.work(workId)).generation;
  const proposal = { source: "Moon Temple", kind: "org", confidence: "candidate", evidence: "mentions", occurrences: 2,
    modelProviderId: "provider", modelName: "model", modelParametersKey: "parameters", witnesses: ["digest-a", "digest-b"] };
  const scope = targetLanguage => ({ mediaId, sourceTrackKey: "ja", sourceVersion: "version", sourceLanguage: "ja", targetLanguage });
  for (const target of ["zh", "ko"]) {
    await store.reserveInferenceBatch(workId, generation, scope(target), ["digest-a", "digest-b"], 1, () => true);
    await store.saveInferenceBatch(workId, generation, scope(target), [proposal], 2, () => true);
  }
  const [a] = await store.listInferenceCandidates(workId, "ja", "zh", 2);
  const [b] = await store.listInferenceCandidates(workId, "ja", "ko", 2);
  assert.notEqual(a.candidateId, b.candidateId); assert.equal(a.targetLanguage, "zh");
  assert.equal(a.modelProviderId, "provider"); assert.equal(a.witnesses, undefined);
  assert.equal((await store.view(workId, "ja", "zh", false)).entries.length, 0);
  assert.equal(await store.decideInferenceCandidate(workId, a.candidateId, "ja", "ko", true, "Wrong", 3), undefined);
  const token = await store.decideInferenceCandidate(workId, a.candidateId, "ja", "zh", true, "月之社", 3);
  const accepted = (await store.view(workId, "ja", "zh", false)).entries[0];
  assert.equal(accepted.names.zh.label, "月之社");
  assert.equal((await store.view(workId, "ja", "ko", false)).entries.length, 0);
  assert.equal((await store.listInferenceCandidates(workId, "ja", "ko", 3))[0].candidateId, b.candidateId);
  assert.equal(await store.undoInferenceDecision(workId, token, "ja", "ko", 4), false);
  assert.equal(await store.undoInferenceDecision(workId, token, "ja", "zh", 4), true);
  assert.equal(await store.undoInferenceDecision(workId, token, "ja", "zh", 5), false);
  const reject = await store.decideInferenceCandidate(workId, b.candidateId, "ja", "ko", false, undefined, 5);
  assert.equal((await store.listInferenceCandidates(workId, "ja", "ko", 5)).length, 0);
  assert.equal((await store.listInferenceCandidates(workId, "ja", "zh", 5)).length, 1);
  await store.deleteWork(workId); await store.bind(mediaId, { workId, title: "Replacement" }, true);
  assert.equal(await store.undoInferenceDecision(workId, reject, "ja", "ko", 6), false);
});

test("candidate reads and library counts exclude stale work generations before deduplication, and acceptance rejects them", async () => {
  const { store, database } = await load(), workId = "generation-work", mediaId = "youtube:generation";
  await store.bind(mediaId, { workId, title: "Generation" }, true);
  const generation = (await store.work(workId)).generation;
  const db = await database.openBackgroundDb();
  const candidate = { sourceLanguage: "ja", targetLanguage: "zh", source: "Moon Temple", kind: "org",
    confidence: "candidate", evidence: "mentions", occurrences: 2 };
  await transact(db, ["glossaryPairInference"], tx => {
    tx.objectStore("glossaryPairInference").put({ workId, sourceLanguage: "ja", targetLanguage: "zh", scopeKey: "stale-track",
      expiresAt: 10000, digests: [], batches: 1, candidates: [{ ...candidate, candidateId: "stale", generation: "old-generation", occurrences: 20 }] });
  });
  assert.deepEqual(structuredClone(await store.listInferenceCandidates(workId, "ja", "zh", 10)), []);
  assert.equal((await store.list(10))[0].pendingInferenceCount, undefined);
  assert.equal(await store.decideInferenceCandidate(workId, "stale", "ja", "zh", true, "旧译", 10), undefined);
  assert.deepEqual(structuredClone((await store.view(workId, "ja", "zh", false)).entries), []);
  await transact(db, ["glossaryPairInference"], tx => {
    tx.objectStore("glossaryPairInference").put({ workId, sourceLanguage: "ja", targetLanguage: "zh", scopeKey: "current-track",
      expiresAt: 10000, digests: [], batches: 1, candidates: [{ ...candidate, candidateId: "current", generation }] });
  });
  assert.deepEqual(Array.from(await store.listInferenceCandidates(workId, "ja", "zh", 10), row => row.candidateId), ["current"]);
  assert.equal((await store.list(10))[0].pendingInferenceCount, 1);
  assert.equal(await store.decideInferenceCandidate(workId, "stale", "ja", "zh", true, "旧译", 10), undefined);
  const token = await store.decideInferenceCandidate(workId, "current", "ja", "zh", true, "月之社", 10);
  assert.equal(typeof token, "string");
  assert.equal((await store.view(workId, "ja", "zh", false)).entries[0].names.zh.label, "月之社");
});

test("whole-work deletion removes pair data, initialization markers and legacy seeds without resurrection", async () => {
  const idb = createIndexedDBHarness(); await legacy(idb);
  const { store, database } = await load(idb);
  await store.view("legacy", "ja", "zh", true); await store.view("legacy", "en", "ko", true);
  await store.deleteWork("legacy");
  const db = await database.openBackgroundDb();
  for (const name of ["glossaryWorks", "glossaryBindings", "glossaryAutomatic", "glossaryPairs", "glossaryOverrides", "glossaryModels", "glossarySeen", "glossaryInference",
    "glossaryPairOverrides", "glossaryPairModels", "glossaryPairSeen", "glossaryPairInference"])
    assert.deepEqual(await rows(db, name), []);
  await store.bind("youtube:legacy", { workId: "legacy", title: "Replacement" }, true);
  assert.deepEqual(structuredClone((await store.view("legacy", "ja", "zh", true)).entries), []);
});
