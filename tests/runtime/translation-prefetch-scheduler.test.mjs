import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const { createTranslationDispatchCapacity } = (await loadModuleGraph({ modules: {
  capacity: new URL("../../extension/src/content/translation_dispatch_capacity.ts", import.meta.url),
} })).modules.capacity;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const { createTranslationPrefetchScheduler } = (await loadModuleGraph({
  modules: { scheduler: new URL("../../extension/src/content/translation_prefetch_scheduler.ts", import.meta.url) },
})).modules.scheduler;
const plain = (value) => JSON.parse(JSON.stringify(value));
const context = {
  contextKey: "yt:episode-73:human-ja", identity: { providerId: "synthetic", model: "test-model", modelParametersKey: "{}" },
  sourceVersion: "a".repeat(64), sourceLanguage: "ja", targetLanguage: "zh-CN", streamMode: "auto",
};
function timeline(count = 190, step = 2) {
  return Array.from({ length: count }, (_, i) => ({
    id: `cue-${73 + i * 7}`, text: `猫の台詞${i}。`, start: 37 + i * step, end: 37 + i * step + [0.7, 1.1, 1.6][i % 3],
  }));
}
function eventSlot() {
  const listeners = new Set();
  return { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn),
    emit: (event) => { for (const fn of [...listeners]) fn(event); }, capture: () => [...listeners] };
}
async function harness(cues = timeline(), accepted = new Map(), capacity = createTranslationDispatchCapacity(), openPortFailure = null) {
  let now = 17000, nextTimer = 0;
  const timers = new Map(), ports = [], prompts = [], notifications = [], acceptedBlocks = [], stale = [], openAttempts = [];
  const clock = { now: () => now,
    setTimeout: (fn, ms) => { const id = ++nextTimer; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => timers.delete(id) };
  async function tick(ms) {
    const until = now + ms;
    while (true) {
      const next = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at; timers.delete(next[0]); next[1].fn();
    }
    now = until;
    await flush();
  }
  const scheduler = createTranslationPrefetchScheduler({ clock, capacity,
    openPort() {
      openAttempts.push(now);
      if (openPortFailure) throw openPortFailure;
      assert.equal(ports.filter((p) => !p.closed).length, 0, "only one live block port");
      const port = { onMessage: eventSlot(), onDisconnect: eventSlot(), messages: [], closed: false,
        postMessage(message) { this.messages.push(plain(message)); }, disconnect() { this.closed = true; this.onDisconnect.emit(); } };
      ports.push(port); return port;
    },
    getAccepted: (_identity, id) => accepted.get(id),
    onAccepted: (id, text, blockId) => { notifications.push([id, text]); acceptedBlocks.push([id, blockId]); accepted.set(id, text); },
    onPrompt: (prompt) => prompts.push(plain(prompt)), onStaleEvent: (event) => stale.push(event),
  });
  scheduler.updatePlaybackHead(37);
  scheduler.updateContext(context, cues);
  await flush();
  const current = () => ports.at(-1);
  async function emit(type, fields = {}, port = current()) { port.onMessage.emit({ ...port.messages[0], type, ...fields }); await flush(); }
  function accept(id, text = `翻译${id}`, port = current()) { emit("block.accepted", { id, text, acceptedAt: now }, port); }
  async function finish(port = current()) {
    for (const item of port.messages[0].items) accept(item.id, `译文${item.id}`, port);
    await emit("block.completed", { acceptedIds: port.messages[0].expectedIds, missingIds: [], timing: { totalMs: 91 } }, port);
  }
  return { scheduler, ports, current, emit, accept, finish, tick, timers, prompts, notifications, acceptedBlocks, stale, accepted, clock, capacity, openAttempts };
}

test("live cues keep identity through repair, trim to four entries and discard cancelled pending rows", async () => {
  const h = await harness(timeline(6));
  const first = h.scheduler.livePreview()[0];
  assert.equal(first.status, "translating");
  await h.tick(200);
  await h.emit("block.activity", { stage: "repair_prepare", planRevision: -1 });
  assert.equal(h.scheduler.activeBlocks()[0].stage, "waiting_first");
  await h.emit("block.activity", { stage: "repair_dispatch" });
  assert.equal(h.scheduler.activeBlocks()[0].stage, "repairing");
  assert.equal(h.scheduler.livePreview()[0].status, "repairing");
  assert.equal(h.scheduler.livePreview()[0].key, first.key);
  h.accept("cue-73", "已补译");
  assert.equal(h.scheduler.activeBlocks()[0].firstLineMs, 200);
  assert.equal(h.scheduler.activeBlocks()[0].stage, "repairing");
  await h.tick(450);
  assert.equal(h.scheduler.livePreview()[0].key, first.key);
  assert.equal(h.scheduler.livePreview()[0].translatedText, "已补译");
  await h.tick(270);
  assert.equal(h.scheduler.livePreview()[0].status, "repairing");
  for (const id of ["cue-80", "cue-87", "cue-94", "cue-101"]) h.accept(id);
  assert.equal(h.scheduler.livePreview().map(({ timeMs }) => timeMs).join(","), "45000,43000,41000,39000");
  await h.tick(720);
  assert.equal(h.scheduler.livePreview()[0].status, "repairing");
  await h.emit("block.failed", { classification: "transient", reason: "timeout", missingIds: ["cue-108"] });
  assert.equal(h.scheduler.livePreview().map(({ status }) => status).join(","), "ready,ready,ready");
  assert.equal(h.scheduler.avgFirstLineMs(), 200);
  h.scheduler.updateContext({ ...context, contextKey: "new-media" });
  assert.equal(h.scheduler.avgFirstLineMs(), null);
  assert.equal(h.scheduler.livePreview().length, 0);
  h.scheduler.dispose();
});

test("the average samples real first rows once per block and drops the oldest samples", async () => {
  const cues = timeline(10, 200);
  const h = await harness(cues);
  for (const [index, cue] of cues.entries()) {
    await h.tick(index * 100);
    h.accept(cue.id);
    await h.tick(300);
    h.accept(cue.id, "重复行不得更新首句耗时");
    await h.emit("block.completed", { acceptedIds: [cue.id], missingIds: [], timing: {} });
    if (cues[index + 1]) {
      h.scheduler.seek(cues[index + 1].start);
      await flush();
    }
  }
  assert.equal(h.scheduler.avgFirstLineMs(), 550);
  h.scheduler.dispose();
});

test("block ids are unique across page reloads and accepted cues retain their producer", async () => {
  const h = await harness();
  const first = h.current().messages[0].blockId;
  assert.match(first, /^block-/);
  assert.notEqual(first, "block-1");
  await h.finish();
  h.scheduler.updatePlaybackHead(100);
  await flush();
  const second = h.current().messages[0].blockId;
  assert.notEqual(second, first);
  assert.equal(h.acceptedBlocks[0][1], first);
  h.scheduler.dispose();
});

test("first block is at most 20; single flight fills high water and resumes only at low water", async () => {
  const h = await harness();
  assert.equal(h.current().messages[0].items.length, 20);
  h.scheduler.updatePlaybackHead(38);
  await flush();
  assert.equal(h.ports.length, 1);
  while (h.scheduler.getState().phase !== "Full") await h.finish();
  const count = h.ports.length;
  assert.equal(h.accepted.size, 61);
  h.scheduler.updatePlaybackHead(90);
  await flush();
  assert.equal(h.ports.length, count);
  h.scheduler.updatePlaybackHead(100);
  await flush();
  assert.equal(h.ports.length, count + 1);
  h.scheduler.dispose();
  assert.equal(h.timers.size, 0);
  assert.ok(h.ports.every((p) => p.closed));
});

test("block.open sends only id, text and content-addressing metadata for every item, with required languages", async () => {
  const h = await harness(timeline(3));
  const message = h.current().messages[0];
  assert.deepEqual(message.items, [
    { id: "cue-73", text: "猫の台詞0。", occurrenceIndex: 0, approxStartMs: 37000 },
    { id: "cue-80", text: "猫の台詞1。", occurrenceIndex: 0, approxStartMs: 39000 },
    { id: "cue-87", text: "猫の台詞2。", occurrenceIndex: 0, approxStartMs: 41000 },
  ]);
  assert.equal(message.sourceLanguage, "ja");
  assert.equal(message.targetLanguage, "zh-CN");
  h.scheduler.dispose();
});

test("100 item limit wins independently after the first block", async () => {
  const h = await harness(timeline(240, 0.4));
  await h.finish();
  assert.equal(h.current().messages[0].items.length, 100);
  assert.equal(h.current().messages[0].items[0].id, "cue-213");
  assert.equal(h.current().messages[0].items.at(-1).id, "cue-906");
  h.scheduler.dispose();
});

test("4000 source characters wins before count or byte limits, preserving every whole cue", async () => {
  const cues = timeline(30, 0.4).map((cue, i) => ({ ...cue, text: i < 20 ? "短。" : "猫".repeat(1999) + "。" }));
  const h = await harness(cues);
  await h.finish();
  const message = h.current().messages[0];
  assert.deepEqual(message.items.map(({ id }) => id), ["cue-213", "cue-220"]);
  assert.ok(message.items.every(({ text }) => text.length === 2000));
  assert.ok(Buffer.byteLength(JSON.stringify(message)) < 40000);
  h.scheduler.dispose();
});

test("40000 serialized bytes includes paired context, multibyte ids and the full envelope", async () => {
  const cues = timeline(50, 0.4).map((cue, i) => ({ ...cue, id: i < 20 ? cue.id : `${cue.id}-${"識".repeat(600)}` }));
  const h = await harness(cues);
  const first = h.current();
  for (const item of first.messages[0].items) h.accept(item.id, "译".repeat(2200), first);
  await h.emit("block.completed", { acceptedIds: first.messages[0].expectedIds, missingIds: [], timing: {} }, first);
  const message = h.current().messages[0];
  assert.equal(message.items.length, 7);
  assert.ok(message.items.length < 100);
  assert.ok(message.items.reduce((sum, item) => sum + item.text.length, 0) < 4000);
  assert.ok(Buffer.byteLength(JSON.stringify(message)) <= 40000);
  const { id, text } = cues[27];
  const nextCue = { id, text };
  assert.ok(Buffer.byteLength(JSON.stringify({ ...message, items: [...message.items, nextCue], expectedIds: [...message.expectedIds, nextCue.id] })) > 40000);
  assert.equal(message.contextBefore.length, 2);
  assert.deepEqual(message.contextBefore.map(({ source }) => source), cues.slice(18, 20).map(({ text }) => text));
  assert.ok(message.contextBefore.every(({ translation }) => translation === "译".repeat(2200)));
  h.scheduler.dispose();
});

for (const boundary of ["punctuation", "gap"]) {
  test(`prefers a ${boundary} boundary without splitting any source sentence`, async () => {
    const cues = timeline(30, 0.2).map((cue, i) => ({ ...cue, end: cue.start + 0.15, text: i === 16 && boundary === "punctuation" ? "句末。」" : `未完の台詞${i}` }));
    if (boundary === "gap") for (let i = 17; i < cues.length; i++) { cues[i].start += 2; cues[i].end += 2; }
    const h = await harness(cues);
    assert.equal(h.current().messages[0].items.length, 17);
    assert.deepEqual(h.current().messages[0].items.map(({ id, text }) => ({ id, text })), cues.slice(0, 17).map(({ id, text }) => ({ id, text })));
    h.scheduler.dispose();
  });
}

test("a sentence beyond the character cap occupies one block and is never split", async () => {
  const cues = timeline(4);
  cues[0].text = "猫".repeat(4001) + "。";
  const h = await harness(cues);
  assert.deepEqual(h.current().messages[0].items.map(({ id, text }) => ({ id, text })), [{ id: "cue-73", text: "猫".repeat(4001) + "。" }]);
  await h.finish();
  assert.deepEqual(h.current().messages[0].expectedIds, ["cue-80", "cue-87", "cue-94"]);
  h.scheduler.dispose();
});

test("the default uses up to two consecutive accepted cues immediately before the gap", async () => {
  for (const count of [1, 2, 3]) {
    const cues = timeline(8), accepted = new Map(cues.slice(0, count).map((cue) => [cue.id, `已接受${cue.id}`]));
    const h = await harness(cues, accepted);
    assert.deepEqual(h.current().messages[0].contextBefore, cues.slice(Math.max(0, count - 2), count)
      .map((cue) => ({ source: cue.text, translation: `已接受${cue.id}` })));
    h.scheduler.dispose();
  }
});

test("accepted events notify once even when the committed read projection is already visible", async () => {
  const h = await harness(timeline(3));
  h.accepted.set("cue-73", "后台已提交");
  h.accept("cue-73", "后台已提交");
  h.accept("cue-73", "不得覆盖");
  h.accept("outside", "无效");
  assert.deepEqual(h.notifications, [["cue-73", "后台已提交"]]);
  assert.equal(h.accepted.get("cue-73"), "后台已提交");
  h.scheduler.dispose();
});

test("seek cancels and disconnects, increments revision and preserves accepted lines", async () => {
  const h = await harness(timeline(30));
  const old = h.current(), oldMessage = old.messages[0];
  h.accept("cue-73");
  h.scheduler.seek(37);
  await flush();
  assert.equal(old.closed, true);
  assert.equal(old.messages[1].type, "block.cancel");
  assert.equal(old.messages[1].reason, "seek");
  assert.equal(h.current().messages[0].planRevision, oldMessage.planRevision + 1);
  assert.equal(h.current().messages[0].generation, oldMessage.generation);
  assert.equal(h.current().messages[0].expectedIds.includes("cue-73"), false);
  assert.equal(h.accepted.get("cue-73"), "翻译cue-73");
  h.scheduler.dispose();
});

for (const termination of ["disconnect", "interrupted", "partial"]) {
  test(`${termination} retains accepted lines and a fresh port fills only contiguous gaps`, async () => {
    const h = await harness(timeline(5));
    const old = h.current();
    h.accept("cue-73"); h.accept("cue-87");
    if (termination === "disconnect") old.disconnect();
    else if (termination === "interrupted") await h.emit("block.interrupted", { reason: "worker_reclaimed", acceptedIds: ["cue-73", "cue-87"], unacceptedIds: ["cue-80", "cue-94", "cue-101"] });
    else { await h.emit("block.completed", { acceptedIds: ["cue-73", "cue-87"], missingIds: ["cue-80", "cue-94", "cue-101"], timing: {} }); await h.tick(30000); }
    await flush();
    assert.notEqual(h.current(), old);
    assert.deepEqual(h.current().messages[0].expectedIds, ["cue-80"]);
    await h.finish();
    assert.deepEqual(h.current().messages[0].expectedIds, ["cue-94", "cue-101"]);
    await h.finish();
    assert.equal(h.scheduler.getState().phase, "Full");
    assert.equal(h.notifications.filter(([id]) => id === "cue-73").length, 1);
    h.scheduler.dispose();
  });
}

test("old fence events only count stale, including each field and an old detached listener", async () => {
  const h = await harness(timeline(30));
  const old = h.current(), listener = old.onMessage.capture()[0], message = old.messages[0];
  for (const patch of [{ contextKey: "another" }, { generation: 42 }, { planRevision: 91 }, { blockId: "old" }]) {
    listener({ ...message, type: "block.accepted", id: "cue-73", text: "迟到", acceptedAt: 18, ...patch });
  }
  assert.equal(h.notifications.length, 0);
  h.scheduler.seek(41);
  await flush();
  const before = h.scheduler.getState();
  listener({ ...message, type: "block.failed", classification: "user_action", reason: "old_auth", missingIds: message.expectedIds });
  const after = h.scheduler.getState();
  assert.equal(after.staleEvents, 5);
  assert.deepEqual({ ...after, staleEvents: 0 }, { ...before, staleEvents: 0 });
  assert.equal(h.prompts.length, 0);
  assert.equal(h.stale.length, 5);
  h.scheduler.dispose();
});

test("a new identity/language/source increments generation and rejects old accepted events", async () => {
  const h = await harness(timeline(4));
  const old = h.current(), listener = old.onMessage.capture()[0];
  h.scheduler.updateContext({ ...context, contextKey: "new-media:source", targetLanguage: "en", identity: { ...context.identity, model: "new-model" } }, timeline(4));
  await flush();
  assert.equal(h.current().messages[0].generation, old.messages[0].generation + 1);
  assert.equal(h.current().messages[0].sourceLanguage, "ja");
  assert.equal(h.current().messages[0].targetLanguage, "en");
  listener({ ...old.messages[0], type: "block.accepted", id: "cue-73", text: "旧译", acceptedAt: 19 });
  assert.equal(h.notifications.length, 0);
  assert.equal(old.messages[1].reason, "context_changed");
  h.scheduler.dispose();
});

test("transient failures cool for 30 seconds and each missing cue retries only once", async () => {
  const h = await harness(timeline(3));
  const fail = () => h.emit("block.failed", { classification: "transient", reason: "timeout", missingIds: h.current().messages[0].expectedIds });
  h.accept("cue-73"); await fail();
  assert.equal(h.scheduler.getState().phase, "Cooling");
  assert.equal(h.prompts.length, 0);
  await h.tick(29999);
  assert.equal(h.ports.length, 1);
  await h.tick(1);
  assert.equal(h.ports.length, 2);
  assert.deepEqual(h.current().messages[0].expectedIds, ["cue-80", "cue-87"]);
  await fail();
  await h.tick(120000);
  h.scheduler.seek(37);
  await flush();
  assert.equal(h.ports.length, 2);
  assert.equal(h.timers.size, 0);
  assert.equal(h.prompts.length, 0);
  h.scheduler.dispose();
});

test("only the third consecutive failed block prompts, and a successful block resets the streak", async () => {
  const h = await harness(timeline(220, 0.4));
  for (let i = 0; i < 3; i++) {
    await h.emit("block.failed", { classification: "transient", reason: "server_error", missingIds: h.current().messages[0].expectedIds });
    assert.equal(h.prompts.length, i < 2 ? 0 : 1);
  }
  assert.equal(h.scheduler.getState().consecutiveFailures, 3);
  await h.tick(30000);
  await h.finish();
  assert.equal(h.scheduler.getState().consecutiveFailures, 0);
  assert.equal(h.prompts.at(-1), null);
  await h.emit("block.failed", { classification: "transient", reason: "server_error", missingIds: h.current().messages[0].expectedIds });
  assert.equal(h.scheduler.getState().consecutiveFailures, 1);
  assert.equal(h.prompts.at(-1), null);
  h.scheduler.dispose();
});

test("rate limiting pauses every block until retryAt, including across seeks", async () => {
  const h = await harness(timeline(150, 0.4));
  await h.emit("block.failed", { classification: "rate_limit", reason: "429", retryAt: 62000, missingIds: h.current().messages[0].expectedIds });
  assert.equal(h.scheduler.getState().phase, "RateLimited");
  assert.equal(h.prompts.at(-1).retryAt, 62000);
  h.scheduler.seek(42);
  await flush();
  await h.tick(44999);
  assert.equal(h.ports.length, 1);
  await h.tick(1);
  assert.equal(h.ports.length, 2);
  assert.equal(h.scheduler.getState().phase, "InFlight");
  await h.finish();
  assert.equal(h.prompts.at(-1), null);
  h.scheduler.dispose();
});

test("user_action blocks until updateContext supplies a new configuration", async () => {
  const cues = timeline(4), h = await harness(cues);
  await h.emit("block.failed", { classification: "user_action", reason: "auth", missingIds: h.current().messages[0].expectedIds });
  h.scheduler.seek(39); h.scheduler.updatePlaybackHead(40); await h.tick(120000);
  await flush();
  assert.equal(h.scheduler.getState().phase, "Blocked");
  assert.equal(h.ports.length, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.prompts.at(-1).classification, "user_action");
  h.scheduler.updateContext(context, cues);
  await flush();
  assert.equal(h.ports.length, 2);
  assert.equal(h.prompts.at(-1), null);
  h.scheduler.dispose();
});

test("dispose releases live ports, cooling timers, listeners and ignores late work", async () => {
  for (const cooling of [false, true]) {
    const h = await harness(timeline(3)), old = h.current(), late = old.onMessage.capture()[0];
    if (cooling) await h.emit("block.failed", { classification: "transient", reason: "timeout", missingIds: old.messages[0].expectedIds });
    assert.equal(h.timers.size, cooling ? 1 : 0);
    h.scheduler.dispose(); h.scheduler.dispose();
    await h.tick(120000); h.scheduler.seek(37); h.scheduler.updateContext(context, timeline(3));
    await flush();
    late({ ...old.messages[0], type: "block.accepted", id: "cue-73", text: "迟到", acceptedAt: 1 });
    assert.equal(h.timers.size, 0);
    assert.ok(h.ports.every((p) => p.closed));
    assert.equal(old.onMessage.capture().length, 0);
    assert.equal(old.onDisconnect.capture().length, 0);
    assert.equal(h.notifications.length, 0);
    assert.equal(h.ports.length, 1);
  }
});

test("opening waits for real capacity and pending seek/context/dispose cannot open stale blocks", async () => {
  for (const action of ["seek", "context", "timeline", "dispose"]) {
    const capacity = createTranslationDispatchCapacity();
    const held = await capacity.acquire("annotation", () => true);
    const h = await harness(timeline(5), new Map(), capacity);
    assert.equal(h.ports.length, 0); assert.equal(h.scheduler.getState().phase, "Opening");
    const generation = h.scheduler.getState().generation;
    if (action === "seek") h.scheduler.seek(41);
    if (action === "context") h.scheduler.updateContext({ ...context, contextKey: "episode:80" }, timeline(3));
    if (action === "timeline") h.scheduler.updateTimeline(timeline(4));
    if (action === "dispose") h.scheduler.dispose();
    held.release(); await flush();
    assert.equal(h.ports.length, action === "dispose" ? 0 : 1);
    if (action !== "dispose") {
      const message = h.current().messages[0];
      assert.equal(message.generation, generation + (action === "context" ? 1 : 0));
      assert.equal(message.planRevision, action === "context" ? 0 : 1);
      assert.equal(message.contextKey, action === "context" ? "episode:80" : context.contextKey);
      if (action === "seek") assert.equal(message.items[0].id, "cue-87");
      h.scheduler.dispose();
    }
    const a = await capacity.acquire("annotation", () => true); assert.ok(a); a.release(); capacity.dispose();
  }
});

test("translation demand holds annotation through accepted rows, then releases at Full and dispose", async () => {
  const h = await harness(timeline(25)); let granted = false;
  const annotation = h.capacity.acquire("annotation", () => true).then((lease) => { granted = true; return lease; });
  await flush(); assert.equal(granted, false);
  for (const item of h.current().messages[0].items) h.accept(item.id);
  await flush(); assert.equal(granted, false, "accepted rows do not finish the first block");
  await h.emit("block.completed", { acceptedIds: h.current().messages[0].expectedIds, missingIds: [], timing: {} });
  assert.equal(h.ports.length, 2); assert.equal(granted, false, "next translation owns the same capacity");
  await h.finish(); assert.equal(h.scheduler.getState().phase, "Full");
  (await annotation).release(); h.scheduler.dispose();
  const a = await h.capacity.acquire("annotation", () => true); a.release();
});

for (const classification of ["transient", "rate_limit", "user_action"]) {
  test(`${classification} releases translation capacity to annotation until translation can resume`, async () => {
    const h = await harness(timeline(3));
    await h.emit("block.failed", { classification, reason: "synthetic", retryAt: 47000, missingIds: h.current().messages[0].expectedIds });
    const a = await h.capacity.acquire("annotation", () => true);
    assert.ok(a); assert.equal(h.ports.length, 1);
    if (classification !== "user_action") {
      await h.tick(30000); assert.equal(h.ports.length, 1, "resumed translation must wait for annotation lease");
      a.release(); await flush(); assert.equal(h.ports.length, 2);
    } else a.release();
    h.scheduler.dispose();
  });
}

test("first cue timeout resumes playback without canceling an in-flight translation block", async () => {
  const { createFirstCueWait } = (await loadModuleGraph({ modules: {
    wait: new URL("../../extension/src/content/first_cue_wait.ts", import.meta.url),
  } })).modules.wait;
  const h = await harness(timeline(3)), port = h.current();
  const video = { paused: false, plays: 0, pause() { this.paused = true; }, async play() { this.paused = false; this.plays++; } };
  const wait = createFirstCueWait({ clock: h.clock }); wait.setContext(context.contextKey, 2, true);
  wait.observe({ video, playheadSeconds: 37.5, firstCue: timeline(3)[0], accepted: false });
  wait.onVideoPause(video); await h.tick(3000);
  assert.equal(video.plays, 1); assert.equal(port.closed, false);
  assert.deepEqual(port.messages.map(({ type }) => type), ["block.open"]);
  h.accept("cue-73", "超时后的正文"); assert.equal(h.accepted.get("cue-73"), "超时后的正文");
  wait.dispose(); h.scheduler.dispose();
});

for (const transition of ["seek", "context"]) {
  test(`lease resolved before ${transition} is released without opening a stale port`, async () => {
    const capacity = createTranslationDispatchCapacity(), held = await capacity.acquire("annotation", () => true);
    const h = await harness(timeline(3), new Map(), capacity);
    h.scheduler.updateContext(context, timeline(3)); await flush();
    assert.equal(h.scheduler.getState().generation, 2);
    assert.equal(h.scheduler.getState().phase, "Opening"); assert.equal(h.openAttempts.length, 0);
    // release 同步授予 translation 租约；当前调用栈作废它，await 续体尚未运行。
    held.release();
    if (transition === "seek") h.scheduler.seek(180.7);
    else h.scheduler.updateContext({ ...context, contextKey: "episode:80" }, []);
    assert.equal(h.openAttempts.length, 0);
    let annotationLease;
    const annotation = capacity.acquire("annotation", () => true).then((lease) => { annotationLease = lease; });
    await flush();
    try {
      assert.equal(h.openAttempts.length, 0, "resolved stale lease must never reach openPort");
      assert.equal(h.ports.length, 0);
      assert.ok(annotationLease, "stale continuation must release its occupied capacity");
    } finally { h.scheduler.dispose(); annotationLease?.release(); capacity.dispose(); await annotation; }
  });
}

test("repeated playback head pumps while Opening acquire capacity only once", async () => {
  const capacity = createTranslationDispatchCapacity(), held = await capacity.acquire("annotation", () => true), acquisitions = [];
  const tracked = { ...capacity, acquire(kind, isCurrent) { acquisitions.push(kind); return capacity.acquire(kind, isCurrent); } };
  const h = await harness(timeline(5), new Map(), tracked);
  try {
    assert.deepEqual(acquisitions, ["translation"]); assert.equal(h.openAttempts.length, 0);
    for (const head of [37.1, 37.5, 38.2, 39.4]) { h.scheduler.updatePlaybackHead(head); await flush(); }
    assert.deepEqual(acquisitions, ["translation"], "Opening already owns the pending acquire");
    assert.equal(h.openAttempts.length, 0); assert.equal(h.ports.length, 0);
    held.release(); await flush();
    assert.deepEqual(acquisitions, ["translation"]);
    assert.equal(h.openAttempts.length, 1); assert.equal(h.ports.length, 1);
    h.scheduler.updatePlaybackHead(40.3); await flush();
    assert.deepEqual(acquisitions, ["translation"]); assert.equal(h.openAttempts.length, 1);
  } finally { h.scheduler.dispose(); held.release(); capacity.dispose(); }
});

test("openPort throw releases its acquired lease so annotation can dispatch during cooling", async () => {
  const capacity = createTranslationDispatchCapacity();
  const h = await harness(timeline(3), new Map(), capacity, new Error("synthetic openPort failure"));
  assert.equal(h.openAttempts.length, 1); assert.equal(h.ports.length, 0);
  assert.equal(h.scheduler.getState().phase, "Cooling"); assert.equal(h.timers.size, 1);
  let annotationLease;
  const annotation = capacity.acquire("annotation", () => true).then((lease) => { annotationLease = lease; });
  await flush();
  try {
    assert.ok(annotationLease, "openPort failed before a Flight existed, so catch must release the lease");
    assert.equal(h.openAttempts.length, 1);
  } finally { h.scheduler.dispose(); annotationLease?.release(); capacity.dispose(); await annotation; }
});

test("setProviderGate blocks in-flight work and resumes cleanly without losing accepted cues", async () => {
  const h = await harness(timeline(4));
  const initialPort = h.current();
  h.accept("cue-73");
  h.scheduler.setProviderGate({ classification: "user_action", reason: "configuration", batchId: "b-remote" });
  await flush();
  assert.equal(initialPort.closed, true);
  assert.equal(initialPort.messages[1].reason, "provider_blocked");
  assert.equal(h.scheduler.getState().phase, "Blocked");
  assert.deepEqual({ ...h.scheduler.lastFailure() }, { classification: "user_action", reason: "configuration", batchId: "b-remote" });
  assert.equal(h.accepted.get("cue-73"), "翻译cue-73");

  // Unblocking clears failure & prompt and resumes dispatching only remaining cues.
  h.scheduler.setProviderGate(null);
  await flush();
  assert.equal(h.scheduler.lastFailure(), null);
  assert.equal(h.prompts.at(-1), null);
  assert.notEqual(h.current(), initialPort);
  assert.equal(h.current().messages[0].expectedIds.includes("cue-73"), false);
  h.scheduler.dispose();
});

test("block.completed clears providerGate after recovery", async () => {
  const h = await harness(timeline(2));
  await h.emit("block.failed", { classification: "user_action", reason: "auth", missingIds: h.current().messages[0].expectedIds });
  await flush();
  assert.equal(h.scheduler.getState().phase, "Blocked");
  h.scheduler.setProviderGate(null);
  await flush();
  await h.finish();
  assert.equal(h.scheduler.lastFailure(), null);
  assert.equal(h.prompts.at(-1), null);
  assert.equal(h.scheduler.getState().phase, "Full");
  h.scheduler.dispose();
});
