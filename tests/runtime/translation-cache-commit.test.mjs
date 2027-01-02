// [INPUT]: 依赖缓存提交服务、缓存存储、内容寻址工具与 IndexedDB 测试夹具。
// [OUTPUT]: 验证 Scope 身份、内容寻址位移匹配、服务重建复用、默认风格不变、会话刷盘与清除事务。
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
    key: new URL("../../extension/src/translationCacheKey.ts", import.meta.url),
    defaults: new URL("../../extension/src/settingsDefaults.ts", import.meta.url),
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
    key: new URL("../../extension/src/translationCacheKey.ts", import.meta.url),
  }, globals: { indexedDB: harness.indexedDB, IDBKeyRange, Date } });
  const policy = options.policyPreferences ? modules.commit.createCachePolicy({ read: async () => options.policyPreferences }) : undefined;
  return { ...modules, cache: modules.commit.createTranslationCacheCommit({ settings: options.settings, policy }) };
}

test.each(["local", "session"])("%s identical cue commits are idempotent; a conflicting body preserves the first accepted text", async (mode) => {
  const { cache, conflicts, identity } = await setup({ mode });
  const session = await cache.prepare(identity);
  const input = { identity, id: "42", sourceText: "Hello", text: "第一条译文", blockId: "block", generation: 4, planRevision: 7 };
  const outcomes = await Promise.all([session.commit(input), session.commit(input)]);
  assert.equal(outcomes.every(row => row.ok), true);
  assert.equal(outcomes.filter(row => row.ok && row.inserted).length, 1);
  assert.equal((await session.commit({ ...input, text: "另一条" })).reason, "conflict");
  assert.deepEqual(structuredClone(await cache.read(identity)), [{ id: "42", text: "第一条译文" }]);
  assert.equal(conflicts[0].existingText, "第一条译文");
  assert.equal(conflicts[0].text, "另一条");
});

test("scope isolates endpoint, API, media, track, languages, model, parameters and custom style while ignoring providerId and sourceVersion", async () => {
  const { cache, commit, store, identity, defaults } = await setup();
  const session = await cache.prepare(identity);
  const input = { identity, id: "108", sourceText: "Line", text: "原译文", blockId: "b", generation: 4, planRevision: 7 };
  assert.equal((await session.commit(input)).ok, true);

  for (const change of [
    { endpoint: "https://else.invalid/v1/responses" },
    { apiKind: "chat_completions" },
    { mediaId: "netflix:else" },
    { sourceTrackKey: "other" },
    { sourceLanguage: "en" },
    { targetLanguage: "ko" },
    { model: "other" },
    { modelParametersKey: '{"temperature":0.7}' },
    { promptVersion: "future" },
    { styleGuideKey: "another-guide" },
  ]) {
    assert.deepEqual(structuredClone(await cache.read({ ...identity, ...change })), []);
  }

  // 删除并重添同一服务（随机新 providerId）或旋转密钥/请求头/改变 sourceVersion，缓存身份保持完全一致！
  assert.deepEqual(
    structuredClone(await commit.completeTranslationIdentity(
      { ...playback, sourceVersion: "b".repeat(64) },
      { ...provider, id: "brand-new-random-uuid", credential: "rotated", headers: [{ name: "X-Secret", value: "rotated" }] },
    )),
    structuredClone(identity),
  );
  assert.equal("providerId" in identity, false);
  assert.equal("sourceVersion" in identity, false);
  assert.equal("styleGuide" in identity, false);

  // 默认内置风格（空值 / 历史中文 / 当前英文）统一归一为 "default"，不受文案微调影响。
  const defaultEn = await commit.completeTranslationIdentity({ ...playback, styleGuide: defaults.DEFAULT_TRANSLATION_PROMPT }, provider);
  const defaultZh = await commit.completeTranslationIdentity({ ...playback, styleGuide: defaults.LEGACY_TRANSLATION_PROMPT_ZH }, provider);
  const defaultEmpty = await commit.completeTranslationIdentity({ ...playback, styleGuide: "" }, provider);
  assert.equal(defaultEn.styleGuideKey, "default");
  assert.equal(defaultZh.styleGuideKey, "default");
  assert.equal(defaultEmpty.styleGuideKey, "default");

  await store.clear(playback.mediaId);
  assert.equal((await session.commit({ ...input, id: "17" })).reason, "stale_generation");
  assert.deepEqual(structuredClone(await cache.read(identity)), []);
});

test("single cue edit, intro insertion, timeline shift and repeated short phrases preserve unaffected translations", async () => {
  const { cache, key, identity } = await setup({ mode: "local" });
  const original = [
    { startMs: 1000, endMs: 2000, text: "First line." },
    { startMs: 3000, endMs: 4000, text: "Right." },
    { startMs: 10000, endMs: 11000, text: "Middle line." },
    { startMs: 25000, endMs: 26000, text: "Right." },
  ];
  const origDesc = await key.buildCueContentDescriptors(original);
  const session = await cache.prepare(identity);
  const translations = ["第一句", "没错（早）", "中间一句", "对啊（晚）"];
  for (let i = 0; i < original.length; i++) {
    const res = await session.commit({
      identity,
      id: origDesc[i].id,
      sourceText: original[i].text,
      occurrenceIndex: origDesc[i].occurrenceIndex,
      approxStartMs: origDesc[i].approxStartMs,
      text: translations[i],
      blockId: "b",
      generation: 1,
      planRevision: 1,
    });
    assert.equal(res.ok, true);
  }

  // 单句修订：只有被改的那句未命中
  const edited = original.map((cue, i) => i === 2 ? { ...cue, text: "Middle line edited." } : cue);
  const editedDesc = await key.buildCueContentDescriptors(edited);
  assert.deepEqual(structuredClone(await cache.read(identity, { cues: editedDesc })), [
    { id: "0", text: "第一句" },
    { id: "1", text: "没错（早）" },
    { id: "3", text: "对啊（晚）" },
  ]);

  // 片头插入新 "Right." 并整体后移 5000ms：原先两条 "Right." 依靠 deltaMs + approxStartMs 各自命中自己的译文，只有片头新 "Right." 未命中！
  const shifted = [
    { startMs: 500, endMs: 1500, text: "Previously on..." },
    { startMs: 2000, endMs: 3000, text: "Right." },
    { startMs: 6000, endMs: 7000, text: "First line." },
    { startMs: 8000, endMs: 9000, text: "Right." },
    { startMs: 15000, endMs: 16000, text: "Middle line." },
    { startMs: 30000, endMs: 31000, text: "Right." },
  ];
  const shiftedDesc = await key.buildCueContentDescriptors(shifted);
  assert.deepEqual(structuredClone(await cache.read(identity, { cues: shiftedDesc })), [
    { id: "2", text: "第一句" },
    { id: "3", text: "没错（早）" },
    { id: "4", text: "中间一句" },
    { id: "5", text: "对啊（晚）" },
  ]);
});

test("per-work isolation keeps identical source cues separated across mediaId", async () => {
  const { cache, key, commit } = await setup({ mode: "local" });
  const idA = await commit.completeTranslationIdentity({ ...playback, mediaId: "netflix:work-a" }, provider);
  const idB = await commit.completeTranslationIdentity({ ...playback, mediaId: "netflix:work-b" }, provider);
  const cues = [{ startMs: 1000, endMs: 2000, text: "Boss" }];
  const desc = await key.buildCueContentDescriptors(cues);

  await (await cache.prepare(idA)).commit({ identity: idA, id: "0", sourceText: "Boss", text: "老大", blockId: "b", generation: 1, planRevision: 1 });
  await (await cache.prepare(idB)).commit({ identity: idB, id: "0", sourceText: "Boss", text: "社长", blockId: "b", generation: 1, planRevision: 1 });

  assert.deepEqual(structuredClone(await cache.read(idA, { cues: desc })), [{ id: "0", text: "老大" }]);
  assert.deepEqual(structuredClone(await cache.read(idB, { cues: desc })), [{ id: "0", text: "社长" }]);
});

test("session mode keeps cues in memory until flushSessionToLocal persists them for restart", async () => {
  const { cache, store, identity, harness } = await setup({}, { aiCacheMode: "session" });
  const session = await cache.prepare(identity);
  assert.equal((await session.commit({ identity, id: "42", sourceText: "Hello", text: "会话内译文", blockId: "b", generation: 4, planRevision: 7 })).ok, true);
  assert.equal(harness.snapshot("bilayer-background").cueEntries.length, 0);

  const flushed = await store.flushSessionToLocal({ mode: "local" });
  assert.equal(flushed.ok, true);
  assert.equal(flushed.flushedCount, 1);

  const restarted = await reload(harness, { policyPreferences: { aiCacheMode: "local" } });
  assert.deepEqual(structuredClone(await restarted.cache.read(identity)), [{ id: "42", text: "会话内译文" }]);
});

test("cache policy defaults to local mode with capacity-only LRU (no retentionDays)", async () => {
  const { commit } = await setup();
  const resolve = (preferences) => JSON.parse(JSON.stringify(commit.resolveCachePolicy(preferences)));
  assert.deepEqual(resolve({}), { mode: "local", maxBytes: 256 * 1048576 });
  assert.deepEqual(resolve({ aiCacheMode: "session", aiCacheMaxMiB: 32 }), { mode: "session", maxBytes: 32 * 1048576 });
  assert.deepEqual(resolve({ aiCacheMode: "local", aiCacheMaxMiB: 0 }), { mode: "local", maxBytes: 0 });
  assert.deepEqual(resolve({ aiCacheMode: "nonsense", aiCacheMaxMiB: -1 }), { mode: "local", maxBytes: 256 * 1048576 });
});

test("same-text recommit preserves the first createdAt and provenance", async () => {
  const { cache, identity, harness, advance } = await setup();
  const session = await cache.prepare(identity);
  const first = { identity, id: "42", sourceText: "Same", text: "同一句译文", blockId: "first-block", generation: 4, planRevision: 7 };
  assert.equal((await session.commit(first)).inserted, true);
  advance(1234);
  assert.equal((await session.commit({ ...first, blockId: "later-block", generation: 5, planRevision: 8 })).inserted, false);
  const rows = harness.snapshot("bilayer-background").cueEntries;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].createdAt, 2_000_000_000_000);
  assert.deepEqual(rows[0].provenance, { blockId: "first-block", generation: 4, planRevision: 7 });
});

test("isCurrent false rejects with context_changed and writes no cue", async () => {
  const { cache, identity, harness } = await setup();
  const session = await cache.prepare(identity, () => false);
  const result = await session.commit({ identity, id: "108", sourceText: "Late", text: "迟到正文", blockId: "stale-block", generation: 4, planRevision: 7 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "context_changed");
  assert.equal(harness.snapshot("bilayer-background").cueEntries.length, 0);
});

test("one policy read serves the whole commit session", async () => {
  const { cache, policyReads, identity } = await setup({}, { aiCacheMode: "local" });
  const session = await cache.prepare(identity);
  for (const id of ["1", "2", "3"]) {
    assert.equal((await session.commit({ identity, id, sourceText: `S${id}`, text: `正文${id}`, blockId: "b", generation: 4, planRevision: 7 })).ok, true);
  }
  assert.equal(policyReads.length, 1);
});

test("local mode persists accepted cues for the next background instance by default", async () => {
  const { cache, identity, harness } = await setup({}, {});
  const session = await cache.prepare(identity);
  assert.equal((await session.commit({ identity, id: "42", sourceText: "Persist", text: "本机译文", blockId: "b", generation: 4, planRevision: 7 })).ok, true);
  assert.equal(harness.snapshot("bilayer-background").cueEntries.length, 1);

  const restarted = await reload(harness, { policyPreferences: {} });
  assert.deepEqual(structuredClone(await restarted.cache.read(identity)), [{ id: "42", text: "本机译文" }]);
});

test.each(["episode", "global"])("an aborted %s clear preserves cues and generations until a successful retry", async (scope) => {
  const { cache, commit, store, identity } = await setup({ mode: "session" });
  const other = { ...identity, mediaId: "netflix:other" };
  const local = commit.createTranslationCacheCommit({ settings: { mode: "local" } });
  const lease = await cache.prepare(identity);
  const input = { identity, id: "42", sourceText: "Title", text: "原标题", blockId: "b", generation: 4, planRevision: 7 };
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
  assert.equal((await lease.commit({ ...input, id: "43", sourceText: "Title2" })).ok, true);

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

test("in-flight session commit switches to local IDB after flushSessionToLocal and mode flip", async () => {
  const modeState = { aiCacheMode: "session", aiCacheMaxMiB: 256 };
  const { cache, store, identity, harness } = await setup({}, modeState);
  const session = await cache.prepare(identity);
  assert.equal((await session.commit({
    identity, id: "0", sourceText: "First", text: "第一句", blockId: "b", generation: 1, planRevision: 1,
  })).ok, true);

  // 播放途中切到保存在本机：刷盘并将后续字幕持久化到 IndexedDB
  modeState.aiCacheMode = "local";
  const flushed = await store.flushSessionToLocal({ mode: "local", maxBytes: 256 * 1024 * 1024 });
  assert.equal(flushed.ok, true);
  assert.equal(flushed.flushedCount, 1);

  assert.equal((await session.commit({
    identity, id: "1", sourceText: "Second", text: "第二句", blockId: "b", generation: 1, planRevision: 1,
  })).ok, true);

  const restarted = await reload(harness, { policyPreferences: { aiCacheMode: "local", aiCacheMaxMiB: 256 } });
  assert.deepEqual(structuredClone(await restarted.cache.read(identity)), [
    { id: "0", text: "第一句" },
    { id: "1", text: "第二句" },
  ]);
});
