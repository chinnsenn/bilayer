import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";

let now = 2_000_000_000_000;
class TestDate extends Date { static now() { return now; } }
async function storeFor(harness, clone = structuredClone) {
  const { modules } = await loadModuleGraph({
    modules: { store: new URL("../../extension/src/background/diagnostics_store.ts", import.meta.url) },
    globals: { indexedDB: harness.indexedDB, IDBKeyRange, structuredClone: clone, Date: TestDate }
  });
  return modules.store;
}

test("lightweight views recheck loaded summaries without reading payloads or inserting new rows", async () => {
  now = 2_000_000_000_000;
  const harness = createIndexedDBHarness(), store = await storeFor(harness);
  await store.initialize();
  const selected = await store.captureStart({ at: now, model: "reading-model", request: { body: "private body" } }, true);
  const other = await store.captureStart({ at: now + 1, model: "other" }, true);
  const status = await store.query({ view: "status", filter: "all" });
  assert.equal(status.counts.pending, 2);
  assert.equal(status.nextExpiryAt, now + 7 * 24 * 60 * 60 * 1000);
  assert.equal("records" in status, false);
  await store.captureFinish(selected, { completedAt: now + 2, validated: true, response: { body: "finished" } });
  const refreshed = await store.query({ view: "summaries", ids: [selected.id, 999], filter: "normal", search: "reading" });
  assert.deepEqual(Array.from(refreshed.matched, row => [row.id, row.state]), [[selected.id, "normal"]]);
  assert.deepEqual(Array.from(refreshed.removedIds), [999]);
  assert.equal("request" in refreshed.matched[0], false);
  const removed = await store.query({ view: "summaries", ids: [selected.id, other.id], filter: "abnormal" });
  assert.equal(removed.matched.length, 0);
  assert.deepEqual(Array.from(removed.removedIds), [selected.id, other.id]);
});

test("findByBatch resolves only the stable batch/media/task association and reports ambiguity", async () => {
  const store = await storeFor(createIndexedDBHarness());
  await store.initialize();
  const first = await store.captureStart({ at: now, task: "translation", batchId: "block-a", mediaId: "netflix:42" }, true);
  await store.captureFinish(first, { completedAt: now + 1, validated: true });
  await store.captureStart({ at: now + 2, task: "translation", batchId: "block-a", mediaId: "netflix:42" }, true);
  await store.captureStart({ at: now + 3, task: "annotation", batchId: "ann-1", mediaId: "netflix:42" }, true);
  const one = await store.findByBatch("block-a", "netflix:42", "translation");
  assert.equal(one.ok, true);
  assert.equal(one.records.length, 2, "duplicate stable ids stay ambiguous instead of guessing");
  const annotation = await store.findByBatch("ann-1", "netflix:42", "annotation");
  assert.equal(annotation.records.length, 1);
  assert.equal((await store.findByBatch("ann-1", "netflix:42", "translation")).records.length, 0);
  assert.equal((await store.findByBatch("ann-1", "netflix:43", "annotation")).records.length, 0);
  assert.equal((await store.findByBatch("", "netflix:42", "annotation")).errorCode, "configuration");
});

test("notifications observe committed rows, skip unchanged queries and aborts, and pruning never loops", async () => {
  now = 2_000_000_000_000;
  const harness = createIndexedDBHarness(), store = await storeFor(harness, value => {
    if (value?.request?.body === "abort") throw new Error("abort");
    return structuredClone(value);
  });
  const events = [];
  store.onCommitted(change => {
    events.push({ ...structuredClone(change), stored: harness.snapshot("bilayer-background").diagnosticSummaries.map(row => row.id) });
  });
  await store.initialize();
  const selected = await store.captureStart({ at: now }, true);
  assert.deepEqual(events[0].stored, [selected.id]);
  assert.equal(events[0].kind, "start");
  await store.captureFinish(selected, { completedAt: now + 1, validated: true });
  assert.equal(events[1].kind, "finish");
  assert.deepEqual(events[1].changedIds, [selected.id]);
  await assert.rejects(store.captureStart({ request: { body: "abort" } }, true));
  await store.query({ view: "status" });
  assert.equal(events.length, 2);
  now += 7 * 24 * 60 * 60 * 1000;
  assert.equal((await store.query({ view: "status" })).counts.all, 0);
  assert.equal(events[2].kind, "prune");
  assert.deepEqual(events[2].stored, []);
  assert.equal((await store.query({ view: "status" })).nextExpiryAt, null);
  assert.equal(events.length, 3);
  await store.clear();
  assert.equal(events[3].kind, "clear");
  assert.equal(events[3].generation, selected.generation + 1);
});

test("fresh v4 stores retain full payload separately across restart", async () => {
  const harness = createIndexedDBHarness();
  const store = await storeFor(harness);
  await store.initialize();
  const record = await store.captureStart({ at: now, request: { url: "https://api.example/v1", method: "POST", body: "request" } }, true);
  await store.captureFinish(record, { completedAt: now + 1, validated: true, response: { status: 200, body: "response" } });
  const restarted = await storeFor(harness);
  await restarted.initialize();
  const page = await restarted.query({ filter: "all", limit: 10 });
  assert.equal(page.counts.normal, 1);
  assert.equal("request" in page.records[0], false);
  assert.equal((await restarted.detail(record.id, page.generation)).record.response.body, "response");
  assert.equal((await restarted.exportSnapshot({})).records[0].request.body, "request");
});

test("completion preserves dispatch metadata and restart categorizes interrupted attempts", async () => {
  const harness = createIndexedDBHarness();
  const store = await storeFor(harness);
  await store.initialize();
  const metadata = { batchId: "test-batch", attempt: 2, split: false, retryReason: "format", providerId: "p", model: "m",
    siteId: "netflix", mediaId: "netflix:42", sourceLanguage: "ja", targetLanguage: "zh-Hans" };
  const handle = await store.captureStart({ at: now, ...metadata }, true);
  await store.captureFinish(handle, { completedAt: now + 5, validated: true, providerId: "incorrect", attempt: 99 });
  const completed = (await store.detail(handle.id, handle.generation)).record;
  assert.equal(completed.providerId, "p");
  assert.equal(completed.attempt, 2);
  assert.equal(completed.retryReason, "format");
  assert.equal(completed.failureCategory, null);
  const pending = await store.captureStart({ at: now, ...metadata, attempt: 3 }, true);
  const restarted = await storeFor(harness);
  await restarted.initialize();
  const interrupted = (await restarted.detail(pending.id, pending.generation)).record;
  assert.equal(interrupted.batchId, "test-batch");
  assert.equal(interrupted.attempt, 3);
  assert.equal(interrupted.failureCategory, "request");
});

test("summarizes only dispatched provider calls and reported tokens", async () => {
  const store = await storeFor(createIndexedDBHarness());
  await store.initialize();
  const handle = await store.captureStart({ at: now, task: "translation", model: "model-a", request: { kind: "translation_block" } }, true);
  await store.captureFinish(handle, { completedAt: now + 1, validated: true, response: { block: { upstreamAttempts: [
    { dispatched: true, usage: { status: "reported", inputTokens: 12, outputTokens: 7, totalTokens: 19 } },
    { dispatched: true, usage: { status: "missing" } },
    { dispatched: false, usage: { status: "reported", inputTokens: 100, outputTokens: 100, totalTokens: 200 } },
  ] } } });
  const page = await store.query({ view: "summaries", ids: [handle.id], filter: "all" });
  assert.deepEqual(page.matched[0].usage, { calls: 2, reportedCalls: 1, inputTokens: 12, outputTokens: 7, totalTokens: 19 });
});

test("pending entries classify abnormal after restart and validation is the normal boundary", async () => {
  const harness = createIndexedDBHarness();
  const store = await storeFor(harness);
  await store.initialize();
  const pending = await store.captureStart({ at: now, model: "m", request: { url: "https://host/a", method: "POST", body: "secret prompt" } }, true);
  const completed = await store.captureStart({ at: now + 1, model: "m", request: { url: "https://host/a", method: "POST", body: "q" } }, true);
  completed.response = { status: 200, body: "invalid" };
  completed.completedAt = now + 2;
  completed.failure = { errorCode: "invalid_response", reason: "items_mismatch", expectedCount: 1, receivedCount: null };
  await store.captureFinish(completed, completed);
  const page = await store.query({ filter: "all", limit: 10 });
  assert.equal(page.counts.pending, 1);
  assert.equal(page.counts.abnormal, 1);
  assert.equal((await store.detail(pending.id, page.generation)).record.state, "pending");
  assert.equal((await store.detail(completed.id, page.generation)).record.failure.receivedCount, null);
  const restarted = await storeFor(harness);
  await restarted.initialize();
  const afterRestart = await restarted.query({ filter: "all", limit: 10 });
  assert.equal(afterRestart.counts.pending, 0);
  assert.equal(afterRestart.counts.abnormal, 2);
  assert.equal((await restarted.detail(pending.id, afterRestart.generation)).record.failure.reason, "worker_interrupted");
  assert.equal((await restarted.detail(pending.id, afterRestart.generation)).record.durationMs, 0);
  assert.equal(await restarted.captureFinish(pending, { completedAt: now + 10, validated: true }), false);
  assert.equal((await restarted.detail(pending.id, afterRestart.generation)).record.state, "abnormal");
});

test("completed diagnostic summaries retain errorCode and classify validation failures as abnormal", async () => {
  const store = await storeFor(createIndexedDBHarness());
  await store.initialize();
  const record = await store.captureStart({ at: now, request: { url: "u", method: "POST", body: "b" } }, true);
  record.validated = true;
  record.errorCode = "invalid_response";
  record.completedAt = 2;
  assert.equal(await store.captureFinish(record, record), true);
  const page = await store.query({ filter: "abnormal", limit: 10 });
  assert.equal(page.counts.abnormal, 1);
  assert.equal(page.records[0].errorCode, "invalid_response");
});

test("one committed export freezes all payloads and pending state before later writes, finish and clear", async () => {
  const store = await storeFor(createIndexedDBHarness());
  await store.initialize();
  const first = await store.captureStart({ at: now, model: "snapshot-model", request: { body: "original 🌐" } }, true);
  await store.captureFinish(first, { completedAt: now + 1, validated: true, response: { body: "original response" } });
  const pending = await store.captureStart({ at: now + 2, request: { body: "pending request" } }, true);
  const snapshot = await store.exportSnapshot({ filter: "all", search: "" });
  assert.equal(snapshot.ok, true);
  const frozen = structuredClone(snapshot);
  await store.captureStart({ at: now + 3, request: { body: "new request" } }, true);
  await store.captureFinish(pending, { completedAt: now + 4, validated: true, response: { body: "late response" } });
  await store.clear();
  assert.deepEqual(structuredClone(snapshot), frozen);
  assert.deepEqual(structuredClone(snapshot.records.map(row => [row.id, row.state, row.request.body, row.response?.body ?? null])),
    [[pending.id, "pending", "pending request", null], [first.id, "normal", "original 🌐", "original response"]]);
  assert.equal(snapshot.schemaVersion, 2);
  assert.deepEqual(structuredClone(snapshot.scope), { filter: "all", search: "", count: 2 });
});


test("a request callback exception aborts the IndexedDB transaction instead of committing partial rows", async () => {
  const harness = createIndexedDBHarness();
  const store = await storeFor(harness, (value) => {
    if (value?.request?.body === "throw-in-clone") throw new Error("clone failed");
    return structuredClone(value);
  });
  await store.initialize();
  await assert.rejects(store.captureStart({ at: 1, request: { url: "u", method: "POST", body: "throw-in-clone" } }, true));
  const snapshot = harness.snapshot("bilayer-background");
  assert.equal(snapshot.diagnosticSummaries.length, 0);
  assert.equal(snapshot.diagnosticPayloads.length, 0);
});

const WEEK = 7 * 24 * 60 * 60 * 1000;
function assertPaired(harness, expected) {
  const snapshot = harness.snapshot("bilayer-background");
  assert.deepEqual(snapshot.diagnosticSummaries.map((row) => row.id).sort((a, b) => a - b), expected);
  assert.deepEqual(snapshot.diagnosticPayloads.map((row) => row.id).sort((a, b) => a - b), expected);
}
for (const entry of ["start", "finish", "query", "detail", "export", "initialize"]) test(`${entry} physically prunes at seven days, preserves cutoff plus 1ms and fences late finish`, async () => {
  now = 2_000_000_000_000;
  const harness = createIndexedDBHarness(), store = await storeFor(harness);
  await store.initialize();
  const expired = await store.captureStart({ at: now, request: { body: "expired" } }, true);
  const retained = await store.captureStart({ at: now + 1, request: { body: "retained" } }, true);
  now += WEEK;
  if (entry === "start") await store.captureStart({ at: now }, true);
  if (entry === "finish") assert.equal(await store.captureFinish(expired, { completedAt: now, validated: true }), false);
  if (entry === "query") assert.equal((await store.query({ enabled: false })).counts.all, 1);
  if (entry === "detail") assert.equal((await store.detail(expired.id, expired.generation)).errorCode, "not_found");
  if (entry === "export") assert.equal((await store.exportSnapshot({})).records[0].request.body, "retained");
  if (entry === "initialize") await (await storeFor(harness)).initialize();
  assertPaired(harness, entry === "start" ? [retained.id, retained.id + 1] : [retained.id]);
  assert.equal(await store.captureFinish(expired, { completedAt: now, validated: true }), false);
  assertPaired(harness, entry === "start" ? [retained.id, retained.id + 1] : [retained.id]);
});

test("pending records count toward 999/1000/1001 and equal timestamps evict smallest id", async () => {
  now = 2_000_000_000_000;
  const harness = createIndexedDBHarness(), store = await storeFor(harness);
  await store.initialize();
  const oldest = await store.captureStart({ at: now }, true);
  for (let i = 1; i < 999; i++) await store.captureStart({ at: now }, true);
  assert.equal((await store.query({})).counts.pending, 999);
  await store.captureStart({ at: now }, true);
  assertPaired(harness, Array.from({ length: 1000 }, (_, i) => i + 1));
  const latest = await store.captureStart({ at: now }, true);
  assert.deepEqual(Object.keys(latest).sort(), ["generation", "id"]);
  assertPaired(harness, Array.from({ length: 1000 }, (_, i) => i + 2));
  assert.equal(await store.captureFinish(oldest, { completedAt: now + 1, validated: true }), false);
  assert.equal((await store.query({})).version, 1001, "prune and insertion increment once");
  await store.clear();
  assert.equal((await store.captureStart({ at: now }, true)).id, 1002, "clear does not reuse ids");
}, 60_000); // 千条事务在 CI 双核 runner 上约 15s，默认 5s 不够

test("prune and insertion abort together and no-op management preserves version", async () => {
  now = 2_000_000_000_000;
  const harness = createIndexedDBHarness();
  const store = await storeFor(harness, (value) => { if (value?.request?.body === "abort") throw new Error("abort"); return structuredClone(value); });
  await store.initialize();
  const old = await store.captureStart({ at: now }, true);
  const initial = await store.query({});
  assert.equal((await store.query({})).version, initial.version);
  now += WEEK;
  await assert.rejects(store.captureStart({ at: now, request: { body: "abort" } }, true));
  assertPaired(harness, [old.id]);
  assert.equal(harness.snapshot("bilayer-background").meta.find((row) => row.key === "diagnostics.version").value, initial.version);
  await store.query({});
  assertPaired(harness, []);
});

test("competing terminal writes and clear commit once per record and fence old pages and handles", async () => {
  for (const clearFirst of [true, false]) {
    now = 2_000_000_000_000;
    const harness = createIndexedDBHarness(), store = await storeFor(harness);
    await store.initialize();
    const record = await store.captureStart({ at: now, request: { body: "old request" } }, true);
    const other = await store.captureStart({ at: now + 1 }, true);
    const old = await store.query({ limit: 1 });
    assert.ok(old.nextCursor);
    assert.equal(old.counts.pending, 2);
    const events = [];
    store.onCommitted((event) => events.push(event));
    const succeed = () => store.captureFinish(record, { completedAt: now + 2, validated: true, response: { body: "winner" } });
    const fail = () => store.captureFinish(record, { completedAt: now + 3, errorCode: "invalid_response" });
    const results = await Promise.all(clearFirst
      ? [store.clear(), succeed(), fail()]
      : [succeed(), fail(), store.clear()]);
    const [cleared, won, duplicate] = clearFirst ? results : [results[2], results[0], results[1]];
    assert.equal(won, !clearFirst);
    assert.equal(duplicate, false);
    assert.equal(cleared.generation, old.generation + 1);
    assert.deepEqual(events.map(({ kind }) => kind), clearFirst ? ["clear"] : ["finish", "clear"]);
    assert.equal(cleared.version, old.version + (clearFirst ? 1 : 2));
    assertPaired(harness, []);
    assert.equal((await store.query({ limit: 1, cursor: old.nextCursor })).errorCode, "stale_cursor");
    assert.equal((await store.detail(record.id, old.generation)).errorCode, "stale_cursor");

    const fresh = await store.captureStart({ at: now + 4 }, true);
    assert.equal(fresh.generation, cleared.generation);
    assert.equal(await store.captureFinish(other, { completedAt: now + 5, validated: true }), false);
    const after = await store.query({});
    assert.deepEqual(Array.from(after.records, ({ id, state }) => [id, state]), [[fresh.id, "pending"]]);
    assert.deepEqual(events.map(({ kind }) => kind), clearFirst ? ["clear", "start"] : ["finish", "clear", "start"]);
    assertPaired(harness, [fresh.id]);
  }
});

test("query totals and matching counts cover every page, sorted by start then id; changed version rejects cursors", async () => {
  const store = await storeFor(createIndexedDBHarness());
  await store.initialize();
  const first = await store.captureStart({ at: now + 1, providerName: "搜索服务", mediaId: "youtube:metadata", task: "annotation", batchId: "chain" }, true);
  const second = await store.captureStart({ at: now, providerName: "搜索服务", batchId: "chain", request: { body: "body-only-term" } }, true);
  const page = await store.query({ search: "搜索服务", limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.records[0].id, first.id);
  assert.equal(page.matchingCounts.pending, 2);
  const next = await store.query({ search: "搜索服务", limit: 1, cursor: page.nextCursor });
  assert.equal(next.total, 2); assert.equal(next.records[0].id, second.id);
  assert.equal((await store.query({ search: "body-only-term" })).total, 0);
  assert.equal((await store.query({ search: "注音" })).total, 1);
  await store.captureFinish(second, { completedAt: now + 2, validated: true });
  assert.equal((await store.query({ search: "搜索服务", limit: 1, cursor: page.nextCursor })).errorCode, "stale_cursor");
  const normal = await store.query({ search: "搜索服务", filter: "normal" });
  assert.equal(normal.total, 1); assert.equal(normal.matchingCounts.pending, 1); assert.equal(normal.counts.all, 2);
  const detail = await store.detail(first.id, first.generation, true);
  assert.deepEqual(structuredClone(detail.relatedAttempts.map(row => row.id)), [second.id]);
  assert.equal("request" in detail.relatedAttempts[0], false);
});

test("warm query reads only page summaries and committed writes update the metadata index", async () => {
  const store = await storeFor(createIndexedDBHarness(), value => {
    if (value?.request?.body === "abort-index") throw new Error("abort");
    return structuredClone(value);
  });
  await store.initialize();
  const handle = await store.captureStart({ at: now, providerName: "old-service" }, true);
  const db = await store.open(), transaction = db.transaction.bind(db);
  let scans = 0, payloadReads = 0, summaryGets = 0;
  db.transaction = (...args) => {
    const tx = transaction(...args), objectStore = tx.objectStore.bind(tx);
    tx.objectStore = name => {
      const object = objectStore(name);
      const get = object.get.bind(object), cursor = object.openCursor.bind(object);
      object.getAll = () => { throw new Error("query cannot getAll"); };
      object.get = key => { if (name === "diagnosticPayloads") payloadReads++; if (name === "diagnosticSummaries") summaryGets++; return get(key); };
      object.openCursor = (...args) => { if (name === "diagnosticSummaries") scans++; return cursor(...args); };
      return object;
    };
    return tx;
  };
  assert.equal((await store.query({ search: "old-service" })).total, 1);
  assert.equal((await store.query({ search: "old-service" })).total, 1);
  assert.equal(scans, 1); assert.equal(payloadReads, 0); assert.equal(summaryGets, 2);
  await assert.rejects(store.captureStart({ at: now, providerName: "aborted-service", request: { body: "abort-index" } }, true));
  assert.equal((await store.query({ search: "aborted-service" })).total, 0);
  await store.captureFinish(handle, { completedAt: now + 1, validated: true });
  assert.equal((await store.query({ search: "old-service", filter: "normal" })).total, 1);
  assert.equal(scans, 1, "finish uses a delta rather than rebuilding");
  await store.clear();
  assert.equal((await store.query({ search: "old-service" })).total, 0);
  assert.equal(scans, 1, "clear applies an empty generation");
});

test("a write queued during cold build is fenced before returning a coherent page", async () => {
  let store, writing, inject = false;
  const harness = createIndexedDBHarness({ beforeTransaction: ({ mode, stores }) => {
    if (inject && mode === "readonly" && stores.length === 2) {
      inject = false;
      queueMicrotask(() => { writing = store.captureStart({ at: now + 1, providerName: "new-service" }, true); });
    }
  } });
  store = await storeFor(harness);
  await store.initialize();
  await store.captureStart({ at: now, providerName: "old-service" }, true);
  inject = true;
  const result = await store.query({ limit: 1 });
  await writing;
  assert.equal(result.ok, true);
  assert.equal(result.total, 2);
  assert.equal(result.records[0].providerName, "new-service");
  assert.equal(result.nextCursor.version, result.version);
});

test("continued writes return stale_cursor after one internal retry instead of a mixed page or busy loop", async () => {
  let store, inject = false, builds = 0;
  const writes = [];
  const harness = createIndexedDBHarness({ beforeTransaction: ({ mode, stores }) => {
    if (inject && mode === "readonly" && stores.length === 2 && ++builds % 2 === 1) {
      queueMicrotask(() => { writes.push(store.captureStart({ at: now + builds }, true)); });
    }
  } });
  store = await storeFor(harness); await store.initialize();
  await store.captureStart({ at: now }, true);
  inject = true;
  const result = await store.query({ limit: 1 });
  await Promise.all(writes);
  assert.equal(result.errorCode, "stale_cursor");
  assert.equal(result.records, undefined);
  assert.equal(builds, 4, "two cold builds and two version-checked page reads");
});

test("export covers unloaded pages and uses the same metadata range as query without searching bodies", async () => {
  const store = await storeFor(createIndexedDBHarness()); await store.initialize();
  const handles = [];
  for (const model of ["wanted-model", "wanted-model", "other-model", "wanted-model"]) {
    handles.push(await store.captureStart({ at: now + handles.length, model, request: { body: "BODY_ONLY" } }, true));
  }
  await store.captureFinish(handles[0], { completedAt: now + 10, validated: true, response: { body: "success" } });
  await store.captureFinish(handles[1], { completedAt: now + 10, errorCode: "invalid_response", response: { body: "malformed" } });
  const firstPage = await store.query({ limit: 1 });
  assert.ok(firstPage.nextCursor);
  for (const filter of ["all", "normal", "abnormal"]) {
    const query = await store.query({ filter, search: "wanted-model" });
    const exported = await store.exportSnapshot({ filter, search: " WANTED-MODEL " });
    assert.deepEqual(structuredClone(exported.records.map(row => row.id)), structuredClone(query.records.map(row => row.id)));
    assert.equal(exported.scope.count, query.total);
    assert.ok(exported.records.every(row => row.request.body === "BODY_ONLY"));
    if (filter === "normal") assert.equal(exported.records[0].response.body, "success");
    if (filter === "abnormal") assert.equal(exported.records[0].response.body, "malformed");
  }
  assert.equal((await store.exportSnapshot({})).scope.count, 4);
  assert.equal((await store.exportSnapshot({ search: "BODY_ONLY" })).errorCode, "no_records");
  assert.equal((await store.exportSnapshot({ filter: "pending" })).errorCode, "configuration");
});

for (const corruption of ["missing", "generation", "orphan"]) test(`export rejects ${corruption} payload instead of substituting null`, async () => {
  const store = await storeFor(createIndexedDBHarness()); await store.initialize();
  const handle = await store.captureStart({ at: now, request: { body: "must survive" } }, true);
  const db = await store.open(), tx = db.transaction("diagnosticPayloads", "readwrite");
  const done = new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
  const payloads = tx.objectStore("diagnosticPayloads");
  if (corruption === "missing") payloads.delete(handle.id);
  else payloads.put({ id: corruption === "orphan" ? handle.id + 1 : handle.id, generation: handle.generation + 1, request: {}, response: null });
  await done;
  await assert.rejects(store.exportSnapshot({}), /storage_export_incomplete/);
});

test("export transaction failure rejects the whole snapshot and rolls back preceding pruning", async () => {
  now = 2_000_000_000_000;
  const harness = createIndexedDBHarness(), store = await storeFor(harness); await store.initialize();
  const handle = await store.captureStart({ at: now }, true);
  now += WEEK;
  const db = await store.open(), transaction = db.transaction.bind(db);
  db.transaction = (...args) => {
    const tx = transaction(...args), objectStore = tx.objectStore.bind(tx);
    tx.objectStore = name => {
      const object = objectStore(name);
      if (name === "diagnosticPayloads") object.getAll = () => { throw new Error("synthetic export abort"); };
      return object;
    };
    return tx;
  };
  await assert.rejects(store.exportSnapshot({}));
  assertPaired(harness, [handle.id]);
});
