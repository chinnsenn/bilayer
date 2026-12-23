import { test } from "vitest";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";

async function storeFor(harness) {
  const { modules } = await loadModuleGraph({
    modules: { store: new URL("../../extension/src/background/translation_cache_store.ts", import.meta.url) },
    globals: {
      indexedDB: harness.indexedDB,
      IDBKeyRange,
      crypto: { subtle: { digest: async (_algorithm, bytes) => new Uint8Array(createHash("sha256").update(bytes).digest()) } }
    }
  });
  return modules.store;
}
function seedLegacyCache(harness, { source, batches, meta, version = 2 }) {
  return new Promise((resolve, reject) => {
    const request = harness.indexedDB.open("bilayer-background", version);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("cacheSources", { keyPath: "sourceId" });
      const batchStore = db.createObjectStore("cacheBatches", { keyPath: "id" });
      batchStore.createIndex("sourceId", "sourceId", { unique: false });
      db.createObjectStore("diagnosticSummaries", { keyPath: "id" });
      db.createObjectStore("diagnosticPayloads", { keyPath: "id" });
      db.createObjectStore("meta", { keyPath: "key" });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction(["cacheSources", "cacheBatches", "meta"], "readwrite");
      transaction.objectStore("cacheSources").put(source);
      for (const batch of batches) transaction.objectStore("cacheBatches").put(batch);
      for (const entry of meta) transaction.objectStore("meta").put(entry);
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
    };
  });
}

function seedV5Database(harness) {
  const expected = {
    diagnosticSummaries: [{ id: 1, at: 100, state: "completed" }],
    diagnosticPayloads: [{ id: 1, request: { summary: "kept" } }],
    cacheSources: [{ sourceId: "source-v5", mediaId: "netflix:42" }],
    cacheBatches: [{ id: "batch-v5", sourceId: "source-v5" }],
    japaneseAnnotationRows: [{ cacheKey: "annotation-v5", mediaId: "netflix:42", selections: [] }],
    cues: [{ identityKey: "identity-v5", cueId: "cue-v5", text: "kept" }],
    meta: [{ key: "meta-v5", value: 9 }]
  };
  return new Promise((resolve, reject) => {
    const request = harness.indexedDB.open("bilayer-background", 5);
    request.onupgradeneeded = () => {
      const db = request.result;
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
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(Object.keys(expected), "readwrite");
      for (const [name, rows] of Object.entries(expected)) for (const row of rows) tx.objectStore(name).put(row);
      tx.oncomplete = () => { db.close(); resolve(expected); };
      tx.onabort = tx.onerror = () => reject(tx.error);
    };
  });
}
const timeline = { mediaId: "netflix:42", sourceTrackKey: "track-en", sourceLanguage: "en", trackKind: "sdh", texts: ["A!", "B?"] };

test("local source registration deduplicates exact timeline and accepted batches are scoped by semantics", async () => {
  const store = await storeFor(createIndexedDBHarness());
  const source = await store.registerSource(timeline, "local");
  assert.equal((await store.registerSource(timeline, "local")).sourceId, source.sourceId);
  const generation = await store.generation("netflix:42");
  const committed = await store.commitBatch({ modelParametersKey: '{"temperature":0.2}', providerId: "p", model: "m", sourceId: source.sourceId, mediaId: "netflix:42", sourceTrackKey: "track-en", sourceLanguage: "en", trackKind: "sdh",
    targetLanguage: "ja-JP", semanticIntent: " tone ", itemIndices: [0], beforeIndices: [], afterIndices: [1],
    sourceTexts: ["A!"], beforeTexts: [], afterTexts: ["B?"], items: [{ id: "0", text: "翻訳", sourceText: "A!", translatedText: "翻訳" }],

    provenance: { modelParametersKey: '{"temperature":0.2}', providerId: "p", providerName: "P", model: "m", endpoint: "https://host/v1/chat/completions" }, generation }, { maxBytes: 0 });
  assert.equal(committed.ok, true);
  const read = await store.read({ modelParametersKey: '{"temperature":0.2}', providerId: "p", model: "m", ...timeline, targetLanguage: "ja-JP", semanticIntent: "tone", translationSemantics: "cue-v1" }, { retentionDays: 30 });
  assert.equal(read.snapshots[0].batches[0].items[0].text, "翻訳");
  const stats = await store.stats("netflix:42");
  assert.equal(stats.subtitleCount, 1);
  assert.equal(stats.currentEpisodeSubtitleCount, 1);
});

test("newly registered source survives first read pruning and capacity enforcement until accepted batch commit", async () => {
  const store = await storeFor(createIndexedDBHarness());
  const source = await store.registerSource(timeline, "local", { maxBytes: 4096 });
  const emptyRead = await store.read({ modelParametersKey: '{"temperature":0.2}', providerId: "p", model: "m", ...timeline, targetLanguage: "zh-Hans", semanticIntent: "default-v1", translationSemantics: "cue-v1" }, { retentionDays: 30, maxBytes: 4096 });
  assert.equal(emptyRead.snapshots.length, 0);
  assert.equal((await store.source(source.sourceId)).sourceId, source.sourceId);
  const generation = await store.generation("netflix:42");
  const committed = await store.commitBatch({ modelParametersKey: '{"temperature":0.2}', providerId: "p", model: "m", sourceId: source.sourceId, mediaId: "netflix:42", sourceTrackKey: "track-en", sourceLanguage: "en", trackKind: "sdh",
    targetLanguage: "zh-Hans", semanticIntent: "default-v1", itemIndices: [0], beforeIndices: [], afterIndices: [],
    sourceTexts: ["A!"], beforeTexts: [], afterTexts: [], items: [{ id: "0", text: "one", sourceText: "A!", translatedText: "one" }],
    provenance: {}, generation }, { maxBytes: 1 });
  assert.equal(committed.ok, true);
});

test("source text mismatch and clear generation reject stale writes without resurrecting data", async () => {
  const store = await storeFor(createIndexedDBHarness());
  const source = await store.registerSource(timeline, "local");
  const generation = await store.generation("netflix:42");
  const base = { modelParametersKey: '{"temperature":0.2}', providerId: "p", model: "m", sourceId: source.sourceId, mediaId: "netflix:42", sourceTrackKey: "track-en", sourceLanguage: "en", trackKind: "sdh", targetLanguage: "zh-Hans",
    semanticIntent: "default-v1", itemIndices: [0], beforeIndices: [], afterIndices: [], sourceTexts: ["wrong"], beforeTexts: [], afterTexts: [],
    items: [{ id: "0", text: "甲", sourceText: "wrong", translatedText: "甲" }], provenance: {}, generation };
  const good = { ...base, sourceTexts: ["A!"], items: [{ id: "0", text: "甲", sourceText: "A!", translatedText: "甲" }] };
  assert.equal((await store.commitBatch(base, { maxBytes: 0 })).errorCode, "cache_source_mismatch");
  await store.clear("netflix:42");
  assert.deepEqual(structuredClone(await store.commitBatch(good, { maxBytes: 0 })), { ok: false, errorCode: "stale_generation" });
  assert.equal((await store.stats()).subtitleCount, 0);
});

test("retention is based on createdAt and bounded cache evicts oldest episode", async () => {
  const store = await storeFor(createIndexedDBHarness());
  const oldSource = await store.registerSource({ ...timeline, mediaId: "netflix:old" }, "local");
  const generation = await store.generation("netflix:old");
  const batch = (sourceId, mediaId, createdAt) => ({ modelParametersKey: '{"temperature":0.2}', providerId: "p", model: "m", sourceId, mediaId, sourceTrackKey: "track-en", sourceLanguage: "en", trackKind: "sdh",
    targetLanguage: "zh-Hans", semanticIntent: "default-v1", itemIndices: [0], beforeIndices: [], afterIndices: [],
    sourceTexts: ["A!"], beforeTexts: [], afterTexts: [], items: [{ id: "0", text: "translation", sourceText: "A!", translatedText: "translation" }], provenance: {}, generation, createdAt });
  await store.commitBatch(batch(oldSource.sourceId, "netflix:old", 1), { maxBytes: 0 });
  assert.equal((await store.read({ modelParametersKey: '{"temperature":0.2}', providerId: "p", model: "m", mediaId: "netflix:old", sourceTrackKey: "track-en", sourceLanguage: "en", trackKind: "sdh", targetLanguage: "zh-Hans", semanticIntent: "default-v1", translationSemantics: "cue-v1" }, { retentionDays: 1 })).snapshots.length, 0);
  const current = await store.registerSource(timeline, "local");
  await store.commitBatch(batch(current.sourceId, "netflix:42", Date.now()), { maxBytes: 1 });
  assert.equal((await store.stats()).bytes <= 1, true);
});

test("clearing one episode preserves unrelated in-flight cache commits", async () => {
  const store = await storeFor(createIndexedDBHarness());
  const other = await store.registerSource({ ...timeline, mediaId: "netflix:other" }, "local");
  const generation = await store.generation("netflix:other");
  await store.clear("netflix:42");
  const committed = await store.commitBatch({ modelParametersKey: '{"temperature":0.2}', providerId: "p", model: "m", sourceId: other.sourceId, mediaId: "netflix:other", sourceTrackKey: "track-en", sourceLanguage: "en", trackKind: "sdh", targetLanguage: "ja",
    semanticIntent: "default-v1", generation, itemIndices: [0], beforeIndices: [], afterIndices: [], sourceTexts: ["A!"], beforeTexts: [], afterTexts: [],
    items: [{ id: "0", text: "甲", sourceText: "A!", translatedText: "甲" }], provenance: {} });
  assert.equal(committed.ok, true);
  assert.equal((await store.stats("netflix:other")).currentEpisodeSubtitleCount, 1);
});

test("newer retranslation is returned before older text for the same occurrence", async () => {
  const store = await storeFor(createIndexedDBHarness());
  const source = await store.registerSource(timeline, "local");
  const generation = await store.generation("netflix:42");
  const base = { sourceId: source.sourceId, mediaId: "netflix:42", sourceTrackKey: "track-en", sourceLanguage: "en", trackKind: "sdh", targetLanguage: "zh-Hans",
    semanticIntent: "default-v1", generation, itemIndices: [0], beforeIndices: [], afterIndices: [], sourceTexts: ["A!"], beforeTexts: [], afterTexts: [], provenance: {}, createdAt: Date.now() };
  for (const text of ["旧译文", "新译文"]) {
    assert.equal((await store.commitBatch({ modelParametersKey: '{"temperature":0.2}', providerId: "p", model: "m", ...base, items: [{ id: "0", text, sourceText: "A!", translatedText: text }] }, { maxBytes: 0 })).ok, true);
  }
  const read = await store.read({ modelParametersKey: '{"temperature":0.2}', providerId: "p", model: "m", ...timeline, targetLanguage: "zh-Hans", semanticIntent: "default-v1", translationSemantics: "cue-v1" });
  assert.equal(read.snapshots[0].batches[0].items[0].text, "新译文");
  assert.equal((await store.stats("netflix:42")).subtitleCount, 1);
});

test("Japanese candidate selections use exact identity, share cache capacity, and obey clear generations", async () => {
  const store = await storeFor(createIndexedDBHarness());
  const mediaId = "netflix:42";
  const generation = await store.generation(mediaId);
  const identity = JSON.stringify({ mediaId, body: "生物", contextBefore: ["研究"], contextAfter: [], semantics: "ja-v1" });
  const cacheKey = await store.hash(identity);
  const selections = [{ start: 0, end: 2, candidateId: "ipadic:reading-a" }];
  assert.equal((await store.commitJapaneseAnnotation({ cacheKey, identityJson: identity, mediaId, selections, generation }, { maxBytes: 4096 })).persisted, true);
  const hit = await store.readJapaneseAnnotation(cacheKey, identity, { retentionDays: 30, maxBytes: 4096 });
  assert.deepEqual(JSON.parse(JSON.stringify(hit.value.selections)), selections);
  const differentContext = await store.readJapaneseAnnotation(cacheKey,
    JSON.stringify({ mediaId, body: "生物", contextBefore: ["食材"], contextAfter: [], semantics: "ja-v1" }), { maxBytes: 4096 });
  assert.equal(differentContext.value, null);
  const stats = await store.stats(mediaId);
  assert.equal(stats.annotationCount, 1);
  assert.equal(stats.currentEpisodeAnnotationCount, 1);
  assert.ok(stats.bytes >= stats.currentEpisodeBytes);

  const staleGeneration = await store.generation(mediaId);
  await store.clear(mediaId);
  const stale = await store.commitJapaneseAnnotation({ cacheKey: `${cacheKey}-late`, identityJson: identity, mediaId,
    selections, generation: staleGeneration }, { maxBytes: 4096 });
  assert.equal(stale.errorCode, "stale_generation");
  assert.equal((await store.stats(mediaId)).annotationCount, 0);
  assert.equal((await store.stats()).annotationCount, 0);
});

for (const version of [2, 3, 4]) test(`v${version} derived rows are discarded once and v5 source hashes use canonical media identity`, async () => {
  const harness = createIndexedDBHarness();
  await seedLegacyCache(harness, { version,
    source: { sourceId: "legacy", episodeId: "42", texts: ["old"] },
    batches: [{ id: "old", sourceId: "legacy" }], meta: [{ key: "translationCacheGeneration:42", value: 7 }] });
  const store = await storeFor(harness);
  assert.equal((await store.open()).version, 11);
  const snapshot = harness.snapshot("bilayer-background");
  for (const rows of Object.values(snapshot)) assert.equal(rows.length, 0);
  const registered = await store.registerSource(timeline, "local");
  assert.equal(registered.sourceId, createHash("sha256").update(JSON.stringify([timeline.mediaId, timeline.sourceTrackKey, timeline.sourceLanguage, timeline.trackKind, timeline.texts])).digest("hex"));
  const restarted = await storeFor(harness);
  assert.deepEqual(JSON.parse(JSON.stringify(await restarted.source(registered.sourceId))), JSON.parse(JSON.stringify(await store.source(registered.sourceId))));
});

test("v5 to v11 migration preserves existing stores and adds empty usage, glossary, pair and lookup stores", async () => {
  const harness = createIndexedDBHarness();
  const expected = await seedV5Database(harness);
  const store = await storeFor(harness);
  assert.equal((await store.open()).version, 11);
  const snapshot = harness.snapshot("bilayer-background");
  for (const [name, rows] of Object.entries(expected)) assert.deepEqual(snapshot[name], rows);
  assert.deepEqual(snapshot.dailyUsage, []);
  for (const name of ["glossaryBindings", "glossaryWorks", "glossaryAutomatic", "glossaryOverrides", "glossaryModels", "glossarySeen", "glossaryInference", "glossaryLookupCache",
    "glossaryPairs", "glossaryPairOverrides", "glossaryPairModels", "glossaryPairSeen", "glossaryPairInference"]) {
    assert.deepEqual(snapshot[name], []);
  }
});

test("failed schema rebuild rolls back the old database and opener retries", async () => {
  const harness = createIndexedDBHarness();
  await seedLegacyCache(harness, { version: 3, source: { sourceId: "legacy", texts: ["old"] }, batches: [], meta: [] });
  const originalOpen = harness.indexedDB.open;
  let fail = true;
  harness.indexedDB.open = (...args) => {
    const request = originalOpen(...args);
    let upgrade;
    Object.defineProperty(request, "onupgradeneeded", { set(callback) { upgrade = callback; }, get() { return (event) => {
      upgrade?.(event);
      if (fail) throw new Error("synthetic_upgrade_failure");
    }; } });
    return request;
  };
  const store = await storeFor(harness);
  await assert.rejects(store.open(), /synthetic_upgrade_failure/);
  assert.equal(harness.snapshot("bilayer-background").cacheSources[0].sourceId, "legacy");
  fail = false;
  assert.equal((await store.open()).version, 11);
  assert.equal(harness.snapshot("bilayer-background").cacheSources.length, 0);
});

test("diagnostic and cache clear preserve each other's records", async () => {
  const harness = createIndexedDBHarness();
  const { modules } = await loadModuleGraph({
    modules: { cache: new URL("../../extension/src/background/translation_cache_store.ts", import.meta.url), diagnostics: new URL("../../extension/src/background/diagnostics_store.ts", import.meta.url) },
    globals: { indexedDB: harness.indexedDB, IDBKeyRange, crypto: { subtle: { digest: async (_algorithm, bytes) => new Uint8Array(createHash("sha256").update(bytes).digest()) } } }
  });
  await modules.diagnostics.initialize();
  const source = await modules.cache.registerSource(timeline, "local");
  await modules.diagnostics.captureStart({ at: Date.now() }, true);
  await modules.diagnostics.clear();
  assert.equal((await modules.cache.source(source.sourceId)).mediaId, timeline.mediaId);
  const handle = await modules.diagnostics.captureStart({ at: Date.now() }, true);
  await modules.cache.clear();
  assert.equal((await modules.diagnostics.detail(handle.id, handle.generation)).record.state, "pending");
});

test("persistent translations isolate provider and request model, retain each result and count each scope", async () => {
  const harness = createIndexedDBHarness();
  const store = await storeFor(harness);
  const source = await store.registerSource(timeline, "local");
  const generation = await store.generation(timeline.mediaId);
  const query = { ...timeline, targetLanguage: "zh-Hans", semanticIntent: "default-v1" };
  for (const [providerId, model, text] of [["p", "m", "甲"], ["p", "m2", "乙"], ["q", "m", "丙"]]) {
    const identity = { modelParametersKey: '{"temperature":0.2}', providerId, model };
    assert.equal((await store.commitBatch({ ...query, ...identity, sourceId: source.sourceId, generation,
      itemIndices: [0], beforeIndices: [], afterIndices: [], sourceTexts: ["A!"], beforeTexts: [], afterTexts: [],
      items: [{ id: "0", text, sourceText: "A!", translatedText: text }], provenance: { providerName: "renamable" } })).ok, true);
  }
  const restarted = await storeFor(harness);
  for (const [providerId, model, text] of [["p", "m", "甲"], ["p", "m2", "乙"], ["q", "m", "丙"]]) {
    const result = await restarted.read({ ...query, modelParametersKey: '{"temperature":0.2}', providerId, model });
    assert.deepEqual(Array.from(result.snapshots[0].batches, (batch) => batch.items[0].text), [text]);
  }
  for (const identity of [{}, { providerId: "p" }, { model: "m" }, { providerId: "p", model: "" }, { providerId: "p", model: "absent" }]) {
    assert.equal((await store.read({ ...query, ...identity })).snapshots.length, 0);
  }
  assert.equal((await store.stats(timeline.mediaId)).subtitleCount, 3);
});

test("old persisted batches cannot use provenance as a substitute for top-level cache identity", async () => {
  const store = await storeFor(createIndexedDBHarness());
  const source = await store.registerSource(timeline, "local");
  const db = await store.open();
  const tx = db.transaction("cacheBatches", "readwrite");
  const finished = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
  tx.objectStore("cacheBatches").put({ id: "legacy", sourceId: source.sourceId, mediaId: timeline.mediaId,
    targetLanguage: "zh-Hans", semanticIntent: "default-v1", translationSemantics: "cue-v1", createdAt: Date.now(), bytes: 1,
    itemIndices: [0], beforeIndices: [], afterIndices: [], items: [{ id: "0", text: "旧译文" }], provenance: { providerId: "p", model: "m" } });
  await finished;
  const read = await store.read({ ...timeline, targetLanguage: "zh-Hans", modelParametersKey: '{"temperature":0.2}', providerId: "p", model: "m" });
  assert.equal(read.snapshots.length, 0);
});

test("model parameter changes miss and restoring parameters hits; identical text on different actual source tracks stays isolated", async () => {
  const store = await storeFor(createIndexedDBHarness());
  const registered = await store.registerSource(timeline, "local");
  const query = { ...timeline, providerId: "p", model: "m", modelParametersKey: '{"temperature":0.2}', targetLanguage: "zh-Hans" };
  const committed = await store.commitBatch({ ...query, sourceId: registered.sourceId, generation: await store.generation(timeline.mediaId),
    itemIndices: [0], beforeIndices: [], afterIndices: [], sourceTexts: ["A!"], beforeTexts: [], afterTexts: [],
    items: [{ id: "0", text: "甲", sourceText: "A!", translatedText: "甲" }], provenance: {} });
  assert.equal(committed.ok, true);
  assert.equal((await store.read({ ...query, modelParametersKey: '{"temperature":0.8}' })).snapshots.length, 0);
  assert.equal((await store.read(query)).snapshots[0].batches[0].items[0].text, "甲");
  const other = await store.registerSource({ ...timeline, sourceTrackKey: "track-other" }, "local");
  assert.notEqual(other.sourceId, registered.sourceId);
  assert.equal((await store.read({ ...query, sourceTrackKey: "track-other" })).snapshots.length, 0);
  assert.equal((await store.registerSource({ ...timeline, mediaId: "42" }, "local")).errorCode, "configuration");
});
