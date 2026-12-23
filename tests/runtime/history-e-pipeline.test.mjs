/**
 * [INPUT]: Real block executor/cache, content coordinator and service worker via existing harnesses.
 * [OUTPUT]: D151/D157/D158 deterministic transport deadline, scope and diagnostic-read isolation properties.
 * [POS]: History E pipeline runtime regressions; virtual clocks advance only after actual dispatch.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import { prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";
import { createWorker, sender } from "./helpers/translationWorkerHarness.mjs";
import { page, english, flush as pageFlush, disposeAll, waitFor } from "./helpers/contentHarness.mjs";
afterEach(disposeAll);
const graph = await prepareModuleGraph({ modules: {
  executor: new URL("../../extension/src/background/translation_block_executor.ts", import.meta.url),
  cache: new URL("../../extension/src/background/translation_cache_commit.ts", import.meta.url),
} });
const plain = value => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
function event() { const listeners = new Set(); return { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn), fire: value => { for (const fn of [...listeners]) fn(value); } }; }
function clock() {
  let at = 123000, id = 0;
  const timers = new Map();
  return { now: () => at, setTimeout(fn, delay) { timers.set(++id, { fn, at: at + delay }); return id; }, clearTimeout: id => timers.delete(id),
    async tick(ms) { const until = at + ms; for (;;) { const next = [...timers].filter(([, x]) => x.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break; at = next[1].at; timers.delete(next[0]); next[1].fn(); await flush(); } at = until; await flush(); } };
}
const provider = apiKind => ({ id: "p", model: "m", credential: "synthetic-secret", headers: [], apiKind, streamMode: "always",
  endpoint: `https://fixture.invalid/v1/${apiKind === "responses" ? "responses" : "chat/completions"}`,
  modelParameters: { temperature: null, top_p: null, max_tokens: null } });
const delta = (api, text) => `data: ${JSON.stringify(api === "responses" ? { type: "response.output_text.delta", delta: text } : { choices: [{ delta: { content: text } }] })}\n\n`;
const completed = api => api === "responses" ? 'data: {"type":"response.completed"}\n\n' : 'data: [DONE]\n\n';
async function executorHarness(apiKind, contextCount = 0, responseFor) {
  const { executor: api, cache } = graph.run({ indexedDB: createIndexedDBHarness().indexedDB, IDBKeyRange }).modules;
  const time = clock(), messages = [], requests = [], records = [];
  let streamController, canceled = false;
  const response = new Response(new ReadableStream({ start: controller => { streamController = controller; }, cancel: () => { canceled = true; } }),
    { headers: { "Content-Type": "text/event-stream" } });
  const port = { onMessage: event(), onDisconnect: event(), postMessage: value => messages.push(plain(value)),
    disconnect() { this.onDisconnect.fire(); } };
  const p = provider(apiKind);
  const executor = api.createTranslationBlockExecutor({
    readSettings: async () => ({ provider: p, aiStyleGuide: "", aiContextCount: contextCount }),
    resolveContext: async block => ({ mediaId: "netflix:42", sourceTrackKey: "ja", sourceVersion: "a".repeat(64),
      sourceLanguage: "ja", targetLanguage: "zh-Hans", subtitleRange: block.subtitleRange ?? null }),
    transport: { request: async (_url, _method, _snapshot, options) => {
      await options.beforeDispatch?.(); options.onDispatch(); requests.push(JSON.parse(options.body));
      return responseFor ? responseFor(requests.length, apiKind) : requests.length === 1 ? response
        : new Response(completed(apiKind), { headers: { "Content-Type": "text/event-stream" } });
    } },
    cache: cache.createTranslationCacheCommit({ onConflict() {} }),
    records: { start: async () => ({ id: 1, generation: 0, capturesRaw: () => false }), finish: async (_handle, record) => records.push(plain(record)) },
    clock: time,
  });
  const done = executor.runBlockPort(port);
  port.onMessage.fire({ type: "block.open", contextKey: "ctx", generation: 1, planRevision: 1, blockId: "block",
    mediaId: "netflix:42", sourceTrackKey: "ja", sourceVersion: "a".repeat(64), sourceLanguage: "ja", targetLanguage: "zh-Hans",
    identity: { providerId: "p", model: "m", modelParametersKey: "{}" },
    items: [{ id: "0", text: "日本の文章です" }, { id: "1", text: "次の文章ですよ" }], expectedIds: ["0", "1"],
    contextBefore: Array.from({ length: 4 }, (_, i) => ({ source: `前文${i}`, translation: `前句${i}` })) });
  await waitForCondition(() => requests.length > 0 || messages.some(m => m.type === "block.failed"), "block never dispatched");
  return { time, messages, requests, records, done, push: text => { if (!canceled) streamController.enqueue(new TextEncoder().encode(text)); }, api };
}

test("D150 64106480 642ffcb1 7f252e4d a22b3145 dd94b835 f2f5c388 provider lifecycle frames cannot masquerade as assistant output", async () => {
  for (const api of ["chat_completions", "responses"]) {
    for (const [kind, text] of [["lifecycle", ""], ["non-row", "这是一段不带任何行标识的返回文字"], ["valid", "0\t第一句\n1\t第二句\n"]]) {
      const h = await executorHarness(api, 0, (attempt) => {
        const framing = api === "responses" ? 'data: {"type":"response.created"}\n\n' : ': heartbeat\n\n';
        return new Response(framing + (attempt === 1 && text ? delta(api, text) : "") + completed(api),
          { headers: { "Content-Type": "text/event-stream" } });
      });
      await h.done;
      const terminal = h.messages.at(-1);
      assert.deepEqual(h.messages.filter(({ type }) => type === "block.accepted").map(({ id }) => id), kind === "valid" ? ["0", "1"] : []);
      assert.deepEqual(terminal.missingIds, kind === "valid" ? [] : ["0", "1"]);
      assert.equal(h.requests.length <= 2, true);
      assert.equal(h.records.length, 1);
      assert.equal(h.records[0].counts.accepted, kind === "valid" ? 2 : 0);
      const serialized = JSON.stringify(h.records);
      assert.equal(serialized.includes("synthetic-secret"), false);
      assert.equal(serialized.includes("这是一段不带任何行标识的返回文字"), false);
    }
  }
});

test("D156 1913ded1 e58a2adf e7003705 contract addition: missing provider usage remains distinct from measured zero", async () => {
  for (const supplied of [undefined, { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    { prompt_tokens: 9, completion_tokens: 0, total_tokens: 9 }]) {
    const h = await executorHarness("chat_completions", 0, () => new Response(
      delta("chat_completions", "0\t第一句\n1\t第二句\n") +
      `data: ${JSON.stringify({ choices: [], usage: supplied })}\n\n` + completed("chat_completions"),
      { headers: { "Content-Type": "text/event-stream" } }));
    await h.done;
    const [attempt] = h.records[0].upstreamAttempts;
    assert.equal(attempt.usage.status, supplied ? "reported" : "missing");
    if (supplied) assert.deepEqual(attempt.usage, { status: "reported", inputTokens: supplied.prompt_tokens,
      outputTokens: supplied.completion_tokens, totalTokens: supplied.total_tokens });
    else assert.deepEqual(attempt.usage, { status: "missing" });
  }
});

test("D151 04c0d5fc b0cee721 no-data/half-line first deadline and accepted-only idle reset obey exact boundaries", async () => {
  for (const api of ["chat_completions", "responses"]) for (const phase of ["empty", "half", "idle"]) {
    const h = await executorHarness(api);
    if (phase === "half") { h.push(delta(api, "0\t半行")); await flush(); }
    if (phase === "idle") {
      h.push(delta(api, "0\t第一句\n"));
      await waitForCondition(() => h.messages.some(m => m.type === "block.accepted"), "accepted line not committed");
      await h.time.tick(1000);
      h.push(delta(api, "0\t重复\n999\t未知\n坏行\n"));
      await flush();
      await h.time.tick(6999);
      assert.equal(h.messages.some(m => m.type === "block.failed"), false);
      await h.time.tick(1);
    } else {
      await h.time.tick(19999);
      assert.equal(h.messages.some(m => m.type === "block.failed"), false);
      await h.time.tick(1);
    }
    await h.done;
    assert.equal(h.messages.at(-1).reason, phase === "idle" ? "idle_timeout" : "first_line_timeout");
    assert.deepEqual(h.messages.at(-1).missingIds, phase === "idle" ? ["1"] : ["0", "1"]);
    assert.equal(h.requests.length, 1, "a deadline failure cannot consume a hidden repair dispatch");
  }
});

test("D151 04c0d5fc b0cee721 legal keepalive extends soft deadline but never crosses hard cap", async () => {
  for (const api of ["chat_completions", "responses"]) for (const finish of [true, false]) {
    const h = await executorHarness(api);
    await h.time.tick(15000);
    h.push(": keepalive\n\n");
    await flush();
    await h.time.tick(4999);
    assert.equal(h.messages.some(m => m.type === "block.failed"), false);
    if (finish) {
      h.push(delta(api, "0\t第一句\n1\t第二句\n") + completed(api));
      await h.done;
      assert.deepEqual(h.messages.at(-1).acceptedIds, ["0", "1"]);
    } else {
      await h.time.tick(5000);
      h.push(": keepalive\n\n");
      await flush();
      await h.time.tick(5001);
      await h.done;
      assert.equal(h.messages.at(-1).reason, "first_line_timeout");
    }
    assert.equal(h.requests.length, 1);
  }
});

test("D151 931f342a context limit applies independently to initial and repair envelopes", async () => {
  for (const api of ["chat_completions", "responses"]) for (const limit of [0, 1, 4]) {
    const h = await executorHarness(api, limit, (number, kind) => new Response(delta(kind, number === 1 ? "0\t第一句\n" : "1\t第二句\n") + completed(kind),
      { headers: { "Content-Type": "text/event-stream" } }));
    await h.done;
    assert.equal(h.requests.length, 2);
    for (const request of h.requests) {
      const payload = JSON.parse(api === "responses" ? request.input : request.messages.find(x => x.role === "user").content);
      assert.equal(payload.contextBefore.length, limit);
      assert.deepEqual(payload.contextBefore.map(x => x.source), Array.from({ length: limit }, (_, i) => `前文${4 - limit + i}`));
    }
    assert.deepEqual(h.messages.at(-1).acceptedIds, ["0", "1"]);
  }
});

test("D151 931f342a background fetch dispatch allows one compatibility retry, one JSON fallback and one repair", async () => {
  for (const api of ["chat_completions", "responses"]) for (const completesRepair of [true, false]) {
    const requests = [];
    const fetcher = async (_url, options) => {
      const request = JSON.parse(options.body);
      const payload = JSON.parse(api === "responses" ? request.input : request.messages[1].content);
      requests.push({ stream: request.stream ?? false, usage: "stream_options" in request,
        ids: payload.items.map(item => item.id), repair: "acceptedTranslations" in payload });
      if (request.stream && "stream_options" in request) return new Response("Unrecognized request argument: stream_options is unsupported", { status: 400 });
      if (request.stream) return new Response("stream unsupported", { status: 422 });
      const text = requests.at(-1).repair ? (completesRepair ? "1\t第二句" : "") : "0\t第一句";
      return Response.json(api === "responses" ? { output_text: text } : { choices: [{ message: { content: text } }] });
    };
    const worker = createWorker(fetcher, { aiProviderId: "p", providers: [{ ...provider(api), streamMode: "auto" }] });
    const port = worker.connectBlock();
    port.open({ items: [{ id: "0", text: "One" }, { id: "1", text: "Two" }], expectedIds: ["0", "1"] });
    await waitForCondition(() => port.messages.some(m => m.type === "block.completed" || m.type === "block.failed"), "block did not terminate");
    const all = ["0", "1"], gap = ["1"];
    assert.deepEqual(requests, [
      ...(api === "chat_completions" ? [{ stream: true, usage: true, ids: all, repair: false }] : []),
      { stream: true, usage: false, ids: all, repair: false },
      { stream: false, usage: false, ids: all, repair: false },
      { stream: false, usage: false, ids: gap, repair: true },
    ]);
    assert.deepEqual(port.accepted().map(m => m.id), completesRepair ? all : ["0"]);
    assert.deepEqual(port.messages.at(-1).missingIds, completesRepair ? [] : gap);
  }
});

test("D157 f492d360 persistent replies are scope-fenced under provider/model and arrival-order permutations", async () => {
  for (const changed of ["provider", "model"]) for (const arrival of [[0, 1], [1, 0]]) {
    const reads = [];
    const p = await page({ secondSubtitle: { kind: "ai" } }, { deferReadiness: true, cueReader: (message, callback) => reads.push({ message, callback }) });
    p.hold(); p.report([english]); await pageFlush();
    const old = { providerId: "p", model: "m", modelParametersKey: "{}" };
    const current = { ...old, ...(changed === "provider" ? { providerId: "q" } : { model: "n" }) };
    p.answerReadiness({ configured: true, cacheIdentity: old });
    await waitFor(() => reads.length === 1, "old scope was not read");
    p.storageChange({ providers: [] }); await pageFlush();
    p.answerReadiness({ configured: true, cacheIdentity: current });
    await waitFor(() => reads.length === 2, "replacement scope was not read");
    assert.deepEqual(plain(reads.map(r => r.message.cacheIdentity)), [old, current]);
    let answeredCurrent = false;
    for (const index of arrival) {
      reads[index].callback({ ok: true, rows: [{ id: "0", text: index ? "当前缓存" : "旧缓存" }] });
      if (index === 1) answeredCurrent = true;
      await pageFlush(); p.video.emit("timeupdate"); await pageFlush();
      assert.equal(p.frame()?.secondaryCues?.[0]?.text, answeredCurrent ? "当前缓存" : undefined, `${changed}:${arrival}`);
    }
    assert.equal(p.translations.length, 0, "stale cache callbacks cannot dispatch or replace current cache hits");
    p.storageChange({ providers: [{ id: current.providerId, name: "Renamed", model: current.model }] });
    await pageFlush();
    p.answerReadiness({ configured: true, cacheIdentity: current });
    await waitFor(() => reads.length === 3, "rename identity refresh was not read");
    reads[2].callback({ ok: true, rows: [{ id: "0", text: "当前缓存" }] });
    await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "当前缓存", "rename dropped cache identity");
    assert.deepEqual(plain(reads[2].message.cacheIdentity), current);
    assert.equal(p.translations.length, 0);
  }
});

test("D157 f492d360 old dispatch results cannot replace text under a different provider or model", async () => {
  const background = { id: "self", url: "chrome-extension://self/background.js" };
  for (const field of ["providerId", "model"]) for (const lateFirst of [false, true]) {
    const p = await page({ secondSubtitle: { kind: "ai" } }, { deferReadiness: true });
    p.hold();
    p.report([english]);
    await pageFlush();
    const original = { providerId: "p", model: "m", modelParametersKey: "{}" };
    p.answerReadiness({ configured: true, cacheIdentity: original });
    await waitFor(() => p.translations.length === 1, "original producer");
    const [old] = p.translations;
    const current = { ...original, [field]: "new" };
    p.storageChange({ providers: [] });
    await pageFlush();
    p.answerReadiness({ configured: true, cacheIdentity: current });
    await waitFor(() => p.translations.length === 2, "new producer");
    assert.equal(old.port.closed, true);
    assert.deepEqual(plain(p.translations[1].message.identity), current);
    function injectLate() {
      const { blockId, contextKey, generation, planRevision, expectedIds } = old.message;
      p.events.message({ type: "BILAYER_TRANSLATION_BLOCK_EVENT", message: { type: "block.accepted", blockId, contextKey,
        generation, planRevision, id: expectedIds[0], text: "late old body", acceptedAt: Date.now() } }, background, () => {});
    }
    if (lateFirst) {
      injectLate();
      await pageFlush();
      assert.equal(p.frame().secondaryCues.length, 0);
    }
    p.translations[1].respond({ items: [{ id: "0", text: "current body" }] });
    await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "current body", "current text");
    injectLate();
    await pageFlush();
    assert.equal(p.frame().secondaryCues[0].text, "current body");
    disposeAll();
  }
});

test("D158 b0d32413 diagnostic storage failure cannot block authorized cache IO in any request order", async () => {
  for (const order of [["query", "stats", "clear"], ["clear", "query", "stats"], ["stats", "clear", "query"]]) {
    let diagnosticReads = 0, fetches = 0;
    const worker = createWorker(() => { fetches++; throw new Error("unexpected network"); }, {}, true, {}, {
      get(defaults, _callback, _store, fallback) {
        if (Array.isArray(defaults) && defaults.includes("__raw_capture_enabled__")) { diagnosticReads++; throw new Error("diagnostics unavailable"); }
        fallback();
      },
    });
    const types = { query: "BILAYER_QUERY_RAW_DIAGNOSTICS", stats: "BILAYER_GET_TRANSLATION_CACHE_STATS", clear: "BILAYER_CLEAR_TRANSLATION_CACHE" };
    for (const step of order) {
      const response = await worker.asSettings({ type: types[step] });
      if (step === "query") assert.equal(response.errorCode, "storage_unavailable");
      else assert.equal(response.ok, true);
    }
    assert.equal(diagnosticReads, 1);
    assert.equal(fetches, 0);
    assert.equal((await worker({ type: types.clear }, sender)).errorCode, "configuration");
    for (const [claimed, context] of [[42, 42], [43, 42], [42, 43], [43, 43]]) {
      const result = await worker({ type: types.clear, mediaId: `netflix:${claimed}`, contextKey: `netflix:${context}` }, sender);
      assert.equal(result.ok, claimed === 42 && context === 42);
      if (claimed !== 42 || context !== 42) assert.equal(result.errorCode, "configuration");
    }
    assert.equal((await worker.asSettings({ type: types.clear, mediaId: "netflix:43" })).ok, true);
    assert.equal(diagnosticReads, 1, "neither verified playback clearing nor settings clearing reads diagnostic preferences");
  }
});
