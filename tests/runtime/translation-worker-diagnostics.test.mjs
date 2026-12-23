import { test } from "vitest";
import assert from "node:assert/strict";
import {
  sender,
  settingsSender,
  createWorker,
  blockStream,
} from "./helpers/translationWorkerHarness.mjs";

const flushUntil = async (check, label) => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${label}`);
};

test("one block writes a raw record only the settings sender can read, and content never sees secrets", async () => {
  const worker = createWorker(async () => blockStream(["0\t你好", "garbage"]), { aiCacheMode: "local" });
  await worker({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: true }, settingsSender);
  const port = worker.connectBlock();
  port.open({ items: [{ id: "0", text: "Hello" }, { id: "1", text: "World" }], expectedIds: ["0", "1"] });
  await flushUntil(() => port.messages.some((value) => value?.type === "block.completed"), "block completed");
  // content 只看到逐行接受与完成摘要；修复准备与派发另有非终态心跳。
  assert.deepEqual(
    port.messages.filter((value) => value.type !== "block.activity").map((value) => value.type),
    ["block.accepted", "block.completed"],
  );
  assert.ok(port.messages.some((value) => value.type === "block.activity"), "修复阶段应发出心跳");
  assert.equal(JSON.stringify(port.messages).includes("private-key"), false);
  assert.equal(JSON.stringify(port.messages).includes("X-Private"), false);

  const page = await worker({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS", filter: "all", limit: 20 }, settingsSender);
  assert.equal(page.counts.all, 1);
  const detail = (await worker({ type: "BILAYER_GET_RAW_DIAGNOSTIC", id: page.records[0].id, generation: page.generation }, settingsSender)).record;
  assert.equal(detail.request.kind, "translation_block");
  const block = detail.response.block;
  assert.equal(block.blockId, "block-1");
  assert.deepEqual(structuredClone(block.accepted), [{ id: "0", text: "你好" }]);
  assert.equal(detail.mediaId, "netflix:42");
  assert.equal(detail.sourceLanguage, "en");
  assert.equal(detail.targetLanguage, "zh-Hans");
  assert.deepEqual(structuredClone(block.acceptedIds), ["0"]);
  assert.deepEqual(structuredClone(block.missingIds), ["1"]);
  assert.equal(block.requests[0].credential, "private-key");
  assert.equal(block.requests[0].body.includes("Hello"), true);
  assert.equal(block.responses[0].body.length > 0, true);
  // 修复请求重发同一批行：已接受 id 记 duplicate_id，解释行进入归一丢弃计数。
  assert.deepEqual(structuredClone(block.counts), { malformed: 0, unknown_id: 0, duplicate_id: 1, empty: 0, untranslated: 0,
    expected: 2, accepted: 1, missing: 1 });
  assert.equal(block.normalizedDropped, 2);
  assert.equal(block.repair.attempts, 1);
  assert.equal(detail.validated, false);
  assert.equal((await worker({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS", filter: "all", limit: 20 }, sender)).ok, false);
  assert.equal((await worker({ type: "BILAYER_CLEAR_RAW_DIAGNOSTICS" }, settingsSender)).ok, true);
  assert.equal((await worker({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS", filter: "all", limit: 20 }, settingsSender)).records.length, 0);
});

test("live translation preview stays out of storage and both export modes", async () => {
  const sourceText = "LIVE_PREVIEW_SOURCE_ONLY";
  const translatedText = "LIVE_PREVIEW_TRANSLATION_ONLY";
  const liveTranslationPreview = [{ key: "live-only", timeMs: 500, sourceText, translatedText, status: "ready" }];
  const storage = {};
  const worker = createWorker(async () => blockStream(["0\t你好"]), {}, true, storage, {}, {
    onTabMessage(_tabId, request) {
      if (request.type === "BILAYER_GET_STATE" && request.includeLivePreview === true) return { liveTranslationPreview };
      return null;
    },
  });
  assert.equal((await worker.asSettings({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: true })).ok, true);
  const port = worker.connectBlock();
  port.open();
  await flushUntil(() => worker.broadcasts.some((entry) => entry.change.kind === "finish"), "diagnostic committed");

  const state = await worker.asSettings({
    type: "BILAYER_SETTINGS_GET_TAB_STATE", tabId: worker.blockSender.tab.id, includeLivePreview: true,
  });
  assert.deepEqual(structuredClone(state.state.liveTranslationPreview), liveTranslationPreview);

  for (const mode of ["shareable", "raw"]) {
    const reply = await worker.asSettings({
      type: "BILAYER_EXPORT_RAW_DIAGNOSTICS", clientId: `preview-${mode}`, mode, filter: "all", search: "",
    });
    assert.equal(reply.ok, true);
    assert.equal(reply.nextCursor, null);
    const report = JSON.parse(reply.chunk);
    assert.equal(report.exportMode, mode);
    assert.equal(report.records.length, 1);
    for (const sentinel of ["liveTranslationPreview", sourceText, translatedText]) {
      assert.equal(reply.chunk.includes(sentinel), false);
    }
  }

  const database = worker.idbSnapshot();
  assert.ok(database);
  const persisted = JSON.stringify({ database, storage });
  for (const sentinel of ["liveTranslationPreview", sourceText, translatedText]) {
    assert.equal(persisted.includes(sentinel), false);
  }
});

for (const explicit of [false, true]) {
  test(`${explicit ? "disabled" : "unset"} raw capture keeps translation diagnostics and shareable counts`, async () => {
    const worker = createWorker(async () => blockStream(["0\t你好"]));
    if (explicit) await worker.asSettings({ type: "BILAYER_SET_RAW_DIAGNOSTICS", enabled: false });
    const port = worker.connectBlock();
    port.open();
    await flushUntil(() => worker.broadcasts.some((entry) => entry.change.kind === "finish"), "diagnostic committed");
    assert.equal(port.accepted().length, 1);
    const page = await worker.asSettings({ type: "BILAYER_QUERY_RAW_DIAGNOSTICS" });
    assert.equal(page.enabled, false);
    assert.equal(page.preferenceKnown, true);
    assert.equal(page.records.length, 1);
    const [summary] = page.records;
    assert.equal(summary.state, "normal");
    assert.equal(summary.task, "translation");
    assert.equal(summary.httpStatus, 200);
    assert.equal(summary.expectedCount, 1);
    assert.equal(summary.acceptedCount, 1);
    assert.equal(summary.usage.calls, 1);
    assert.equal(page.nextExpiryAt, summary.at + 7 * 24 * 60 * 60 * 1000);
    const detail = (await worker.asSettings({ type: "BILAYER_GET_RAW_DIAGNOSTIC", id: summary.id, generation: page.generation })).record;
    assert.equal(detail.request.kind, "translation_block");
    assert.equal(detail.request.body, undefined);
    assert.equal(detail.response, null);
    const exported = await worker.asSettings({ type: "BILAYER_EXPORT_RAW_DIAGNOSTICS", clientId: "t1", filter: "all", search: "" });
    assert.equal(exported.ok, true);
    const [shared] = JSON.parse(exported.chunk).records;
    assert.equal(shared.stats.cueCount, 1);
    assert.equal(shared.stats.acceptedCount, 1);
    assert.equal(shared.protocol, "chat_completions");
    assert.equal(exported.chunk.includes("你好"), false);
  });
}
