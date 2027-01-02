// [INPUT]: 依赖缓存存储、IndexedDB 测试夹具、诊断存储与内容寻址工具。
// [OUTPUT]: 验证 IDB v12 Schema、O(1) 字节账本、Scope LRU 淘汰、v5/v11 升级与 Read-Repair 无感迁移。
// [POS]: tests/runtime 中直接覆盖缓存存储层的回归与性能探针测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";

const cryptoStub = {
  subtle: { digest: async (_algorithm, bytes) => new Uint8Array(createHash("sha256").update(bytes).digest()) },
};

async function storeFor(harness) {
  const { modules } = await loadModuleGraph({
    modules: {
      store: new URL("../../extension/src/background/translation_cache_store.ts", import.meta.url),
      key: new URL("../../extension/src/translationCacheKey.ts", import.meta.url),
    },
    globals: {
      indexedDB: harness.indexedDB,
      IDBKeyRange,
      crypto: cryptoStub,
    },
  });
  return modules;
}

function makeCueRow(overrides = {}) {
  const textHash = overrides.textHash ?? "a".repeat(64);
  const occurrenceIndex = overrides.occurrenceIndex ?? 0;
  return {
    scopeKey: overrides.scopeKey ?? JSON.stringify(["netflix:42", "track-en", "en", "zh-Hans", "https://api.invalid/v1/chat/completions", "chat_completions", "m", "{}", "line-v2", "default"]),
    contentKey: `${textHash}#${occurrenceIndex}`,
    mediaId: overrides.mediaId ?? "netflix:42",
    cueId: overrides.cueId ?? "0",
    textHash,
    occurrenceIndex,
    approxStartMs: overrides.approxStartMs ?? 1000,
    text: overrides.text ?? "译文",
    provenance: { blockId: "b", generation: 1, planRevision: 1 },
    createdAt: overrides.createdAt ?? Date.now(),
    bytes: 0,
  };
}

function seedV5Database(harness) {
  const expected = {
    diagnosticSummaries: [{ id: 1, at: 100, state: "completed" }],
    diagnosticPayloads: [{ id: 1, request: { summary: "kept" } }],
    cacheSources: [{ sourceId: "source-v5", mediaId: "netflix:42" }],
    cacheBatches: [{ id: "batch-v5", sourceId: "source-v5" }],
    japaneseAnnotationRows: [{ cacheKey: "annotation-v5", mediaId: "netflix:42", selections: [], bytes: 10 }],
    cues: [{
      identityKey: "identity-v5",
      cueId: "0",
      text: "旧译文",
      bytes: 20,
      identity: {
        mediaId: "netflix:42",
        sourceTrackKey: "track-en",
        sourceVersion: "b".repeat(64),
        sourceLanguage: "en",
        targetLanguage: "zh-Hans",
        providerId: "deleted-random-id",
        endpoint: "https://api.invalid/v1/chat/completions",
        apiKind: "chat_completions",
        model: "m",
        modelParametersKey: "{}",
        promptVersion: "line-v2",
        styleGuideKey: "d1d788121f985edc4ff31ae6567fc9b453efde182a24e1252eed81bdd4492e5f",
      },
    }],
    meta: [{ key: "meta-v5", value: 9 }, { key: "translationCacheTotalBytes", value: 999 }],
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

function seedV11DatabaseWithLegacyCues(harness, legacyRows) {
  return new Promise((resolve, reject) => {
    const request = harness.indexedDB.open("bilayer-background", 11);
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
      db.createObjectStore("dailyUsage", { keyPath: ["day", "providerId", "model"] }).createIndex("byDay", "day");
      db.createObjectStore("glossaryBindings", { keyPath: "mediaId" }).createIndex("workId", "workId");
      db.createObjectStore("glossaryWorks", { keyPath: "workId" });
      db.createObjectStore("glossaryAutomatic", { keyPath: ["workId", "source", "language"] }).createIndex("workId", "workId");
      db.createObjectStore("glossaryOverrides", { keyPath: ["workId", "entityId"] }).createIndex("workId", "workId");
      db.createObjectStore("glossaryModels", { keyPath: ["workId", "entityId", "language"] }).createIndex("workLanguage", ["workId", "language"]);
      db.createObjectStore("glossarySeen", { keyPath: ["workId", "entityId"] }).createIndex("workId", "workId");
      db.createObjectStore("glossaryInference", { keyPath: ["workId", "scopeKey"] }).createIndex("workId", "workId");
      db.createObjectStore("glossaryLookupCache", { keyPath: "lookupKey" });
      const pair = ["workId", "sourceLanguage", "targetLanguage"];
      db.createObjectStore("glossaryPairs", { keyPath: pair }).createIndex("workId", "workId");
      for (const [name, suffix] of [
        ["glossaryPairOverrides", ["entityId"]], ["glossaryPairModels", ["entityId", "language"]],
        ["glossaryPairSeen", ["entityId"]], ["glossaryPairInference", ["scopeKey"]],
      ]) {
        db.createObjectStore(name, { keyPath: [...pair, ...suffix] }).createIndex("workId", "workId");
      }
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(["cues", "meta"], "readwrite");
      for (const row of legacyRows) tx.objectStore("cues").put(row);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = tx.onerror = () => reject(tx.error);
    };
  });
}

test("v5 to v12 migration drops deprecated batch stores, preserves diagnostics/annotations/glossary, and indexes legacy cues", async () => {
  const harness = createIndexedDBHarness();
  await seedV5Database(harness);
  const { store } = await storeFor(harness);
  const db = await store.open();
  assert.equal(db.version, 12);
  assert.equal(db.objectStoreNames.contains("cacheSources"), false);
  assert.equal(db.objectStoreNames.contains("cacheBatches"), false);
  assert.equal(db.objectStoreNames.contains("cacheScopes"), true);
  assert.equal(db.objectStoreNames.contains("cueEntries"), true);

  const snapshot = harness.snapshot("bilayer-background");
  assert.equal(snapshot.diagnosticSummaries.length, 1);
  assert.equal(snapshot.diagnosticPayloads.length, 1);
  assert.equal(snapshot.japaneseAnnotationRows.length, 1);
  assert.equal(snapshot.cues.length, 1);
  assert.equal(snapshot.cues[0].mediaId, "netflix:42");
  assert.equal(snapshot.cues[0].sourceVersion, "b".repeat(64));
  assert.equal(snapshot.meta.some((row) => row.key === "translationCacheTotalBytes"), false, "旧 totalBytes 应在升级时清空以便懒重算");
  assert.deepEqual(snapshot.cacheScopes, []);
  assert.deepEqual(snapshot.cueEntries, []);
  assert.deepEqual(snapshot.dailyUsage, []);
});

test("v11 to v12 Read-Repair serves legacy cues with zero retranslation even after providerId changes, then migrates to cueEntries", async () => {
  const harness = createIndexedDBHarness();
  const sourceVersion = "c".repeat(64);
  const mediaId = "netflix:77";
  const endpoint = "https://api.example.com/v1/chat/completions";
  const legacyRows = [
    {
      identityKey: "old-key-with-random-provider",
      cueId: "0",
      text: "你好世界",
      createdAt: 1000,
      bytes: 120,
      identity: {
        mediaId,
        sourceTrackKey: "en",
        sourceVersion,
        sourceLanguage: "en",
        targetLanguage: "zh-Hans",
        providerId: "old-deleted-uuid",
        endpoint,
        apiKind: "chat_completions",
        model: "gpt-4o-mini",
        modelParametersKey: "{}",
        promptVersion: "line-v2",
        // 旧版默认英文提示词 SHA-256
        styleGuideKey: "d1d788121f985edc4ff31ae6567fc9b453efde182a24e1252eed81bdd4492e5f",
      },
    },
    {
      identityKey: "old-key-with-random-provider",
      cueId: "1",
      text: "再见",
      createdAt: 1000,
      bytes: 120,
      identity: {
        mediaId,
        sourceTrackKey: "en",
        sourceVersion,
        sourceLanguage: "en",
        targetLanguage: "zh-Hans",
        providerId: "old-deleted-uuid",
        endpoint,
        apiKind: "chat_completions",
        model: "gpt-4o-mini",
        modelParametersKey: "{}",
        promptVersion: "line-v2",
        // 旧版默认中文提示词 SHA-256
        styleGuideKey: "238eaf3e1490605acd4b9940468560c08981cc0ea85c7a228cafe5bee6290592",
      },
    },
  ];
  await seedV11DatabaseWithLegacyCues(harness, legacyRows);
  const { store, key } = await storeFor(harness);
  const scopeKey = JSON.stringify([mediaId, "en", "en", "zh-Hans", endpoint, "chat_completions", "gpt-4o-mini", "{}", "line-v2", "default"]);
  const cues = [
    { startMs: 1000, endMs: 2500, text: "Hello world" },
    { startMs: 3000, endMs: 4500, text: "Goodbye" },
  ];
  const descriptors = await key.buildCueContentDescriptors(cues);

  // 首次读取：零重译命中旧 cues，并触发 Read-Repair 迁移进 cueEntries + cacheScopes
  const firstRead = await store.readCues(scopeKey, { cues: descriptors, sourceVersion });
  assert.deepEqual(structuredClone(firstRead), [
    { id: "0", text: "你好世界" },
    { id: "1", text: "再见" },
  ]);

  const snapAfterRepair = harness.snapshot("bilayer-background");
  assert.equal(snapAfterRepair.cues.length, 0, "已迁移的旧 cues 应被清理");
  assert.equal(snapAfterRepair.cueEntries.length, 2, "Read-Repair 应写入新 cueEntries");
  assert.equal(snapAfterRepair.cacheScopes.length, 1, "Read-Repair 应更新 cacheScopes");

  // 迁移后即使发生片头插入导致整轨时间位移和 sourceVersion 改变，仍可按内容寻址命中！
  const shiftedCues = [
    { startMs: 0, endMs: 1000, text: "Intro" },
    { startMs: 6000, endMs: 7500, text: "Hello world" },
    { startMs: 8000, endMs: 9500, text: "Goodbye" },
  ];
  const shiftedDescriptors = await key.buildCueContentDescriptors(shiftedCues);
  const shiftedVersion = await key.translationSourceVersion(shiftedCues);
  const shiftedRead = await store.readCues(scopeKey, { cues: shiftedDescriptors, sourceVersion: shiftedVersion });
  assert.deepEqual(structuredClone(shiftedRead), [
    { id: "1", text: "你好世界" },
    { id: "2", text: "再见" },
  ]);
});

test("O(1) write probe: committing 150 cues never scans cueEntries and reading touches cacheScopes once", async () => {
  const harness = createIndexedDBHarness();
  const { store } = await storeFor(harness);
  const db = await store.open();
  const origTx = db.transaction.bind(db);
  let cueEntriesFullScans = 0;
  let scopePutsDuringRead = 0;
  let countingRead = false;

  db.transaction = (...args) => {
    const tx = origTx(...args);
    const origStore = tx.objectStore.bind(tx);
    tx.objectStore = (name) => {
      const table = origStore(name);
      if (name === "cueEntries") {
        const origGetAll = table.getAll.bind(table);
        table.getAll = (...gArgs) => {
          cueEntriesFullScans += 1;
          return origGetAll(...gArgs);
        };
      }
      if (name === "cacheScopes" && countingRead) {
        const origPut = table.put.bind(table);
        table.put = (...pArgs) => {
          scopePutsDuringRead += 1;
          return origPut(...pArgs);
        };
      }
      return table;
    };
    return tx;
  };

  const gen = await store.generation("netflix:42");
  const scopeKey = JSON.stringify(["netflix:42", "track-en", "en", "zh-Hans", "https://api.invalid/v1/chat/completions", "chat_completions", "m", "{}", "line-v2", "default"]);
  for (let i = 0; i < 150; i++) {
    const textHash = String(i).padStart(64, "0");
    const res = await store.commitCue({
      generation: gen,
      isCurrent: () => true,
      row: makeCueRow({ scopeKey, textHash, cueId: String(i), text: `第 ${i} 句`, approxStartMs: i * 1000 }),
    }, { mode: "local", maxBytes: 50 * 1024 * 1024 });
    assert.equal(res.ok, true);
  }
  assert.equal(cueEntriesFullScans, 0, "写入 150 条 cue 不得触发 cueEntries 全表 getAll 扫描");

  const stats = await store.stats("netflix:42");
  assert.equal(stats.subtitleCount, 150);
  assert.equal(stats.currentEpisodeSubtitleCount, 150);
  assert.equal(stats.episodeCount, 1);

  countingRead = true;
  const rows = await store.readCues(scopeKey, { mode: "local" });
  countingRead = false;
  assert.equal(rows.length, 150);
  assert.equal(scopePutsDuringRead, 1, "读取整集只需 touch 一次 cacheScopes.lastUsedAt");
});

test("capacity LRU evicts oldest scope first via cursor", async () => {
  const harness = createIndexedDBHarness();
  const { store } = await storeFor(harness);
  const scopeA = JSON.stringify(["netflix:old", "track-en", "en", "zh-Hans", "https://api.invalid/v1/chat/completions", "chat_completions", "m", "{}", "line-v2", "default"]);
  const scopeB = JSON.stringify(["netflix:new", "track-en", "en", "zh-Hans", "https://api.invalid/v1/chat/completions", "chat_completions", "m", "{}", "line-v2", "default"]);
  const genOld = await store.generation("netflix:old");
  const genNew = await store.generation("netflix:new");
  const big = "甲".repeat(400);

  await store.commitCue({ generation: genOld, isCurrent: () => true, row: makeCueRow({ scopeKey: scopeA, mediaId: "netflix:old", text: big }) }, { maxBytes: 0 });
  await new Promise((r) => setTimeout(r, 10));
  await store.commitCue({ generation: genNew, isCurrent: () => true, row: makeCueRow({ scopeKey: scopeB, mediaId: "netflix:new", text: big }) }, { maxBytes: 2000 });

  assert.deepEqual(structuredClone(await store.readCues(scopeA)), []);
  assert.equal((await store.readCues(scopeB)).length, 1);
});

test("Japanese candidate selections use exact identity, share cache capacity, and obey clear generations", async () => {
  const { store } = await storeFor(createIndexedDBHarness());
  const mediaId = "netflix:42";
  const generation = await store.generation(mediaId);
  const identity = JSON.stringify({ mediaId, body: "生物", contextBefore: ["研究"], contextAfter: [], semantics: "ja-v1" });
  const cacheKey = await store.hash(identity);
  const selections = [{ start: 0, end: 2, candidateId: "ipadic:reading-a" }];
  assert.equal((await store.commitJapaneseAnnotation({ cacheKey, identityJson: identity, mediaId, selections, generation }, { maxBytes: 4096 })).persisted, true);
  const hit = await store.readJapaneseAnnotation(cacheKey, identity, { maxBytes: 4096 });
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

test("diagnostic and cache clear preserve each other's records", async () => {
  const harness = createIndexedDBHarness();
  const { modules } = await loadModuleGraph({
    modules: {
      cache: new URL("../../extension/src/background/translation_cache_store.ts", import.meta.url),
      diagnostics: new URL("../../extension/src/background/diagnostics_store.ts", import.meta.url),
    },
    globals: { indexedDB: harness.indexedDB, IDBKeyRange, crypto: cryptoStub },
  });
  await modules.diagnostics.initialize();
  const gen = await modules.cache.generation("netflix:42");
  await modules.cache.commitCue({ generation: gen, isCurrent: () => true, row: makeCueRow() }, { mode: "local" });
  await modules.diagnostics.captureStart({ at: Date.now() }, true);
  await modules.diagnostics.clear();
  assert.equal((await modules.cache.stats("netflix:42")).currentEpisodeSubtitleCount, 1);
  const handle = await modules.diagnostics.captureStart({ at: Date.now() }, true);
  await modules.cache.clear();
  assert.equal((await modules.diagnostics.detail(handle.id, handle.generation)).record.state, "pending");
});

test("0.4.0 default empty-string styleGuide hash migrates and Read-Repairs into cueEntries", async () => {
  const harness = createIndexedDBHarness();
  const emptySha256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  const sourceVersion = "c".repeat(64);
  await seedV11DatabaseWithLegacyCues(harness, [{
    identityKey: "legacy-040",
    cueId: "0",
    text: "旧版默认风格译文",
    bytes: 32,
    identity: {
      mediaId: "netflix:42",
      sourceTrackKey: "track-en",
      sourceVersion,
      sourceLanguage: "en",
      targetLanguage: "zh-Hans",
      providerId: "old-id",
      endpoint: "https://api.invalid/v1/chat/completions",
      apiKind: "chat_completions",
      model: "m",
      modelParametersKey: "{}",
      promptVersion: "line-v2",
      styleGuideKey: emptySha256,
    },
  }]);
  const { store, key } = await storeFor(harness);
  const scopeKey = JSON.stringify([
    "netflix:42", "track-en", "en", "zh-Hans",
    "https://api.invalid/v1/chat/completions", "chat_completions", "m", "{}", "line-v2", "default",
  ]);
  const cues = await key.buildCueContentDescriptors([{ startMs: 1000, endMs: 2000, text: "Hello." }]);
  const hits = await store.readCues(scopeKey, { mode: "local", cues, sourceVersion });
  assert.deepEqual(structuredClone(hits), [{ id: "0", text: "旧版默认风格译文" }]);
  assert.equal(harness.snapshot("bilayer-background").cueEntries.length, 1);
  assert.equal(harness.snapshot("bilayer-background").cues.length, 0);
});

test.each(["local", "session"])("intro-inserted duplicate short phrase allocates a free occurrence slot in %s mode and preserves rewatch alignment", async (mode) => {
  const harness = createIndexedDBHarness();
  const { store, key } = await storeFor(harness);
  const scopeKey = JSON.stringify([
    "netflix:42", "track-en", "en", "zh-Hans",
    "https://api.invalid/v1/chat/completions", "chat_completions", "m", "{}", "line-v2", "default",
  ]);
  const textHash = await key.sha256Hex("Right.");
  const generation = await store.generation("netflix:42");
  const commit = (occ, startMs, text, cueId) => store.commitCue({
    generation,
    isCurrent: () => true,
    row: makeCueRow({ scopeKey, cueId, textHash, occurrenceIndex: occ, approxStartMs: startMs, text }),
  }, { mode });

  assert.equal((await commit(0, 60_000, "没错（60s）", "0")).ok, true);
  assert.equal((await commit(1, 120_000, "对啊（120s）", "1")).ok, true);
  // 同一时间点冲突文本仍返回 conflict
  assert.equal((await commit(0, 60_000, "冲突译文", "0")).reason, "conflict");
  // 片头 5s 插入相同短句（时间线 occ=0）：分配空槽 occ=2，不冲突也不覆盖 60s
  const introRes = await commit(0, 5_000, "好的（5s）", "intro");
  assert.equal(introRes.ok, true);
  assert.equal(introRes.inserted, true);

  // 重看（含 +10s 整体漂移）三条都能精确对齐
  const rewatch = [
    { id: "q0", textHash, occurrenceIndex: 0, approxStartMs: 5_000 },
    { id: "q1", textHash, occurrenceIndex: 1, approxStartMs: 70_000 },
    { id: "q2", textHash, occurrenceIndex: 2, approxStartMs: 130_000 },
  ];
  assert.deepEqual(structuredClone(await store.readCues(scopeKey, { settings: { mode }, cues: rewatch })), [
    { id: "q0", text: "好的（5s）" },
    { id: "q1", text: "没错（60s）" },
    { id: "q2", text: "对啊（120s）" },
  ]);
});

test("failed schema rebuild rolls back the old database and opener retries", async () => {
  const harness = createIndexedDBHarness();
  await new Promise((resolve, reject) => {
    const request = harness.indexedDB.open("bilayer-background", 3);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("cacheSources", { keyPath: "sourceId" });
      db.createObjectStore("cacheBatches", { keyPath: "id" });
      db.createObjectStore("meta", { keyPath: "key" });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(["cacheSources", "meta"], "readwrite");
      tx.objectStore("cacheSources").put({ sourceId: "legacy", texts: ["old"] });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = tx.onerror = () => reject(tx.error);
    };
  });
  const originalOpen = harness.indexedDB.open;
  let fail = true;
  harness.indexedDB.open = (...args) => {
    const request = originalOpen(...args);
    let upgrade;
    Object.defineProperty(request, "onupgradeneeded", {
      set(callback) { upgrade = callback; },
      get() {
        return (event) => {
          upgrade?.(event);
          if (fail) throw new Error("synthetic_upgrade_failure");
        };
      },
    });
    return request;
  };
  const { store } = await storeFor(harness);
  await assert.rejects(store.open(), /synthetic_upgrade_failure/);
  assert.equal(harness.snapshot("bilayer-background").cacheSources[0].sourceId, "legacy");
  fail = false;
  assert.equal((await store.open()).version, 12);
  assert.equal(harness.snapshot("bilayer-background").cacheSources, undefined);
});

test("enforceCap evicts legacy cues and annotations via cursor without calling getAll", async () => {
  const harness = createIndexedDBHarness();
  const sourceVersion = "d".repeat(64);
  await seedV11DatabaseWithLegacyCues(harness, [
    {
      identityKey: "legacy-big",
      cueId: "0",
      text: "旧".repeat(400),
      bytes: 1200,
      identity: {
        mediaId: "netflix:old",
        sourceTrackKey: "track-en",
        sourceVersion,
        sourceLanguage: "en",
        targetLanguage: "zh-Hans",
        endpoint: "https://api.invalid/v1/chat/completions",
        apiKind: "chat_completions",
        model: "m",
        modelParametersKey: "{}",
        promptVersion: "line-v2",
        styleGuideKey: "default",
      },
    },
  ]);
  const { store } = await storeFor(harness);
  const gen = await store.generation("netflix:42");
  // 先预热 totalBytes 账本，再拦截后续 enforceCap 中的 getAll 调用
  await store.commitCue({
    generation: gen,
    isCurrent: () => true,
    row: makeCueRow({ text: "预热" }),
  }, { maxBytes: 0 });
  const db = await store.open();
  const origTx = db.transaction.bind(db);
  db.transaction = (...args) => {
    const tx = origTx(...args);
    const origStore = tx.objectStore.bind(tx);
    tx.objectStore = (name) => {
      const os = origStore(name);
      if (name === "cues" || name === "japaneseAnnotationRows") {
        os.getAll = () => { throw new Error(`unexpected getAll on ${name}`); };
      }
      return os;
    };
    return tx;
  };
  await store.commitCue({
    generation: gen,
    isCurrent: () => true,
    row: makeCueRow({ cueId: "1", textHash: "b".repeat(64), text: "新译文" }),
  }, { maxBytes: 800 });
  assert.equal(harness.snapshot("bilayer-background").cues.length, 0);
});
