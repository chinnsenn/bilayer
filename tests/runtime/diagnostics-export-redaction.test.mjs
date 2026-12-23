import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";
import {
  annotationPrepare, annotationResponse, annotationSender, blockStream, createWorker, providerResponse,
} from "./helpers/translationWorkerHarness.mjs";

const SENTINELS = [
  "Bearer sk-sentinel-secret-123",
  "sk-sentinel-secret-123",
  "X-Custom-Secret",
  "top-secret-val",
  "url-sentinel-456",
  "echo-sentinel-789",
  "SECRET_SUBTITLE_LINE",
  "vid-secret-999",
  "raw-batch-secret-001",
  "secret-search-query",
];

async function createHarnessService(enabled = true, harness = createIndexedDBHarness()) {
  const { modules } = await loadModuleGraph({
    modules: {
      store: new URL("../../extension/src/background/diagnostics_store.ts", import.meta.url),
      service: new URL("../../extension/src/background/diagnostics_service.ts", import.meta.url),
    },
    globals: { indexedDB: harness.indexedDB, IDBKeyRange, structuredClone },
  });
  const runtime = {
    storage: {
      local: {
        get: (_keys, cb) => cb({ __raw_capture_enabled__: enabled }),
        set: (_items, cb) => cb(),
      },
    },
    runtime: {
      sendMessage: (_msg, cb) => cb?.(),
      lastError: null,
    },
  };
  const service = modules.service.createDiagnosticsService({ runtime, store: modules.store });
  await service.prepareCapture();
  return { service, store: modules.store, runtime };
}

async function seedSentinelRecords(service) {
  const baseRequest = {
    url: "https://user:pass@api.example.com:8443/v1/chat/completions?api_key=url-sentinel-456",
    method: "POST",
    protocol: "chat_completions",
    providerKind: "openai_compatible",
    headers: {
      Authorization: "Bearer sk-sentinel-secret-123",
      "X-Custom-Secret": "top-secret-val",
    },
    body: JSON.stringify({
      messages: [{ role: "user", content: "SECRET_SUBTITLE_LINE" }],
    }),
  };

  const now = Date.now();
  const first = await service.captureStart({
    at: now - 10_000,
    task: "translation",
    model: "gpt-4o-mini",
    providerId: "prov-1",
    providerName: "My Provider",
    siteId: "youtube",
    mediaId: "youtube:vid-secret-999",
    sourceLanguage: "ja",
    targetLanguage: "zh-Hans",
    batchId: "raw-batch-secret-001",
    attempt: 1,
    split: false,
    subtitleRange: { firstIndex: 0, lastIndex: 9, startMs: 1000, endMs: 15000 },
    request: baseRequest,
  });
  await service.captureFinish({
    ...first,
    completedAt: now - 8_800,
    validated: false,
    errorCode: "timeout",
    error: "Upstream failed with echo-sentinel-789 and Bearer sk-sentinel-secret-123",
    failureCategory: "request",
    failure: { stage: "upstream", reason: "timeout", acceptedCount: 3, rejectedCount: 7, droppedCount: 1, repairAttempts: 1 },
    response: {
      status: 504,
      headers: { "x-echo": "echo-sentinel-789" },
      body: JSON.stringify({ error: "echo-sentinel-789", text: "SECRET_SUBTITLE_LINE" }),
    },
  });

  const retry = await service.captureStart({
    at: now - 5_000,
    task: "translation",
    model: "gpt-4o-mini",
    providerId: "prov-1",
    providerName: "My Provider",
    siteId: "youtube",
    mediaId: "youtube:vid-secret-999",
    sourceLanguage: "ja",
    targetLanguage: "zh-Hans",
    batchId: "raw-batch-secret-001",
    attempt: 2,
    split: false,
    retryReason: "format",
    subtitleRange: { firstIndex: 0, lastIndex: 9, startMs: 1000, endMs: 15000 },
    request: baseRequest,
  });
  await service.captureFinish({
    ...retry,
    completedAt: now - 4_500,
    validated: true,
    response: {
      status: 200,
      body: JSON.stringify({ choices: [{ message: { content: "SECRET_SUBTITLE_LINE" } }] }),
    },
  });
}

async function collectAll(service, request) {
  const chunks = [];
  let reply = await service.handleDiagnosticsMessage({ type: "BILAYER_EXPORT_RAW_DIAGNOSTICS", ...request });
  assert.equal(reply.ok, true, `expected ok export reply, got ${JSON.stringify(reply)}`);
  chunks.push(reply.chunk);
  while (reply.nextCursor) {
    reply = await service.handleDiagnosticsMessage({
      type: "BILAYER_EXPORT_RAW_DIAGNOSTICS",
      clientId: request.clientId,
      cursor: reply.nextCursor,
    });
    assert.equal(reply.ok, true);
    chunks.push(reply.chunk);
  }
  return { text: chunks.join(""), head: reply };
}

test("default and explicit shareable export strip all sentinels and preserve safe fields + batch correlation", async () => {
  const { service } = await createHarnessService();
  await seedSentinelRecords(service);

  for (const mode of [undefined, "shareable"]) {
    const req = { clientId: `c-${mode ?? "default"}`, filter: "all", search: "", ...(mode ? { mode } : {}) };
    const { text } = await collectAll(service, req);
    for (const sentinel of SENTINELS) {
      assert.equal(text.includes(sentinel), false, `shareable export leaked sentinel: ${sentinel}`);
    }
    const bundle = JSON.parse(text);
    assert.equal(bundle.exportMode, "shareable");
    assert.equal(bundle.scope.filter, "all");
    assert.equal(bundle.scope.hasSearch, false);
    assert.equal("search" in bundle.scope, false);
    assert.equal(bundle.scope.count, 2);
    assert.equal(bundle.records.length, 2);

    const byAttempt = new Map(bundle.records.map((r) => [r.attempt, r]));
    const first = byAttempt.get(1);
    const second = byAttempt.get(2);
    assert.ok(first && second);
    assert.equal(first.status, "abnormal");
    assert.equal(first.stage, "upstream");
    assert.equal(first.reason, "timeout");
    assert.equal(first.errorCode, "timeout");
    assert.equal(first.httpStatus, 504);
    assert.equal(first.durationMs, 1200);
    assert.equal(first.endpointOrigin, "https://api.example.com:8443");
    assert.equal(first.stats?.cueCount, 10);
    assert.equal(first.stats?.acceptedCount, 3);
    assert.equal(first.stats?.rejectedCount, 7);
    assert.equal(first.stats?.droppedCount, 1);
    assert.equal(first.stats?.repairAttempts, 1);
    assert.equal(second.status, "normal");
    assert.equal(second.httpStatus, 200);
    assert.equal(second.durationMs, 500);
    // Same batchId maps to the same anonymous batchKey
    assert.match(first.batchKey, /^batch-\d+$/);
    assert.equal(first.batchKey, second.batchKey);
  }
});

test("explicit raw export preserves full raw records with exportMode raw", async () => {
  const { service } = await createHarnessService();
  await seedSentinelRecords(service);

  const { text } = await collectAll(service, { clientId: "c-raw", filter: "all", search: "", mode: "raw" });
  const bundle = JSON.parse(text);
  assert.equal(bundle.exportMode, "raw");
  assert.equal(bundle.records.length, 2);
  assert.equal(text.includes("Bearer sk-sentinel-secret-123"), true);
  assert.equal(text.includes("SECRET_SUBTITLE_LINE"), true);
  assert.equal(text.includes("vid-secret-999"), true);
});

test("raw export continuation uses the frozen snapshot without reopening IndexedDB", async () => {
  let transactions = 0;
  const harness = createIndexedDBHarness({ beforeTransaction: () => { transactions++; } });
  const { service } = await createHarnessService(true, harness);
  const type = "BILAYER_EXPORT_RAW_DIAGNOSTICS";
  const body = "ORIGINAL_REQUEST\n".repeat(16_384);
  const handle = await service.captureStart({ task: "annotation", request: { body } });
  const first = await service.handleDiagnosticsMessage({ type, clientId: "snapshot", filter: "all", search: "", mode: "raw" });
  try {
    assert.equal(first.ok, true);
    assert.equal(typeof first.nextCursor, "string");
    await service.captureFinish({ ...handle, completedAt: Date.now(), validated: true, response: { body: "LATER_RESPONSE" } });
    const beforeContinuation = transactions;
    const wrongClient = await service.handleDiagnosticsMessage({ type, clientId: "other", cursor: first.nextCursor });
    assert.equal(wrongClient.errorCode, "export_expired");

    let text = first.chunk;
    let cursor = first.nextCursor;
    while (cursor) {
      const next = await service.handleDiagnosticsMessage({ type, clientId: "snapshot", cursor });
      assert.equal(next.ok, true);
      assert.equal(next.snapshotId, first.snapshotId);
      assert.equal(next.version, first.version);
      assert.equal(next.offset, text.length);
      assert.equal(next.totalChars, first.totalChars);
      text += next.chunk;
      const replay = await service.handleDiagnosticsMessage({ type, clientId: "snapshot", cursor });
      assert.equal(replay.errorCode, "export_expired");
      cursor = next.nextCursor;
    }
    assert.equal(transactions, beforeContinuation);
    assert.equal(text.length, first.totalChars);
    const { records } = JSON.parse(text);
    assert.equal(records.length, 1);
    assert.equal(records[0].state, "pending");
    assert.equal(records[0].request.body, body);
    assert.equal(text.includes("LATER_RESPONSE"), false);
  } finally {
    await service.handleDiagnosticsMessage({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: false });
  }
});

test("turning capture off revokes both a queued raw snapshot and an existing export cursor", async () => {
  let holdSnapshot = false;
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const harness = createIndexedDBHarness({ beforeTransaction: ({ mode, stores }) => {
    if (!holdSnapshot || mode !== "readwrite" || !stores.includes("diagnosticPayloads")) return;
    holdSnapshot = false;
    entered.resolve();
    return release.promise;
  } });
  const { service } = await createHarnessService(true, harness);
  const type = "BILAYER_EXPORT_RAW_DIAGNOSTICS";
  const secret = "SECRET_SUBTITLE_LINE".repeat(8192);
  const handle = await service.captureStart({ task: "annotation", request: { body: secret } });
  await service.captureFinish({ ...handle, completedAt: Date.now(), validated: true });
  const raw = { type, clientId: "raw", filter: "all", search: "", mode: "raw" };
  const first = await service.handleDiagnosticsMessage(raw);
  assert.equal(first.ok, true);
  assert.equal(typeof first.nextCursor, "string");

  holdSnapshot = true;
  const opening = service.handleDiagnosticsMessage({ ...raw, clientId: "queued-raw" });
  await entered.promise;
  const disabled = await service.handleDiagnosticsMessage({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: false });
  release.resolve();
  assert.equal(disabled.enabled, false);
  assert.deepEqual(structuredClone(await opening), { ok: false, errorCode: "export_expired" });
  assert.equal((await service.handleDiagnosticsMessage(raw)).errorCode, "raw_capture_disabled");
  const continuation = { type, clientId: "raw", cursor: first.nextCursor };
  assert.equal((await service.handleDiagnosticsMessage(continuation)).errorCode, "export_expired");
  const detail = await service.handleDiagnosticsMessage({ type: "BILAYER_GET_RAW_DIAGNOSTIC", id: handle.id, generation: handle.generation });
  assert.equal(detail.record.request.body, secret);
  const { text } = await collectAll(service, { clientId: "safe", filter: "all", search: "" });
  assert.equal(JSON.parse(text).records.length, 1);
  assert.equal(text.includes("SECRET_SUBTITLE_LINE"), false);
  await service.handleDiagnosticsMessage({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: true });
  assert.equal((await service.handleDiagnosticsMessage(continuation)).errorCode, "export_expired");
});

test("mode changes cannot add raw data to an in-flight record whose capture was disabled", async () => {
  const { service, store } = await createHarnessService();
  const setRaw = (enabled) => service.handleDiagnosticsMessage({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled });
  const request = { url: "https://user:url-sentinel-456@api.example.com/v1/private?value=url-sentinel-456", method: "POST",
    headers: { "X-Custom-Secret": "top-secret-val" }, body: "SECRET_SUBTITLE_LINE" };
  const rawStart = await service.captureStart({ task: "annotation", request });
  await setRaw(false);
  const safeStart = await service.captureStart({ task: "annotation", request });
  await setRaw(true);
  for (const started of [rawStart, safeStart]) {
    await service.captureFinish({ ...started, completedAt: Date.now(), validated: false,
      failure: { reason: "http_error", detail: "echo-sentinel-789", message: "SECRET_SUBTITLE_LINE" },
      error: "echo-sentinel-789", response: { status: 503, headers: { "x-echo": "echo-sentinel-789" }, body: "SECRET_SUBTITLE_LINE" } });
  }
  const raw = (await store.detail(rawStart.id, rawStart.generation)).record;
  assert.equal(raw.request.body, "SECRET_SUBTITLE_LINE");
  assert.equal(raw.response.status, 503);
  assert.equal(raw.response.body, undefined);
  const safe = (await store.detail(safeStart.id, safeStart.generation)).record;
  assert.equal(safe.state, "abnormal");
  assert.equal(safe.httpStatus, 503);
  assert.equal(safe.request.url, "https://api.example.com");
  assert.equal(safe.failure.reason, "http_error");
  for (const sentinel of SENTINELS) {
    assert.equal(JSON.stringify(safe).includes(sentinel), false, sentinel);
  }
});

test("two active blocks and an annotation keep independent history and disclosure across opt-in and repair", async () => {
  let now = new Date(2026, 9, 15, 12).getTime();
  class TestDate extends Date { static now() { return now; } }
  const failedResponse = Promise.withResolvers();
  const annotationReply = Promise.withResolvers();
  const calls = new Map();
  let firstStream;
  const worker = createWorker(async (_url, options) => {
    const request = JSON.parse(options.body);
    const payload = JSON.parse(request.messages[1].content);
    const key = payload.task ?? payload.items[0].id;
    assert.equal(calls.has(key), false, `duplicate provider call: ${key}`);
    calls.set(key, payload);
    if (key === "select_japanese_reading_candidates") {
      await annotationReply.promise;
      return providerResponse(annotationResponse(request));
    }
    if (key === "failed") return failedResponse.promise;
    if (key === "repair") return blockStream(["repair\t修复行"]);
    assert.equal(key, "initial");
    return new Response(new ReadableStream({ start(controller) { firstStream = controller; } }),
      { headers: { "Content-Type": "text/event-stream" } });
  }, {}, true, { enabled: true, aiJapaneseRuby: true }, {}, { Date: TestDate });
  const page = () => worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS" });
  const annotator = annotationSender();
  const prepare = await worker(annotationPrepare({
    items: [{ id: "annotation", bodyVersion: "v1", body: "生物" }],
  }), annotator);
  assert.equal(prepare.dispatches?.length, 1, JSON.stringify(prepare));
  const annotationDone = worker({
    type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: prepare.dispatches[0].nonce,
  }, annotator);
  const failed = worker.connectBlock();
  assert.equal(failed.open({ blockId: "metadata-batch", items: [{ id: "failed", text: "METADATA_SOURCE_ONLY" }],
    expectedIds: ["failed"] }).ok, true);
  await waitForCondition(() => calls.size === 2
    && worker.broadcasts.filter(({ change }) => change.kind === "start").length === 2, "metadata requests did not start");
  assert.equal((await page()).enabled, false);
  assert.equal((await worker.asSettings({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: true })).enabled, true);

  const captured = worker.connectBlock();
  assert.equal(captured.open({ blockId: "raw-batch", items: [
    { id: "initial", text: "RAW_SOURCE_ONLY" }, { id: "repair", text: "RAW_REPAIR_ONLY" },
  ], expectedIds: ["initial", "repair"], contextBefore: [{ source: "RAW_CONTEXT_ONLY", translation: "上文" }] }).ok, true);
  await waitForCondition(() => firstStream, "raw block did not dispatch");
  const pending = await page();
  assert.equal(pending.counts.pending, 3);
  assert.deepEqual(Array.from(pending.records, ({ task }) => task).sort(), ["annotation", "translation", "translation"]);
  assert.deepEqual(captured.messages, []);

  const encoder = new TextEncoder();
  firstStream.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "initial\t首行\n" } }] })}\n\n`));
  await waitForCondition(() => captured.accepted().length === 1, "first translation line was not delivered");
  assert.equal(captured.send({ type: "block.cancel", blockId: "raw-batch", contextKey: "netflix:42",
    generation: 2, planRevision: 0, reason: "seek" }).ok, true);
  assert.equal((await page()).counts.pending, 3);
  firstStream.enqueue(encoder.encode("data: [DONE]\n\n"));
  firstStream.close();
  failedResponse.resolve(new Response("FAILURE_BODY_ONLY", { status: 401, headers: { "X-Echo": "FAILURE_HEADER_ONLY" } }));
  annotationReply.resolve();
  const annotation = await annotationDone;
  assert.equal(annotation.ok, true);
  await waitForCondition(() => worker.broadcasts.filter(({ change }) => change.kind === "finish").length === 3,
    "the three requests did not commit their terminal states");

  assert.deepEqual(captured.messages.filter(({ type }) => type !== "block.activity").map(({ type, id }) => [type, id]), [
    ["block.accepted", "initial"], ["block.accepted", "repair"], ["block.completed", undefined],
  ]);
  assert.deepEqual(failed.messages.map(({ type }) => type), ["block.failed"]);
  assert.deepEqual(calls.get("repair").items, [{ id: "repair", text: "RAW_REPAIR_ONLY" }]);
  assert.deepEqual(calls.get("repair").acceptedTranslations, [{ id: "initial", text: "首行" }]);
  assert.deepEqual(calls.get("initial").contextBefore, [{ source: "RAW_CONTEXT_ONLY", translation: "上文" }]);
  assert.deepEqual(calls.get("failed").contextBefore, []);
  assert.equal(calls.size, 4);

  const history = await page();
  assert.deepEqual({ ...history.counts }, { all: 3, normal: 2, abnormal: 1, pending: 0 });
  const byBatch = new Map(history.records.map((row) => [row.batchId, row]));
  assert.deepEqual(history.records.map(({ id }) => id).sort(), pending.records.map(({ id }) => id).sort());
  assert.equal(byBatch.get("raw-batch").usage.calls, 2);
  assert.equal(byBatch.get("raw-batch").repairAttempts, 1);
  assert.equal(byBatch.get("metadata-batch").usage.calls, 1);
  assert.equal(byBatch.get("metadata-batch").httpStatus, 401);
  assert.equal(byBatch.get(annotation.batchId).state, "normal");
  const usage = await worker.asSettings({ type: "BILAYER_GET_DAILY_USAGE" });
  assert.equal(usage.rows[0].upstreamCalls, 3);
  assert.equal(usage.rows[0].translatedCues, 2);

  const exportReport = (mode) => worker.asSettings({
    type: "BILAYER_EXPORT_RAW_DIAGNOSTICS", mode, clientId: mode, filter: "all", search: "",
  });
  const shared = await exportReport("shareable");
  const raw = await exportReport("raw");
  assert.equal(shared.ok, true);
  assert.equal(raw.ok, true);
  assert.equal(shared.nextCursor, null);
  assert.equal(raw.nextCursor, null);
  const sharedRecords = JSON.parse(shared.chunk).records;
  const rawRecords = JSON.parse(raw.chunk).records;
  const outcomes = (records, field) => records.map((row) => `${row.task}:${row[field]}`).sort();
  assert.deepEqual(outcomes(sharedRecords, "status"), outcomes(rawRecords, "state"));
  assert.deepEqual(sharedRecords.find((row) => row.stats?.repairAttempts === 1).stats,
    { cueCount: 2, acceptedCount: 2, droppedCount: 0, repairAttempts: 1 });
  const rawBlock = rawRecords.find(({ batchId }) => batchId === "raw-batch").response.block;
  assert.deepEqual(rawBlock.upstreamAttempts.map(({ kind }) => kind), ["initial", "repair"]);
  assert.deepEqual(rawBlock.fenceDrops.map(({ reason }) => reason), ["stale_event"]);
  assert.equal(rawBlock.requests[0].credential, "private-key");
  assert.match(rawBlock.requests[0].body, /RAW_SOURCE_ONLY/);
  const rawMetadata = rawRecords.find(({ batchId }) => batchId === "metadata-batch");
  assert.equal(rawMetadata.response, null);
  assert.equal(rawMetadata.request.body, undefined);
  const rawAnnotation = rawRecords.find(({ batchId }) => batchId === annotation.batchId);
  assert.equal(rawAnnotation.request.body, undefined);
  assert.equal(rawAnnotation.response.body, undefined);
  for (const sentinel of ["METADATA_SOURCE_ONLY", "FAILURE_BODY_ONLY", "FAILURE_HEADER_ONLY", "生物"]) {
    assert.equal(raw.chunk.includes(sentinel), false, sentinel);
  }
  const notifications = worker.broadcasts.map(({ change }) => change);
  const publicMessages = JSON.stringify([captured.messages, failed.messages, annotation, notifications]);
  for (const sentinel of ["RAW_SOURCE_ONLY", "RAW_CONTEXT_ONLY", "RAW_REPAIR_ONLY", "private-key", "FAILURE_BODY_ONLY"]) {
    assert.equal(publicMessages.includes(sentinel), false, sentinel);
    assert.equal(shared.chunk.includes(sentinel), false, sentinel);
  }
  const afterExport = await page();
  assert.deepEqual(afterExport.counts, history.counts);
  assert.equal(afterExport.version, history.version);
  assert.deepEqual(await worker.asSettings({ type: "BILAYER_GET_DAILY_USAGE" }), usage);

  assert.equal(afterExport.nextExpiryAt, now + 7 * 24 * 60 * 60 * 1000);
  now = afterExport.nextExpiryAt;
  const retained = await page();
  assert.deepEqual(Array.from(retained.records, ({ batchId }) => batchId), ["raw-batch"]);
  assert.equal(retained.nextExpiryAt, null);
  assert.deepEqual(worker.idbSnapshot().diagnosticPayloads.map(({ id }) => id), [byBatch.get("raw-batch").id]);
});

test("failed preference writes leave raw capture off and only report the effective mode", async () => {
  const { service, runtime } = await createHarnessService(false);
  const setRaw = (enabled) => service.handleDiagnosticsMessage({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled });
  const raw = () => service.handleDiagnosticsMessage({ type: "BILAYER_EXPORT_RAW_DIAGNOSTICS", mode: "raw", clientId: "prefs", filter: "all", search: "" });
  const success = runtime.storage.local.set;
  const fail = (_items, callback) => {
    runtime.runtime.lastError = { message: "synthetic storage failure" };
    callback();
    runtime.runtime.lastError = null;
  };
  runtime.storage.local.set = fail;
  const enableFailure = await setRaw(true);
  assert.equal(enableFailure.persisted, false);
  assert.equal(enableFailure.enabled, false);
  assert.equal((await raw()).errorCode, "raw_capture_disabled");

  runtime.storage.local.set = success;
  assert.equal((await setRaw(true)).enabled, true);
  runtime.storage.local.set = fail;
  const disabling = setRaw(false);
  assert.equal((await raw()).errorCode, "raw_capture_disabled");
  const disableFailure = await disabling;
  assert.equal(disableFailure.persisted, false);
  assert.equal(disableFailure.enabled, false);
});

test("a pending older opt-in cannot override a newer disable command", async () => {
  const { service, runtime } = await createHarnessService(false);
  const writes = [];
  let releaseEnable;
  const enteredWrite = new Promise((resolve) => { releaseEnable = resolve; });
  runtime.storage.local.set = (items, callback) => {
    writes.push(items.__raw_capture_enabled__);
    if (writes.length === 1) releaseEnable(callback);
    else callback();
  };
  const enabling = service.handleDiagnosticsMessage({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: true });
  const finishEnable = await enteredWrite;
  const raw = await service.handleDiagnosticsMessage({ type: "BILAYER_EXPORT_RAW_DIAGNOSTICS", mode: "raw", clientId: "queued", filter: "all", search: "" });
  assert.equal(raw.errorCode, "raw_capture_disabled");
  const disabling = service.handleDiagnosticsMessage({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: false });
  finishEnable();
  const replies = await Promise.all([enabling, disabling]);
  assert.deepEqual(writes, [true, false]);
  assert.ok(replies.every((reply) => reply.persisted === true && reply.enabled === false));
});

test("invalid export mode is rejected with configuration error", async () => {
  const { service } = await createHarnessService();
  await seedSentinelRecords(service);

  for (const badMode of ["full", "", null, 123]) {
    const reply = await service.handleDiagnosticsMessage({
      type: "BILAYER_EXPORT_RAW_DIAGNOSTICS",
      clientId: "c-bad",
      filter: "all",
      search: "",
      mode: badMode,
    });
    assert.equal(reply.ok, false);
    assert.equal(reply.errorCode, "configuration");
  }
});
