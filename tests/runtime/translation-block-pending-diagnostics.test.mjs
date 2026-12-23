import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const text = (value) => new TextEncoder().encode(value);

async function loadModules() {
  const harness = createIndexedDBHarness();
  const { modules } = await loadModuleGraph({
    modules: {
      executor: new URL("../../extension/src/background/translation_block_executor.ts", import.meta.url),
      record: new URL("../../extension/src/background/translation_block_record.ts", import.meta.url),
      store: new URL("../../extension/src/background/diagnostics_store.ts", import.meta.url),
      service: new URL("../../extension/src/background/diagnostics_service.ts", import.meta.url),
    },
    globals: { indexedDB: harness.indexedDB, IDBKeyRange, structuredClone, Date, ReadableStream, TextEncoder },
  });
  await modules.store.initialize();
  return modules;
}

async function setup(rawCapture) {
  const modules = await loadModules();
  const service = modules.service.createDiagnosticsService({
    runtime: {
      runtime: { sendMessage() {}, lastError: null },
      storage: { local: { get: (_keys, callback) => callback({ __raw_capture_enabled__: rawCapture }) } },
    },
    store: modules.store,
  });
  const records = modules.record.createTranslationBlockRecord(service);
  const messageListeners = new Set();
  const messages = [];
  let controller;
  const body = new ReadableStream({ start(next) { controller = next; } });
  const port = {
    postMessage(message) { messages.push(plain(message)); },
    onMessage: { addListener: (listener) => messageListeners.add(listener), removeListener: (listener) => messageListeners.delete(listener) },
    onDisconnect: { addListener() {}, removeListener() {} },
    disconnect() {},
    receive(message) { for (const listener of [...messageListeners]) listener(message); },
  };
  const executor = modules.executor.createTranslationBlockExecutor({
    readSettings: async () => ({ provider: {
      id: "fixture", model: "fixture-model", apiKind: "chat_completions", streamMode: "always",
      endpoint: "https://fixture.invalid/v1/chat/completions", credential: "synthetic-secret",
      headers: [], modelParameters: { temperature: null, top_p: null, max_tokens: null },
    }, aiStyleGuide: "" }),
    resolveContext: async () => ({ mediaId: "netflix:42", sourceTrackKey: "en", sourceVersion: "a".repeat(64), subtitleRange: null }),
    transport: { async request(_url, _method, _snapshot, options) {
      await options.beforeDispatch?.();
      options.onDispatch?.();
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    } },
    cache: { prepare: async () => ({ commit: async () => ({ ok: true }) }) },
    records,
    clock: { now: () => Date.now(), setTimeout, clearTimeout },
  });
  const done = executor.runBlockPort(port);
  port.receive({
    type: "block.open", contextKey: "netflix:42", generation: 2, planRevision: 1, blockId: "block-e2e",
    identity: { providerId: "fixture", model: "fixture-model", modelParametersKey: "{}" },
    mediaId: "netflix:42", sourceTrackKey: "en", sourceVersion: "a".repeat(64), sourceLanguage: "en", targetLanguage: "zh-Hans",
    items: [{ id: "0", text: "Hello" }], expectedIds: ["0"], contextBefore: [],
  });
  return { modules, service, store: modules.store, messages, push: (chunk) => controller.enqueue(text(chunk)), end: () => controller.close(), done };
}

const resolve = (service) => service.resolveCueRequest({ mediaId: "netflix:42", task: "translation", batchId: "block-e2e", cueId: "0" });

test("first accepted line is resolvable as a pending single block record before the stream ends", async () => {
  const h = await setup(true);
  h.push('data: {"choices":[{"delta":{"content":"0\\t你好\\n"}}]}\n\n');
  await waitForCondition(() => h.messages.some((message) => message.type === "block.accepted"), "executor accepted the first line");
  const pending = plain(await resolve(h.service));
  assert.equal(pending.ok, true, JSON.stringify(pending));
  const page = await h.store.query({ filter: "all", limit: 10 });
  assert.equal(page.records.length, 1);
  assert.equal(page.records[0].state, "pending");
  const pendingDetail = await h.store.detail(page.records[0].id, page.generation);
  assert.equal(pendingDetail.record.state, "pending");
  assert.equal(pendingDetail.record.batchId, "block-e2e");

  h.push("data: [DONE]\n\n");
  h.end();
  await h.done;
  const completed = plain(await resolve(h.service));
  assert.equal(completed.ok, true, JSON.stringify(completed));
  assert.equal(completed.record.id, pending.record.id, "finish updates the same diagnostic row");
  const after = await h.store.query({ filter: "all", limit: 10 });
  assert.equal(after.records.length, 1, "finish never creates a second row for the same batch");
  assert.equal(after.records[0].state, "normal");
  const detail = await h.store.detail(after.records[0].id, after.generation);
  assert.deepEqual(plain(detail.record.response.block.accepted), [{ id: "0", text: "你好" }]);
});

test("a metadata-only block validates cue membership before and after the stream finishes", async () => {
  const h = await setup(false);
  h.push('data: {"choices":[{"delta":{"content":"0\\t你好\\n"}}]}\n\n');
  await waitForCondition(() => h.messages.some((message) => message.type === "block.accepted"), "first accepted cue");
  const forgedCue = () => h.service.resolveCueRequest({ mediaId: "netflix:42", task: "translation", batchId: "block-e2e", cueId: "1" });
  const pending = await resolve(h.service);
  assert.equal(pending.ok, true);
  assert.equal((await forgedCue()).errorCode, "not_found");
  h.push("data: [DONE]\n\n");
  h.end();
  await h.done;
  const completed = await resolve(h.service);
  assert.deepEqual(plain(completed), plain(pending));
  assert.equal((await forgedCue()).errorCode, "not_found");
  const detail = await h.store.detail(completed.record.id, completed.record.generation);
  assert.equal(detail.record.state, "normal");
  assert.equal(detail.record.response, null);
});

function raceClock() {
  let now = 1000, seq = 0;
  const timers = new Map();
  return {
    clock: {
      now: () => now,
      setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
      clearTimeout: (id) => { timers.delete(id); },
    },
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers].sort((left, right) => left[1].at - right[1].at)) {
        if (timer.at > now) continue;
        timers.delete(id); timer.fn();
      }
    },
  };
}

test("a prepare timeout during a slow captureStart still emits the terminal and finishes the late handle once", async () => {
  const modules = await loadModules();
  const { clock, advance } = raceClock();
  const messages = [], finishCalls = [];
  let startCalls = 0, startCalled = false, upstreamDispatched = false, releaseStart;
  const startPromise = new Promise((resolve) => { releaseStart = resolve; });
  const listeners = new Set();
  const port = {
    postMessage(message) { messages.push(plain(message)); },
    onMessage: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
    onDisconnect: { addListener() {}, removeListener() {} },
    disconnect() {},
    receive(message) { for (const listener of [...listeners]) listener(message); },
  };
  const executor = modules.executor.createTranslationBlockExecutor({
    readSettings: async () => ({ provider: {
      id: "fixture", model: "fixture-model", apiKind: "chat_completions", streamMode: "always",
      endpoint: "https://fixture.invalid/v1/chat/completions", credential: "synthetic-secret",
      headers: [], modelParameters: { temperature: null, top_p: null, max_tokens: null },
    }, aiStyleGuide: "" }),
    resolveContext: async () => ({ mediaId: "netflix:42", sourceTrackKey: "en", sourceVersion: "a".repeat(64), subtitleRange: null }),
    transport: { async request(_url, _method, _snapshot, options) {
      await options.beforeDispatch?.();
      options.onDispatch?.();
      upstreamDispatched = true;
      return new Response(new ReadableStream({ start() {} }), { headers: { "Content-Type": "text/event-stream" } });
    } },
    cache: { prepare: async () => ({ commit: async () => ({ ok: true }) }) },
    records: {
      start() { startCalls += 1; startCalled = true; return startPromise; },
      finish(handle, record) { finishCalls.push({ handle: plain(handle), record: plain(record) }); return Promise.resolve(); },
    },
    clock: clock,
  });
  const done = executor.runBlockPort(port);
  port.receive({
    type: "block.open", contextKey: "netflix:42", generation: 2, planRevision: 1, blockId: "block-race",
    identity: { providerId: "fixture", model: "fixture-model", modelParametersKey: "{}" },
    mediaId: "netflix:42", sourceTrackKey: "en", sourceVersion: "a".repeat(64), sourceLanguage: "en", targetLanguage: "zh-Hans",
    items: [{ id: "0", text: "Hello" }], expectedIds: ["0"], contextBefore: [],
  });
  await waitForCondition(() => startCalled, "captureStart entered");
  advance(modules.executor.BLOCK_TIMEOUTS.prepareMs + 1);
  await waitForCondition(() => messages.some((message) => message.type === "block.failed"), "prepare timeout terminal");
  await done;
  assert.equal(upstreamDispatched, false, "captureStart wait never reaches upstream dispatch");
  assert.equal(finishCalls.length, 0, "finish does not wait for the late captureStart");
  releaseStart({ id: 77, generation: 0, capturesRaw: () => false });
  await waitForCondition(() => finishCalls.length === 1, "late captureStart is finalized");
  assert.equal(startCalls, 1, "only one start");
  assert.equal(finishCalls[0].handle.id, 77, "same late handle is used");
  assert.equal(finishCalls[0].record.outcome, "failed");
  assert.equal(finishCalls[0].record.reason, "prepare_timeout");
});
