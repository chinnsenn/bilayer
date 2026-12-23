// [INPUT]: 依赖缓存提交服务、缓存存储与 IndexedDB 测试夹具。
// [OUTPUT]: 验证 cue 身份、容量、保留期和清除事务的可见结果。
// [POS]: tests/runtime 中从 cue 提交入口覆盖本机与会话缓存的业务测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";

const provider = { id: "fixture", model: "model", apiKind: "responses", endpoint: "https://fixture.invalid/v1/responses", credential: "synthetic-secret", headers: [], modelParameters: {} };
const playback = { mediaId: "netflix:media", sourceTrackKey: "actual-ja", sourceVersion: "a".repeat(64),
  sourceLanguage: "ja", targetLanguage: "zh-Hans", styleGuide: "口语一点" };
async function setup(settings = {}, policyPreferences = null, harness = createIndexedDBHarness()) {
  let now = 2_000_000_000_000;
  class TestDate extends Date { static now() { return now; } }
  const { modules } = await loadModuleGraph({ modules: {
    commit: new URL("../../extension/src/background/translation_cache_commit.ts", import.meta.url),
    store: new URL("../../extension/src/background/translation_cache_store.ts", import.meta.url),
  }, globals: { indexedDB: harness.indexedDB, IDBKeyRange, Date: TestDate } });
  const conflicts = [], policyReads = [];
  const policy = policyPreferences
    ? modules.commit.createCachePolicy({ read: async () => { policyReads.push(1); return policyPreferences; } })
    : undefined;
  const cache = modules.commit.createTranslationCacheCommit({ settings, policy, onConflict: row => conflicts.push(structuredClone(row)) });
  const identity = await modules.commit.completeTranslationIdentity(playback, provider);
  return { ...modules, cache, conflicts, identity, harness, policy, policyReads, advance: ms => { now += ms; } };
}
/** 同一 IndexedDB 上的另一个 background 实例：等价于 worker 重建 / 新的浏览器会话。 */
async function reload(harness, options = {}) {
  const { modules } = await loadModuleGraph({ modules: {
    commit: new URL("../../extension/src/background/translation_cache_commit.ts", import.meta.url),
    store: new URL("../../extension/src/background/translation_cache_store.ts", import.meta.url),
  }, globals: { indexedDB: harness.indexedDB, IDBKeyRange, Date } });
  const policy = options.policyPreferences ? modules.commit.createCachePolicy({ read: async () => options.policyPreferences }) : undefined;
  return { ...modules, cache: modules.commit.createTranslationCacheCommit({ settings: options.settings, policy }) };
}
test.each(["local", "session"])("%s identical cue commits are idempotent; a conflicting body preserves the first accepted text", async (mode) => {
  const { cache, conflicts, identity } = await setup({ mode });
  const session = await cache.prepare(identity);
  const input = { identity, id: "42", text: "第一条译文", blockId: "block", generation: 4, planRevision: 7 };
  const outcomes = await Promise.all([session.commit(input), session.commit(input)]);
  assert.equal(outcomes.every(row => row.ok), true);
  assert.equal(outcomes.filter(row => row.ok && row.inserted).length, 1);
  assert.equal((await session.commit({ ...input, text: "另一条" })).reason, "conflict");
  assert.deepEqual(structuredClone(await cache.read(identity)), [{ id: "42", text: "第一条译文" }]);
  assert.equal(conflicts[0].existingText, "第一条译文");
  assert.equal(conflicts[0].text, "另一条");
});
test("full identities isolate endpoint, API, media, actual track, languages, model parameters and semantics; clear fences old commits", async () => {
  const { cache, commit, store, identity } = await setup();
  const session = await cache.prepare(identity);
  const input = { identity, id: "108", text: "原译文", blockId: "b", generation: 4, planRevision: 7 };
  assert.equal((await session.commit(input)).ok, true);
  for (const change of [{ endpoint: "https://else.invalid/v1/responses" }, { apiKind: "chat_completions" }, { mediaId: "netflix:else" },
    { sourceTrackKey: "other" }, { sourceVersion: "b".repeat(64) }, { sourceLanguage: "en" }, { targetLanguage: "ko" }, { providerId: "other" }, { model: "other" },
    { modelParametersKey: '{"temperature":0.7}' }, { promptVersion: "future" }, { styleGuideKey: "another-guide" }]) {
    assert.deepEqual(structuredClone(await cache.read({ ...identity, ...change })), []);
  }
  assert.deepEqual(structuredClone(await commit.completeTranslationIdentity(playback, { ...provider, credential: "rotated", headers: [{ name: "X-Secret", value: "rotated" }] })), structuredClone(identity));
  // 风格指南正文不进身份、摘要必须进：改指南即换身份。
  assert.equal("styleGuide" in identity, false);
  assert.equal(typeof identity.styleGuideKey, "string");
  for (const styleGuide of ["", "更口语一点"]) {
    assert.deepEqual(structuredClone(await cache.read({ ...identity,
      styleGuideKey: (await commit.completeTranslationIdentity({ ...playback, styleGuide }, provider)).styleGuideKey })), []);
  }
  assert.deepEqual(structuredClone(await commit.completeTranslationIdentity({ ...playback, styleGuide: "口语一点" }, provider)), structuredClone(identity));
  await store.clear(playback.mediaId);
  assert.equal((await session.commit({ ...input, id: "17" })).reason, "stale_generation");
  assert.deepEqual(structuredClone(await cache.read(identity)), []);
});
test("cue rows use a compound key and an indexed identity read without legacy source or batch records", async () => {
  const { cache, store, identity, harness, commit } = await setup();
  const session = await cache.prepare(identity);
  for (const [id, text] of [["17", "首句"], ["42", "次句"]]) {
    assert.equal((await session.commit({ identity, id, text, blockId: "b", generation: 4, planRevision: 7 })).ok, true);
  }
  const snapshot = harness.snapshot("bilayer-background");
  assert.equal(snapshot.cacheSources.length, 0);
  assert.equal(snapshot.cacheBatches.length, 0);
  assert.equal(snapshot.cues.length, 2);
  assert.deepEqual(snapshot.cues.map(row => row.cueId).sort(), ["17", "42"]);
  const db = await store.open(), transaction = db.transaction.bind(db);
  let indexedReads = 0;
  db.transaction = (...args) => {
    const tx = transaction(...args), objectStore = tx.objectStore.bind(tx);
    tx.objectStore = name => {
      const table = objectStore(name);
      if (name === "cues") {
        table.getAll = () => assert.fail("cue identity projection must not scan the table");
        const index = table.index.bind(table);
        table.index = name => {
          assert.equal(name, "identityKey");
          const selected = index(name), getAll = selected.getAll.bind(selected);
          selected.getAll = key => { assert.equal(key, commit.translationIdentityKey(identity)); indexedReads++; return getAll(key); };
          return selected;
        };
      }
      return table;
    };
    return tx;
  };
  assert.deepEqual(structuredClone(await cache.read(identity)), [{ id: "17", text: "首句" }, { id: "42", text: "次句" }]);
  assert.equal(indexedReads, 1);
});
test("cue cap includes actual row bytes and evicts the least recently used cue independently", async () => {
  const { cache, store, identity, advance } = await setup({ maxBytes: 2400 });
  const session = await cache.prepare(identity);
  const input = { identity, blockId: "b", generation: 4, planRevision: 7 };
  assert.equal((await session.commit({ ...input, id: "17", text: "甲".repeat(400) })).ok, true);
  assert.equal((await store.stats(identity.mediaId)).subtitleCount, 1);
  advance(1000);
  assert.equal((await session.commit({ ...input, id: "42", text: "乙".repeat(400) })).ok, true);
  assert.deepEqual(structuredClone(await cache.read(identity)), [{ id: "42", text: "乙".repeat(400) }]);
  const stats = await store.stats(identity.mediaId);
  assert.equal(stats.subtitleCount, 1); assert.equal(stats.currentEpisodeSubtitleCount, 1);
  assert.equal(stats.episodeCount, 1); assert.ok(stats.bytes >= 1200 && stats.bytes <= 2400);
  assert.equal(stats.currentEpisodeBytes, stats.bytes);
});
test("cue retention and media/global clear share generations without erasing another media", async () => {
  const { cache, store, identity, advance } = await setup({ retentionDays: 1 });
  const other = { ...identity, mediaId: "netflix:other" };
  const a = await cache.prepare(identity), b = await cache.prepare(other);
  const input = { id: "108", text: "旧句", blockId: "b", generation: 4, planRevision: 7 };
  await a.commit({ ...input, identity }); await b.commit({ ...input, identity: other });
  await store.clear(identity.mediaId);
  assert.deepEqual(structuredClone(await cache.read(identity)), []);
  assert.deepEqual(structuredClone(await cache.read(other)), [{ id: "108", text: "旧句" }]);
  assert.equal((await a.commit({ ...input, identity })).reason, "stale_generation");
  advance(2 * 86400000);
  assert.deepEqual(structuredClone(await cache.read(other)), []);
  assert.equal((await store.stats()).subtitleCount, 0);
  const current = await cache.prepare(other); await current.commit({ ...input, identity: other });
  await store.clear();
  assert.deepEqual(structuredClone(await cache.read(other)), []);
  assert.equal((await current.commit({ ...input, identity: other, id: "42" })).reason, "stale_generation");
});
test("same-text recommit preserves the first createdAt and provenance", async () => {
  const { cache, identity, harness, advance } = await setup();
  const session = await cache.prepare(identity);
  const first = { identity, id: "42", text: "同一句译文", blockId: "first-block", generation: 4, planRevision: 7 };
  const firstResult = await session.commit(first);
  assert.equal(firstResult.inserted, true);
  advance(1234);
  const repeatedResult = await session.commit({ ...first, blockId: "later-block", generation: 5, planRevision: 8 });
  assert.equal(repeatedResult.inserted, false);
  const rows = harness.snapshot("bilayer-background").cues;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].createdAt, 2_000_000_000_000);
  assert.deepEqual(rows[0].provenance, { blockId: "first-block", generation: 4, planRevision: 7 });
  assert.equal(rows[0].lastUsedAt, 2_000_000_001_234);
});
test("isCurrent false rejects with context_changed and writes no cue", async () => {
  const { cache, identity, harness } = await setup();
  const session = await cache.prepare(identity, () => false);
  const result = await session.commit({ identity, id: "108", text: "迟到正文", blockId: "stale-block", generation: 4, planRevision: 7 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "context_changed");
  assert.equal(harness.snapshot("bilayer-background").cues.length, 0);
  assert.deepEqual(structuredClone(await cache.read(identity)), []);
});
test("cache policy resolves mode, retention and capacity in one place; missing limits use documented defaults", async () => {
  const { commit } = await setup();
  const resolve = (preferences) => JSON.parse(JSON.stringify(commit.resolveCachePolicy(preferences)));
  assert.deepEqual(resolve({}), { mode: "session", retentionDays: 30, maxBytes: 256 * 1048576 });
  assert.deepEqual(resolve({ aiCacheMode: "local", aiCacheRetentionDays: 7, aiCacheMaxMiB: 32 }),
    { mode: "local", retentionDays: 7, maxBytes: 32 * 1048576 });
  // 设置页写明 0 = 不限，显式 0 保留该语义；只有缺失/非法才落到默认上限。
  assert.deepEqual(resolve({ aiCacheMode: "local", aiCacheRetentionDays: 0, aiCacheMaxMiB: 0 }),
    { mode: "local", retentionDays: 0, maxBytes: 0 });
  assert.deepEqual(resolve({ aiCacheMode: "nonsense", aiCacheRetentionDays: "soon", aiCacheMaxMiB: -1 }),
    { mode: "session", retentionDays: 30, maxBytes: 256 * 1048576 });
});
test("one policy read serves the whole commit session", async () => {
  const { cache, policyReads, identity } = await setup({}, { aiCacheMode: "local" });
  const session = await cache.prepare(identity);
  for (const id of ["1", "2", "3"]) {
    assert.equal((await session.commit({ identity, id, text: `正文${id}`, blockId: "b", generation: 4, planRevision: 7 })).ok, true);
  }
  assert.equal(policyReads.length, 1);
});
test("session mode keeps accepted cues in the background instance only, never on disk", async () => {
  const { cache, identity, harness } = await setup({}, { aiCacheMode: "session" });
  const session = await cache.prepare(identity);
  assert.equal((await session.commit({ identity, id: "42", text: "会话内译文", blockId: "b", generation: 4, planRevision: 7 })).ok, true);
  assert.deepEqual(structuredClone(await cache.read(identity)), [{ id: "42", text: "会话内译文" }]);
  assert.equal(harness.snapshot("bilayer-background").cues.length, 0, "session 模式不写 cues 表");

  const restarted = await reload(harness, { policyPreferences: { aiCacheMode: "session" } });
  assert.deepEqual(structuredClone(await restarted.cache.read(identity)), [], "新会话读不到旧会话的逐 cue 译文");
});
test("local mode persists accepted cues for the next background instance", async () => {
  const { cache, identity, harness } = await setup({}, { aiCacheMode: "local" });
  const session = await cache.prepare(identity);
  assert.equal((await session.commit({ identity, id: "42", text: "本机译文", blockId: "b", generation: 4, planRevision: 7 })).ok, true);
  assert.equal(harness.snapshot("bilayer-background").cues.length, 1);

  const restarted = await reload(harness, { policyPreferences: { aiCacheMode: "local" } });
  assert.deepEqual(structuredClone(await restarted.cache.read(identity)), [{ id: "42", text: "本机译文" }]);
});
test.each(["episode", "global"])("an aborted %s clear preserves cues and generations until a successful retry", async (scope) => {
  const { cache, commit, store, identity } = await setup({ mode: "session" });
  const other = { ...identity, mediaId: "netflix:other" };
  const local = commit.createTranslationCacheCommit({ settings: { mode: "local" } });
  const lease = await cache.prepare(identity);
  const input = { identity, id: "42", text: "原标题", blockId: "b", generation: 4, planRevision: 7 };
  const original = [{ id: input.id, text: input.text }];
  assert.equal((await lease.commit(input)).ok, true);
  assert.equal((await (await cache.prepare(other)).commit({ ...input, identity: other })).ok, true);
  assert.equal((await (await local.prepare(identity)).commit(input)).ok, true);
  const before = structuredClone(await store.generation(identity.mediaId));

  const db = await store.open(), transaction = db.transaction.bind(db);
  db.transaction = (...args) => {
    db.transaction = transaction;
    const tx = transaction(...args), objectStore = tx.objectStore.bind(tx);
    tx.objectStore = (name) => {
      const table = objectStore(name);
      if (name === "meta") {
        const put = table.put.bind(table);
        table.put = (row) => {
          const request = put(row);
          request.onsuccess = () => tx.abort();
          return request;
        };
      }
      return table;
    };
    return tx;
  };
  const clear = () => store.clear(scope === "global" ? undefined : identity.mediaId);
  const aborted = assert.rejects(clear(), /storage_idb_transaction/);
  const queuedGeneration = store.generation(identity.mediaId);
  await aborted;
  assert.deepEqual(structuredClone(await queuedGeneration), before);
  assert.deepEqual(structuredClone(await cache.read(identity)), original);
  assert.deepEqual(structuredClone(await cache.read(other)), original);
  assert.deepEqual(structuredClone(await local.read(identity)), original);
  assert.equal((await lease.commit({ ...input, id: "43" })).ok, true);

  assert.equal((await clear()).ok, true);
  assert.deepEqual(structuredClone(await store.generation(identity.mediaId)), {
    global: before.global + Number(scope === "global"),
    episode: before.episode + Number(scope === "episode"),
  });
  assert.deepEqual(structuredClone(await cache.read(identity)), []);
  assert.deepEqual(structuredClone(await cache.read(other)), scope === "global" ? [] : original);
  assert.deepEqual(structuredClone(await local.read(identity)), []);
  assert.equal((await lease.commit(input)).reason, "stale_generation");
});

function afterNextSessionEpisodeRead(db, observe) {
  const transaction = db.transaction.bind(db);
  db.transaction = (stores, mode) => {
    const tx = transaction(stores, mode);
    if (stores !== "meta") return tx;
    db.transaction = transaction;
    const objectStore = tx.objectStore.bind(tx);
    tx.objectStore = (name) => {
      const table = objectStore(name), get = table.get.bind(table);
      table.get = (key) => {
        const request = get(key);
        if (!key.startsWith("translationCacheGeneration:")) return request;
        let onSuccess;
        Object.defineProperty(request, "onsuccess", {
          get: () => () => { onSuccess?.(); observe(tx); },
          set: (handler) => { onSuccess = handler; },
        });
        return request;
      };
      return table;
    };
    return tx;
  };
}

test.each([
  ["successful insert", false, false], ["aborted insert", true, false], ["aborted replacement", true, true],
])("session cue %s publishes only confirmed text", async (_scenario, abort, replace) => {
  const { cache, store, identity } = await setup({ mode: "session" });
  const lease = await cache.prepare(identity);
  const input = { identity, id: "42", text: "本次译文", blockId: "b", generation: 4, planRevision: 7 };
  const original = replace ? [{ id: input.id, text: "已有译文" }] : [];
  if (replace) assert.equal((await lease.commit({ ...input, text: original[0].text })).inserted, true);
  let duringRead;
  afterNextSessionEpisodeRead(await store.open(), (tx) => {
    duringRead = cache.read(identity);
    if (abort) tx.abort();
  });
  const write = replace ? { ...input, replaceExisting: true } : input;
  const pending = lease.commit(write);
  if (abort) await assert.rejects(pending, /storage_idb_transaction/);
  else assert.deepEqual(structuredClone(await pending), { ok: true, inserted: true });
  assert.ok(duringRead);
  assert.deepEqual(structuredClone(await duringRead), original);
  assert.deepEqual(structuredClone(await cache.read(identity)), abort ? original : [{ id: input.id, text: input.text }]);
  if (abort) {
    const retry = { ...write, text: "重试译文" };
    assert.deepEqual(structuredClone(await lease.commit(retry)), { ok: true, inserted: !replace });
    assert.deepEqual(structuredClone(await cache.read(identity)), [{ id: retry.id, text: retry.text }]);
  }
});

test.each([
  ["episode", "clear", "complete"], ["episode", "commit", "complete"],
  ["global", "clear", "complete"], ["global", "commit", "complete"],
  ["episode", "commit", "abort"], ["global", "clear", "abort"],
])("session cue writes around a %s clear with %s queued first and commit %s keep only the fresh row", async (scope, first, commitOutcome) => {
  const started = [];
  const unblocked = Promise.withResolvers();
  let track = false;
  const harness = createIndexedDBHarness({ beforeTransaction({ stores }) {
    if (!track || !stores.includes("meta")) return;
    started.push(stores.includes("cacheSources") ? "clear" : "commit");
    if (started.length === 1) return unblocked.promise;
    if (started.length === 2) unblocked.resolve();
  } });
  const { cache, store, identity } = await setup({ mode: "session" }, null, harness);
  const lease = await cache.prepare(identity);
  const input = { identity, id: "42", text: "旧译文", blockId: "b", generation: 4, planRevision: 7 };
  const clear = () => store.clear(scope === "global" ? undefined : identity.mediaId);
  const abort = commitOutcome === "abort";
  if (abort) afterNextSessionEpisodeRead(await store.open(), (tx) => tx.abort());
  const commit = () => {
    const pending = lease.commit(input);
    return abort ? assert.rejects(pending, /storage_idb_transaction/) : pending;
  };
  track = true;
  const order = first === "clear" ? ["clear", "commit"] : ["commit", "clear"];
  const operations = { clear, commit };
  const pending = order.map((operation) => operations[operation]());
  const fresh = cache.prepare(identity).then((next) => next.commit({ ...input, text: "新译文" }));
  const results = await Promise.all([...pending, fresh]);
  assert.deepEqual(started.slice(0, 2), order);
  assert.equal(results[order.indexOf("clear")].ok, true);
  if (!abort) assert.deepEqual(structuredClone(results[order.indexOf("commit")]), first === "clear"
    ? { ok: false, reason: "stale_generation" } : { ok: true, inserted: true });
  assert.deepEqual(structuredClone(results[2]), { ok: true, inserted: true });
  assert.deepEqual(structuredClone(await cache.read(identity)), [{ id: input.id, text: "新译文" }]);
});
test("local cue retention is measured from last use, so a reused row outlives an untouched one", async () => {
  const { cache, store, identity, advance, commit } = await setup({ mode: "local", retentionDays: 1 });
  const other = { ...identity, styleGuideKey: "another-guide" };
  const generation = await store.generation(identity.mediaId);
  const rowFor = (id, text, identityValue) => ({ identityKey: commit.translationIdentityKey(identityValue), identity: identityValue,
    cueId: id, text, provenance: { blockId: "b", generation: 4, planRevision: 7 }, createdAt: 2_000_000_000_000, lastUsedAt: 2_000_000_000_000, bytes: 0 });
  assert.equal((await store.commitCue({ row: rowFor("17", "常用句", identity), generation, isCurrent: () => true }, { mode: "local", retentionDays: 1 })).ok, true);
  assert.equal((await store.commitCue({ row: rowFor("42", "遗忘句", other), generation, isCurrent: () => true }, { mode: "local", retentionDays: 1 })).ok, true);
  advance(20 * 3600000);
  assert.deepEqual(structuredClone(await cache.read(identity)), [{ id: "17", text: "常用句" }]);
  advance(10 * 3600000);
  assert.deepEqual(structuredClone(await cache.read(identity)), [{ id: "17", text: "常用句" }]);
  assert.deepEqual(structuredClone(await cache.read(other)), [], "超过保留时间且未被使用的行被排除");
});
test("sourceVersion isolates revised text, inserted cue shifts, and ASR regrouping while restoring the exact timeline hits cache", async () => {
  const { modules } = await loadModuleGraph({ modules: {
    key: new URL("../../extension/src/translationCacheKey.ts", import.meta.url),
    commit: new URL("../../extension/src/background/translation_cache_commit.ts", import.meta.url),
    store: new URL("../../extension/src/background/translation_cache_store.ts", import.meta.url),
  }, globals: { indexedDB: createIndexedDBHarness().indexedDB, IDBKeyRange } });
  assert.equal(typeof modules.key.translationSourceVersion, "function", "translationSourceVersion 必须由单源导出");
  const originalCues = [
    { startMs: 0, endMs: 2000, text: "First line." },
    { startMs: 2000, endMs: 4000, text: "Second line." },
  ];
  const sameCountEdited = [
    { startMs: 0, endMs: 2000, text: "First line." },
    { startMs: 2000, endMs: 4000, text: "Second line revised." },
  ];
  const insertedShift = [
    { startMs: 0, endMs: 1000, text: "Inserted intro." },
    { startMs: 1000, endMs: 2000, text: "First line." },
    { startMs: 2000, endMs: 4000, text: "Second line." },
  ];
  const regroupedMerged = [
    { startMs: 0, endMs: 4000, text: "First line. Second line." },
  ];
  const regroupedSplit = [
    { startMs: 0, endMs: 1000, text: "First" },
    { startMs: 1000, endMs: 2000, text: "line." },
    { startMs: 2000, endMs: 4000, text: "Second line." },
  ];
  const originalVersion = await modules.key.translationSourceVersion(originalCues);
  const editedVersion = await modules.key.translationSourceVersion(sameCountEdited);
  const insertedVersion = await modules.key.translationSourceVersion(insertedShift);
  const mergedVersion = await modules.key.translationSourceVersion(regroupedMerged);
  const splitVersion = await modules.key.translationSourceVersion(regroupedSplit);
  const restoredVersion = await modules.key.translationSourceVersion(structuredClone(originalCues));

  assert.match(originalVersion, /^[0-9a-f]{64}$/);
  assert.equal(restoredVersion, originalVersion, "恢复原正文与时间线必须产出相同版本");
  assert.equal(new Set([originalVersion, editedVersion, insertedVersion, mergedVersion, splitVersion]).size, 5);

  const cache = modules.commit.createTranslationCacheCommit({ settings: { mode: "local" } });
  const originalIdentity = await modules.commit.completeTranslationIdentity({ ...playback, sourceVersion: originalVersion }, provider);
  const session = await cache.prepare(originalIdentity);
  assert.equal((await session.commit({ identity: originalIdentity, id: "0", text: "第一句", blockId: "b1", generation: 1, planRevision: 1 })).ok, true);
  assert.equal((await session.commit({ identity: originalIdentity, id: "1", text: "第二句", blockId: "b1", generation: 1, planRevision: 1 })).ok, true);

  for (const [label, version] of [
    ["同轨同数量换正文", editedVersion],
    ["插入 cue 位置位移", insertedVersion],
    ["合并分组变化", mergedVersion],
    ["拆分分组变化", splitVersion],
  ]) {
    const revisedIdentity = await modules.commit.completeTranslationIdentity({ ...playback, sourceVersion: version }, provider);
    assert.deepEqual(structuredClone(await cache.read(revisedIdentity)), [], `${label} 不得命中旧缓存`);
  }
  const restoredIdentity = await modules.commit.completeTranslationIdentity({ ...playback, sourceVersion: restoredVersion }, provider);
  assert.deepEqual(structuredClone(await cache.read(restoredIdentity)), [
    { id: "0", text: "第一句" },
    { id: "1", text: "第二句" },
  ], "恢复原正文与时间线必须命中原缓存");

  for (const badVersion of [undefined, "", "not-hex", "A".repeat(64), "0".repeat(63)]) {
    await assert.rejects(
      () => modules.commit.completeTranslationIdentity({ ...playback, sourceVersion: badVersion }, provider),
      /invalid_source_version/,
      `非法 sourceVersion(${String(badVersion)}) 必须显式拒绝`,
    );
  }
});
