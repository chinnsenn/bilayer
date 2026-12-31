import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));

async function setup() {
  const harness = createIndexedDBHarness();
  const { modules } = await loadModuleGraph({
    modules: {
      service: new URL("../../extension/src/background/diagnostics_service.ts", import.meta.url),
      store: new URL("../../extension/src/background/diagnostics_store.ts", import.meta.url),
    },
    globals: { indexedDB: harness.indexedDB, IDBKeyRange, structuredClone, Date },
  });
  const runtime = { runtime: { sendMessage() {}, lastError: null } };
  const service = modules.service.createDiagnosticsService({ runtime, store: modules.store });
  await modules.store.initialize();
  const resolve = async (query) => plain(await service.resolveCueRequest(query));
  const resolveBatch = async (query) => plain(await service.resolveBatchRequest(query));
  return { service, store: modules.store, resolve, resolveBatch };
}

function annotationBody(ids) {
  return JSON.stringify({
    messages: [
      { role: "system", content: "annotation" },
      { role: "user", content: JSON.stringify({ task: "select_japanese_reading_candidates", items: ids.map((id) => ({ id })) }) },
    ],
  });
}

async function seed(store, { batchId, mediaId, task, cueIds = [], state = "completed", missingExpected = false }) {
  const at = Date.now();
  const request = task === "translation"
    ? { kind: "translation_block" }
    : { kind: "request", body: annotationBody(cueIds) };
  const handle = await store.captureStart({ at, task, batchId, mediaId, request }, true);
  await store.captureFinish(handle, {
    completedAt: at + 1,
    validated: state === "completed",
    ...(state === "completed" ? {} : { error: "worker_interrupted", failure: { reason: "worker_interrupted" } }),
    response: task === "translation"
      ? { block: { input: missingExpected ? {} : { expectedIds: cueIds, items: cueIds.map((id) => ({ id, text: `source-${id}` })) } } }
      : { body: "{}" },
  });
  return handle;
}

test("a translation request resolves only when the stable batch and cue belong to the verified media", async () => {
  const { store, resolve } = await setup();
  const { id, generation } = await seed(store, { batchId: "block-a", mediaId: "netflix:42", task: "translation", cueIds: ["0", "3"] });
  assert.deepEqual(await resolve({ mediaId: "netflix:42", task: "translation", batchId: "block-a", cueId: "3" }),
    { ok: true, record: { id, generation, task: "translation" } });
  assert.deepEqual(await resolve({ mediaId: "netflix:42", task: "translation", batchId: "block-a", cueId: "9" }),
    { ok: false, errorCode: "not_found" });
  assert.deepEqual(await resolve({ mediaId: "netflix:43", task: "translation", batchId: "block-a", cueId: "3" }),
    { ok: false, errorCode: "not_found" });
  assert.deepEqual(await resolve({ mediaId: "netflix:42", task: "translation", batchId: "missing", cueId: "3" }),
    { ok: false, errorCode: "not_found" });
});

test("a batch request resolves a unique batch without requiring a cueId", async () => {
  const { store, resolveBatch } = await setup();
  const { id, generation } = await seed(store, { batchId: "batch-only", mediaId: "netflix:42", task: "translation", cueIds: ["1"] });
  assert.deepEqual(await resolveBatch({ mediaId: "netflix:42", task: "translation", batchId: "batch-only" }),
    { ok: true, record: { id, generation, task: "translation" } });
  assert.deepEqual(await resolveBatch({ mediaId: "netflix:43", task: "translation", batchId: "batch-only" }),
    { ok: false, errorCode: "not_found" });
  await seed(store, { batchId: "batch-only", mediaId: "netflix:42", task: "translation", cueIds: ["2"] });
  assert.deepEqual(await resolveBatch({ mediaId: "netflix:42", task: "translation", batchId: "batch-only" }),
    { ok: false, errorCode: "ambiguous" });
});

test("a completed translation without expectedIds cannot pass an arbitrary cueId", async () => {
  const { store, resolve } = await setup();
  await seed(store, { batchId: "block-no-ids", mediaId: "netflix:42", task: "translation", cueIds: ["0"], missingExpected: true });
  assert.deepEqual(await resolve({ mediaId: "netflix:42", task: "translation", batchId: "block-no-ids", cueId: "0" }),
    { ok: false, errorCode: "not_found" });
});

test("annotation success and failure records validate the cueId against the actual request items", async () => {
  const { store, resolve } = await setup();
  const success = await seed(store, { batchId: "ann-ok", mediaId: "netflix:42", task: "annotation", cueIds: ["a0", "a1"] });
  assert.deepEqual(await resolve({ mediaId: "netflix:42", task: "annotation", batchId: "ann-ok", cueId: "a9" }),
    { ok: false, errorCode: "not_found" });
  assert.deepEqual(await resolve({ mediaId: "netflix:42", task: "annotation", batchId: "ann-ok", cueId: "a1" }),
    { ok: true, record: { id: success.id, generation: success.generation, task: "annotation" } });
  const failed = await seed(store, { batchId: "ann-failed", mediaId: "netflix:42", task: "annotation", cueIds: ["a0"], state: "failed" });
  assert.deepEqual(await resolve({ mediaId: "netflix:42", task: "annotation", batchId: "ann-failed", cueId: "a0" }),
    { ok: true, record: { id: failed.id, generation: failed.generation, task: "annotation" } });
  await seed(store, { batchId: "ann-empty", mediaId: "netflix:42", task: "annotation", cueIds: [] });
  assert.deepEqual(await resolve({ mediaId: "netflix:42", task: "annotation", batchId: "ann-empty", cueId: "a0" }),
    { ok: false, errorCode: "not_found" });
});

test("duplicate stable ids fail closed instead of picking the newest or oldest record", async () => {
  const { store, resolve } = await setup();
  await seed(store, { batchId: "block-a", mediaId: "netflix:42", task: "translation", cueIds: ["0"] });
  await seed(store, { batchId: "block-a", mediaId: "netflix:42", task: "translation", cueIds: ["0"] });
  assert.deepEqual(await resolve({ mediaId: "netflix:42", task: "translation", batchId: "block-a", cueId: "0" }),
    { ok: false, errorCode: "ambiguous" });
});

test("pending records open by batch before payload exists but still require the verified media", async () => {
  const { store, resolve } = await setup();
  const handle = await store.captureStart({ at: Date.now(), task: "translation", batchId: "block-pending",
    mediaId: "netflix:42", request: { kind: "translation_block" } }, true);
  assert.deepEqual(await resolve({ mediaId: "netflix:42", task: "translation", batchId: "block-pending", cueId: "0" }),
    { ok: true, record: { id: handle.id, generation: handle.generation, task: "translation" } });
  assert.deepEqual(await resolve({ mediaId: "netflix:43", task: "translation", batchId: "block-pending", cueId: "0" }),
    { ok: false, errorCode: "not_found" });
});

test("the cue route gives playback only an acknowledgement and binds the diagnostic reference to its drawer", async () => {
  let playbackUrl = "https://www.netflix.com/watch/42";
  let listener;
  const drawerCalls = [];
  const grants = {};
  const browser = {
    runtime: {
      id: "extension-id",
      getURL: (path) => `extension://${path}`,
      onInstalled: { addListener() {} },
      onMessage: { addListener(value) { listener = value; } },
      sendMessage() {},
    },
    storage: {
      local: { get: (_keys, reply) => reply({ __raw_capture_enabled__: true }) },
      session: {
        get: (key, reply) => reply({ [key]: grants[key] }),
        set: (update, reply) => { Object.assign(grants, update); reply(); },
      },
    },
    permissions: { onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
    tabs: {
      get: async (id) => ({ id, url: playbackUrl }),
      sendMessage(tabId, request, options, reply) {
        drawerCalls.push({ tabId, request, options });
        reply({ ok: true });
      },
    },
  };
  const { modules } = await loadModuleGraph({
    modules: {
      worker: new URL("../../extension/src/background/service_worker.ts", import.meta.url),
      store: new URL("../../extension/src/background/diagnostics_store.ts", import.meta.url),
    },
    globals: { browser, indexedDB: createIndexedDBHarness().indexedDB, IDBKeyRange,
      fetch: () => assert.fail("cue diagnostics should not fetch") },
  });
  await modules.store.initialize();
  const { id, generation } = await seed(modules.store, {
    batchId: "block-a", mediaId: "netflix:42", task: "translation", cueIds: ["0"],
  });
  modules.worker.installBackground();
  const send = async (request, from) => plain(await new Promise((reply) => listener(request, from, reply)));
  const content = { id: "extension-id", frameId: 0, tab: { id: 1, url: playbackUrl } };
  const request = { type: "BILAYER_OPEN_CUE_DIAGNOSTICS", mediaId: "netflix:42", contextKey: "netflix:42",
    task: "translation", batchId: "block-a", cueId: "0" };

  assert.deepEqual(await send({ ...request, cueId: "1" }, content), { ok: false, errorCode: "not_found" });
  assert.deepEqual(await send(request, { ...content, frameId: 3 }), { ok: false, errorCode: "configuration" });
  playbackUrl = "https://www.netflix.com/watch/43";
  assert.deepEqual(await send(request, content), { ok: false, errorCode: "context_changed" });
  assert.deepEqual(drawerCalls, []);
  playbackUrl = "https://www.netflix.com/watch/42";

  assert.deepEqual(await send(request, content), { ok: true });
  assert.equal(drawerCalls.length, 1);
  const [show] = drawerCalls;
  assert.equal(show.tabId, content.tab.id);
  assert.deepEqual(plain(show.options), { frameId: 0 });
  assert.equal(show.request.tab, "data");
  assert.equal(show.request.type, "BILAYER_SHOW_SETTINGS_DRAWER");
  assert.deepEqual(Object.keys(show.request).sort(), ["tab", "type", "url"]);

  const authorize = { type: "BILAYER_AUTHORIZE_SETTINGS_DRAWER" };
  const drawer = { ...content, frameId: 3, url: show.request.url };
  assert.deepEqual(await send(authorize, { ...drawer, tab: { ...drawer.tab, id: drawer.tab.id + 1 } }), { ok: false });
  const grant = await send(authorize, drawer);
  assert.equal(grant.ok, true);
  assert.deepEqual(grant, { ok: true, request: {
    token: grant.request.token, cueId: "0", primary: { id, generation, task: "translation" },
  } });
  assert.equal(typeof grant.request.token, "string");
  const getDetail = { type: "BILAYER_GET_RAW_DIAGNOSTIC", id, generation };
  assert.deepEqual(await send(getDetail, content), { ok: false, errorCode: "configuration" });
  const detail = await send(getDetail, drawer);
  assert.deepEqual(detail.record.response.block.input.items, [{ id: "0", text: "source-0" }]);

  playbackUrl = "https://www.netflix.com/watch/43";
  assert.deepEqual(await send(authorize, drawer), { ok: false });
});
