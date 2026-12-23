import { test, vi } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph, prepareModuleGraph } from "./helpers/esm-test-loader.mjs";
import { createIndexedDBHarness } from "./helpers/indexeddb-harness.mjs";
import {
  createWorker,
  annotationSender,
  annotationResponse,
  providerResponse,
  testProvider,
} from "./helpers/translationWorkerHarness.mjs";

const capacityGraph = await prepareModuleGraph({
  modules: { capacity: new URL("../../extension/src/content/translation_dispatch_capacity.ts", import.meta.url) },
});
const schedulerGraph = await prepareModuleGraph({
  modules: { scheduler: new URL("../../extension/src/content/japaneseAnnotationScheduler.ts", import.meta.url) },
});
const flush = async () => {
  for (let round = 0; round < 2; round++) await new Promise((resolve) => setImmediate(resolve));
};

function createClock(initial) {
  let now = initial;
  class Clock extends Date {
    static now() { return now; }
  }
  return { Clock, get now() { return now; }, set(next) { now = next; } };
}

/** 调度器注入的时钟与定时器：只触发调用方指定的冷却期限，避免等待真实 30 秒。 */
function createTimers() {
  const timers = new Map();
  let sequence = 0;
  return {
    setTimeout(callback, delay) { const id = ++sequence; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    get noop() {},
    fire(delay) {
      for (const [id, timer] of [...timers]) {
        if (timer.delay !== delay) continue;
        timers.delete(id);
        timer.callback();
      }
    },
  };
}

const annotationStored = () => ({
  enabled: true,
  aiJapaneseRuby: true,
  aiProviderId: testProvider.id,
  providers: [testProvider],
});

/** 调度器 + 真实后台的共用装置；worker 可从外部替换以模拟实例重建。 */
function createScenario({ clock, timers, fetcher, idb = createIndexedDBHarness(), stored = annotationStored() }) {
  const store = { ...stored };
  const { createJapaneseAnnotationScheduler } = schedulerGraph
    .run({ Date: clock.Clock, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout }).modules.scheduler;
  const capacity = capacityGraph.run().modules.capacity.createTranslationDispatchCapacity();
  const scenario = { store, idb, capacity, prepares: [], dispatches: [], cancels: [] };
  scenario.worker = createWorker(fetcher, stored, true, store, {}, { Date: clock.Clock }, idb);
  scenario.rebuild = () => {
    scenario.worker = createWorker(fetcher, stored, true, store, {}, { Date: clock.Clock }, idb);
    return scenario.worker;
  };
  const sender = annotationSender(4261);
  scenario.sender = sender;
  scenario.scheduler = createJapaneseAnnotationScheduler({
    capacity,
    async prepare(message) { const response = await scenario.worker(message, sender); scenario.prepares.push(response); return response; },
    async dispatch(message) {
      const response = await scenario.worker(message, sender);
      scenario.dispatches.push({ nonce: message.nonce, errorCode: response?.errorCode, requestCount: response?.requestCount, ok: response?.ok });
      return response;
    },
    async cancel(message) { scenario.cancels.push(message); return scenario.worker(message, sender); },
  });
  return scenario;
}

const base = { enabled: true, visible: true, identity: "netflix:42:ja", contextKey: "netflix:42", rows: [{ key: "cue", body: "生物" }] };

test("a rebuilt background refuses the dead nonce and the scheduler re-prepares with exactly one paid request", async () => {
  const clock = createClock(1_800_000_000_000);
  const timers = createTimers();
  const http = [];
  const fetcher = async (_url, options) => {
    const parsed = JSON.parse(options.body);
    http.push(parsed);
    return providerResponse(annotationResponse(parsed, () => "せいぶつ"));
  };
  const s = createScenario({ clock, timers, fetcher });
  try {
    // 翻译优先：注音完成 prepare 后必须停在共享容量等待中，直到实例重建之后才拿到租约。
    s.capacity.setTranslationDemand(true);
    const held = await s.capacity.acquire("translation", () => true);
    s.scheduler.update(base);
    await vi.waitFor(() => assert.equal(s.prepares.length, 1), "注音 prepare 未完成");
    const deadNonce = s.prepares[0].dispatches[0].nonce;
    assert.equal(s.prepares[0].dispatches[0].expiresAt - clock.now, 30_000);
    assert.equal(http.length, 0, "prepare 本身不产生物理 provider 请求");

    s.rebuild();
    s.capacity.setTranslationDemand(false);
    held.release();
    await vi.waitFor(() => assert.equal(s.dispatches.length, 1), "旧 nonce 未在重建后的实例上派发");
    assert.equal(s.dispatches[0].nonce, deadNonce);
    assert.equal(s.dispatches[0].ok, false);
    assert.equal(s.dispatches[0].requestCount, 0, "死亡 nonce 不得产生付费请求");
    assert.equal(s.dispatches[0].errorCode, "configuration");
    assert.equal(http.length, 0, "旧 nonce 零物理请求");

    // BIL-002 语义：未发生付费的 nonce 拒绝是瞬态，不是永久配置失败；冷却后重新 prepare。
    clock.set(clock.now + 30_000);
    timers.fire(30_000);
    await vi.waitFor(() => assert.equal(http.length, 1), "后台重建后注音未重新 prepare 并恢复");
    assert.equal(s.prepares.length, 2);
    assert.notEqual(s.prepares[1].dispatches[0].nonce, deadNonce, "恢复必须使用新 nonce");
    assert.equal(s.dispatches.length, 2);
    assert.equal(s.dispatches[1].ok, true);
    assert.equal(s.dispatches[1].requestCount, 1);
    const [line] = s.scheduler.decorate([{ text: "生物" }], () => "cue");
    assert.equal(line.annotations?.[0]?.reading, "せいぶつ");
    assert.equal(s.scheduler.status().failed, 0);

    clock.set(clock.now + 30_000);
    timers.fire(30_000);
    await flush();
    assert.equal(http.length, 1, "成功恢复后不得继续重试");
    assert.equal(s.prepares.length, 2);
  } finally {
    s.scheduler.clear();
    s.capacity.dispose();
  }
});

test("an expired nonce is refused without a paid request and a fresh prepare still annotates", async () => {
  const clock = createClock(1_800_000_000_000);
  const timers = createTimers();
  const http = [];
  const fetcher = async (_url, options) => {
    const parsed = JSON.parse(options.body);
    http.push(parsed);
    return providerResponse(annotationResponse(parsed, () => "せいぶつ"));
  };
  const s = createScenario({ clock, timers, fetcher });
  const prepared = await s.worker({
    type: "BILAYER_PREPARE_JA_ANNOTATION", contextKey: "netflix:42", contextCount: 0,
    contextBefore: [], contextAfter: [], items: [{ id: "line", bodyVersion: "body-v1", body: "生物" }],
  }, s.sender);
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  const dispatch = () => s.worker({ type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: prepared.dispatches[0].nonce }, s.sender);

  clock.set(prepared.dispatches[0].expiresAt);
  const expired = await dispatch();
  assert.equal(expired.ok, false);
  assert.equal(expired.requestCount, 0);
  assert.equal(http.length, 0, "过期 nonce 不得发出物理请求");

  const again = await s.worker({
    type: "BILAYER_PREPARE_JA_ANNOTATION", contextKey: "netflix:42", contextCount: 0,
    contextBefore: [], contextAfter: [], items: [{ id: "line", bodyVersion: "body-v1", body: "生物" }],
  }, s.sender);
  assert.equal(again.ok, true, "过期不是该正文永久不可注音");
  const dispatched = await s.worker({ type: "BILAYER_DISPATCH_JA_ANNOTATION", contextKey: "netflix:42", nonce: again.dispatches[0].nonce }, s.sender);
  assert.equal(dispatched.ok, true, JSON.stringify(dispatched));
  assert.equal(dispatched.requestCount, 1);
  assert.equal(http.length, 1);
  assert.equal(dispatched.items[0].selections.length, 1);
});

test("a real 401 fences the row permanently without a second paid request", async () => {
  const clock = createClock(1_800_000_000_000);
  const timers = createTimers();
  const http = [];
  const fetcher = async () => { http.push(1); return new Response("unauthorized", { status: 401 }); };
  const s = createScenario({ clock, timers, fetcher });
  try {
    s.scheduler.update(base);
    await vi.waitFor(() => assert.equal(http.length, 1), "401 未派发");
    await vi.waitFor(() => assert.equal(s.scheduler.status().failed, 1), "401 未收口为失败");
    clock.set(clock.now + 30_000);
    timers.fire(30_000);
    s.scheduler.update(base);
    await flush();
    assert.equal(http.length, 1, "认证失败后不得重试");
    assert.equal(s.prepares.length, 1);
    assert.equal(s.scheduler.decorate([{ text: "生物" }], () => "cue")[0].annotations, undefined);
  } finally {
    s.scheduler.clear();
    s.capacity.dispose();
  }
});

test("a real 429 retries exactly once after the cooldown and then stops", async () => {
  const clock = createClock(1_800_000_000_000);
  const timers = createTimers();
  const http = [];
  const fetcher = async (_url, options) => {
    http.push(1);
    if (http.length === 1) return new Response("busy", { status: 429, headers: { "Retry-After": "1" } });
    return providerResponse(annotationResponse(JSON.parse(options.body), () => "せいぶつ"));
  };
  const s = createScenario({ clock, timers, fetcher });
  try {
    s.scheduler.update(base);
    await vi.waitFor(() => assert.equal(http.length, 1), "429 未派发");
    await vi.waitFor(() => assert.equal(s.scheduler.status().failed, 1), "429 未收口为瞬态失败");
    assert.equal(s.scheduler.decorate([{ text: "生物" }], () => "cue")[0].annotations, undefined);

    clock.set(clock.now + 30_000);
    timers.fire(30_000);
    await vi.waitFor(() => assert.equal(http.length, 2), "429 冷却后未重试一次");
    await vi.waitFor(() => {
      const [line] = s.scheduler.decorate([{ text: "生物" }], () => "cue");
      assert.equal(line.annotations?.[0]?.reading, "せいぶつ");
    }, "重试成功后注音未出现");

    clock.set(clock.now + 30_000);
    timers.fire(30_000);
    await flush();
    assert.equal(http.length, 2, "瞬态重试预算只有一次");
    assert.equal(s.prepares.length, 2);
  } finally {
    s.scheduler.clear();
    s.capacity.dispose();
  }
});

test("a model abstention is a permanent row verdict with no paid retry", async () => {
  const clock = createClock(1_800_000_000_000);
  const timers = createTimers();
  const http = [];
  const fetcher = async (_url, options) => {
    http.push(1);
    return providerResponse(annotationResponse(JSON.parse(options.body), () => undefined));
  };
  const s = createScenario({ clock, timers, fetcher });
  try {
    s.scheduler.update(base);
    await vi.waitFor(() => assert.equal(http.length, 1), "弃答派发未发生");
    await vi.waitFor(() => assert.equal(s.scheduler.status().failed, 1), "弃答未收口");
    clock.set(clock.now + 30_000);
    timers.fire(30_000);
    s.scheduler.update(base);
    await flush();
    assert.equal(http.length, 1, "合法弃答不得自动重派");
    assert.equal(s.scheduler.decorate([{ text: "生物" }], () => "cue")[0].annotations, undefined);
  } finally {
    s.scheduler.clear();
    s.capacity.dispose();
  }
});
