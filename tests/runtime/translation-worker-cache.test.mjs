// [INPUT]: 依赖后台、播放页与 IndexedDB 模拟宿主。
// [OUTPUT]: 验证译文缓存隔离与回读。
// [POS]: 运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { afterEach, test } from "vitest";
import assert from "node:assert/strict";
import { sender, settingsSender, createWorker, connectBlock, blockStream, parameterKey } from "./helpers/translationWorkerHarness.mjs";
import { createIndexedDBHarness } from "./helpers/indexeddb-harness.mjs";
import { chinese, cues, disposeAll, english, flush, french, identity, page, waitFor } from "./helpers/contentHarness.mjs";
import { createSubtitleStore } from "../../extension/src/content/subtitleStore.ts";
import { DEFAULT_TRANSLATION_PROMPT } from "../../extension/src/settingsDefaults";
import { LINE_PROMPT_CONTRACT } from "../../extension/src/background/translation_line_contract";

afterEach(disposeAll);

const flushUntil = async (check, label) => {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${label}`);
};

const readRequest = (provider, overrides = {}) => ({
  type: "BILAYER_READ_TRANSLATION_CUES",
  contextKey: "netflix:42",
  mediaId: "netflix:42",
  sourceTrackKey: "en",
  sourceVersion: "a".repeat(64),
  sourceLanguage: "en",
  targetLanguage: "zh-Hans",
  cacheIdentity: { providerId: provider.id, model: provider.model, modelParametersKey: parameterKey(provider) },
  ...overrides,
});

test("accepted cues are read back only through the sender's own playback identity", async () => {
  const provider = { id: "openai", name: "OpenAI 官方", endpoint: "", model: "gpt-4o-mini", credential: "private-key" };
  const worker = createWorker(async () => blockStream(["0\t你好"]));
  const port = worker.connectBlock();
  port.open();
  await flushUntil(() => port.messages.some((value) => value?.type === "block.completed"), "block completed");

  const read = await worker(readRequest(provider));
  assert.deepEqual(JSON.parse(JSON.stringify(read)), { ok: true, rows: [{ id: "0", text: "你好" }] });
  assert.equal(JSON.stringify(read).includes("private-key"), false, "读取投影不含凭证");

  // 别的扩展、别的媒体、别的 provider 身份都拿不到这份正文。
  assert.equal((await worker(readRequest(provider), { id: "other-extension", tab: sender.tab })).errorCode, "configuration");
  assert.equal((await worker(readRequest(provider, { mediaId: "netflix:43" }))).errorCode, "configuration");
  assert.equal((await worker(readRequest(provider, { cacheIdentity: { ...readRequest(provider).cacheIdentity, model: "other" } }))).errorCode,
    "context_changed");
  assert.equal((await worker(readRequest(provider), settingsSender)).errorCode, "configuration", "设置页不读别人的播放投影");
});

test("clearing a media's cache empties its cue projection without touching other media", async () => {
  const provider = { id: "openai", name: "OpenAI 官方", endpoint: "", model: "gpt-4o-mini", credential: "private-key" };
  const worker = createWorker(async () => blockStream(["0\t你好"]));
  const port = worker.connectBlock();
  port.open();
  await flushUntil(() => port.messages.some((value) => value?.type === "block.completed"), "block completed");
  assert.equal((await worker(readRequest(provider))).rows.length, 1);

  const cleared = await worker.asSettings({ type: "BILAYER_CLEAR_TRANSLATION_CACHE", mediaId: "netflix:42" });
  assert.equal(cleared.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(await worker(readRequest(provider)))), { ok: true, rows: [] });
  const stats = await worker.asSettings({ type: "BILAYER_GET_TRANSLATION_CACHE_STATS", mediaId: "netflix:42" });
  assert.equal(stats.currentEpisodeSubtitleCount, 0);
});

test.each([
  ["chat_completions", "local"],
  ["chat_completions", "session"],
  ["responses", "local"],
  ["responses", "session"],
])("%s with %s cache preserves accepted cues and honors the context budget on initial and repair requests", async (apiKind, aiCacheMode) => {
  const isResponses = apiKind === "responses";
  const provider = { id: "openai", endpoint: "", model: "gpt-4o-mini", apiKind, streamMode: isResponses ? "never" : "auto", credential: "private-key" };
  const context = Array.from({ length: 4 }, (_, index) => ({ source: `Prior ${index}`, translation: `前文 ${index}` }));
  const payloads = [];
  const worker = createWorker(async (_url, { body }) => {
    const envelope = JSON.parse(body);
    const payload = JSON.parse(isResponses ? envelope.input : envelope.messages[1].content);
    payloads.push(payload);
    const lines = payload.items.slice(0, 2).map(({ id }) => `${id}\t译文 ${id}`);
    return isResponses ? Response.json({ output_text: lines.join("\n") }) : blockStream(lines);
  }, { aiCacheMode, providers: [provider] });
  const expectedRows = [];
  const readRows = async () => structuredClone((await worker(readRequest(provider))).rows);
  const scenarios = [
    { count: 4, supplied: context, expected: context, repairContext: 0 },
    { count: 2, supplied: context, expected: context.slice(2), repairContext: 0 },
    { count: 0, supplied: context, expected: [], repairContext: 0 },
    { count: 2, supplied: context.slice(3), expected: context.slice(3), repairContext: 1 },
  ];
  for (const [index, { count, supplied, expected, repairContext }] of scenarios.entries()) {
    worker.fireStorageChanged("aiContextCount", count);
    assert.deepEqual(await readRows(), expectedRows, "changing the context limit preserves the cache projection");
    const ids = [0, 1, 2].map((offset) => `cue-${index}-${offset}`);
    const items = ids.map((id) => ({ id, text: `Source ${id}.` }));
    const rows = ids.map((id) => ({ id, text: `译文 ${id}` }));
    const port = worker.connectBlock();
    assert.equal(port.open({ blockId: `context-${index}`, items, expectedIds: ids, contextBefore: supplied }).ok, true);
    await flushUntil(() => port.disconnected, `scenario ${index} finished`);
    const terminal = port.messages.at(-1);
    assert.equal(terminal?.type, "block.completed", terminal?.reason);
    assert.equal(payloads.length, 2);
    const [initial, repair] = payloads.splice(0);
    assert.deepEqual(initial.contextBefore, expected);
    assert.deepEqual(initial.items, items);
    assert.deepEqual(repair.contextBefore, expected);
    assert.deepEqual(repair.items, items.slice(2));
    assert.deepEqual(repair.acceptedTranslations, rows.slice(0, repairContext));
    expectedRows.push(...rows);
    assert.deepEqual(await readRows(), expectedRows);
  }
});

for (const aiCacheMode of ["local", "session"]) {
  test(`${aiCacheMode} retranslation replaces the accepted cue only for the requested cache identity`, async () => {
    const provider = { id: "openai", model: "gpt-4o-mini" };
    let response = "首条译文";
    const worker = createWorker(async () => blockStream([`0\t${response}`]), { aiCacheMode });
    async function translate(blockId, overrides = {}) {
      const port = worker.connectBlock();
      port.open({ blockId, ...overrides });
      await flushUntil(() => port.messages.some((value) => value?.type === "block.completed"), `${blockId} completed`);
      return port.accepted()[0]?.text;
    }

    assert.equal(await translate("original"), "首条译文");
    response = "其他字幕轨的译文";
    assert.equal(await translate("other-track", { sourceTrackKey: "en-sdh" }), "其他字幕轨的译文");
    response = "与原译文冲突";
    assert.equal(await translate("ordinary-conflict"), "首条译文");

    response = "主动重译后的新译文";
    assert.equal(await translate("retranslation", { replaceCachedCues: true }), "主动重译后的新译文");
    assert.equal((await worker(readRequest(provider))).rows[0]?.text, "主动重译后的新译文");
    assert.equal((await worker(readRequest(provider, { sourceTrackKey: "en-sdh" }))).rows[0]?.text, "其他字幕轨的译文");

    response = "后续常规请求不能覆盖新译文";
    assert.equal(await translate("ordinary-after-retranslation"), "主动重译后的新译文");
  });
}

test.each(["chat_completions", "responses"])("%s sends and caches the exact default, custom, and reset style instructions", async (apiKind) => {
  const responses = apiKind === "responses";
  const provider = { id: "openai", endpoint: "", model: "gpt-4o-mini", apiKind, streamMode: responses ? "never" : "auto", credential: "private-key" };
  const requests = [];
  let translation = "默认译文";
  const worker = createWorker(async (_url, { body }) => {
    const request = JSON.parse(body);
    requests.push(responses ? request.instructions : request.messages[0].content);
    const output = `0\t${translation}`;
    return responses ? Response.json({ output_text: output }) : blockStream([output]);
  }, { aiCacheMode: "local", providers: [provider], uiLanguage: "en" });
  const base = `${LINE_PROMPT_CONTRACT}\n源语言：en\n目标语言：zh-Hans`;
  const readRows = async () => structuredClone((await worker(readRequest(provider))).rows);
  async function translate(blockId, style, overrides = {}) {
    const port = worker.connectBlock();
    assert.equal(port.open({ blockId, ...overrides }).ok, true);
    await flushUntil(() => port.disconnected, `${blockId} finished`);
    const terminal = port.messages.at(-1);
    assert.equal(terminal?.type, "block.completed", terminal?.reason);
    assert.deepEqual(requests.splice(0), [`${base}\n${style}`]);
  }

  await translate("default-style", DEFAULT_TRANSLATION_PROMPT);
  assert.deepEqual(await readRows(), [{ id: "0", text: "默认译文" }]);

  worker.fireStorageChanged("uiLanguage", "zh_CN");
  assert.deepEqual(await readRows(), [{ id: "0", text: "默认译文" }]);
  assert.deepEqual(requests, []);

  const custom = "更口语一点，尽量短";
  worker.fireStorageChanged("aiStyleGuide", custom);
  assert.deepEqual(await readRows(), []);
  translation = "自定义译文";
  await translate("custom-style", custom);
  assert.deepEqual(await readRows(), [{ id: "0", text: "自定义译文" }]);

  worker.fireStorageChanged("aiStyleGuide", "");
  assert.deepEqual(await readRows(), [{ id: "0", text: "默认译文" }]);
  await translate("restored-style", DEFAULT_TRANSLATION_PROMPT, { sourceTrackKey: "en-sdh" });
});

test("playback target precedence scopes AI cache hydration while retaining loaded platform subtitles", async () => {
  const requests = [];
  const nativeFetches = [];
  const nativeStore = createSubtitleStore({
    async getSubtitleCues({ key }) {
      nativeFetches.push(key);
      return key === french.key ? [{ ...cues[0], text: "Plateforme" }] : cues;
    },
  });
  const provider = { id: identity.providerId, name: "Fixture", model: identity.model,
    credential: "synthetic-token", endpoint: "", modelParameters: { temperature: 0.2 } };
  const worker = createWorker(async (_url, options) => {
    const payload = JSON.parse(JSON.parse(options.body).messages[1].content);
    requests.push(payload.targetLanguage);
    return blockStream([`0\t${payload.targetLanguage} accepted fixture`]);
  }, { providers: [provider], aiProviderId: provider.id });
  const reads = [];
  const p = await page({ myLanguage: "fr", aiTargetLanguage: "inherit" }, {
    cueReader(message, callback) {
      void worker(message, worker.blockSender).then((reply) => {
        reads.push([message.targetLanguage, reply.rows?.length]);
        callback(reply);
      });
    },
  });
  const displayed = () => p.frame()?.secondaryCues[0]?.text;
  const selectSecond = (kind) => p.menuAction({ type: "secondSubtitle", value: { kind } });
  async function completeBlock(index, target) {
    await waitFor(() => p.translations.length > index, `no content block for ${target}`);
    const entry = p.translations[index];
    const port = worker.connectBlock();
    assert.equal(port.open(entry.message).ok, true);
    await waitFor(() => port.messages.some(({ type }) => type === "block.completed"), `worker block for ${target} did not complete`);
    entry.respond({ items: port.accepted() });
    await waitFor(() => displayed() === `${target} accepted fixture`, `no accepted row for ${target}`);
  }

  p.hold();
  const nativeLoads = [];
  p.result.context.load = (track) => {
    nativeLoads.push(track.key);
    return nativeStore.load(track);
  };
  p.report([english, french, chinese]);
  await waitFor(() => displayed() === "Plateforme", "Auto did not match My language");
  await selectSecond("native");
  const loaded = [...nativeLoads];
  p.storageChange({ aiTargetLanguage: "es" });
  await flush();
  assert.equal(displayed(), "Plateforme");
  assert.deepEqual(nativeLoads, loaded);
  assert.deepEqual(reads, []);

  await selectSecond("ai");
  await completeBlock(0, "es");
  p.storageChange({ myLanguage: "zh-Hans" });
  await flush();
  assert.equal(displayed(), "es accepted fixture");

  p.storageChange({ aiTargetLanguage: "inherit" });
  await completeBlock(1, "zh-Hans");
  await p.menuAction({ type: "targetLanguage", language: "fr" });
  await completeBlock(2, "fr");
  p.storageChange({ aiTargetLanguage: "es" });
  await flush();
  assert.equal(displayed(), "fr accepted fixture");

  await selectSecond("native");
  await waitFor(() => displayed() === "Plateforme", "Native did not recover the pinned platform track");
  assert.equal(nativeLoads.filter((key) => key === french.key).length, 2);
  assert.equal(nativeFetches.filter((key) => key === french.key).length, 1);

  await selectSecond("ai");
  await waitFor(() => displayed() === "fr accepted fixture", "AI did not hydrate the pinned target");
  await p.menuAction({ type: "targetLanguage", language: "es" });
  await waitFor(() => displayed() === "es accepted fixture", "restored target did not hydrate its accepted row");

  p.emit("missing-track");
  await flush();
  assert.equal(p.pageState().resolved.second.reason, "firstMissing");
  assert.equal(p.frame().secondaryCues.length, 0);
  assert.deepEqual(reads, [["es", 0], ["zh-Hans", 0], ["fr", 0], ["fr", 1], ["es", 1]]);
  assert.deepEqual(requests, ["es", "zh-Hans", "fr"]);
  assert.equal(p.translations.length, 3);
});

test("session-mode cues never survive a background relaunch; local-mode cues do", async () => {
  const provider = { id: "openai", name: "OpenAI 官方", endpoint: "", model: "gpt-4o-mini", credential: "private-key" };
  const idb = createIndexedDBHarness();
  const sessionStorage = { aiCacheMode: "session" };
  const sessionWorker = createWorker(async () => blockStream(["0\t你好"]), sessionStorage, true, sessionStorage, {}, {}, idb);
  const port = sessionWorker.connectBlock();
  port.open();
  await flushUntil(() => port.messages.some((value) => value?.type === "block.completed"), "block completed");
  // 同一会话内仍可复用（否则 session 模式等于关闭缓存），但不落盘。
  assert.deepEqual(JSON.parse(JSON.stringify(await sessionWorker(readRequest(provider)))), { ok: true, rows: [{ id: "0", text: "你好" }] });
  assert.equal(sessionWorker.idbSnapshot().cueEntries.length, 0, "session 模式不写 cueEntries 表");
  assert.equal((await sessionWorker.asSettings({ type: "BILAYER_GET_TRANSLATION_CACHE_STATS" })).subtitleCount, 0);

  // 新的 background 实例（浏览器会话/worker 重建）读不到上一个会话的逐 cue 译文。
  const relaunched = createWorker(async () => blockStream([]), sessionStorage, true, sessionStorage, {}, {}, idb);
  assert.deepEqual(JSON.parse(JSON.stringify(await relaunched(readRequest(provider)))), { ok: true, rows: [] });

  // local 模式落在真实 cueEntries 表：同一 IDB 上的下一个 worker 可读回。
  const localStorage = { aiCacheMode: "local" };
  const localWorker = createWorker(async () => blockStream(["0\t你好"]), localStorage, true, localStorage, {}, {}, idb);
  const localPort = localWorker.connectBlock();
  localPort.open();
  await flushUntil(() => localPort.messages.some((value) => value?.type === "block.completed"), "local block completed");
  assert.equal(localWorker.idbSnapshot().cueEntries.length, 1);
  const localRelaunched = createWorker(async () => blockStream([]), localStorage, true, localStorage, {}, {}, idb);
  assert.deepEqual(JSON.parse(JSON.stringify(await localRelaunched(readRequest(provider)))), { ok: true, rows: [{ id: "0", text: "你好" }] });
});
test("clear fences an in-flight block's cue commit under session and local mode", async () => {
  const provider = { id: "openai", name: "OpenAI 官方", endpoint: "", model: "gpt-4o-mini", credential: "private-key" };
  for (const aiCacheMode of ["session", "local"]) {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let fetched = false;
    const worker = createWorker(async () => { fetched = true; await gate; return blockStream(["0\t你好"]); }, { aiCacheMode }, true, { aiCacheMode });
    const port = worker.connectBlock();
    port.open();
    // provider 已被调用说明 prepare 已捕获旧世代；此时清缓存，之后落地的提交不得复活。
    await flushUntil(() => fetched, "provider fetch started");
    await worker.asSettings({ type: "BILAYER_CLEAR_TRANSLATION_CACHE", mediaId: "netflix:42" });
    release();
    await flushUntil(() => port.messages.some((value) => value?.type === "block.completed" || value?.type === "block.failed"), "block settled");
    const read = await worker(readRequest(provider));
    assert.deepEqual(JSON.parse(JSON.stringify(read)), { ok: true, rows: [] }, aiCacheMode);
    assert.equal(worker.idbSnapshot().cueEntries.length, 0, aiCacheMode);
  }
});
test("sourceVersion is validated at the worker boundary while content addressing preserves shifted cues across revisions", async () => {
  const { buildCueContentDescriptors } = await import("../../extension/src/translationCacheKey.ts");
  const provider = { id: "openai", name: "OpenAI 官方", endpoint: "", model: "gpt-4o-mini", credential: "private-key" };
  const vOriginal = "1".repeat(64);
  const vShifted = "2".repeat(64);
  const worker = createWorker(async () => blockStream(["0\t首句译文", "1\t次句译文"]));
  const port = worker.connectBlock();
  port.open({
    sourceVersion: vOriginal,
    items: [
      { id: "0", text: "First line.", occurrenceIndex: 0, approxStartMs: 1000 },
      { id: "1", text: "Second line.", occurrenceIndex: 0, approxStartMs: 3000 },
    ],
    expectedIds: ["0", "1"],
  });
  await flushUntil(() => port.messages.some((value) => value?.type === "block.completed"), "original block completed");

  for (const bad of [undefined, "", "legacy-v1", "G".repeat(64), "1".repeat(63)]) {
    assert.equal((await worker(readRequest(provider, { sourceVersion: bad }))).errorCode, "configuration",
      `BILAYER_READ_TRANSLATION_CUES 必须拒绝非法 sourceVersion=${String(bad)}`);
  }
  for (const bad of [undefined, "", "legacy-v1", "G".repeat(64)]) {
    const badPort = worker.connectBlock();
    badPort.open({ sourceVersion: bad });
    await flushUntil(() => badPort.messages.some((value) => value?.type === "block.failed"), `invalid_block for ${String(bad)}`);
    assert.equal(badPort.messages.at(-1).reason, "invalid_block");
  }

  const editedCues = await buildCueContentDescriptors([
    { startMs: 1000, endMs: 2000, text: "First line." },
    { startMs: 3000, endMs: 4000, text: "Second line edited." },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(await worker(readRequest(provider, { sourceVersion: vShifted, cues: editedCues })))), {
    ok: true,
    rows: [{ id: "0", text: "首句译文" }],
  });

  const shiftedCues = await buildCueContentDescriptors([
    { startMs: 0, endMs: 1000, text: "Intro." },
    { startMs: 6000, endMs: 7000, text: "First line." },
    { startMs: 8000, endMs: 9000, text: "Second line." },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(await worker(readRequest(provider, { sourceVersion: vShifted, cues: shiftedCues })))), {
    ok: true,
    rows: [{ id: "1", text: "首句译文" }, { id: "2", text: "次句译文" }],
  });
});

test("BILAYER_ENABLE_LOCAL_CACHE flushes session cues into IDB and clears prompt flag; dismiss keeps session mode", async () => {
  const provider = { id: "openai", name: "OpenAI 官方", endpoint: "", model: "gpt-4o-mini", credential: "private-key" };
  const idb = createIndexedDBHarness();
  const state = { aiCacheMode: "session", guidance: { entrySeen: true, settingsSeen: true, panelSeen: false, aiPromptCount: 0, aiPromptDismissed: false, aiCostAcknowledged: true, localCachePromptPending: true } };
  const worker = createWorker(async () => blockStream(["0\t会话转本机"]), state, true, state, {}, {}, idb);

  const port = worker.connectBlock();
  port.open();
  await flushUntil(() => port.messages.some((value) => value?.type === "block.completed"), "session block completed");
  assert.equal(worker.idbSnapshot().cueEntries.length, 0);

  const dismissed = await worker({ type: "BILAYER_DISMISS_LOCAL_CACHE_PROMPT" });
  assert.equal(dismissed.ok, true);
  assert.equal(dismissed.guidance.localCachePromptPending, false);
  assert.equal(state.aiCacheMode, "session");
  assert.equal(worker.idbSnapshot().cueEntries.length, 0);

  state.guidance.localCachePromptPending = true;
  const enabled = await worker({ type: "BILAYER_ENABLE_LOCAL_CACHE" });
  assert.equal(enabled.ok, true);
  assert.equal(enabled.flushedCount, 1);
  assert.equal(state.aiCacheMode, "local");
  assert.equal(state.guidance.localCachePromptPending, false);
  assert.equal(worker.idbSnapshot().cueEntries.length, 1);

  const relaunched = createWorker(async () => blockStream([]), state, true, state, {}, {}, idb);
  assert.deepEqual(JSON.parse(JSON.stringify(await relaunched(readRequest(provider)))), {
    ok: true,
    rows: [{ id: "0", text: "会话转本机" }],
  });
});
