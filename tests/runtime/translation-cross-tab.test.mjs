import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness, IDBKeyRange } from "./helpers/indexeddb-harness.mjs";
import { blockStream, parameterKey } from "./helpers/translationWorkerHarness.mjs";
import { waitForCondition } from "./helpers/test-wait.mjs";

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
const allLines = ["cue-a\t第一句", "cue-b\t第二句", "cue-c\t第三句"];
const contextOf = (mediaId) => ({ contextKey: mediaId, mediaId, sourceTrackKey: "track-ja",
  sourceVersion: "a".repeat(64), sourceLanguage: "ja", targetLanguage: "zh-Hans" });
const identityOf = (value) => ({ providerId: value.id, model: value.model, modelParametersKey: parameterKey(value) });
const flush = async () => { for (let round = 0; round < 6; round++) await new Promise((resolve) => setImmediate(resolve)); };
const waitUntil = (check, label) => waitForCondition(check, `等待超时：${label}`);

function slots() {
  const listeners = new Set();
  return {
    addListener: (fn) => listeners.add(fn),
    removeListener: (fn) => listeners.delete(fn),
    emit: (event) => { for (const fn of [...listeners]) fn(event); },
  };
}

/** 内存运行时消息：worker 消失时不会派发断开，与 e2e 管线一致。 */
function portPair(clock) {
  const contentSide = slots(), backgroundSide = slots(), backgroundGone = slots();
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
    contentPort: Object.assign(contentPort, { openBlockId: "" }),
    backgroundPort: {
      postMessage(message) { contentSide.emit({ type: "BILAYER_TRANSLATION_BLOCK_EVENT", message: structuredClone(message) }); },
      disconnect() { closed = true; },
      onMessage: backgroundSide,
      onDisconnect: backgroundGone,
    },
    killWorker() { closed = true; backgroundGone.emit(); },
  };
}

const sse = (lines) => blockStream(lines);

/** 单个 tab 的 content + background 组合；两个 tab 各自持有容量，但共用同一 provider 配置快照。 */
function harness({ name, responses = [], readProvider = () => structuredClone(provider) } = {}) {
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
  const ports = [], requests = [], attempts = [], records = [], prompts = [], stale = [], accepted = [];
  let queueGate = null;
  const model = modules.model.createTranslationRenderModel();
  const capacity = modules.capacity.createTranslationDispatchCapacity();
  const cache = modules.commit.createTranslationCacheCommit();
  const deps = {
    readSettings: async () => ({ provider: readProvider(), aiStyleGuide: "" }),
    resolveContext: async (block) => ({ mediaId: block.mediaId, sourceTrackKey: block.sourceTrackKey, sourceVersion: block.sourceVersion, subtitleRange: null }),
    transport: {
      async request(endpoint, method, snapshot, options) {
        attempts.push({ name, endpoint, method, snapshot });
        // 座位/传输队列：排到之后才做执行器的末次身份复核与派发。
        if (queueGate) await queueGate;
        await options.beforeDispatch?.();
        options.onDispatch?.();
        const sent = { name, endpoint, body: options.body, credential: snapshot?.credential, headers: snapshot?.headers };
        requests.push(sent);
        const next = responses.shift() ?? [];
        const resolved = typeof next === "function" ? next() : next;
        if (resolved instanceof Response) return resolved;
        if (Array.isArray(resolved)) return sse(resolved);
        return sse([]);
      },
    },
    cache,
    records: {
      async start() { return { id: records.length + 1, generation: 0, capturesRaw: () => false }; },
      async finish(_handle, record) { records.push(record); },
    },
    clock: { now: () => now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
  };
  const scheduler = modules.scheduler.createTranslationPrefetchScheduler({
    capacity,
    clock,
    openPort: () => {
      const created = portPair(clock);
      ports.push(created);
      void modules.executor.createTranslationBlockExecutor(deps).runBlockPort(created.backgroundPort);
      return created.contentPort;
    },
    getAccepted: (_identity, id) => model.secondLine(id) || undefined,
    onAccepted: (id, text) => { accepted.push({ name, id, text }); model.accept(`${name}#0`, id, text); },
    onPrompt: (prompt) => prompts.push({ name, prompt }),
    onStaleEvent: (event) => stale.push({ name, event }),
  });
  const start = (next) => {
    model.setContext(`${name}#0`);
    scheduler.updateContext({ ...next, identity: identityOf(provider) }, []);
    scheduler.updatePlaybackHead(38);
    scheduler.updateContext({ ...next, identity: identityOf(provider) }, timeline);
  };
  return {
    name, scheduler, model, capacity, requests, attempts, records, prompts, stale, accepted, ports,
    advance, clock, start,
    setQueueGate(gate) { queueGate = gate; },
  };
}

test("a 429 window pauses only the limited tab while the same provider keeps the other tab at its watermark pace", async () => {
  const limited = harness({ name: "limited", responses: [
    () => new Response("busy", { status: 429, headers: { "Retry-After": "5" } }),
    allLines,
  ] });
  const healthy = harness({ name: "healthy", responses: [allLines] });
  limited.start(contextOf("netflix:42"));
  healthy.start(contextOf("netflix:43"));

  await waitUntil(() => limited.requests.length === 1 && healthy.requests.length === 1, "两 tab 首块未派发");
  assert.equal(limited.requests[0].name, "limited");
  assert.equal(healthy.requests[0].name, "healthy");
  await waitUntil(() => limited.scheduler.getState().phase === "RateLimited", "429 未进入限流窗口");
  const until = limited.scheduler.getState().retryAt;
  assert.equal(until - limited.clock.now(), 5000, "Retry-After 5 秒未被采纳");

  await waitUntil(() => healthy.accepted.length === 3, "健康 tab 未完成本水位");
  await healthy.advance(5000);
  assert.equal(healthy.requests.length, 1, "健康 tab 已填满水位，不应形成请求风暴");
  assert.equal(healthy.prompts.length, 0, "健康 tab 不得继承另一 tab 的限流提示");

  await limited.advance(4999);
  assert.equal(limited.requests.length, 1, "限流窗口内不得派发");
  assert.equal(limited.scheduler.getState().phase, "RateLimited");
  await limited.advance(1);
  await waitUntil(() => limited.requests.length === 2, "窗口结束后未恢复派发");
  await waitUntil(() => limited.accepted.length === 3, "限流恢复后缺口未补齐");
  assert.deepEqual(limited.accepted.map(({ id }) => id), ["cue-a", "cue-b", "cue-c"]);
  assert.equal(limited.requests[1].name, "limited");
  assert.deepEqual(JSON.parse(limited.requests[1].body).messages[1].content.includes("最初の台詞です。"), true);
  assert.equal(healthy.requests.length, 1, "限流 tab 的恢复不得影响健康 tab 的已接受水位");
});

test("compatibility fallbacks and repair stay within the physical request budget across one cooldown retry", async () => {
  const rejectUsage = () => new Response("Unrecognized request argument: stream_options is unsupported", { status: 400 });
  const rejectStreaming = () => new Response("stream unsupported", { status: 422 });
  const nonStream = (content) => () => Response.json({ choices: [{ message: { content } }] });
  const h = harness({
    name: "budget",
    readProvider: () => ({ ...provider, streamMode: "auto" }),
    responses: [
      rejectUsage, rejectStreaming, nonStream("cue-a\t第一句"), nonStream(""),
      rejectUsage, rejectStreaming, nonStream(""), nonStream(""),
    ],
  });
  try {
    h.start(contextOf("netflix:44"));
    await waitUntil(() => h.records.length === 1, "initial block and repair did not finish");
    assert.equal(h.scheduler.getState().phase, "Cooling");
    await h.advance(29999);
    assert.equal(h.requests.length, 4);
    await h.advance(1);
    await waitUntil(() => h.records.length === 2, "cooled retry and repair did not finish");
    await h.advance(60000);

    const all = ["cue-a", "cue-b", "cue-c"];
    const gaps = ["cue-b", "cue-c"];
    const plan = (ids) => [
      { stream: true, usage: true, ids, repair: false },
      { stream: true, usage: false, ids, repair: false },
      { stream: undefined, usage: false, ids, repair: false },
      { stream: undefined, usage: false, ids: gaps, repair: true },
    ];
    const sent = h.requests.map(({ body }) => {
      const request = JSON.parse(body);
      const payload = JSON.parse(request.messages[1].content);
      return { stream: request.stream, usage: "stream_options" in request,
        ids: payload.items.map(({ id }) => id), repair: "acceptedTranslations" in payload };
    });
    assert.deepEqual(sent, [...plan(all), ...plan(gaps)]);
    assert.deepEqual(h.records.map(({ repair, upstreamAttempts }) => [repair.attempts, upstreamAttempts.length]), [[1, 4], [1, 4]]);
  } finally {
    h.scheduler.dispose();
  }
});

test("cancelling or slicing a queued plan after a seek dispatches no old request", async () => {
  const h = harness({ name: "seek", responses: [allLines] });
  // 翻译容量被占用：计划停在 Opening，尚未开端口，更未发请求。
  const held = await h.capacity.acquire("translation", () => true);
  h.scheduler.updateContext({ ...contextOf("netflix:42"), identity: identityOf(provider) }, []);
  h.scheduler.updatePlaybackHead(38);
  h.scheduler.updateContext({ ...contextOf("netflix:42"), identity: identityOf(provider) }, timeline);
  await flush();
  assert.equal(h.ports.length, 0);
  assert.equal(h.requests.length, 0);

  // 切片把播放头移出时间线：旧计划作废，排队等待者不得在拿到容量后补发。
  h.scheduler.seek(999);
  held.release();
  await h.advance(1000);
  assert.equal(h.ports.length, 0, "作废计划不得开端口");
  assert.equal(h.requests.length, 0, "作废计划不得发物理请求");
  assert.equal(h.scheduler.getState().phase, "Full");

  // 回到缺口仍能正常派发：上面的零请求不是永久卡死。
  h.scheduler.seek(38);
  await waitUntil(() => h.requests.length === 1, "回到缺口后未恢复派发");
  assert.equal(h.ports.length, 1);
});

test("changing the service model while a block is queued fails before any old-snapshot request", async () => {
  let releaseQueue;
  const gate = new Promise((resolve) => { releaseQueue = resolve; });
  let current = structuredClone(provider);
  const h = harness({ name: "queued", readProvider: () => structuredClone(current) });
  h.setQueueGate(gate);
  h.start(contextOf("netflix:42"));
  await waitUntil(() => h.attempts.length === 1, "块未进入传输队列");
  assert.equal(h.requests.length, 0, "排队中不得有物理请求");

  current = { ...current, model: "rotated-model" };
  releaseQueue();
  await waitUntil(() => h.ports[0] && h.scheduler.getState().phase !== "InFlight", "旧快照未收口");
  assert.equal(h.requests.length, 0, "模型变化后旧快照零派发");
  await waitUntil(() => h.records.length === 1, "块诊断未落盘");
  assert.equal(h.records[0].outcome, "failed");
  assert.equal(h.records[0].reason, "context_changed");
  assert.equal(h.records[0].classification, "transient");
});

// BIL-007：排队期间轮换凭证或头值后，末次复核必须拒绝旧快照，不得发出任何物理请求。
test("rotating the credential while queued dispatches no old-snapshot request", async () => {
  let releaseQueue;
  const gate = new Promise((resolve) => { releaseQueue = resolve; });
  let current = structuredClone(provider);
  const h = harness({ name: "credential", responses: [allLines], readProvider: () => structuredClone(current) });
  h.setQueueGate(gate);
  h.start(contextOf("netflix:42"));
  await waitUntil(() => h.attempts.length === 1, "块未进入传输队列");
  assert.equal(h.requests.length, 0, "排队中不得有物理请求");
  current = { ...current, credential: "rotated-secret" };
  releaseQueue();
  await waitUntil(() => h.ports[0] && h.scheduler.getState().phase !== "InFlight", "旧快照未收口");
  assert.equal(h.requests.length, 0, "凭证变化后旧快照零派发");
  await waitUntil(() => h.records.length === 1, "块诊断未落盘");
  assert.equal(h.records[0].outcome, "failed");
  assert.equal(h.records[0].reason, "context_changed");
  assert.equal(h.records[0].classification, "transient");
  assert.equal(h.records[0].stage, "before_dispatch");
  assert.equal(JSON.stringify(h.records[0]).includes("rotated-secret"), false, "诊断不得泄漏轮换后的凭证");
});

test("changing a custom header while queued dispatches no old-snapshot request", async () => {
  let releaseQueue;
  const gate = new Promise((resolve) => { releaseQueue = resolve; });
  let current = structuredClone(provider);
  const h = harness({ name: "header", responses: [allLines], readProvider: () => structuredClone(current) });
  h.setQueueGate(gate);
  h.start(contextOf("netflix:42"));
  await waitUntil(() => h.attempts.length === 1, "块未进入传输队列");
  assert.equal(h.attempts[0].snapshot.headers[0].value, "synthetic-header");
  current = { ...current, headers: [{ name: "X-Trace", value: "rotated-header" }] };
  releaseQueue();
  await waitUntil(() => h.ports[0] && h.scheduler.getState().phase !== "InFlight", "旧快照未收口");
  assert.equal(h.requests.length, 0, "头值变化后旧快照零派发");
  await waitUntil(() => h.records.length === 1, "块诊断未落盘");
  assert.equal(h.records[0].reason, "context_changed");
  assert.equal(h.records[0].classification, "transient");
  assert.equal(h.records[0].stage, "before_dispatch");
  assert.equal(JSON.stringify(h.records[0]).includes("rotated-header"), false, "诊断不得泄漏轮换后的头值");
});
