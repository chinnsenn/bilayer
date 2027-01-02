import { test } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));

const graph = await loadModuleGraph({
  modules: { guidance: new URL("../../extension/src/background/guidance_service.ts", import.meta.url) },
  globals: { crypto: globalThis.crypto },
});

function environment({ failGet = false, failSet = false, stored = {} } = {}) {
  const store = structuredClone(stored);
  const runtime = {
    runtime: { lastError: null },
    storage: {
      local: {
        get(defaults, callback) {
          if (failGet) {
            runtime.runtime.lastError = { message: "storage read failed" };
            callback(defaults);
            runtime.runtime.lastError = null;
            return;
          }
          callback({ ...defaults, ...store });
        },
        set(data, callback) {
          if (failSet) {
            runtime.runtime.lastError = { message: "quota exceeded" };
            callback?.();
            runtime.runtime.lastError = null;
            return;
          }
          Object.assign(store, structuredClone(data));
          callback?.();
        }
      }
    }
  };
  return { runtime, store, service: graph.modules.guidance.createGuidanceService({ runtime }) };
}

test("guidance reads normalize unknown stored shapes instead of trusting storage", async () => {
  const { service } = environment({
    stored: { guidance: { entrySeen: "yes", settingsSeen: true, aiPromptCount: 7, aiPromptDismissed: 1 } }
  });
  assert.deepEqual(plain(await service.handle({ type: "BILAYER_READ_GUIDANCE" })), {
    ok: true,
    guidance: {
      entrySeen: false,
      settingsSeen: true,
      panelSeen: false,
      aiPromptCount: 0,
      aiPromptDismissed: false,
      aiCostAcknowledged: false,
      localCachePromptPending: false,
    }
  });
});

test("marks and dismissal are serialized and reported ok only after storage accepted them", async () => {
  const { service, store } = environment();
  const marks = ["entrySeen", "settingsSeen", "panelSeen", "aiCostAcknowledged"];
  const results = await Promise.all(marks.map((mark) => service.handle({ type: "BILAYER_MARK_GUIDANCE", mark })));
  assert.equal(results.every((result) => result.ok === true), true, "并发标记必须全部落地");
  assert.deepEqual(marks.map((mark) => store.guidance[mark]), [true, true, true, true]);
  assert.equal((await service.handle({ type: "BILAYER_DISMISS_AI_PROMPT" })).ok, true);
  assert.equal(store.guidance.aiPromptDismissed, true);
});

test("unknown marks and unknown message types are rejected without touching storage", async () => {
  const { service, store } = environment();
  assert.deepEqual(plain(await service.handle({ type: "BILAYER_MARK_GUIDANCE", mark: "unknownSeen" })),
    { ok: false, errorCode: "configuration" });
  assert.deepEqual(plain(await service.handle({ type: "BILAYER_MARK_GUIDANCE" })), { ok: false, errorCode: "configuration" });
  assert.deepEqual(plain(await service.handle({ type: "BILAYER_OTHER" })), { ok: false, errorCode: "configuration" });
  assert.deepEqual(store, {}, "被拒绝的消息不得写入任何键");
});

test("a failed save rejects the response instead of claiming the mark or the AI prompt count", async () => {
  const { service } = environment({ failSet: true });
  await assert.rejects(service.handle({ type: "BILAYER_MARK_GUIDANCE", mark: "panelSeen" }), /storage_unavailable/);
  await assert.rejects(service.handle({ type: "BILAYER_DISMISS_AI_PROMPT" }), /storage_unavailable/);
  await assert.rejects(service.handle({
    type: "BILAYER_CLAIM_AI_PROMPT",
    context: { eligiblePlayback: true, hasHumanSubtitleInMyLanguage: false, providerConnected: false, shownThisPlayback: false }
  }), /storage_unavailable/);
});

test("a failed read rejects every operation and leaves no partial write", async () => {
  const { service, store } = environment({ failGet: true, stored: { guidance: { panelSeen: true } } });
  await assert.rejects(service.handle({ type: "BILAYER_READ_GUIDANCE" }), /storage_unavailable/);
  await assert.rejects(service.handle({ type: "BILAYER_MARK_GUIDANCE", mark: "entrySeen" }), /storage_unavailable/);
  assert.deepEqual(store, { guidance: { panelSeen: true } });
});

test("AI prompt claims stop at three and respect eligibility facts", async () => {
  const { service } = environment();
  const context = { eligiblePlayback: true, hasHumanSubtitleInMyLanguage: false, providerConnected: false, shownThisPlayback: false };
  const allowed = [];
  for (let index = 0; index < 4; index++) {
    const grant = await service.handle({ type: "BILAYER_CLAIM_AI_PROMPT", context });
    allowed.push(grant.allowed);
    if (grant.allowed) await service.handle({ type: "BILAYER_RECORD_AI_PROMPT_EXPOSURE", reservationId: grant.reservation.id });
  }
  assert.deepEqual(allowed, [true, true, true, false]);
  assert.equal((await service.handle({ type: "BILAYER_READ_GUIDANCE" })).guidance.aiPromptCount, 3);
  for (const fact of ["eligiblePlayback", "hasHumanSubtitleInMyLanguage", "providerConnected", "shownThisPlayback"]) {
    const blocked = { ...context, [fact]: fact === "eligiblePlayback" ? false : true };
    assert.equal((await service.handle({ type: "BILAYER_CLAIM_AI_PROMPT", context: blocked })).allowed, false, fact);
  }
});

test("a dismissed prompt never claims again even below the count limit", async () => {
  const { service } = environment();
  await service.handle({ type: "BILAYER_DISMISS_AI_PROMPT" });
  const context = { eligiblePlayback: true, hasHumanSubtitleInMyLanguage: false, providerConnected: false, shownThisPlayback: false };
  assert.equal((await service.handle({ type: "BILAYER_CLAIM_AI_PROMPT", context })).allowed, false);
  assert.equal((await service.handle({ type: "BILAYER_READ_GUIDANCE" })).guidance.aiPromptCount, 0);
});

test("concurrent claims never exceed the three-prompt budget", async () => {
  const { service, store } = environment();
  const context = { eligiblePlayback: true, hasHumanSubtitleInMyLanguage: false, providerConnected: false, shownThisPlayback: false };
  const tabs = [1, 2, 3, 4, 5].map((id) => ({ tab: { id } }));
  const results = await Promise.all(tabs.map((tab) => service.handle({ type: "BILAYER_CLAIM_AI_PROMPT", context }, tab)));
  assert.equal(results.filter((result) => result.allowed === true).length, 3, "串行链保证并发领取只放行 3 次");
  assert.equal((await service.handle({ type: "BILAYER_READ_GUIDANCE" })).guidance.aiPromptCount, 0);
  await Promise.all(results.flatMap((grant, index) => grant.allowed ? [service.handle({
    type: "BILAYER_RECORD_AI_PROMPT_EXPOSURE", reservationId: grant.reservation.id,
  }, tabs[index])] : []));
  assert.equal(store.guidance.aiPromptCount, 3);
});

test("a mark racing a claim preserves both facts", async () => {
  const { service, store } = environment();
  const context = { eligiblePlayback: true, hasHumanSubtitleInMyLanguage: false, providerConnected: false, shownThisPlayback: false };
  const [mark, claim] = await Promise.all([
    service.handle({ type: "BILAYER_MARK_GUIDANCE", mark: "entrySeen" }),
    service.handle({ type: "BILAYER_CLAIM_AI_PROMPT", context }),
  ]);
  assert.equal(mark.ok, true);
  assert.equal(claim.allowed, true);
  const receipt = { type: "BILAYER_RECORD_AI_PROMPT_EXPOSURE", reservationId: claim.reservation.id };
  await Promise.all([service.handle(receipt), service.handle({ type: "BILAYER_MARK_GUIDANCE", mark: "panelSeen" })]);
  assert.equal(store.guidance.panelSeen, true);
  assert.deepEqual({ entrySeen: store.guidance.entrySeen, aiPromptCount: store.guidance.aiPromptCount },
    { entrySeen: true, aiPromptCount: 1 }, "读改写串行，后写不得覆盖前写");
});

test("malformed claim context is rejected outright and never spends a prompt", async () => {
  const { service, store } = environment();
  const eligible = { eligiblePlayback: true, hasHumanSubtitleInMyLanguage: false, providerConnected: false, shownThisPlayback: false };
  const malformed = [
    undefined,
    null,
    "eligible",
    [],
    {},
    { hasHumanSubtitleInMyLanguage: false, providerConnected: false, shownThisPlayback: false },
    { ...eligible, hasHumanSubtitleInMyLanguage: undefined },
    { ...eligible, hasHumanSubtitleInMyLanguage: "false" },
    { ...eligible, providerConnected: 0 },
    { ...eligible, shownThisPlayback: null },
    { ...eligible, eligiblePlayback: 1 },
  ];
  for (const context of malformed) {
    assert.deepEqual(plain(await service.handle({ type: "BILAYER_CLAIM_AI_PROMPT", context })),
      { ok: false, errorCode: "configuration" }, JSON.stringify(context));
  }
  assert.deepEqual(store, {}, "非法 context 不得写入任何键，也不得计数");
  const grant = await service.handle({ type: "BILAYER_CLAIM_AI_PROMPT", context: eligible });
  assert.equal(grant.allowed, true, "四项齐全的合法 context 才领取");
  assert.equal((await service.handle({ type: "BILAYER_READ_GUIDANCE" })).guidance.aiPromptCount, 0);
  await service.handle({ type: "BILAYER_RECORD_AI_PROMPT_EXPOSURE", reservationId: grant.reservation.id });
  assert.equal(store.guidance.aiPromptCount, 1);
});
