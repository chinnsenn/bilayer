import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";

const flush = async () => { for (let round = 0; round < 6; round++) await new Promise(resolve => setImmediate(resolve)); };
const plain = value => JSON.parse(JSON.stringify(value));
const sender = { id: "extension-id", frameId: 0, tab: { id: 73, url: "https://www.netflix.com/watch/42" } };
const open = {
  type: "block.open", contextKey: "netflix:42", generation: 3, planRevision: 2, blockId: "block-7",
  identity: { providerId: "fixture", model: "fixture-model", modelParametersKey: "{}" },
  mediaId: "netflix:42", sourceTrackKey: "en", sourceVersion: "a".repeat(64), sourceLanguage: "en", targetLanguage: "zh-Hans",
  items: [{ id: "cue-a", text: "Hello." }], expectedIds: ["cue-a"], contextBefore: [],
};

async function setup({ isContentSender = () => true, pending = true, deliveryFails = false, configured = false } = {}) {
  const { modules } = await loadModuleGraph({ modules: {
    messages: new URL("../../extension/src/background/translation_block_messages.ts", import.meta.url),
    router: new URL("../../extension/src/background/message_router.ts", import.meta.url),
  } });
  const captured = [], deliveries = [];
  let nextDiagnosticId = 0;
  const fixture = { id: "fixture", model: "fixture-model", credential: "synthetic-secret", apiKind: "chat_completions", streamMode: "always",
    endpoint: "https://fixture.invalid/v1/chat/completions", headers: [], modelParameters: { temperature: null, top_p: null, max_tokens: null } };
  const runtime = { runtime: { id: "extension-id" }, tabs: {
    sendMessage(tabId, envelope, options) {
      deliveries.push(plain({ tabId, envelope, options }));
      if (deliveryFails === "throw") throw new Error("receiver gone");
      return deliveryFails ? Promise.reject(new Error("receiver gone")) : Promise.resolve();
    },
  } };
  const service = modules.messages.createTranslationBlockMessages({
    runtime,
    settings: { readTranslation: () => pending ? new Promise(() => {}) : Promise.resolve({ provider: configured ? fixture : null, aiStyleGuide: "", stored: {} }) },
    provider: { configurationFailure: () => configured ? null : "configuration", hasPermission: async () => true, transport: {
      async request(_endpoint, _method, _snapshot, options) {
        await options.beforeDispatch(); options.onDispatch();
        return new Response(new ReadableStream({ start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "cue-a\t你好\n" } }] })}\n\n`));
        } }), { headers: { "Content-Type": "text/event-stream" } });
      },
    } },
    cache: { prepare: async () => ({ commit: async () => ({ ok: true }) }) },
    diagnostics: {
      captureStart: async record => ({ ...record, id: ++nextDiagnosticId, generation: 0, capturesRaw: () => true }),
      captureFinish: async record => { captured.push(record); },
    },
    isContentSender,
    verifyPlaybackMediaId: async () => "netflix:42",
  });
  const listener = modules.router.createMessageRouter({ translationBlock: service.handle });
  const send = (message, from = sender) => {
    let response;
    const keepAlive = listener({ type: "BILAYER_TRANSLATION_BLOCK", message }, from, value => { response = plain(value); });
    assert.equal(keepAlive, false, "块接收必须同步应答，不等待设置或 provider");
    return response;
  };
  return { send, captured, deliveries };
}

test("block messages reject all four sender boundaries with the original rejected diagnostic", async () => {
  const cases = [
    ["sender_id", { ...sender, id: "other-extension" }, true],
    ["sender_id", null, true],
    ["frame", { ...sender, frameId: 4 }, true],
    ["frame", { ...sender, frameId: undefined }, true],
    ["tab", { ...sender, tab: { id: 2.5 } }, true],
    ["content_sender", sender, false],
  ];
  for (const [reason, candidate, allowed] of cases) {
    const h = await setup({ isContentSender: () => allowed });
    assert.deepEqual(h.send(open, candidate), { ok: false, reason });
    await waitForCondition(() => h.captured.length === 1, "rejected block diagnostic did not arrive");
    assert.equal(h.captured.length, 1);
    const block = h.captured[0].response.block;
    assert.equal(block.outcome, "rejected");
    assert.equal(block.reason, reason);
    assert.deepEqual(plain(block.sender), plain(candidate));
    assert.equal(h.captured[0].error, reason);
    assert.equal(h.captured[0].validated, false);
    assert.equal(h.captured[0].task, "translation");
    assert.deepEqual(h.deliveries, []);
  }
});

test("open acknowledges immediately and routes terminal events to the sender tab's top frame", async () => {
  const h = await setup({ pending: false });
  assert.deepEqual(h.send(open), { ok: true });
  await waitForCondition(() => h.deliveries.length === 1 && h.captured.length === 1, "terminal block event and diagnostic did not arrive");
  assert.equal(h.deliveries.length, 1);
  const event = h.deliveries[0];
  assert.equal(event.tabId, 73);
  assert.deepEqual(event.options, { frameId: 0 });
  assert.equal(event.envelope.type, "BILAYER_TRANSLATION_BLOCK_EVENT");
  assert.equal(event.envelope.message.blockId, "block-7");
  assert.equal(event.envelope.message.type, "block.failed");
  assert.equal(event.envelope.message.reason, "configuration");
  // 终态已移除表项：相同键可以重新打开。
  assert.deepEqual(h.send(open), { ok: true });
  await waitForCondition(() => h.captured.length === 2, "reopened block diagnostic did not arrive");
  assert.equal(h.captured.length, 2);
});

test("duplicate opens cannot replace the active executor and another tab owns an independent block", async () => {
  const h = await setup();
  assert.deepEqual(h.send(open), { ok: true });
  assert.deepEqual(h.send(open), { ok: false, reason: "duplicate_block" });
  const other = { ...sender, tab: { ...sender.tab, id: 74 } };
  assert.deepEqual(h.send(open, other), { ok: true });
  assert.deepEqual(h.send({ ...open, type: "block.cancel", reason: "seek" }), { ok: true });
  await waitForCondition(() => h.captured.length === 1, "cancelled block diagnostic did not arrive");
  assert.equal(h.captured.length, 1, "只取消当前 tab 的执行器");
  assert.equal(h.captured[0].response.block.reason, "seek");
  assert.deepEqual(h.send({ type: "block.abandon", blockId: open.blockId }, other), { ok: true });
  await waitForCondition(() => h.captured.length === 2, "abandoned block diagnostic did not arrive");
  assert.equal(h.captured.length, 2);
  assert.equal(h.captured[1].response.block.reason, "port_disconnected");
});

test("cancel reaches the executor with its fence and abandon interrupts and releases the block key", async () => {
  const h = await setup();
  h.send(open);
  h.send({ ...open, type: "block.cancel", planRevision: 9, reason: "stale_seek" });
  await flush();
  assert.equal(h.captured.length, 0, "过期取消不终止当前块");
  h.send({ ...open, type: "block.cancel", reason: "user_seek" });
  await waitForCondition(() => h.captured.length === 1, "cancelled block diagnostic did not arrive");
  assert.equal(h.captured[0].response.block.reason, "user_seek");
  assert.deepEqual(h.send(open), { ok: true });
  h.send({ type: "block.abandon", blockId: open.blockId });
  await waitForCondition(() => h.captured.length === 2, "abandoned block diagnostic did not arrive");
  assert.equal(h.captured[1].response.block.outcome, "interrupted");
  assert.equal(h.captured[1].response.block.reason, "port_disconnected");
  assert.deepEqual(h.send(open), { ok: true });
  h.send({ type: "block.abandon", blockId: open.blockId });
  await waitForCondition(() => h.captured.length === 3, "reopened block interruption did not arrive");
});

test("event delivery rejection or throw interrupts the executor and releases the block key", async () => {
  for (const deliveryFails of [true, "throw"]) {
    const h = await setup({ pending: false, configured: true, deliveryFails });
    assert.deepEqual(h.send(open), { ok: true });
    await waitForCondition(() => h.captured.length === 1, "interrupted block diagnostic did not arrive");
    assert.equal(h.deliveries[0].envelope.message.type, "block.accepted");
    assert.equal(h.captured[0].response.block.outcome, "interrupted");
    assert.equal(h.captured[0].response.block.reason, "port_disconnected");
    assert.deepEqual(h.send(open), { ok: true });
    h.send({ type: "block.abandon", blockId: open.blockId });
    await waitForCondition(() => h.captured.length === 2, "reopened block interruption did not arrive");
  }
});
