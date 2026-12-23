import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph, prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { annotationResponse, annotationSender, createWorker, providerResponse } from "./helpers/translationWorkerHarness.mjs";

const { createTranslationDispatchCapacity } = (await loadModuleGraph({ modules: {
  capacity: new URL("../../extension/src/content/translation_dispatch_capacity.ts", import.meta.url),
} })).modules.capacity;
const schedulerGraph = await prepareModuleGraph({
  modules: { scheduler: new URL("../../extension/src/content/japaneseAnnotationScheduler.ts", import.meta.url) }
});
const { createJapaneseAnnotationScheduler } = schedulerGraph.run().modules.scheduler;
const flush = async () => { await new Promise((resolve) => setImmediate(resolve)); await new Promise((resolve) => setImmediate(resolve)); };

function create(dependencies = {}) {
  return createJapaneseAnnotationScheduler({ capacity: createTranslationDispatchCapacity(), onUpdate() {}, ...dependencies });
}

function prepared(request, nonce = "nonce-1") {
  return {
    ok: true, requestCount: 0, dictionaryFingerprint: "dict-v1", annotationSemantics: "ja-candidate-selection-v1",
    items: request.items.map(({ id, bodyVersion }) => ({ id, bodyVersion, status: "pending", selections: [] })),
    dispatches: [{ nonce, cueIds: request.items.map(({ id }) => id), characters: request.items.reduce((sum, item) => sum + item.body.length, 0) }]
  };
}

test("each duplicate body carries its own neighbor context and applies its own reading by span", async () => {
  const prepares = [], dispatches = [], gates = [];
  let input;
  const scheduler = create({
    prepare: async (request) => { prepares.push(request); input = request; return prepared(request); },
    dispatch: async ({ nonce }) => {
      dispatches.push(nonce);
      return { ok: true, requestCount: 1, batchId: "ann-batch-1", items: input.items.map((row, index) => ({
        id: row.id, bodyVersion: row.bodyVersion,
        selections: [{ start: 0, end: 2, surface: "生物", reading: index === 0 ? "せいぶつ" : "なまもの" }]
      })) };
    },
    cancel: async () => ({ ok: true }),
    capacity: { acquire: async (kind) => {
      gates.push(kind);
      return { release() {} };
    } }
  });
  scheduler.update({ enabled: true, visible: true, identity: "media:42:track:ja", contextKey: "media:42",
    contextCount: 2, rows: [
      { key: "native:0", body: "生物", bodyVersion: "body-1", contextBefore: ["研究"], contextAfter: ["生物学"] },
      { key: "native:1", body: "生物", bodyVersion: "body-1", contextBefore: ["生物学"], contextAfter: ["食べる"] }
    ] });
  await flush();

  assert.equal(prepares.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(prepares[0].items.map(({ body, contextBefore, contextAfter }) =>
    [body, contextBefore, contextAfter]))), [
    ["生物", ["研究"], ["生物学"]], ["生物", ["生物学"], ["食べる"]]
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(dispatches)), ["nonce-1"]);
  assert.deepEqual(gates, ["annotation"], "each nonce acquires annotation capacity exactly once");
  assert.deepEqual(JSON.parse(JSON.stringify(scheduler.decorate([{ text: "生物" }], () => "native:0")[0].annotations.map(({ start, end, reading }) =>
    [start, end, reading]))), [[0, 2, "せいぶつ"]]);
  assert.equal(scheduler.decorate([{ text: "生物" }], () => "native:1")[0].annotations[0].reading, "なまもの");
  assert.deepEqual(JSON.parse(JSON.stringify(scheduler.requestFor("native:0"))),
    { task: "annotation", batchId: "ann-batch-1", cueId: "a0" });
  assert.deepEqual(JSON.parse(JSON.stringify(scheduler.requestFor("native:1"))),
    { task: "annotation", batchId: "ann-batch-1", cueId: "a1" });
});

test("a dispatched annotation failure keeps its batch/cue attempt ref even without readings", async () => {
  let input;
  const scheduler = create({
    prepare: async (request) => { input = request; return prepared(request); },
    dispatch: async () => ({ ok: false, errorCode: "unavailable", batchId: "ann-failed",
      items: input.items.map((row) => ({ id: row.id, bodyVersion: row.bodyVersion, selections: [] })) }),
    cancel: async () => ({ ok: true }),
  });
  scheduler.update({ enabled: true, visible: true, identity: "media:42:ja", contextKey: "media:42",
    rows: [{ key: "line-a", body: "生物", contextBefore: [], contextAfter: [] }] });
  await flush();
  assert.equal(scheduler.decorate([{ text: "生物" }], () => "line-a")[0].annotations, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(scheduler.requestFor("line-a"))),
    { task: "annotation", batchId: "ann-failed", cueId: "a0" });
});

test("a cached annotation without a real dispatch has no request ref", async () => {
  const scheduler = create({
    prepare: async (request) => ({ ok: true, requestCount: 0,
      items: request.items.map(({ id, bodyVersion }) => ({ id, bodyVersion, status: "cached", selections: [] })),
      dispatches: [] }),
    cancel: async () => ({ ok: true }),
  });
  scheduler.update({ enabled: true, visible: true, identity: "media:42:ja", contextKey: "media:42",
    rows: [{ key: "line-a", body: "生物", contextBefore: [], contextAfter: [] }] });
  await flush();
  assert.equal(scheduler.requestFor("line-a"), null);
});

test("only exact body and per-cue context identities deduplicate within a session", async () => {
  const preparedRequests = [];
  const scheduler = create({
    prepare: async (request) => { preparedRequests.push(request); return prepared(request); },
    dispatch: async () => ({ ok: true, requestCount: 1, items: [] }),
    cancel: async () => ({ ok: true }),
  });
  scheduler.update({ enabled: true, visible: true, identity: "media:42:ja", contextKey: "media:42",
    contextCount: 0, rows: [
      { key: "line-a", body: "今日", contextBefore: [], contextAfter: [] },
      { key: "line-b", body: "今日", contextBefore: [], contextAfter: [] },
      { key: "line-c", body: "今日", contextBefore: ["昨日"], contextAfter: [] }
    ] });
  await flush();
  assert.equal(preparedRequests.length, 1);
  assert.equal(preparedRequests[0].items.length, 2, "same body+context shares one selection; different context remains independent");
});

test("off/hidden during prepare cancels late nonce and never reserves or dispatches", async () => {
  let releasePrepare;
  const canceled = [], calls = [];
  const scheduler = create({
    prepare: (request) => new Promise((resolve) => { calls.push(request); releasePrepare = resolve; }),
    dispatch: async (message) => { calls.push(message); return { ok: true, requestCount: 1, items: [] }; },
    cancel: async (message) => { canceled.push(message.nonce); return { ok: true }; },
  });
  scheduler.update({ enabled: true, visible: true, identity: "media:42:ja", contextKey: "media:42",
    rows: [{ key: "row", body: "今日" }] });
  await flush();
  assert.equal(calls.length, 1);
  scheduler.update({ enabled: false, visible: false, identity: "", contextKey: "media:42", rows: [] });
  releasePrepare(prepared(calls[0], "late-nonce"));
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(canceled)), ["late-nonce"]);
  assert.equal(calls.length, 1);
  assert.equal(scheduler.status().pending, 0);
});

test("late dispatch for replaced body cannot decorate it or clear its replacement request", async () => {
  let releaseDispatch;
  const requests = [], canceled = [];
  const scheduler = create({
    prepare: async (request) => {
      requests.push(request);
      return prepared(request, `nonce-${requests.length}`);
    },
    dispatch: ({ nonce }) => {
      if (nonce === "nonce-1") return new Promise((resolve) => { releaseDispatch = resolve; });
      const row = requests.at(-1).items[0];
      return Promise.resolve({ ok: true, requestCount: 1, items: [{ id: row.id, bodyVersion: row.bodyVersion,
        selections: [{ start: 0, end: 2, surface: "今日", reading: "こんにち" }] }] });
    },
    cancel: async ({ nonce }) => { canceled.push(nonce); return { ok: true }; },
  });
  const base = { enabled: true, visible: true, identity: "media:42:ja", contextKey: "media:42" };
  scheduler.update({ ...base, rows: [{ key: "line", body: "今日", bodyVersion: "old", contextBefore: ["前"] }] });
  await flush();
  assert.equal(requests.length, 1);
  scheduler.update({ ...base, rows: [{ key: "line", body: "今日", bodyVersion: "new", contextBefore: ["別"] }] });
  assert.deepEqual(JSON.parse(JSON.stringify(canceled)), ["nonce-1"]);
  releaseDispatch({ ok: true, requestCount: 1, items: [{ id: "a0", bodyVersion: "old",
    selections: [{ start: 0, end: 2, surface: "今日", reading: "きょう" }] }] });
  await flush(); await flush();
  assert.equal(requests.length, 2);
  assert.equal(scheduler.decorate([{ text: "今日" }], () => "line")[0].annotations[0].reading, "こんにち");
});

test("a moving lookahead window preserves an in-flight batch while one exact cue remains", async () => {
  let releaseFirstDispatch;
  const requests = [], canceled = [], dispatches = [];
  const scheduler = create({
    prepare: async (request) => { requests.push(request); return prepared(request, `nonce-${requests.length}`); },
    dispatch: ({ nonce }) => {
      dispatches.push(nonce);
      if (nonce === "nonce-1") return new Promise((resolve) => { releaseFirstDispatch = resolve; });
      const row = requests.at(-1).items[0];
      return Promise.resolve({ ok: true, requestCount: 1, items: [{ id: row.id, bodyVersion: row.bodyVersion, selections: [] }] });
    },
    cancel: async ({ nonce }) => { canceled.push(nonce); return { ok: true }; },
  });
  const base = { enabled: true, visible: true, identity: "media:42:ja", contextKey: "media:42", contextCount: 1 };
  const retained = { key: "cue:b", body: "明日", bodyVersion: "same", contextBefore: ["今日"], contextAfter: ["晴れ"] };
  scheduler.update({ ...base, rows: [
    { key: "cue:a", body: "今日", contextBefore: ["昨日"], contextAfter: ["明日"] }, retained
  ] });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(dispatches)), ["nonce-1"]);

  scheduler.update({ ...base, rows: [retained, { key: "cue:c", body: "晴れ", contextBefore: ["明日"], contextAfter: ["続く"] }] });
  assert.deepEqual(JSON.parse(JSON.stringify(canceled)), [], "the token remains useful for the identical cue still in view");
  releaseFirstDispatch({ ok: true, requestCount: 1, items: requests[0].items.map((row) => ({ id: row.id,
    bodyVersion: row.bodyVersion, selections: [{ start: 0, end: 2, surface: row.body, reading: "あした" }] })) });
  await flush(); await flush();

  assert.equal(scheduler.decorate([{ text: "明日" }], () => "cue:b")[0].annotations[0].reading, "あした");
  assert.equal(requests.length, 2, "the next prepare contains only the newly entering cue");
  assert.deepEqual(JSON.parse(JSON.stringify(requests[1].items.map(({ body }) => body))), ["晴れ"]);
  assert.deepEqual(JSON.parse(JSON.stringify(dispatches)), ["nonce-1", "nonce-2"]);
});

test("requestCount zero renders nothing and malformed client spans never render", async () => {
  const scheduler = create({
    prepare: async (request) => prepared(request),
    dispatch: async () => ({ ok: false, requestCount: 0, items: [] }),
    cancel: async () => ({ ok: true }),
  });
  scheduler.update({ enabled: true, visible: true, identity: "media:42:ja", contextKey: "media:42",
    rows: [{ key: "row", body: "😀今日" }] });
  await flush();
  assert.equal(scheduler.decorate([{ text: "😀今日" }], () => "row")[0].annotations, undefined);

  let malformedInput;
  const invalid = create({
    prepare: async (request) => { malformedInput = request; return prepared(request, "bad-span"); },
    dispatch: async () => ({ ok: true, requestCount: 1, items: [{ id: malformedInput.items[0].id,
      bodyVersion: malformedInput.items[0].bodyVersion,
      selections: [{ start: 1, end: 2, surface: "�", reading: "ご" }] }] }),
    cancel: async () => ({ ok: true }),
  });
  invalid.update({ enabled: true, visible: true, identity: "media:42:ja", contextKey: "media:42",
    rows: [{ key: "row", body: "😀今日" }] });
  await flush();
  assert.equal(invalid.decorate([{ text: "😀今日" }], () => "row")[0].annotations, undefined);
  assert.equal(invalid.status().failed, 1, "invalid output is fenced rather than automatically retried");
});

test("real prepare metadata and synchronous render updates fence a failed model response for the whole cue window", async () => {
  let scheduler;
  let renders = 0, prepares = 0, dispatches = 0, releaseDispatch;
  const rows = Array.from({ length: 20 }, (_, index) => ({ key: `native:${index}`, body: `今日${index}`,
    bodyVersion: `body-${index}`, active: true, contextBefore: ["前文"], contextAfter: ["后文"] }));
  const base = { enabled: true, visible: true, identity: "media:ted-ja:manual:316", contextKey: "media:ted-ja",
    contextCount: 2, rows };
  scheduler = create({
    prepare: async (request) => { prepares += 1; return prepared(request, `real-nonce-${prepares}`); },
    dispatch: async () => {
      dispatches += 1;
      return new Promise((resolve) => { releaseDispatch = () => resolve({ ok: false, errorCode: "payload_not_json", requestCount: 1,
        items: Array.from({ length: 20 }, (_unused, index) => ({ id: `a${index}`, bodyVersion: `body-${index}`, status: "abstain", selections: [] })) }); });
    },
    cancel: async () => ({ ok: true }),
    onUpdate: () => {
      renders += 1;
      scheduler.update(base);
    }
  });
  scheduler.update(base);
  await flush(); await flush(); await flush();
  assert.equal(renders > 0, true, "the scheduler synchronously re-enters the current-time render path");
  for (let frame = 0; frame < 60; frame += 1) scheduler.update(base);
  releaseDispatch();
  for (let index = 0; index < 20; index += 1) await flush();
  assert.equal(prepares, 1, "stable dictionary fingerprint and production annotation semantics keep failed keys stable");
  assert.equal(dispatches, 1, "the failed batch is not automatically resubmitted on subsequent renders");
  assert.equal(scheduler.status().failed, 20);
  assert.equal(scheduler.status().pending, 0);
});

test("lookahead additions wait for a small batch, while an active line still dispatches immediately", async () => {
  const prepares = [], dispatches = [];
  const scheduler = create({
    prepare: async (request) => { prepares.push(request); return prepared(request, `batch-${prepares.length}`); },
    dispatch: async ({ nonce }) => {
      dispatches.push(nonce);
      const request = prepares.find((entry) => entry.items[0].id === `a${prepares.length - 1}`) ?? prepares.at(-1);
      return { ok: true, requestCount: 1, items: request.items.map(({ id, bodyVersion }) => ({ id, bodyVersion, selections: [] })) };
    },
    cancel: async () => ({ ok: true }),
  });
  const base = { enabled: true, visible: true, identity: "media:lookahead:ja", contextKey: "media:lookahead", contextCount: 0 };
  const cue = (index, active = false) => ({ key: `cue:${index}`, body: `今日${index}`, bodyVersion: `body-${index}`, active });
  scheduler.update({ ...base, rows: [cue(0)] });
  await flush();
  assert.equal(prepares.length, 0, "one lookahead arrival is held for batch fill");
  scheduler.update({ ...base, rows: [cue(0), cue(1)] });
  await flush();
  assert.equal(prepares.length, 0, "two lookahead arrivals still wait");
  scheduler.update({ ...base, rows: [cue(0), cue(1), cue(2)] });
  await flush(); await flush();
  assert.equal(prepares.length, 0, "three lookahead arrivals still wait for the low-water mark");
  scheduler.update({ ...base, rows: [cue(0), cue(1), cue(2), cue(3)] });
  await flush(); await flush();
  assert.equal(prepares.length, 1, "four waiting lookahead rows are requested together");
  assert.equal(prepares[0].items.length, 4);

  const activeScheduler = create({
    prepare: async (request) => { prepares.push(request); return prepared(request, `active-${prepares.length}`); },
    dispatch: async () => ({ ok: true, requestCount: 1, items: [] }),
  });
  activeScheduler.update({ ...base, rows: [cue(9, true)] });
  await flush();
  assert.equal(prepares.length, 2, "a visible active line bypasses the lookahead low-water mark");
});

test("large current windows and long sessions keep rows, results, abstentions, and failure fences bounded", async () => {
  let requestedRows = 0, requestBatches = 0;
  const scheduler = create({
    prepare: async (request) => {
      requestedRows += request.items.length;
      requestBatches += 1;
      return { ok: true, requestCount: 0, dictionaryFingerprint: "dict-v1", annotationSemantics: "ja-candidate-selection-v1",
        items: request.items.map(({ id, bodyVersion }) => ({ id, bodyVersion, status: "abstain", selections: [] })), dispatches: [] };
    },
    dispatch: async () => { throw new Error("abstentions must not dispatch"); },
    cancel: async () => ({ ok: true })
  });
  const base = { enabled: true, visible: true, identity: "long-media:ja", contextKey: "long-media", contextCount: 0 };
  scheduler.update({ ...base, rows: Array.from({ length: 450 }, (_, index) => ({ key: `cue:${index}`, body: `今日${index}` })) });
  for (let index = 0; index < 24 && requestBatches < 20; index += 1) await flush();
  assert.equal(requestedRows, 400, "the prepared content window is capped before serialization");
  assert.equal(scheduler.status().count, 400);
  assert.equal(scheduler.status().sessionEntries, 400);

  for (let index = 0; index < 430; index += 1) {
    scheduler.update({ ...base, rows: [{ key: `window:${index}`, body: `日語${index}` }] });
    await flush();
  }
  assert.equal(scheduler.status().count, 1, "results are restricted to current lookahead rows");
  assert.equal(scheduler.status().sessionEntries, 400, "session results obey the LRU entry limit");
  assert.equal(scheduler.status().failed, 400, "abstention fences use the same finite entry bound");
});

test("annotation cannot bypass translation demand or an active translation lease", async () => {
  const capacity = createTranslationDispatchCapacity(), calls = [];
  capacity.setTranslationDemand(true);
  let complete;
  const scheduler = create({ capacity,
    prepare: async (request) => { calls.push("prepare"); return prepared(request, "held-73"); },
    dispatch: () => { calls.push("dispatch"); return new Promise((resolve) => { complete = resolve; }); },
  });
  scheduler.update({ enabled: true, visible: true, identity: "media:73:ja", contextKey: "media:73",
    rows: [{ key: "cue-73", body: "今日" }, { key: "cue-80", body: "明日" }] });
  await flush(); assert.deepEqual(calls, ["prepare"]);
  const translation = await capacity.acquire("translation", () => true);
  capacity.setTranslationDemand(false); await flush(); assert.deepEqual(calls, ["prepare"]);
  translation.release(); await flush(); assert.deepEqual(calls, ["prepare", "dispatch"]);
  let nextGranted = false;
  const next = capacity.acquire("translation", () => true).then((lease) => { nextGranted = true; return lease; });
  await flush(); assert.equal(nextGranted, false);
  complete({ ok: true, items: [] }); await flush(); (await next).release(); scheduler.clear(); capacity.dispose();
});

test("a reading appears after translation holds capacity through nonce expiry", async () => {
  let now = 1_800_000_000_000;
  class Clock extends Date { static now() { return now; } }
  const prepares = [], dispatches = [], cancels = [], http = [];
  const worker = createWorker(async (_url, options) => {
    const body = JSON.parse(options.body);
    http.push(body);
    return providerResponse(annotationResponse(body, () => "せいぶつ"));
  }, { enabled: true, aiJapaneseRuby: true, aiCacheMode: "session" }, true, undefined, {}, { Date: Clock });
  const sender = annotationSender();
  const capacity = createTranslationDispatchCapacity();
  const { createJapaneseAnnotationScheduler } = schedulerGraph.run({ Date: Clock }).modules.scheduler;
  const scheduler = createJapaneseAnnotationScheduler({ capacity,
    async prepare(request) {
      const response = await worker(request, sender);
      prepares.push(response);
      return response;
    },
    async dispatch(request) {
      const response = await worker(request, sender);
      dispatches.push({ nonce: request.nonce, requestCount: response.requestCount, errorCode: response.errorCode });
      return response;
    },
    cancel(request) { cancels.push(request); return worker(request, sender); },
  });
  const base = { enabled: true, identity: "netflix:42:ja", contextKey: "netflix:42",
    rows: [{ key: "first", body: "生物" }] };
  try {
    const translation = await capacity.acquire("translation", () => true);
    scheduler.update(base);
    await vi.waitFor(() => assert.equal(prepares.length, 1));
    const [expired] = prepares[0].dispatches;
    assert.equal(expired.expiresAt - now, 30_000);
    assert.equal(http.length, 0);
    now = expired.expiresAt;
    translation.release();
    await vi.waitFor(() => assert.equal(scheduler.status().pending, 0));
    const [line] = scheduler.decorate([{ text: "生物" }], () => "first");
    assert.equal(line.annotations?.[0]?.reading, "せいぶつ", JSON.stringify(dispatches));
    assert.equal(scheduler.status().failed, 0);
    assert.equal(http.length, 1);
    assert.equal(dispatches.length, 1);
    assert.equal(dispatches[0].requestCount, 1);
    assert.equal(dispatches.some(({ nonce }) => nonce === expired.nonce), false);
    assert.ok(cancels.some(({ nonce }) => nonce === expired.nonce));

    const nextTranslation = await capacity.acquire("translation", () => true);
    scheduler.update({ ...base, identity: "netflix:42:ja:other-track" });
    await vi.waitFor(() => assert.equal(prepares.length, 3));
    const [stale] = prepares[2].dispatches;
    now = stale.expiresAt;
    scheduler.update({ ...base, identity: "netflix:43:ja", contextKey: "netflix:43", rows: [] });
    nextTranslation.release();
    await flush();
    assert.ok(cancels.some(({ nonce, contextKey }) => nonce === stale.nonce && contextKey === "netflix:42"));
    assert.equal(prepares.length, 3);
    assert.equal(dispatches.length, 1);
    assert.equal(http.length, 1);
    assert.equal(scheduler.decorate([{ text: "生物" }], () => "first")[0].annotations, undefined);
  } finally {
    scheduler.clear();
    capacity.dispose();
  }
});

test("an expired split plan renews just its current rows and keeps an earlier reading", async () => {
  let now = 1_800_000_000_000;
  class Clock extends Date { static now() { return now; } }
  const { createJapaneseAnnotationScheduler } = schedulerGraph.run({ Date: Clock }).modules.scheduler;
  const capacity = createTranslationDispatchCapacity();
  const requests = [], dispatches = [], cancels = [];
  const base = { enabled: true, identity: "media:73:ja", contextKey: "media:73", rows: [
    { key: "first", body: "今日" }, { key: "next", body: "明日" }, { key: "gone", body: "昨日" },
  ] };
  let translation;
  const scheduler = createJapaneseAnnotationScheduler({ capacity,
    prepare(request) {
      requests.push(request);
      const response = prepared(request, "renewed");
      const [first, ...remaining] = request.items;
      const expiresAt = now + 30_000;
      response.dispatches = requests.length === 1 ? [
        { nonce: "first", cueIds: [first.id], expiresAt },
        { nonce: "queued", cueIds: remaining.map(({ id }) => id), expiresAt },
      ] : [{ nonce: "renewed", cueIds: [first.id], expiresAt }];
      return response;
    },
    dispatch({ nonce }) {
      dispatches.push(nonce);
      if (nonce === "queued") return { ok: false, errorCode: "configuration", requestCount: 0 };
      const [item] = requests.at(-1).items;
      if (nonce === "first") translation = capacity.acquire("translation", () => true);
      return { ok: true, batchId: nonce, requestCount: 1, items: [{ id: item.id, bodyVersion: item.bodyVersion,
        selections: [{ start: 0, end: 2, surface: item.body, reading: nonce === "first" ? "きょう" : "あした" }] }] };
    },
    cancel({ nonce }) { cancels.push(nonce); },
  });
  try {
    scheduler.update(base);
    await flush();
    const held = await translation;
    now += 30_000;
    scheduler.update({ ...base, rows: base.rows.slice(0, 2) });
    held.release();
    await flush();
    const lines = scheduler.decorate([{ text: "今日" }, { text: "明日" }], (_cue, index) => base.rows[index].key);
    assert.deepEqual(Array.from(lines, (line) => line.annotations?.[0]?.reading), ["きょう", "あした"]);
    assert.deepEqual(Array.from(requests[1].items, ({ body }) => body), ["明日"]);
    assert.equal(scheduler.requestFor("first").batchId, "first");
    assert.equal(scheduler.requestFor("next").batchId, "renewed");
    assert.deepEqual(dispatches, ["first", "renewed"]);
    assert.deepEqual(cancels, ["queued"]);
  } finally {
    scheduler.clear();
    capacity.dispose();
  }
});

for (const action of ["context change", "deadline"]) {
  test(`annotation renewal releases its lease on ${action} and cancels a late nonce`, async () => {
    let now = 1_800_000_000_000;
    class Clock extends Date { static now() { return now; } }
    let fireDeadline;
    const { createJapaneseAnnotationScheduler } = schedulerGraph.run({ Date: Clock,
      setTimeout(callback) { fireDeadline = callback; }, clearTimeout() { fireDeadline = undefined; },
    }).modules.scheduler;
    const capacity = createTranslationDispatchCapacity(), cancels = [], dispatches = [];
    let completeRenewal, firstRequest;
    const scheduler = createJapaneseAnnotationScheduler({ capacity,
      prepare(request) {
        if (firstRequest) return new Promise((resolve) => { completeRenewal = () => resolve(prepared(request, "late")); });
        firstRequest = request;
        const response = prepared(request, "expired");
        response.dispatches[0].expiresAt = now + 30_000;
        return response;
      },
      dispatch({ nonce }) { dispatches.push(nonce); return { ok: false, requestCount: 0 }; },
      cancel({ nonce, contextKey }) { cancels.push([nonce, contextKey]); },
    });
    const base = { enabled: true, identity: "media:73:ja", contextKey: "media:73", rows: [{ key: "first", body: "今日" }] };
    try {
      const held = await capacity.acquire("translation", () => true);
      scheduler.update(base);
      await flush();
      now += 30_000;
      held.release();
      await flush();
      assert.equal(typeof completeRenewal, "function");
      let translation;
      void capacity.acquire("translation", () => true).then((lease) => { translation = lease; });
      await flush();
      assert.equal(translation, undefined);
      if (action === "context change") scheduler.update({ ...base, identity: "media:80:ja", contextKey: "media:80", rows: [] });
      else fireDeadline();
      await flush();
      assert.ok(translation);
      translation.release();
      completeRenewal();
      await flush();
      assert.deepEqual(cancels, [["expired", "media:73"], ["late", "media:73"]]);
      assert.deepEqual(dispatches, []);
      assert.equal(scheduler.status().pending, 0);
      assert.equal(scheduler.decorate([{ text: "今日" }], () => "first")[0].annotations, undefined);
    } finally {
      scheduler.clear();
      capacity.dispose();
    }
  });
}

for (const action of ["hide", "context", "rows", "clear"]) {
  test(`annotation ${action} releases in-flight lease immediately and discards late response`, async () => {
    const capacity = createTranslationDispatchCapacity(), requests = [], canceled = [];
    let complete;
    const scheduler = create({ capacity,
      prepare: async (request) => { requests.push(request); return prepared(request, "held-73"); },
      dispatch: () => new Promise((resolve) => { complete = resolve; }),
      cancel: ({ nonce }) => { canceled.push(nonce); },
    });
    const base = { enabled: true, visible: true, identity: "media:73:ja", contextKey: "media:73",
      rows: [{ key: "cue-73", body: "今日", bodyVersion: "v73" }, { key: "cue-80", body: "明日", bodyVersion: "v80" }] };
    scheduler.update(base); await flush(); assert.equal(typeof complete, "function");
    let granted = false;
    const t = capacity.acquire("translation", () => true).then((lease) => { granted = true; return lease; });
    await flush(); assert.equal(granted, false);
    if (action === "hide") scheduler.update({ ...base, visible: false });
    if (action === "context") scheduler.update({ ...base, contextKey: "media:80", rows: [] });
    if (action === "rows") scheduler.update({ ...base, rows: [] });
    if (action === "clear") scheduler.clear();
    await flush(); assert.equal(granted, true); assert.deepEqual(canceled, ["held-73"]);
    complete({ ok: true, items: requests[0].items.map(({ id, bodyVersion, body }) => ({ id, bodyVersion,
      selections: [{ start: 0, end: 2, surface: body, reading: "きょう" }] })) });
    await flush(); assert.equal(scheduler.decorate([{ text: "今日" }], () => "cue-73")[0].annotations, undefined);
    assert.equal(scheduler.status().count, 0); (await t).release(); scheduler.clear(); capacity.dispose();
  });
}

test("annotation invalidated while queued never dispatches after capacity becomes available", async () => {
  const capacity = createTranslationDispatchCapacity(), held = await capacity.acquire("translation", () => true), canceled = [];
  let dispatches = 0;
  const scheduler = create({ capacity, prepare: async (request) => prepared(request, "queued-73"),
    dispatch: async () => { dispatches++; return { ok: true, items: [] }; }, cancel: ({ nonce }) => canceled.push(nonce) });
  scheduler.update({ enabled: true, identity: "media:73:ja", contextKey: "media:73", rows: [{ key: "cue-73", body: "今日" }] });
  await flush(); scheduler.clear(); held.release(); await flush();
  assert.equal(dispatches, 0); assert.ok(canceled.includes("queued-73"));
  const t = await capacity.acquire("translation", () => true); t.release(); capacity.dispose();
});

test("annotation dispatch rejection releases capacity", async () => {
  const capacity = createTranslationDispatchCapacity(); let rejectDispatch;
  const scheduler = create({ capacity, prepare: async (request) => prepared(request),
    dispatch: () => new Promise((_resolve, reject) => { rejectDispatch = reject; }) });
  scheduler.update({ enabled: true, identity: "media:73:ja", contextKey: "media:73", rows: [{ key: "cue-73", body: "今日" }] });
  await flush(); let granted = false;
  const next = capacity.acquire("translation", () => true).then((lease) => { granted = true; return lease; });
  await flush(); assert.equal(granted, false); rejectDispatch(new Error("synthetic")); await flush();
  assert.equal(granted, true); (await next).release(); scheduler.clear(); capacity.dispose();
});
test("initial prepare timeout advances the next cue and cancels a late nonce", async () => {
  const capacity = createTranslationDispatchCapacity(), timers = [], cancels = [], requests = [];
  let finishFirst;
  const { createJapaneseAnnotationScheduler } = schedulerGraph.run({
    setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; },
    clearTimeout() {},
  }).modules.scheduler;
  const scheduler = createJapaneseAnnotationScheduler({ capacity,
    prepare(request) {
      requests.push(request);
      if (requests.length === 1) return new Promise((resolve) => { finishFirst = () => resolve(prepared(request, "late-prepare")); });
      return prepared(request, "current-prepare");
    },
    dispatch({ nonce }) {
      const items = requests.at(-1).items;
      return { ok: true, batchId: nonce, requestCount: 1, items: items.map(({ id, bodyVersion, body }) => ({
        id, bodyVersion, selections: [{ start: 0, end: body.length, surface: body, reading: body === "生命" ? "せいめい" : "せいぶつ" }],
      })) };
    },
    cancel(request) { cancels.push(request); },
  });
  const base = { enabled: true, identity: "media:73:ja", contextKey: "media:73", rows: [{ key: "first", body: "生物" }] };
  try {
    scheduler.update(base);
    await flush();
    assert.equal(requests.length, 1);
    scheduler.update({ ...base, rows: [...base.rows, { key: "next", body: "生命" }] });
    await flush();
    timers.find(({ delay }) => delay === 10_000)?.callback();
    await flush();
    assert.equal(scheduler.status().pending, 0, "timed-out prepare must settle before any context change");
    assert.equal(scheduler.status().failed, 1);
    assert.equal(scheduler.decorate([{ text: "生命" }], () => "next")[0].annotations?.[0]?.reading, "せいめい");
    finishFirst();
    await flush();
    assert.deepEqual(cancels.map(({ nonce, contextKey }) => [nonce, contextKey]), [["late-prepare", "media:73"]]);
    assert.equal(scheduler.decorate([{ text: "生物" }], () => "first")[0].annotations, undefined);
    scheduler.update({ ...base, rows: [...base.rows, { key: "next", body: "生命" }] });
    await flush();
    assert.equal(requests.length, 2, "unchanged redraw must not retry the failed first cue");
    assert.equal(scheduler.decorate([{ text: "生物" }], () => "first")[0].annotations, undefined);
    assert.equal(scheduler.requestFor("next")?.batchId, "current-prepare");
  } finally { scheduler.clear(); capacity.dispose(); }
});

test("dispatch timeout preserves source text, cancels once, releases capacity, and ignores late success", async () => {
  const capacity = createTranslationDispatchCapacity(), timers = [], cancels = [], preparedRequests = [], dispatches = [];
  let finishDispatch;
  const { createJapaneseAnnotationScheduler } = schedulerGraph.run({
    setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; },
    clearTimeout() {},
  }).modules.scheduler;
  const scheduler = createJapaneseAnnotationScheduler({ capacity,
    prepare: async (request) => { preparedRequests.push(request); return prepared(request, "dispatch-timeout"); },
    dispatch(request) {
      dispatches.push(request);
      return new Promise((resolve) => { finishDispatch = resolve; });
    },
    cancel(request) { cancels.push(request); },
  });
  const base = { enabled: true, identity: "media:73:ja", contextKey: "media:73", rows: [{ key: "cue", body: "生物" }] };
  try {
    scheduler.update(base);
    await flush();
    const waiting = capacity.acquire("translation", () => true);
    let granted;
    void waiting.then((lease) => { granted = lease; });
    await flush();
    assert.equal(granted, undefined, "translation must remain queued before the dispatch deadline");
    timers.find(({ delay }) => delay === 30_000)?.callback();
    await flush();
    assert.ok(granted, "translation must acquire the shared lease after dispatch timeout");
    const original = scheduler.decorate([{ text: "生物" }], () => "cue")[0];
    assert.equal(original.text, "生物");
    assert.equal(original.annotations, undefined);
    scheduler.update(base);
    await flush();
    assert.equal(dispatches.length, 1, "unchanged redraw must not trigger a paid retry");
    assert.deepEqual(cancels.map(({ nonce, contextKey }) => [nonce, contextKey]), [["dispatch-timeout", "media:73"]]);
    granted.release();
    const [item] = preparedRequests[0].items;
    finishDispatch({ ok: true, batchId: "late", requestCount: 1, items: [{ id: item.id, bodyVersion: item.bodyVersion,
      selections: [{ start: 0, end: item.body.length, surface: item.body, reading: "せいぶつ" }] }] });
    await flush();
    assert.equal(scheduler.decorate([{ text: "生物" }], () => "cue")[0].annotations, undefined);
    assert.deepEqual(cancels.map(({ nonce }) => nonce), ["dispatch-timeout"]);
  } finally { scheduler.clear(); capacity.dispose(); }
});

test("transient dispatch failure retries once after the 30 second cooldown", async () => {
  let now = 1_800_000_000_000;
  class Clock extends Date { static now() { return now; } }
  const capacity = createTranslationDispatchCapacity(), timers = [], dispatches = [];
  let requests = 0, input;
  const { createJapaneseAnnotationScheduler } = schedulerGraph.run({ Date: Clock,
    setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; }, clearTimeout() {},
  }).modules.scheduler;
  const scheduler = createJapaneseAnnotationScheduler({ capacity,
    prepare: async (request) => { input = request; return prepared(request, `nonce-${requests += 1}`); },
    dispatch({ nonce }) {
      dispatches.push(nonce);
      if (dispatches.length === 1) return { ok: false, errorCode: "unavailable", requestCount: 1 };
      return { ok: true, batchId: "retried", requestCount: 1, items: input.items.map((item) => ({ id: item.id, bodyVersion: item.bodyVersion,
        selections: [{ start: 0, end: item.body.length, surface: item.body, reading: "せいぶつ" }] })) };
    },
  });
  try {
    scheduler.update({ enabled: true, identity: "media:73:ja", contextKey: "media:73", rows: [{ key: "cue", body: "生物" }] });
    await flush();
    assert.deepEqual(dispatches, ["nonce-1"]);
    assert.equal(scheduler.decorate([{ text: "生物" }], () => "cue")[0].annotations, undefined);
    now += 30_000;
    for (const { callback, delay } of [...timers]) if (delay === 30_000) callback();
    await flush();
    assert.deepEqual(dispatches, ["nonce-1", "nonce-2"], "one transient retry after the cooldown");
    assert.equal(scheduler.decorate([{ text: "生物" }], () => "cue")[0].annotations?.[0]?.reading, "せいぶつ");
  } finally { scheduler.clear(); capacity.dispose(); }
});

test("authentication failure keeps the session fence and never dispatches again", async () => {
  const capacity = createTranslationDispatchCapacity(), dispatches = [];
  const scheduler = create({ capacity,
    prepare: async (request) => prepared(request),
    dispatch({ nonce }) { dispatches.push(nonce); return { ok: false, errorCode: "auth", requestCount: 1 }; },
  });
  const base = { enabled: true, identity: "media:73:ja", contextKey: "media:73", rows: [{ key: "cue", body: "生物" }] };
  try {
    scheduler.update(base);
    await flush();
    assert.equal(dispatches.length, 1);
    assert.equal(scheduler.status().failed, 1);
    scheduler.update(base);
    await flush();
    assert.equal(dispatches.length, 1, "permanent failure must not be retried by a redraw");
    assert.equal(scheduler.decorate([{ text: "生物" }], () => "cue")[0].annotations, undefined);
  } finally { scheduler.clear(); capacity.dispose(); }
});
