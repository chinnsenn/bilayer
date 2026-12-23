// [INPUT]: 后台用量存储、已初始化的 IndexedDB 与翻译块测试工具。
// [OUTPUT]: 覆盖用量保留、并发累加、清除与计数边界。
// [POS]: 后台用量行为回归，补种旧记录复用当前数据库版本。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";
import { blockStream, createWorker, parameterKey } from "./helpers/translationWorkerHarness.mjs";

async function storeFor(harness) {
  const { modules } = await loadModuleGraph({
    modules: { store: new URL("../../extension/src/background/daily_usage_store.ts", import.meta.url) },
    globals: { indexedDB: harness.indexedDB, IDBKeyRange }
  });
  return modules.store;
}

function timestampAtOffset(anchor, offset) {
  const date = new Date(anchor);
  date.setDate(date.getDate() + offset);
  return date.getTime();
}

function localDay(timestamp) {
  const date = new Date(timestamp);
  return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const baseInput = (at, providerId = "provider-a", providerName = "Example Provider", model = "model-a") => ({
  providerId, providerName, model, at
});

test("clearing usage removes earlier writes and rejects late counts for earlier requests", async () => {
  const store = await storeFor(createIndexedDBHarness());
  const now = Date.now();
  const earlier = baseInput(now - 1);
  const next = baseInput(now + 1);
  await Promise.all([
    store.recordDispatch(earlier),
    store.clearDailyUsage(now),
    store.recordUsage({ ...earlier, usage: { totalTokens: 42 } }),
    store.recordTranslatedCues({ ...earlier, count: 2 }),
    store.recordDispatch(next),
    store.recordUsage({ ...next, usage: { totalTokens: 7 } }),
  ]);
  const [row] = await store.queryDailyUsage(now + 1);
  assert.equal(row.upstreamCalls, 1);
  assert.equal(row.translatedCues, 0);
  assert.equal(row.reportedCalls, 1);
  assert.equal(row.totalTokens, 7);
});

test("usage clear drops an in-flight block's late counters while its history and cached translation finish", async () => {
  let now = new Date(2026, 9, 15, 12).getTime();
  class TestDate extends Date { static now() { return now; } }
  let responseStream;
  let calls = 0;
  const worker = createWorker(async () => {
    if (++calls === 2) return blockStream(["1\t新译文"]);
    assert.equal(calls, 1);
    return new Response(new ReadableStream({ start(controller) { responseStream = controller; } }),
      { headers: { "Content-Type": "text/event-stream" } });
  }, { aiCacheMode: "local" }, true, { aiCacheMode: "local" }, {}, { Date: TestDate });
  const usage = () => worker.asSettings({ type: "BILAYER_GET_DAILY_USAGE" });
  const history = () => worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS" });
  const old = worker.connectBlock();
  assert.equal(old.open().ok, true);
  await waitForCondition(() => responseStream, "old provider request did not dispatch");
  const encoder = new TextEncoder();
  responseStream.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "0\t迟到译文\n" } }] })}\n\n`));
  await waitForCondition(() => old.accepted().length === 1, "old request did not accept the cue before clear");
  assert.equal((await usage()).rows[0].upstreamCalls, 1);
  const pending = await history();
  assert.equal(pending.counts.pending, 1);

  now++;
  assert.equal((await worker.asSettings({ type: "BILAYER_CLEAR_DAILY_USAGE" })).ok, true);
  responseStream.enqueue(encoder.encode(`data: ${JSON.stringify({
    choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
  })}\n\ndata: [DONE]\n\n`));
  responseStream.close();
  await waitForCondition(() => worker.broadcasts.some(({ change }) => change.kind === "finish"), "old block did not finish after clear");
  const finished = await history();
  assert.equal(finished.counts.normal, 1);
  assert.equal(finished.records[0].id, pending.records[0].id);
  assert.equal(finished.records[0].usage.totalTokens, 15);
  assert.equal((await usage()).rows.length, 0);

  now++;
  const fresh = worker.connectBlock();
  assert.equal(fresh.open({ blockId: "new-block", items: [{ id: "1", text: "New cue" }], expectedIds: ["1"] }).ok, true);
  await waitForCondition(() => worker.broadcasts.filter(({ change }) => change.kind === "finish").length === 2, "new block did not finish");
  const cached = await worker({ type: "BILAYER_READ_TRANSLATION_CUES", mediaId: "netflix:42", contextKey: "netflix:42",
    sourceTrackKey: "en", sourceVersion: "a".repeat(64), sourceLanguage: "en", targetLanguage: "zh-Hans",
    cacheIdentity: { providerId: "openai", model: "gpt-4o-mini", modelParametersKey: parameterKey({}) },
  }, worker.blockSender);
  assert.deepEqual(structuredClone(cached.rows), [{ id: "0", text: "迟到译文" }, { id: "1", text: "新译文" }]);
  const report = await usage();
  assert.equal(report.rows.length, 1);
  const [{ upstreamCalls, translatedCues, cacheHits, reportedCalls, totalTokens }] = report.rows;
  assert.deepEqual({ upstreamCalls, translatedCues, cacheHits, reportedCalls, totalTokens },
    { upstreamCalls: 1, translatedCues: 1, cacheHits: 2, reportedCalls: 0, totalTokens: 0 });
});

async function seedUsageBucket(harness, row) {
  return new Promise((resolve, reject) => {
    const request = harness.indexedDB.open("bilayer-background");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(["dailyUsage"], "readwrite");
      tx.objectStore("dailyUsage").put(row);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = tx.onerror = () => reject(tx.error);
    };
  });
}

test("retention keeps today and the prior six local calendar dates", async () => {
  const harness = createIndexedDBHarness();
  const store = await storeFor(harness);
  const anchor = Date.now();
  for (let offset = -6; offset <= 0; offset++) {
    await store.recordDispatch(baseInput(timestampAtOffset(anchor, offset)));
  }
  const expiredDay = localDay(timestampAtOffset(anchor, -7));
  await seedUsageBucket(harness, {
    day: expiredDay, providerId: "expired", providerName: null, model: "old",
    upstreamCalls: 1, translatedCues: 0, cacheHits: 0, reportedCalls: 0,
    inputTokens: 0, outputTokens: 0, totalTokens: 0
  });

  const rows = await store.queryDailyUsage(anchor);
  assert.deepEqual(rows.map((row) => row.day), Array.from({ length: 7 }, (_, index) => localDay(timestampAtOffset(anchor, -index))));
  assert.deepEqual(harness.snapshot("bilayer-background").dailyUsage.map((row) => row.day).sort(), [...rows.map((row) => row.day)].sort());
});

test("concurrent updates atomically merge all bucket counters", async () => {
  const harness = createIndexedDBHarness();
  const store = await storeFor(harness);
  const input = baseInput(Date.now());

  await Promise.all([
    ...Array.from({ length: 12 }, () => store.recordDispatch(input)),
    store.recordTranslatedCues({ ...input, count: 2 }),
    store.recordTranslatedCues({ ...input, count: 3 }),
    store.recordCacheHits({ ...input, count: 4 }),
    store.recordCacheHits({ ...input, count: 5 })
  ]);

  const [row] = await store.queryDailyUsage(input.at);
  assert.equal(row.upstreamCalls, 12);
  assert.equal(row.translatedCues, 5);
  assert.equal(row.cacheHits, 9);
  assert.equal(row.reportedCalls, 0);
});

test("provider token totals count explicit zero and preserve partial field coverage", async () => {
  const harness = createIndexedDBHarness();
  const store = await storeFor(harness);
  const at = Date.now();
  const input = baseInput(at);
  await store.recordUsage({ ...input, usage: { inputTokens: 0 } });
  await store.recordUsage({ ...input, usage: { outputTokens: 11, totalTokens: 15 } });
  await store.recordUsage({ ...input, usage: { inputTokens: -1, outputTokens: 1.5, totalTokens: Number.MAX_SAFE_INTEGER + 1 } });
  await store.recordUsage({ ...input, usage: {} });
  await store.recordUsage({ ...input, usage: { inputTokens: 3, outputTokens: 4 } });
  await store.recordUsage({ ...input, providerId: "provider-b", providerName: null, usage: { inputTokens: 3, outputTokens: 4 } });

  const rows = await store.queryDailyUsage(at);
  const first = rows.find((row) => row.providerId === "provider-a");
  const second = rows.find((row) => row.providerId === "provider-b");
  assert.deepEqual(
    { reportedCalls: first.reportedCalls, inputTokens: first.inputTokens, outputTokens: first.outputTokens, totalTokens: first.totalTokens,
      inputReportedCalls: first.inputReportedCalls, outputReportedCalls: first.outputReportedCalls, totalReportedCalls: first.totalReportedCalls },
    { reportedCalls: 3, inputTokens: 3, outputTokens: 15, totalTokens: 15, inputReportedCalls: 2, outputReportedCalls: 2, totalReportedCalls: 1 }
  );
  assert.deepEqual(
    { reportedCalls: second.reportedCalls, providerName: second.providerName, inputTokens: second.inputTokens, outputTokens: second.outputTokens, totalTokens: second.totalTokens,
      inputReportedCalls: second.inputReportedCalls, outputReportedCalls: second.outputReportedCalls, totalReportedCalls: second.totalReportedCalls },
    { reportedCalls: 1, providerName: null, inputTokens: 3, outputTokens: 4, totalTokens: 0, inputReportedCalls: 1, outputReportedCalls: 1, totalReportedCalls: 0 }
  );
});

test("bucket counters and reported token sums saturate at the safe integer limit", async () => {
  const harness = createIndexedDBHarness();
  const store = await storeFor(harness);
  const input = baseInput(Date.now());
  const max = Number.MAX_SAFE_INTEGER;

  await store.recordTranslatedCues({ ...input, count: max });
  await store.recordTranslatedCues({ ...input, count: 1 });
  await store.recordUsage({ ...input, usage: { totalTokens: max } });
  await store.recordUsage({ ...input, usage: { totalTokens: 1 } });

  const [row] = await store.queryDailyUsage(input.at);
  assert.equal(row.translatedCues, max);
  assert.equal(row.totalTokens, max);
  assert.equal(row.totalReportedCalls, 2);
  assert.equal(row.reportedCalls, 2);
});

test("daily usage output contains only count fields and whitelisted provider identity", async () => {
  const harness = createIndexedDBHarness();
  const store = await storeFor(harness);
  const at = Date.now();
  const noisy = {
    ...baseInput(at),
    url: "https://example.invalid/watch?v=private",
    mediaId: "private-media",
    cueId: "private-cue",
    subtitle: "private subtitle",
    credentials: "private credential",
    headers: { Authorization: "private header" },
    requestId: "private-request"
  };
  await store.recordDispatch(noisy);
  await store.recordTranslatedCues({ ...noisy, count: 2 });
  await store.recordCacheHits({ ...noisy, count: 3 });
  await store.recordUsage({ ...noisy, usage: { inputTokens: 7, rawAttempt: "private attempt", headers: noisy.headers } });

  const [row] = await store.queryDailyUsage(at);
  assert.deepEqual(Object.keys(row).sort(), [
    "day", "providerId", "providerName", "model", "upstreamCalls", "translatedCues", "cacheHits",
    "reportedCalls", "inputTokens", "outputTokens", "totalTokens", "inputReportedCalls", "outputReportedCalls", "totalReportedCalls"
  ].sort());
  assert.deepEqual({ ...row }, {
    day: localDay(at), providerId: "provider-a", providerName: "Example Provider", model: "model-a",
    upstreamCalls: 1, translatedCues: 2, cacheHits: 3, reportedCalls: 1,
    inputTokens: 7, outputTokens: 0, totalTokens: 0, inputReportedCalls: 1, outputReportedCalls: 0, totalReportedCalls: 0
  });
  assert.equal(JSON.stringify(row).includes("private"), false);
  assert.deepEqual(harness.snapshot("bilayer-background").dailyUsage, [structuredClone(row)]);
});
