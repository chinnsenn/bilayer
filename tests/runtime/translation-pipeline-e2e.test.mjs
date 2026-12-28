// [INPUT]: 预取调度器、真实消息管线与模拟服务端。
// [OUTPUT]: 验证块前文与字幕派发行为。
// [POS]: 翻译运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { createWorker, connectBlock, blockStream, parameterKey } from "./helpers/translationWorkerHarness.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";
import { TRANSLATION_BLOCK_WATCHDOG_MS as WATCHDOG } from "../../extension/src/translationBlockContract.ts";

const { modules } = await loadModuleGraph({
  modules: {
    capacity: new URL("../../extension/src/content/translation_dispatch_capacity.ts", import.meta.url),
    scheduler: new URL("../../extension/src/content/translation_prefetch_scheduler.ts", import.meta.url),
    model: new URL("../../extension/src/content/translation_render_model.ts", import.meta.url),
    commit: new URL("../../extension/src/background/translation_cache_commit.ts", import.meta.url),
    executor: new URL("../../extension/src/background/translation_block_executor.ts", import.meta.url),
    messages: new URL("../../extension/src/content/translationBlockMessages.ts", import.meta.url),
  },
  globals: { indexedDB: createIndexedDBHarness().indexedDB, IDBKeyRange, Date },
});

const provider = {
  id: "fixture", model: "fixture-model", apiKind: "chat_completions", streamMode: "always",
  endpoint: "https://fixture.invalid/v1/chat/completions", credential: "synthetic-secret",
  headers: [{ name: "X-Trace", value: "synthetic-header" }],
  modelParameters: { temperature: null, top_p: null, max_tokens: null },
};

const timeline = [
  { id: "cue-a", text: "最初の台詞です。", start: 37, end: 39 },
  { id: "cue-b", text: "次の台詞です。", start: 41, end: 43 },
  { id: "cue-c", text: "最後の台詞です。", start: 45, end: 47 },
];

const slot = () => {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    emit: (event) => { for (const fn of [...listeners]) fn(event); },
    size: () => listeners.size,
  };
};

/** 内存运行时消息：worker 消失时不会向 content 派发断开，必须等真实消息适配器的看门狗。 */
function portPair(clock) {
  const contentSide = slot(), backgroundSide = slot(), backgroundGone = slot();
  let closed = false;
  const contentPort = modules.messages.createBlockMessagePort({
    clock,
    onMessage: contentSide,
    async send(envelope) {
      if (!closed) {
        if (envelope.message.type === "block.abandon") { closed = true; backgroundGone.emit(); }
        else backgroundSide.emit(structuredClone(envelope.message));
      }
      return { ok: true };
    },
  });
  const post = contentPort.postMessage.bind(contentPort);
  contentPort.postMessage = (message) => {
    if (message.type === "block.open") contentPort.openBlockId = message.blockId;
    post(message);
  };
  return {
    contentPort: Object.assign(contentPort, {
      openBlockId: "",
      emitLate(message) { contentSide.emit({ type: "BILAYER_TRANSLATION_BLOCK_EVENT", message: structuredClone(message) }); },
    }),
    backgroundPort: {
      postMessage(message) { contentSide.emit({ type: "BILAYER_TRANSLATION_BLOCK_EVENT", message: structuredClone(message) }); },
      disconnect() { closed = true; },
      onMessage: backgroundSide,
      onDisconnect: backgroundGone,
    },
    killWorker() { closed = true; backgroundGone.emit(); },
  };
}

const flush = async () => {
  for (let round = 0; round < 6; round++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

/** 条件等待共用真实时限；flush 只用于虚拟时钟续体与否定断言。 */
function waitUntil(check, label) {
  return waitForCondition(check, `等待超时：${label}`);
}

/** 一块一条 SSE 响应；`lines` 是 wire 行。 */
const sse = (lines) => blockStream(lines);

/** 首行后挂起的流：模拟 worker 在读取响应体期间被回收。 */
function stalled(lines) {
  let controller;
  const body = new ReadableStream({ start(value) { controller = value; } });
  for (const line of lines) {
    controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: `${line}\n` } }] })}\n\n`));
  }
  return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
}

function harness({ responses = [], contextCount, maxInFlight = 1 } = {}) {
  let now = 5000;
  const timers = new Map();
  let timerSeq = 0;
  const clock = {
    now: () => now,
    setTimeout: (fn, ms) => { const id = ++timerSeq; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
  };
  const advance = async (ms) => {
    const until = now + ms;
    while (true) {
      const next = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at;
      timers.delete(next[0]);
      next[1].fn();
      await flush();
    }
    now = until;
    await flush();
  };
  const ports = [], requests = [], records = [], prompts = [], stale = [], accepted = [];
  const deferred = [];
  const model = modules.model.createTranslationRenderModel();
  const capacity = modules.capacity.createTranslationDispatchCapacity(maxInFlight);
  const pair = () => {
    const created = portPair(clock);
    ports.push(created);
    return created;
  };
  const cache = modules.commit.createTranslationCacheCommit();
  const deps = {
    readSettings: async () => ({ provider: structuredClone(provider), aiStyleGuide: "", aiContextCount: contextCount }),
    resolveContext: async (block) => ({ mediaId: block.mediaId, sourceTrackKey: block.sourceTrackKey, sourceVersion: block.sourceVersion, subtitleRange: null }),
    transport: {
      async request(endpoint, method, snapshot, options) {
        await options.beforeDispatch?.();
        options.onDispatch?.();
        // 按实际派发顺序登记请求，让等待者拿到同一轮创建的响应句柄。
        requests.push({ endpoint, body: options.body, method });
        const next = responses.shift() ?? [];
        if (Array.isArray(next)) return sse(next);
        if (!next.deferred) return stalled(next.lines);
        // 延迟响应：由用例显式放行，模拟旧块在换上下文之后才产出结果。
        const entry = { release: null };
        deferred.push(entry);
        return new Promise((resolve) => { entry.release = (lines) => resolve(sse(lines ?? [])); });
      },
    },
    cache,
    records: {
      async start() { return { id: records.length + 1, generation: 0, capturesRaw: () => true }; },
      async finish(_handle, record) { records.push(record); },
    },
    clock: { now: () => now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
  };
  const scheduler = modules.scheduler.createTranslationPrefetchScheduler({
    capacity, maxInFlight,
    clock,
    openPort: () => {
      const created = pair();
      void modules.executor.createTranslationBlockExecutor(deps).runBlockPort(created.backgroundPort);
      return created.contentPort;
    },
    getAccepted: (_identity, id) => model.secondLine(id) || undefined,
    getContextCount: () => contextCount,
    onAccepted: (id, text) => { accepted.push({ id, text }); model.accept(contextKey, id, text); },
    onPrompt: (prompt) => prompts.push(prompt),
    onStaleEvent: (event) => stale.push(event),
  });
  let contextKey = "";
  const start = (next, cues = timeline) => {
    contextKey = next.contextKey;
    model.setContext(contextKey);
    scheduler.updateContext(next, cues);
  };
  return {
    scheduler, model, capacity, cache, ports, requests, records, prompts, stale, accepted,
    advance, clock, start,
    get contextKey() { return contextKey; },
    release: (index, lines) => deferred[index].release(lines),
  };
}

const identity = { providerId: provider.id, model: provider.model, modelParametersKey: parameterKey(provider) };
const contextA = { contextKey: "netflix:42", identity, mediaId: "netflix:42", sourceTrackKey: "track-ja",
  sourceVersion: "a".repeat(64), sourceLanguage: "ja", targetLanguage: "zh-Hans" };

test("first block accepts line by line and the render model exposes the second line", async () => {
  const h = harness({ responses: [["cue-a\t第一句", "cue-b\t第二句"]] });
  h.scheduler.updatePlaybackHead(38);
  // 换一次上下文：真实开播前服务配置变化过，fence 的 generation 从 2 起。
  h.start(contextA, []);
  h.start(contextA);
  await waitUntil(() => h.requests.length === 2, "首块与修复请求未派发");
  assert.equal(h.ports.length, 1);
  assert.equal(h.scheduler.getState().generation, 2);
  const payload = JSON.parse(h.requests[0].body);
  assert.deepEqual(payload.messages[1].content.includes("最初の台詞です。"), true);
  assert.deepEqual(Object.keys(payload).sort(), ["max_tokens", "messages", "model", "stream", "stream_options", "temperature", "top_p"].filter((key) => key in payload).sort());
  assert.deepEqual(payload.stream_options, { include_usage: true });
  // 缺少 cue-c 时只补缺口：修复请求只带未接受的 item，并把已接受 id→译文作为上下文。
  const repairPayload = JSON.parse(JSON.parse(h.requests[1].body).messages[1].content);
  assert.deepEqual(repairPayload.items.map(({ id }) => id), ["cue-c"]);
  assert.deepEqual(repairPayload.acceptedTranslations, [{ id: "cue-a", text: "第一句" }, { id: "cue-b", text: "第二句" }]);
  await waitUntil(() => h.accepted.length === 2, "逐行接受未完成");
  assert.deepEqual(h.accepted.map(({ id }) => id), ["cue-a", "cue-b"]);
  assert.equal(h.model.secondLine("cue-a"), "第一句");
  assert.equal(h.model.secondLine("cue-b"), "第二句");
  assert.equal(h.model.secondLine("cue-c"), "");
  await waitUntil(() => h.records.length === 1, "块诊断未落盘");
  assert.equal(h.records[0].outcome, "partial");
  assert.deepEqual(structuredClone(h.records[0].missingIds), ["cue-c"]);
  assert.equal(h.records[0].repair.attempts, 1);
});

test("compiled requests with four context cues repair only the missing cue within the same context budget", async () => {
  const cues = Array.from({ length: 23 }, (_, index) => ({
    id: String(index), text: `原文 ${index} 🐈。`, start: index, end: index + 0.75,
  }));
  const first = cues.slice(0, 20).map(({ id }) => `${id}\t译文 ${id}`);
  const h = harness({ contextCount: 4, responses: [
    [...first, "19\t重复", "20\t越界"],
    ["20：**「新译文」**", "21\t ", "22 | 尾句", "说明文字"],
    ["21\t补译"],
  ] });
  try {
    h.start({ ...contextA, contextKey: "netflix:45", mediaId: "netflix:45" }, cues);
    await waitUntil(() => h.records.length === 2, "next block and repair did not finish");
    const [initial, next, repair] = h.requests.map(({ body }) => JSON.parse(JSON.parse(body).messages[1].content));
    const items = (subset) => subset.map(({ id, text }) => ({ id, text }));
    const languages = { sourceLanguage: "ja", targetLanguage: "zh-Hans" };
    const contextBefore = cues.slice(16, 20).map(({ id, text }) => ({ source: text, translation: `译文 ${id}` }));
    assert.deepEqual(initial, { ...languages, contextBefore: [], items: items(cues.slice(0, 20)) });
    assert.deepEqual(next, { ...languages, contextBefore, items: items(cues.slice(20)) });
    assert.deepEqual(repair, { ...languages, contextBefore, items: items([cues[21]]), acceptedTranslations: [] });
    assert.equal(h.model.secondLine("21"), "补译");
    assert.equal(h.records[1].identity.promptVersion, "line-v2");
    assert.equal(h.records[1].normalizedDropped, 2);
  } finally {
    h.scheduler.dispose();
  }
});

test("a silent worker is recovered by the message watchdog and only the missing gap is refilled", async () => {
  // 看门狗必须晚于后台上界（prepare + 首行硬上限）再加 5 秒余量，否则慢首字块会被 content 提前中断。
  assert.ok(WATCHDOG >= modules.executor.BLOCK_TIMEOUTS.prepareMs + modules.executor.BLOCK_TIMEOUTS.firstLineHardMs + 5000,
    `watchdog ${WATCHDOG} must exceed the background upper bound`);
  // 首块在读取响应体途中挂起：已接受行有效，回收后只补缺口。
  const h = harness({ responses: [{ lines: ["cue-a\t第一句"] }, ["cue-b\t第二句", "cue-c\t第三句"]] });
  h.scheduler.updatePlaybackHead(38);
  h.start(contextA, []);
  h.start(contextA);
  await waitUntil(() => h.ports.length === 1, "首块端口未打开");
  await waitUntil(() => h.accepted.length === 1, "首行未接受");
  assert.deepEqual(h.accepted.map(({ id }) => id), ["cue-a"]);
  h.ports[0].killWorker();
  await h.advance(WATCHDOG - 1000);
  assert.equal(h.ports.length, 1, "worker 回收不会产生浏览器端口断开通知");
  await h.advance(1000);
  await waitUntil(() => h.ports.length === 2, "断开后未立即重开缺口块");
  await waitUntil(() => h.accepted.length === 3, "缺口未补齐");
  await waitUntil(() => h.records.length === 2, "缺口补齐后的诊断未落盘");
  assert.deepEqual(h.accepted.map(({ id }) => id), ["cue-a", "cue-b", "cue-c"]);
  assert.equal(h.requests.length, 2);
  const second = JSON.parse(JSON.parse(h.requests[1].body).messages[1].content);
  assert.deepEqual(second.items.map(({ id }) => id), ["cue-b", "cue-c"], "已接受行不再请求翻译");
  assert.deepEqual(second.contextBefore, [{ source: timeline[0].text, translation: "第一句" }]);
  assert.equal(h.model.secondLine("cue-c"), "第三句");
  assert.deepEqual(structuredClone(h.records.map(({ outcome }) => outcome)), ["interrupted", "completed"]);
});

test("late events from a replaced context never pollute the accepted projection", async () => {
  const h = harness({ responses: [{ deferred: true }, { deferred: true }] });
  h.scheduler.updatePlaybackHead(38);
  h.start(contextA, []);
  h.start(contextA);
  await waitUntil(() => h.ports.length === 1, "旧上下文端口未打开");
  const retired = h.ports[0];
  const next = { ...contextA, contextKey: "netflix:43", mediaId: "netflix:43" };
  h.start(next);
  await waitUntil(() => h.ports.length === 2, "新上下文端口未打开");
  // 退役端口上的迟到接受：监听已解除，既不改状态也不算 stale。
  retired.contentPort.emitLate({
    contextKey: contextA.contextKey, generation: 2, planRevision: 0, blockId: "block-1",
    type: "block.accepted", id: "cue-a", text: "迟到译文", acceptedAt: 1,
  });
  await flush();
  assert.deepEqual(h.accepted, []);
  assert.equal(h.model.secondLine("cue-a"), "");
  // 当前端口上用旧 revision 的接受：只进 stale 诊断。
  const live = h.ports.at(-1);
  live.contentPort.emitLate({
    contextKey: next.contextKey, generation: h.scheduler.getState().generation,
    planRevision: h.scheduler.getState().planRevision + 9, blockId: live.contentPort.openBlockId,
    type: "block.accepted", id: "cue-a", text: "旧计划译文", acceptedAt: 2,
  });
  await flush();
  assert.deepEqual(h.accepted, []);
  assert.equal(h.scheduler.getState().staleEvents, 1);
});

test("hydrated cue cache answers without opening any port", async () => {
  const warm = harness({ responses: [["cue-a\t第一句", "cue-b\t第二句", "cue-c\t第三句"]] });
  warm.scheduler.updatePlaybackHead(38);
  warm.start(contextA, []);
  warm.start(contextA);
  await waitUntil(() => warm.accepted.length === 3, "hydrated cue cache answers");
  assert.deepEqual(warm.accepted.map(({ id }) => id), ["cue-a", "cue-b", "cue-c"]);
  const rows = await warm.cache.read(await modules.commit.completeTranslationIdentity(
    { mediaId: contextA.mediaId, sourceTrackKey: contextA.sourceTrackKey, sourceVersion: contextA.sourceVersion, sourceLanguage: "ja", targetLanguage: "zh-Hans", styleGuide: "" },
    provider,
  ));
  assert.equal(rows.length, 3);

  // 同一身份重启：先 hydrate，再启动调度器，不应产生任何请求或端口。
  const cold = harness({ responses: [] });
  const hydrated = modules.model.createTranslationRenderModel();
  hydrated.setContext(contextA.contextKey);
  const cache = modules.commit.createTranslationCacheCommit();
  const restored = await cache.read(await modules.commit.completeTranslationIdentity(
    { mediaId: contextA.mediaId, sourceTrackKey: contextA.sourceTrackKey, sourceVersion: contextA.sourceVersion, sourceLanguage: "ja", targetLanguage: "zh-Hans", styleGuide: "" },
    provider,
  ));
  hydrated.hydrate(contextA.contextKey, restored);
  const accepted = new Map(restored.map(({ id, text }) => [id, text]));
  const capacity = modules.capacity.createTranslationDispatchCapacity();
  const scheduler = modules.scheduler.createTranslationPrefetchScheduler({
    capacity,
    clock: cold.clock,
    openPort: () => { throw new Error("缓存命中不得开端口"); },
    getAccepted: (_identity, id) => accepted.get(id),
    onAccepted: () => { throw new Error("缓存命中不得接受新行"); },
    onPrompt: () => {},
  });
  scheduler.updatePlaybackHead(38);
  scheduler.updateContext(contextA, timeline);
  await waitUntil(() => scheduler.getState().phase === "Full", "缓存投影未填满水位");
  assert.equal(hydrated.secondLine("cue-b"), "第二句");
  assert.equal(scheduler.getState().phase, "Full");
});

test("an unsupported sender's block message is rejected before any work", async () => {
  const worker = createWorker(async () => blockStream(["0\t你好"]));
  const forged = worker.connectBlock({ id: "extension-id", frameId: 0, tab: { id: 9, url: "https://evil.example/watch/42" } });
  assert.equal(forged.open().ok, false);
  assert.equal(forged.disconnected, true);
  assert.deepEqual(forged.messages, []);
});

test("resume and parallel prefetch send source context on the wire without waiting for a preceding response", async () => {
  const cues = Array.from({ length: 30 }, (_, index) => ({
    id: 'resume-' + index, text: '台詞 ' + index + '。', start: index * 2, end: index * 2 + 1,
  }));
  const h = harness({ contextCount: 4, maxInFlight: 2, responses: [{ deferred: true }, { deferred: true }] });
  try {
    h.scheduler.updatePlaybackHead(cues[5].start);
    h.start({ ...contextA, mediaId: "netflix:75", contextKey: "netflix:75" }, cues);
    await waitUntil(() => h.requests.length === 2, "首块未返回时第二块仍应派发");
    assert.equal(h.accepted.length, 0);
    const payloads = h.requests.map(({ body }) => JSON.parse(JSON.parse(body).messages[1].content));
    for (const index of [5, 25]) {
      const payload = payloads.find(({ items }) => items[0].id === cues[index].id);
      assert.deepEqual(payload.contextBefore, cues.slice(index - 4, index).map(({ text }) => ({ source: text })));
    }
    const first = payloads.findIndex(({ items }) => items[0].id === cues[5].id);
    const lines = (payload) => payload.items.map(({ id }) => id + "\t译文 " + id);
    h.release(first, lines(payloads[first]));
    await waitUntil(() => h.model.secondLine(cues[5].id) !== "", "并发请求未返回时首句应可见");
    assert.equal(h.model.secondLine(cues[25].id), "");
    h.release(1 - first, lines(payloads[1 - first]));
    await waitUntil(() => h.accepted.length === 25, "并行续播未收齐");
    assert.equal(h.requests.length, 2);
  } finally { h.scheduler.dispose(); }
});
