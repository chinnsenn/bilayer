import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const loaded = (await loadModuleGraph({
  modules: {
    capacity: new URL("../../extension/src/content/translation_dispatch_capacity.ts", import.meta.url),
    scheduler: new URL("../../extension/src/content/translation_prefetch_scheduler.ts", import.meta.url),
  },
})).modules;
const { createTranslationDispatchCapacity } = loaded.capacity;
const { createTranslationPrefetchScheduler } = loaded.scheduler;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const plain = (value) => JSON.parse(JSON.stringify(value));
const context = {
  contextKey: "yt:episode-73:human-ja", identity: { providerId: "synthetic", model: "test-model", modelParametersKey: "{}" },
  sourceVersion: "a".repeat(64), sourceLanguage: "ja", targetLanguage: "zh-CN", streamMode: "auto",
};
const timeline = (count = 190, step = 2) => Array.from({ length: count }, (_, i) => ({
  id: `cue-${73 + i * 7}`, text: `猫の台詞${i}。`, start: 37 + i * step, end: 37 + i * step + [0.7, 1.1, 1.6][i % 3],
}));
function eventSlot() {
  const listeners = new Set();
  return { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn),
    emit: (event) => { for (const fn of [...listeners]) fn(event); } };
}
async function harness() {
  let now = 17000, nextTimer = 0;
  const timers = new Map(), ports = [], accepted = new Map(), acceptedBlocks = [], prompts = [];
  const clock = { now: () => now,
    setTimeout: (fn, ms) => { const id = ++nextTimer; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => timers.delete(id) };
  const capacity = createTranslationDispatchCapacity(2);
  const scheduler = createTranslationPrefetchScheduler({ clock, capacity, maxInFlight: 2,
    openPort() {
      const port = { onMessage: eventSlot(), onDisconnect: eventSlot(), messages: [], closed: false,
        postMessage(message) { this.messages.push(plain(message)); },
        disconnect() { if (this.closed) return; this.closed = true; this.onDisconnect.emit(); } };
      ports.push(port); return port;
    },
    getAccepted: (_identity, id) => accepted.get(id),
    onAccepted: (id, text, blockId) => { acceptedBlocks.push([id, blockId, text]); accepted.set(id, text); },
    onPrompt: (prompt) => prompts.push(plain(prompt)),
  });
  scheduler.updatePlaybackHead(37);
  scheduler.updateContext(context, timeline());
  await flush();
  const emit = async (port, type, fields = {}) => {
    port.onMessage.emit({ ...port.messages[0], type, ...fields });
    await flush();
  };
  const accept = (port, id) => emit(port, "block.accepted", { id, text: `译文${id}`, acceptedAt: now });
  const finish = async (port) => {
    for (const item of port.messages[0].items) await accept(port, item.id);
    await emit(port, "block.completed", { acceptedIds: port.messages[0].expectedIds, missingIds: [], timing: { totalMs: 91 } });
  };
  return { scheduler, capacity, ports, accepted, acceptedBlocks, prompts, timers, emit, accept, finish };
}

test("two blocks are in flight without overlapping cue ownership", async () => {
  const h = await harness();
  assert.equal(h.ports.length, 2);
  const [a, b] = h.ports.map((port) => port.messages[0]);
  assert.equal(a.items.length, 20);
  assert.equal(b.items.length, 40);
  const ids = new Set([...a.items, ...b.items].map(({ id }) => id));
  assert.equal(ids.size, a.items.length + b.items.length);
  assert.notEqual(a.blockId, b.blockId);
  h.scheduler.dispose();
  assert.ok(h.ports.every((port) => port.closed));
  assert.equal(h.timers.size, 0);
});

test("acceptance and completion stay bound to their producer while the sibling keeps streaming", async () => {
  const h = await harness();
  const [left, right] = h.ports;
  const leftId = left.messages[0].items[0].id;
  await h.accept(left, leftId);
  assert.deepEqual(h.acceptedBlocks[0].slice(0, 2), [leftId, left.messages[0].blockId]);

  await h.finish(left);
  assert.equal(left.closed, true);
  assert.equal(right.closed, false);
  assert.equal(right.messages[0].expectedIds.some((id) => h.accepted.has(id)), false);

  // 水位仍在第二条块内；前移播放头后才允许补开下一条。
  h.scheduler.updatePlaybackHead(100);
  await flush();
  assert.equal(h.ports.length, 3);
  const third = h.ports[2].messages[0];
  assert.equal(third.items.every(({ id }) => !right.messages[0].expectedIds.includes(id)), true);
  h.scheduler.dispose();
  assert.ok(h.ports.every((port) => port.closed));
});

test("a rate-limit failure cancels sibling flights instead of spending more requests", async () => {
  const h = await harness();
  const [left, right] = h.ports;
  await h.emit(left, "block.failed", { classification: "rate_limit", reason: "429", retryAt: h.scheduler.getState().retryAt ?? 0 });
  assert.equal(left.closed, true);
  assert.equal(right.closed, true);
  assert.ok(right.messages.some((message) => message.type === "block.cancel" && message.reason === "provider_blocked"));
  assert.equal(h.scheduler.getState().phase, "RateLimited");
  h.scheduler.dispose();
});
