import assert from "node:assert/strict";
import { test } from "vitest";
import { createSettingsNavigation } from "../../extension/src/background/settings_navigation.ts";
import { createSenderContext } from "../../extension/src/background/sender_context.ts";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { disposeAll, english, flush, page, waitFor } from "./helpers/contentHarness.mjs";
import { createWorker } from "./helpers/translationWorkerHarness.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";

const graph = await prepareModuleGraph({ modules: {
  usage: new URL("../../extension/src/background/daily_usage_store.ts", import.meta.url),
  diagnostics: new URL("../../extension/src/background/diagnostics_service.ts", import.meta.url),
  store: new URL("../../extension/src/background/diagnostics_store.ts", import.meta.url),
} });

function openDatabase({ indexedDB } = createIndexedDBHarness(), globals = {}) {
  return graph.run({ indexedDB, IDBKeyRange, ...globals }).modules;
}

const plain = (value) => structuredClone(value);

test("D127 f02150d usage write order preserves explicit counts and rejects late pre-clear usage", async () => {
  const today = new Date(2026, 11, 17, 12).getTime();
  class Clock extends Date { static now() { return today; } }
  const base = { at: today + 1, providerId: "fixture", providerName: "Fixture", model: "fixture-model" };
  const max = Number.MAX_SAFE_INTEGER;
  const inputs = [
    { inputTokens: 0, outputTokens: 2 }, { inputTokens: max, totalTokens: 3 },
    { inputTokens: 6, outputTokens: 0, totalTokens: 4 }, { outputTokens: max },
    { inputTokens: 1.5, outputTokens: -1, totalTokens: max + 1 }, {},
  ];
  const fields = ["inputTokens", "outputTokens", "totalTokens"];
  const accepted = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  const clamp = (number) => Number(number > BigInt(max) ? BigInt(max) : number);
  for (const shift of [0, 1, 3]) {
    const { usage } = openDatabase(undefined, { Date: Clock });
    const ordered = [...inputs.slice(shift), ...inputs.slice(0, shift)];
    await Promise.all([
      usage.recordDispatch({ ...base, at: today - 1 }),
      usage.clearDailyUsage(today),
      usage.recordUsage({ ...base, at: today - 1, usage: { totalTokens: 100 } }),
      ...ordered.map((data) => usage.recordUsage({ ...base, usage: data })),
      usage.recordDispatch(base), usage.recordDispatch(base),
    ]);
    const rows = await usage.queryDailyUsage(base.at);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.upstreamCalls, 2);
    assert.equal(row.reportedCalls, inputs.filter((input) => fields.some((field) => accepted(input[field]))).length);
    for (const field of fields) {
      const values = inputs.map((input) => input[field]).filter(accepted);
      assert.equal(row[field], clamp(values.reduce((sum, value) => sum + BigInt(value), 0n)), field);
      assert.equal(row[field.replace("Tokens", "ReportedCalls")], values.length, field);
    }
  }
});

test("D127 f02150d actual block dispatches are counted and provider fields retain explicit zero", async () => {
  const at = new Date(2026, 11, 17, 12).getTime();
  class Clock extends Date { static now() { return at; } }
  const providerUsage = [undefined, { prompt_tokens: 0 }, { completion_tokens: 8, total_tokens: 12 },
    { prompt_tokens: -8, completion_tokens: 2.5 }];
  let requests = 0;
  const worker = createWorker(async () => {
    const index = requests++;
    const frame = (value) => `data: ${JSON.stringify(value)}\n\n`;
    const body = frame({ choices: [{ delta: { content: `${index}\t译文 ${index}\n` } }] }) +
      frame({ choices: [], usage: providerUsage[index] }) + "data: [DONE]\n\n";
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  }, {}, true, {}, {}, { Date: Clock });
  const unavailable = worker.connectBlock();
  unavailable.open({ blockId: "stale-identity", identity: { providerId: "wrong", model: "missing", modelParametersKey: "{}" } });
  await waitForCondition(() => unavailable.disconnected, "stale provider rejected");
  assert.equal(requests, 0);
  for (const index of providerUsage.keys()) {
    const block = worker.connectBlock();
    block.open({ blockId: `usage-${index}`, items: [{ id: String(index), text: `Source ${index}` }], expectedIds: [String(index)] });
    await waitForCondition(() => block.disconnected, "valid block finished");
    assert.equal(block.messages.at(-1).type, "block.completed");
  }
  assert.equal(requests, providerUsage.length);
  await waitForCondition(() => worker.idbSnapshot().dailyUsage.some((row) => row.translatedCues === providerUsage.length),
    "usage transactions committed");
  const usage = await worker.asSettings({ type: "BILAYER_GET_DAILY_USAGE" });
  assert.equal(usage.rows.length, 1);
  const [bucket] = usage.rows;
  assert.deepEqual([bucket.upstreamCalls, bucket.translatedCues, bucket.reportedCalls,
    bucket.inputTokens, bucket.inputReportedCalls, bucket.outputTokens, bucket.outputReportedCalls,
    bucket.totalTokens, bucket.totalReportedCalls], [4, 4, 2, 0, 1, 8, 1, 12, 1]);
});

test("D128 80c3aa7 f02150d media cache actions reject stale targets and late rows without changing the next media", async (context) => {
  context.onTestFinished(disposeAll);
  const background = { id: "self", url: "chrome-extension://self/background.js" };
  for (const [index, action] of ["clear-current", "retranslate"].entries()) {
    const p = await page({ secondSubtitle: { kind: "ai" } }, {
      cueReader(message, callback) {
        callback({ ok: true, rows: message.mediaId === "netflix:42" ? [] : [{ id: "0", text: "Different media cache" }] });
      },
    });
    p.hold();
    p.video.currentTime = 0.2;
    p.setCues("en", Array.from({ length: 48 }, (_, i) => ({ startMs: i * 1000, endMs: i * 1000 + 900,
      text: `Subtitle ${i}` })));
    p.report([english]);
    await waitFor(() => p.translations.length >= 2, "initial pending blocks");
    const old = [...p.translations];
    assert.equal(p.cacheAction(action, background, "netflix:99"), undefined);
    assert.ok(old.every(({ port }) => !port.closed));
    assert.equal(p.cacheAction(action, background, "netflix:42")?.ok, true);
    assert.ok(old.every(({ port }) => port.closed));
    for (const { message } of index ? old : old.toReversed()) {
      const { blockId, contextKey, generation, planRevision, expectedIds } = message;
      p.events.message({ type: "BILAYER_TRANSLATION_BLOCK_EVENT", message: {
        type: "block.accepted", blockId, contextKey, generation, planRevision,
        id: expectedIds[0], text: "late old row", acceptedAt: Date.now(),
      } }, background, () => {});
    }
    await waitFor(() => p.translations.length > old.length, "replacement block");
    assert.equal(p.frame().secondaryCues[0]?.text ?? "", "");
    const replacement = p.translations[old.length];
    assert.equal(Boolean(replacement.message.replaceCachedCues), action === "retranslate");
    replacement.accept(replacement.message.expectedIds[0], "Fresh translation");
    await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "Fresh translation", "replacement result");
    p.next();
    await p.advance(500);
    p.report([english]);
    await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "Different media cache", "unrelated cache");
    await flush();
    disposeAll();
  }
});

function diagnosticFixture(initial = false, beforeWrite = (_value, commit) => commit(), harness) {
  const { diagnostics, store } = openDatabase(harness);
  let enabled = initial;
  const runtime = {
    runtime: { lastError: null, sendMessage(_message, callback) { callback?.(); } },
    storage: { local: {
      get(_keys, callback) { callback({ __raw_capture_enabled__: enabled }); },
      set({ __raw_capture_enabled__: next }, callback) {
        beforeWrite(next, () => { enabled = next; callback(); });
      },
    } },
  };
  const service = diagnostics.createDiagnosticsService({ runtime, store });
  const send = (message) => service.handleDiagnosticsMessage(message);
  const set = (value) => send({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: value });
  return { service, store, set, send };
}

test("D129 f02150d raw withdrawal invalidates earlier cursors across enable-disable sequences", async () => {
  const { service, set, send } = diagnosticFixture(true);
  await service.prepareCapture();
  const secret = "row-secret-😀".repeat(14500);
  const handle = await service.captureStart({ task: "annotation", request: { body: secret } });
  await service.captureFinish({ ...handle, completedAt: Date.now(), validated: true });
  const request = (clientId, mode) => ({ type: "BILAYER_EXPORT_RAW_DIAGNOSTICS", clientId, mode, filter: "all", search: "" });
  for (const order of [["a", "b"], ["b", "a"]]) {
    const cursors = await Promise.all(order.map(async (id) => {
      const result = await send(request(id, "raw"));
      assert.equal(result.ok, true);
      assert.equal(typeof result.nextCursor, "string");
      return { type: "BILAYER_EXPORT_RAW_DIAGNOSTICS", clientId: id, cursor: result.nextCursor };
    }));
    assert.equal((await set(false)).enabled, false);
    const share = await send(request("share", "shareable"));
    assert.equal(share.ok, true);
    assert.equal(JSON.stringify(share).includes("row-secret"), false);
    assert.equal((await send(request("new", "raw"))).errorCode, "raw_capture_disabled");
    for (const cursor of cursors) assert.equal((await send(cursor)).errorCode, "export_expired");
    assert.equal((await set(true)).enabled, true);
    for (const cursor of cursors.toReversed()) assert.equal((await send(cursor)).errorCode, "export_expired");
  }
});

test("D129 f02150d pending opt-in cannot resurrect capture or disclose old metadata-only records", async () => {
  for (const disableCount of [1, 3]) {
    const firstWrite = Promise.withResolvers();
    const writes = [];
    const { service, set, send } = diagnosticFixture(false, (value, commit) => {
      writes.push(value);
      if (writes.length === 1) firstWrite.resolve(commit);
      else commit();
    });
    await service.prepareCapture();
    const secret = `private-before-enable-${disableCount}`;
    const captured = await service.captureStart({ task: "annotation", model: "fixture", at: Date.now() }, () => ({ body: secret }));
    const optIn = set(true);
    const release = await firstWrite.promise;
    const pending = Array.from({ length: disableCount }, () => set(false));
    const raw = { type: "BILAYER_EXPORT_RAW_DIAGNOSTICS", clientId: "old-opt-in", mode: "raw", filter: "all", search: "" };
    assert.equal((await send(raw)).errorCode, "raw_capture_disabled");
    release();
    const results = await Promise.all([optIn, ...pending]);
    assert.ok(results.every(({ ok, enabled, persisted }) => ok && !enabled && persisted));
    assert.deepEqual(writes, [true, ...Array(disableCount).fill(false)]);
    assert.equal((await set(true)).enabled, true);
    await service.captureFinish({ ...captured, completedAt: Date.now(), validated: true }, () => ({ body: secret }));
    const result = await send(raw);
    assert.equal(result.ok, true);
    const exported = JSON.parse(result.chunk);
    assert.equal(exported.records.length, 1);
    assert.equal(JSON.stringify(exported).includes(secret), false);
  }
});

test("D129 f02150d a raw snapshot started before disable cannot return after re-enable", async () => {
  for (const reenableBeforeRelease of [false, true]) {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let hold = false;
    const harness = createIndexedDBHarness({ beforeTransaction: ({ mode, stores }) => {
      if (!hold || mode !== "readwrite" || !stores.includes("diagnosticPayloads")) return;
      hold = false;
      entered.resolve();
      return release.promise;
    } });
    const { service, set, send } = diagnosticFixture(true, undefined, harness);
    await service.prepareCapture();
    const rawBody = `retained-body-${reenableBeforeRelease}`;
    const capture = await service.captureStart({ at: Date.now(), task: "annotation", request: { body: rawBody } });
    await service.captureFinish({ ...capture, completedAt: Date.now(), validated: true });
    const raw = { type: "BILAYER_EXPORT_RAW_DIAGNOSTICS", clientId: "raw-race", mode: "raw", filter: "all", search: "" };
    hold = true;
    const older = send(raw);
    await entered.promise;
    assert.equal((await set(false)).enabled, false);
    if (reenableBeforeRelease) assert.equal((await set(true)).enabled, true);
    release.resolve();
    assert.deepEqual(plain(await older), { ok: false, errorCode: "export_expired" });
    const shareable = await send({ ...raw, mode: "shareable" });
    assert.equal(JSON.parse(shareable.chunk).records.length, 1);
    assert.equal(shareable.chunk.includes(rawBody), false);
    if (!reenableBeforeRelease) assert.equal((await set(true)).enabled, true);
    const fresh = await send(raw);
    assert.equal(JSON.parse(fresh.chunk).records.length, 1);
    assert.equal(fresh.chunk.includes(rawBody), true);
  }
});

test("D132 6e2f549 f02150d cue resolution joins exact media, task, batch and cue and rejects ambiguity", async () => {
  const { service, store } = diagnosticFixture(true);
  await service.prepareCapture();
  const left = { mediaId: "netflix:42", task: "translation", batchId: "shared-batch" };
  const right = { ...left, mediaId: "netflix:43" };
  const cueIds = ["03", "3", "3a"];
  async function seed(identity, ids) {
    const handle = await store.captureStart({ ...identity, at: Date.now(), request: {
      kind: "translation_block", body: "private source body",
    } }, true);
    await store.captureFinish(handle, { completedAt: Date.now(), validated: true,
      response: { block: { input: { expectedIds: ids } } } });
    return handle;
  }
  const a = await seed(left, cueIds);
  const b = await seed(right, ["other"]);
  const queries = [...cueIds, "other", "3 ", null];
  for (const [identity, handle, allowed] of [[left, a, cueIds], [right, b, ["other"]]]) {
    for (const cueId of queries) {
      const expected = allowed.includes(cueId) ? { ok: true, record: { id: handle.id, generation: handle.generation,
        task: "translation" } } : { ok: false, errorCode: cueId ? "not_found" : "configuration" };
      assert.deepEqual(plain(await service.resolveCueRequest({ ...identity, cueId })), expected);
    }
  }
  await seed(left, ["3"]);
  for (const cueId of queries.filter(Boolean)) {
    assert.deepEqual(plain(await service.resolveCueRequest({ ...left, cueId })), { ok: false, errorCode: "ambiguous" });
  }
  assert.deepEqual(plain(await service.resolveCueRequest({ ...right, cueId: "other" })),
    { ok: true, record: { id: b.id, generation: b.generation, task: "translation" } });
  for (const change of [{ mediaId: "netflix:44" }, { task: "annotation" }, { batchId: "different" }]) {
    assert.deepEqual(plain(await service.resolveCueRequest({ ...right, ...change, cueId: "other" })),
      { ok: false, errorCode: "not_found" });
  }
});

test("D132 6e2f549 f02150d cue drawer acknowledges content and only the currently authorized tab reads the selection", async () => {
  const { service, store } = diagnosticFixture(true);
  await service.prepareCapture();
  const grants = {};
  const messages = [];
  const url = (media) => `https://www.netflix.com/watch/${media}`;
  let media = 42;
  const runtime = {
    runtime: { id: "fixture", getURL: (path) => `chrome-extension://fixture/${path}` },
    tabs: {
      async get(id) { return { id, url: url(media) }; },
      sendMessage(id, message, options, callback) { messages.push({ id, message, options }); callback({ ok: true }); },
    },
    storage: { session: {
      get(key, callback) { callback({ [key]: grants[key] }); },
      set(items, callback) { Object.assign(grants, structuredClone(items)); callback(); },
      remove(key, callback) { delete grants[key]; callback(); },
    } },
  };
  const navigation = createSettingsNavigation({ runtime, diagnostics: service, senderContext: createSenderContext({ runtime }) });
  for (const id of [42, 43, 44]) {
    media = id;
    const mediaId = `netflix:${id}`;
    const content = { id: "fixture", frameId: 0, url: url(id), tab: { id: 9, url: url(id) } };
    const query = { task: "translation", batchId: "shared-stream-id", mediaId, contextKey: mediaId, cueId: `cue-${id}` };
    const record = await store.captureStart({ ...query, at: Date.now(), request: { body: "for diagnostics only" } }, true);
    await store.captureFinish(record, { completedAt: Date.now(), validated: true,
      response: { block: { input: { expectedIds: [query.cueId] } } } });
    const previous = messages.length;
    for (const sender of [{ ...content, frameId: 2 }, { ...content, id: "foreign" }]) {
      assert.equal((await navigation.openCueDiagnostics(query, sender)).ok, false);
    }
    assert.equal((await navigation.openCueDiagnostics({ ...query, cueId: "other" }, content)).ok, false);
    assert.equal(messages.length, previous);
    assert.deepEqual(await navigation.openCueDiagnostics(query, content), { ok: true });
    const { message, options } = messages.at(-1);
    assert.deepEqual(options, { frameId: 0 });
    assert.deepEqual(Object.keys(message).toSorted(), ["tab", "type", "url"]);
    const frame = { ...content, url: message.url, frameId: 2 };
    for (const forged of [{ ...frame, frameId: 0 }, { ...frame, url: `${frame.url}-invalid` }, { ...frame, tab: { ...frame.tab, id: 10 } }]) {
      assert.deepEqual(await navigation.authorizeDrawer(forged), { ok: false });
    }
    const allowed = await navigation.authorizeDrawer(frame);
    assert.equal(allowed.ok, true);
    assert.deepEqual(allowed.request.primary, { id: record.id, generation: record.generation, task: "translation" });
    assert.equal(allowed.request.cueId, query.cueId);
    assert.equal("request" in allowed.request, false);
    media++;
    assert.deepEqual(await navigation.authorizeDrawer(frame), { ok: false });
    media = id;
    const token = new URL(frame.url).hash.slice(1);
    assert.deepEqual(await navigation.revokeDrawer({ token }, content), { ok: true });
    assert.deepEqual(await navigation.authorizeDrawer(frame), { ok: false });
  }
});

test("D130 6c4d046 7965cde contract addition: ordered preview rows stay transient and old producer events cannot cross a media change", async (context) => {
  context.onTestFinished(disposeAll);
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.hold();
  p.video.currentTime = 0.2;
  const timeline = Array.from({ length: 10 }, (_, index) => ({ startMs: index * 1000, endMs: index * 1000 + 900,
    text: `Private source ${index}` }));
  p.setCues("en", timeline);
  p.report([english]);
  await waitFor(() => p.translations.length > 0, "live producer");
  const [producer] = p.translations;
  const background = { id: "self", url: "chrome-extension://self/background.js" };
  const state = (sender = background, includeLivePreview = true) => {
    let reply;
    p.events.message({ type: "BILAYER_GET_STATE", includeLivePreview }, sender, (value) => { reply = value; });
    return reply;
  };
  const expected = [];
  for (const id of producer.message.expectedIds.slice(0, 5).toReversed()) {
    const text = `Private translated ${id}`;
    producer.accept(id, text);
    expected.unshift({ sourceText: timeline[Number(id)].text, translatedText: text });
    const live = state().liveTranslationPreview.filter(({ translatedText }) => translatedText !== null);
    assert.deepEqual(plain(live.map(({ sourceText, translatedText }) => ({ sourceText, translatedText }))), expected.slice(0, 4));
  }
  assert.equal(expected.length, 5);
  assert.equal("liveTranslationPreview" in state(background, false), false);
  assert.equal("liveTranslationPreview" in state({ ...background, tab: { id: 1 } }), false);
  assert.equal(JSON.stringify(p.writes).includes("Private translated"), false);
  p.next();
  await p.advance(500);
  p.report([english]);
  await waitFor(() => p.translations.length > 1, "new media producer");
  const { blockId, contextKey, generation, planRevision, expectedIds } = producer.message;
  p.events.message({ type: "BILAYER_TRANSLATION_BLOCK_EVENT", message: { type: "block.accepted", blockId, contextKey,
    generation, planRevision, id: expectedIds[0], text: "old producer result", acceptedAt: Date.now() } }, background, () => {});
  assert.equal(state().mediaId, "netflix:43");
  assert.ok(state().liveTranslationPreview.every(({ translatedText }) => translatedText === null));
});
