// [INPUT]: 播放器模拟环境与字幕轨道。
// [OUTPUT]: 验证块前文与字幕派发行为。
// [POS]: 翻译运行时回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import { renderPlayback } from "../../extension/src/content/playbackRendering";
import { createDefaultSettings } from "../../extension/src/settingsDefaults";
import { isPlaybackDiagnosticsState } from "../../extension/src/diagnosticsTypes";
import { MAX_BLOCK_ITEMS } from "../../extension/src/translationBlockLimits";
import { createPlaybackSession } from "../../extension/src/content/playbackSession";
import { resolveSubtitles } from "../../extension/src/subtitleSourcePolicy";
import {
  disposeAll,
  english,
  chinese,
  french,
  flush,
  japanese,
  page,
  spanish,
  track,
  waitFor,
} from "./helpers/contentHarness.mjs";
afterEach(disposeAll);

// ---------------------------------------------------------------------------
// AI 字幕：替换、预取、上下文、等待与身份隔离
// ---------------------------------------------------------------------------

const siteTranslation = {
  ...track("zh-st", "zh-Hans", "site-translation"),
  baseTrackKey: "en",
  label: "机器",
};

test("AI subtitle replaces the site fallback while preserving the source line", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.hold();
  p.queueLoad("zh-st", Promise.resolve([{ startMs: 0, endMs: 3000, text: "机器翻译" }]));
  p.report([english, siteTranslation]);
  await waitFor(() => p.translations.length === 1, "AI 块未开");
  assert.equal(p.frame().primaryCues[0].text, "Hello.");
  assert.equal(p.frame().secondaryCues[0].text, "机器翻译");
  p.translations[0].respond({ items: [{ id: "0", text: "你好" }] });
  await waitFor(() => p.frame().secondaryCues[0].text === "你好", "逐行接受未替换占位");
  assert.equal(p.frame().primaryCues[0].text, "Hello.");
});
test("context changes keep accepted text and affect only newly requested subtitles", async () => {
  // 两个块先并行在途，后续补开的块使用已接受译文，并读取当时的设置。
  const many = Array.from({ length: 130 }, (_, index) => ({
    startMs: index * 2000, endMs: index * 2000 + 1500, text: `Line ${index}.`,
  }));
  const p = await page({ secondSubtitle: { kind: "ai" }, aiContextCount: 2 });
  p.setCues("en", many);
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 2, "两块未并行开出");
  const [first, second] = p.translations;
  assert.equal(first.message.items.length, 20);
  assert.ok(second.message.items.length >= 40);
  assert.deepEqual(JSON.parse(JSON.stringify(first.message.contextBefore)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(second.message.contextBefore)),
    many.slice(18, 20).map(({ text }) => ({ source: text })));
  first.respond({ items: first.message.items.map(({ id }) => ({ id, text: `译${id}` })) });
  second.respond({ items: second.message.items.map(({ id }) => ({ id, text: `译${id}` })) });
  await waitFor(() => p.translations.length === 2 && p.frame()?.secondaryCues?.length, "并行块未接受");
  p.video.currentTime = 70;
  p.video.emit("timeupdate");
  await waitFor(() => p.translations.length === 3, "前移播放头后未补开第三块");
  const lastTwo = Array.from(second.message.items.slice(-2), ({ id, text }) => ({ source: text, translation: `译${id}` }));
  assert.deepEqual(JSON.parse(JSON.stringify(p.translations[2].message.contextBefore)), lastTwo);
  const third = p.translations[2];
  p.storageChange({ aiContextCount: 0 });
  third.respond({ items: third.message.items.map(({ id }) => ({ id, text: `译${id}` })) });
  await flush();
  assert.equal(p.translations.length, 3, "上下文设置变化不重新派发已接受行");
  p.video.currentTime = 150;
  p.video.emit("timeupdate");
  await waitFor(() => p.translations.length === 4, "调整设置后未派发下一块");
  assert.deepEqual([...p.translations[3].message.contextBefore], []);
  p.video.currentTime = 0.5;
  p.video.emit("timeupdate");
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "译0", "已接受正文必须保留");
});
test("AI translation can occupy the first line with the source second", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  await p.menuAction({ type: "swap" });
  p.translations[0].respond({ items: [{ id: "0", text: "你好" }] });
  await waitFor(() => p.frame()?.primaryCues?.[0]?.text === "你好", "译文未换到第一行");
  assert.equal(p.frame().secondaryCues[0].text, "Hello.");
});
test("any failed AI cue leaves the second line empty", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    guidance: { entrySeen: true, aiCostAcknowledged: true },
  });
  p.hold();
  p.queueLoad("zh-st", Promise.resolve([{ startMs: 0, endMs: 3000, text: "机器翻译" }]));
  p.report([english, siteTranslation]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  const snapshot = p.state();
  assert.equal(snapshot.playbackDiagnostics.source, "ai");
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.playbackDiagnostics.cue)), { id: "0", status: "waiting" });
  assert.equal(snapshot.playbackDiagnostics.inFlight, 1, "状态必须统计真实在途翻译块");
  assert.equal(snapshot.playbackDiagnostics.translatedAheadMs, 0, "等待中的当前句没有连续已译时长");
  assert.equal(snapshot.playbackDiagnostics.providerName, null, "readiness 不回服务名时不伪造显示名");
  const liveChangeCount = () => p.sends.filter(({ type }) => type === "BILAYER_PLAYBACK_DIAGNOSTICS_CHANGED").length;
  assert.equal(liveChangeCount(), 1, "开块应通知设置页刷新");
  p.translations[0].respond({ ok: false, errorCode: "auth" });
  await waitFor(() => liveChangeCount() === 2, "失败应通知设置页刷新");
  assert.equal(p.state().translationStatus.failure?.reason, "auth");
  assert.deepEqual([...p.state().playbackDiagnostics.activeBlocks], []);
  assert.equal(p.frame().primaryCues[0].text, "Hello.");
  assert.equal(p.frame().secondaryCues.length, 0, "失败 cue 不得把原文或站点机翻放到第二行");
});

test("BILAYER_GET_STATE reports the current AI service, contiguous duration, and separate cache/translation counts", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } }, { deferReadiness: true });
  p.setCues("en", [
    { startMs: 0, endMs: 1000, text: "First." },
    { startMs: 1000, endMs: 2000, text: "Second." },
    { startMs: 2500, endMs: 3500, text: "After a gap." },
  ]);
  p.video.currentTime = 0.5;
  p.hold();
  p.report([english]);
  await waitFor(() => p.readiness.length > 0, "AI readiness 未发起");
  p.answerReadiness({ configured: true, providerName: "OpenAI", cacheIdentity: { providerId: "openai", model: "gpt-4o-mini", modelParametersKey: "{}" } });
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  const items = p.translations[0].message.items.map(({ id }) => ({ id, text: `译${id}` }));
  p.translations[0].respond({ items });
  await waitFor(() => p.state().translationStatus.accepted === 3, "连续译文未接受");
  const snapshot = p.state().playbackDiagnostics;
  assert.equal(snapshot.providerName, "OpenAI");
  assert.equal(snapshot.translatedAheadMs, 1500, "只累计从播放头开始、没有时间间隙且已译好的 cue");
  assert.equal(snapshot.newTranslatedCues, 3);
  assert.equal(snapshot.cacheHits, 0);
});

const previewRequest = { includeLivePreview: true };
const backgroundSender = { id: "self", url: "chrome-extension://self/background.js" };
const firefoxBackgroundSender = { id: "self", url: "chrome-extension://self/_generated_background_page.html" };

test.each(["safari-web-extension", "webkit-extension"])("%s worker delivers live cues and starts retranslation", async (scheme) => {
  const safariOrigin = `${scheme}://self`;
  const safariBackgroundSender = { id: "self", url: safariOrigin };
  const p = await page({ secondSubtitle: { kind: "ai" } }, { extensionOrigin: safariOrigin });
  p.video.currentTime = 0.25;
  p.setCues("en", [{ startMs: 0, endMs: 1000, text: "Safari private sentence." }]);
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "AI 块未开");
  const readLive = () => p.state(previewRequest, safariBackgroundSender);
  assert.equal(readLive().playbackDiagnostics.activeBlocks[0].stage, "waiting_first");
  assert.equal(readLive().liveTranslationPreview?.[0]?.sourceText, "Safari private sentence.");
  p.translations[0].accept("0", "清理前译文");
  p.translations[0].complete();
  assert.equal(readLive().liveTranslationPreview[0].translatedText, "清理前译文");

  assert.equal(p.cacheAction("clear-current", safariBackgroundSender, "netflix:42")?.ok, true);
  await waitFor(() => p.translations.length === 2, "清缓存后 AI 块未开");
  assert.equal(readLive().liveTranslationPreview[0].translatedText, null);
  p.translations[1].accept("0", "清理后译文");
  p.translations[1].complete();
  assert.equal(readLive().liveTranslationPreview[0].translatedText, "清理后译文");
  assert.equal(p.state(previewRequest, { ...safariBackgroundSender, url: `${safariOrigin}/` }).liveTranslationPreview[0].translatedText, "清理后译文");

  assert.equal(p.cacheAction("retranslate", safariBackgroundSender, "netflix:42")?.ok, true);
  await waitFor(() => p.translations.length === 3, "重新翻译后 AI 块未开");
  assert.equal(p.translations[2].message.replaceCachedCues, true);
  p.translations[2].accept("0", "重译的字幕");
  p.translations[2].complete();
  assert.equal(readLive().liveTranslationPreview[0].translatedText, "重译的字幕");

  for (const sender of [
    { id: "self", url: `${safariOrigin}/popup.html` },
    { id: "self", url: `${safariOrigin}/settings.html?drawer=1` },
    { id: "self", url: `${safariOrigin}/?page=other` },
    { id: "self", url: `${scheme}://other` },
    { id: "self" },
    { ...safariBackgroundSender, tab: { id: 42 } },
  ]) {
    const response = p.state(previewRequest, sender);
    assert.equal("liveTranslationPreview" in response, false);
    assert.doesNotMatch(JSON.stringify(response), /Safari private sentence|重译的字幕/);
    assert.equal(p.cacheAction("clear-current", sender), undefined);
  }
});

test("live state reflects the media clock and sends cue text only through the authenticated opt-in", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.video.currentTime = 0.25;
  p.setCues("en", [
    { startMs: 0, endMs: 1000, text: "First private sentence." },
    { startMs: 1000, endMs: 2500, text: "Second private sentence." },
  ]);
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "AI 块未开");
  await p.menuAction({ type: "timingOffset", value: 100 });
  const [producer] = p.translations;
  const optIn = () => p.state(previewRequest, backgroundSender);
  const readinessCalls = p.readiness.length;
  const initial = optIn();
  assert.equal(p.readiness.length, readinessCalls, "实况轮询只读快照");
  const first = initial.liveTranslationPreview[0];
  const [block] = initial.playbackDiagnostics.activeBlocks;
  assert.equal(initial.playbackDiagnostics.playbackHeadMs, 250);
  p.video.currentTime = 0.42;
  assert.equal(optIn().playbackDiagnostics.playbackHeadMs, 420, "读取应使用当下媒体时间");
  assert.equal(isPlaybackDiagnosticsState(initial.playbackDiagnostics), true);
  assert.equal(isPlaybackDiagnosticsState({ ...initial.playbackDiagnostics, liveTranslationPreview: initial.liveTranslationPreview }), false);
  assert.equal(isPlaybackDiagnosticsState({ ...initial.playbackDiagnostics, activeBlocks: [{ ...block, expected: MAX_BLOCK_ITEMS + 1 }] }), false);
  assert.equal(block.blockId, producer.message.blockId);
  assert.equal(block.stage, "waiting_first");
  assert.equal(block.startMs, 0);
  assert.equal(block.endMs, 2500);
  assert.equal(block.firstLineMs, null);
  assert.equal(first.sourceText, "First private sentence.");
  assert.equal(first.translatedText, null);
  assert.equal(first.status, "translating");
  assert.equal(p.state(previewRequest, firefoxBackgroundSender).liveTranslationPreview[0].key, first.key);
  for (const publicState of [
    p.state(),
    p.state({}, backgroundSender),
    p.state(previewRequest, { id: "self", url: "chrome-extension://self/popup.html" }),
    p.state(previewRequest, { id: "self", url: "chrome-extension://self" }),
    p.state(previewRequest, { id: "self", url: "chrome-extension://self/settings.html" }),
    p.state(previewRequest, { ...backgroundSender, tab: { id: 42 } }),
  ]) {
    assert.equal("liveTranslationPreview" in publicState, false);
    assert.doesNotMatch(JSON.stringify(publicState), /private sentence/);
  }
  assert.equal(p.state(previewRequest, { ...backgroundSender, id: "other" }), undefined);
  producer.accept("0", "私有译句");
  const streaming = optIn();
  assert.equal(streaming.playbackDiagnostics.activeBlocks[0].stage, "streaming");
  assert.equal(streaming.playbackDiagnostics.activeBlocks[0].accepted, 1);
  assert.equal(streaming.liveTranslationPreview[0].key, first.key);
  assert.equal(streaming.liveTranslationPreview[0].translatedText, "私有译句");
  assert.equal(streaming.liveTranslationPreview[0].status, "ready");
  producer.emit("block.activity", { stage: "repair_prepare" });
  assert.equal(optIn().playbackDiagnostics.activeBlocks[0].stage, "repairing");
  producer.accept("1", "末句译文");
  producer.complete();
  const completed = optIn();
  assert.deepEqual([...completed.playbackDiagnostics.activeBlocks], []);
  assert.equal(completed.playbackDiagnostics.avgFirstLineMs, streaming.playbackDiagnostics.activeBlocks[0].firstLineMs);
  assert.equal(completed.liveTranslationPreview[0].translatedText, "末句译文");
  assert.doesNotMatch(JSON.stringify(completed.playbackDiagnostics), /private sentence|私有译句|末句译文/);
  p.next();
  await p.advance(500);
  assert.deepEqual([...optIn().liveTranslationPreview], []);
  assert.equal(optIn().playbackDiagnostics.avgFirstLineMs, null);
  assert.ok(p.sends.filter(({ type }) => type === "BILAYER_PLAYBACK_DIAGNOSTICS_CHANGED")
    .every((message) => Object.keys(message).length === 1), "失效信号不得携带内容");
});

test("BILAYER_GET_STATE keeps hydrated cache hits separate from newly translated cues", async () => {
  const p = await page({ cueReader: (_message, callback) => callback({ ok: true, rows: [{ id: "0", text: "缓存译文" }] }) });
  p.video.currentTime = 0.5;
  p.hold();
  p.setCues("en", [
    { startMs: 0, endMs: 1000, text: "Cached line." },
    { startMs: 1000, endMs: 2000, text: "New line." },
  ]);
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "缓存读取后缺失句未派发");
  let snapshot = p.state().playbackDiagnostics;
  assert.equal(snapshot.cacheHits, 1);
  assert.equal(snapshot.newTranslatedCues, 0);
  const cached = p.state(previewRequest, backgroundSender).liveTranslationPreview.find(({ status }) => status === "cached");
  assert.equal(cached?.sourceText, "Cached line.");
  assert.equal(cached?.translatedText, "缓存译文");
  assert.equal(cached?.timeMs, 0);
  assert.equal(snapshot.avgFirstLineMs, null);
  p.translations[0].respond({ items: [{ id: "1", text: "新译文" }] });
  p.video.currentTime = 1.5;
  p.video.emit("timeupdate");
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "新译文", "新译文未显示在当前句");
  snapshot = p.state().playbackDiagnostics;
  assert.equal(snapshot.cacheHits, 1);
  assert.equal(snapshot.newTranslatedCues, 1);
});

test("unconfigured AI is projected as a user-action status without dispatching a request", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } }, { deferReadiness: true });
  p.hold();
  p.report([english]);
  await waitFor(() => p.readiness.length > 0, "AI readiness 未发起");
  p.answerReadiness({ configured: false, notice: "no service" });
  await waitFor(() => p.prompt()?.title === "promptAiDemand", "未配置状态未映射到共享文案");
  assert.equal(p.state().playbackDiagnostics.failure.classification, "user_action");
  assert.equal(p.state().playbackDiagnostics.failure.reason, "provider_missing");
  assert.equal(p.translations.length, 0, "没有配置服务时不派发请求");
});

test("transient failure retries once after thirty seconds and then stays empty", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    guidance: { entrySeen: true, aiCostAcknowledged: true },
  });
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "首批翻译未派发");
  p.translations[0].respond({ ok: false, errorCode: "unavailable" });
  await waitFor(() => p.state().translationStatus.failure?.reason === "unavailable", "瞬态失败未落到状态");
  assert.equal(Number.isFinite(p.state().playbackDiagnostics.retryAt), true, "瞬态失败应公开真实重试截止时间");
  assert.equal(p.prompt(), null, "单块瞬态失败不得打扰用户");
  await p.advance(29999);
  assert.equal(p.translations.length, 1, "冷却期内不得重试");
  await p.advance(1);
  await waitFor(() => p.translations.length === 2, "30 秒后未重试");
  p.translations[1].respond({ ok: false, errorCode: "unavailable" });
  await p.advance(30000);
  assert.equal(p.translations.length, 2, "每个缺口最多只允许一轮延后重试");
  assert.equal(p.frame().secondaryCues.length, 0);
});

test("three consecutive transient batch failures show one retry notice and a later success clears it", async () => {
  // 每句各自成块（水位之外），失败预算按块消耗：缺口重试一次后再失败才算终态。
  const p = await page({
    secondSubtitle: { kind: "ai" },
    guidance: { entrySeen: true, aiCostAcknowledged: true },
  }, "youtube");
  p.setCues("en", [
    { startMs: 0, endMs: 3000, text: "First." },
    { startMs: 300000, endMs: 303000, text: "Second." },
    { startMs: 600000, endMs: 603000, text: "Third." },
  ]);
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "首块未开");
  p.translations.at(-1).respond({ ok: false, errorCode: "unavailable" });
  assert.equal(p.prompt(), null, "单块瞬态失败不得打扰用户");
  await p.advance(30000);
  await waitFor(() => p.translations.length === 2, "瞬态失败未按预算重试");
  p.translations.at(-1).respond({ ok: false, errorCode: "unavailable" });
  assert.equal(p.prompt(), null, "两次失败仍不提示");
  p.video.currentTime = 301;
  p.video.emit("seeked");
  await waitFor(() => p.translations.length === 3, "水位外缺口未开新块");
  p.translations.at(-1).respond({ ok: false, errorCode: "unavailable" });
  await waitFor(() => p.prompt()?.title === "playbackTranslationTemporarilyUnavailable", "连续三块失败未显示轻提示");
  const prompt = p.prompt();
  assert.equal(prompt.variant, "pill", "瞬态失败是单行状态胶囊，不是卡片");
  assert.equal(prompt.tone, "warning", "瞬态失败用可自动恢复的警告色");
  assert.equal(prompt.primary?.label, "serviceChangeModel", "瞬态提示提供快捷更换模型动作");
  p.video.currentTime = 601;
  p.video.emit("seeked");
  await waitFor(() => p.translations.length === 4, "成功前的第四块未开");
  p.translations.at(-1).respond({ items: [{ id: "2", text: "第三句。" }] });
  await waitFor(() => p.prompt() === null, "后续成功未撤下瞬态提示");
  assert.equal(p.state().translationStatus.consecutiveFailures, 0, "成功必须清零连续失败计数");
});
test("a failure notice is shown once and never re-shown without a new failure", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    guidance: { entrySeen: true, aiCostAcknowledged: true },
  }, "youtube");
  p.setCues("en", [
    { startMs: 4000, endMs: 7000, text: "First." },
    { startMs: 304000, endMs: 307000, text: "Second." },
  ]);
  const shown = [];
  let currentPrompt = p.prompt();
  Object.defineProperty(p.result.context, "promptView", {
    configurable: true,
    get: () => currentPrompt,
    set: (value) => { currentPrompt = value; if (value) shown.push(value); },
  });
  p.video.currentTime = 5;
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "首块未开");
  p.translations[0].respond({ ok: false, errorCode: "network_error" });
  await flush();
  assert.equal(p.prompt(), null, "首块瞬态失败不得提示");
  await p.advance(30000);
  await waitFor(() => p.translations.length === 2, "瞬态失败未按预算重试");
  p.translations[1].respond({ ok: false, errorCode: "network_error" });
  await flush();
  assert.equal(p.prompt(), null, "两次失败仍不提示");
  p.video.currentTime = 305;
  p.video.emit("seeked");
  await waitFor(() => p.translations.length === 3, "水位外缺口未开新块");
  p.translations[2].respond({ ok: false, errorCode: "network_error" });
  await waitFor(() => p.prompt()?.title === "playbackTranslationTemporarilyUnavailable", "连续三块失败未提示");
  // 同一失败只展示一次：重复重画不得再弹一次。
  for (let index = 0; index < 3; index++) p.video.emit("timeupdate");
  await flush();
  assert.equal(shown.length, 1, "同一失败只展示一次提示");
  assert.equal(p.translations.length, 3, "预算耗尽后不再请求");
});
test("rate limits pause dispatch until Retry-After expires and then resume", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    guidance: { entrySeen: true, aiCostAcknowledged: true },
  });
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "限流前批次未派发");
  p.translations[0].respond({ ok: false, errorCode: "rate_limit", retryAfterMs: 7000 });
  await waitFor(() => p.prompt()?.title === "playbackTranslationRateLimited", "限流提示未显示");
  assert.equal(p.prompt().variant, "pill");
  assert.equal(p.prompt().tone, "warning");
  assert.equal(p.prompt().primary?.label, "serviceChangeModel", "429 限流提示提供快捷更换模型动作");
  await p.advance(6999);
  assert.equal(p.translations.length, 1, "限流冷却期间不得派发");
  await p.advance(1);
  await waitFor(() => p.translations.length === 2, JSON.stringify(p.state()));
  p.translations[1].respond({ items: [{ id: "0", text: "你好。" }] });
  await waitFor(() => p.prompt() === null, "限流恢复后的成功未撤下提示");
});

test("user-action failures stop dispatch and offer settings plus reason navigation", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    guidance: { entrySeen: true, aiCostAcknowledged: true },
  });
  p.hold();
  p.report([english, chinese]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  p.translations[0].respond({ ok: false, errorCode: "auth" });
  await waitFor(() => p.prompt()?.title === "playbackTranslationAuth", "用户修复提示未显示");
  assert.equal(p.prompt().variant, "pill", "用户修复类失败是状态胶囊");
  assert.equal(p.prompt().tone, "error", "用户修复类失败用错误色");
  assert.equal(p.prompt().primary.label, "playbackOpenSettings");
  assert.equal(p.prompt().primary.shortLabel, "playbackOpenSettingsShort");
  assert.equal(p.prompt().secondary.label, "playbackViewReason");
  const promptKey = p.prompt().key;
  await p.prompt().secondary.run();
  const request = p.sends.find((message) => message?.type === "BILAYER_OPEN_CUE_DIAGNOSTICS");
  assert.deepEqual(Object.keys(request).sort(), ["batchId", "contextKey", "mediaId", "task", "type"]);
  assert.equal(request.task, "translation");
  assert.equal(p.prompt().key, promptKey, "打开原因不会清除播放器状态");
  assert.equal(p.writes.some((entry) => Object.hasOwn(entry, "secondSubtitle")), false);
  assert.equal(p.translations.length, 1, "用户修复前不得继续派发 AI");
});

test("provider and model changes unblock an auth failure and dismiss its prompt before the next batch succeeds", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    guidance: { entrySeen: true, aiCostAcknowledged: true },
  }, { deferReadiness: true });
  p.setCues("en", [
    { startMs: 4000, endMs: 7000, text: "First." },
    { startMs: 44000, endMs: 47000, text: "Second." },
  ]);
  p.video.currentTime = 5;
  p.hold();
  p.report([english]);
  p.answerReadiness({ configured: true, cacheIdentity: { providerId: "old", model: "old-model", modelParametersKey: "{}" } });
  await waitFor(() => p.translations.length === 1, "原 provider 批次未派发");
  p.translations[0].respond({ ok: false, errorCode: "auth" });
  await waitFor(() => p.prompt()?.title === "playbackTranslationAuth", "401 提示未显示");
  p.video.currentTime = 45;
  p.video.emit("timeupdate");
  await p.advance(30000);
  assert.equal(p.translations.length, 1, "401 后不得派发后续批次");
  const previousReadinessCount = p.readiness.length;
  p.storageChange({ aiProviderId: "new", providers: [{ id: "new", model: "new-model" }] });
  await waitFor(() => p.readiness.length > previousReadinessCount, "provider 变更未刷新 readiness");
  const nextIdentity = { providerId: "new", model: "new-model", modelParametersKey: "{}" };
  p.answerReadiness({ configured: true, cacheIdentity: nextIdentity });
  await waitFor(() => p.translations.length === 2, "provider 变更后未恢复派发");
  assert.deepEqual(JSON.parse(JSON.stringify(p.translations[1].message.identity)), nextIdentity);
  assert.equal(p.translations[1].message.items[0].id, "1");
  assert.equal(p.prompt(), null, "无需等新批次成功就应撤下旧 C 类提示");
  assert.equal(p.state().translationStatus.failure, null);
  p.translations[1].respond({ items: [{ id: "1", text: "第二句恢复。" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "第二句恢复。", "新 provider 译文未显示");
});

test("user-action failures without a language match still offer settings and reason actions", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    guidance: { entrySeen: true, aiCostAcknowledged: true },
  });
  p.hold();
  p.report([english, french]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  p.translations[0].respond({ ok: false, errorCode: "quota" });
  await waitFor(() => p.prompt()?.title === "playbackTranslationQuota", "额度提示未显示");
  assert.equal(p.prompt().primary.label, "serviceChangeModel");
  assert.equal(p.prompt().secondary.label, "playbackViewReason");
  p.video.emit("seeked");
  await p.advance(30000);
  assert.equal(p.translations.length, 1, "用户修复类失败不得重试");
});

test("AI failure prompt clears on second source changes and media changes", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, guidance: { entrySeen: true, aiCostAcknowledged: true } });
  p.hold();
  p.report([english, french]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  p.translations[0].respond({ ok: false, errorCode: "auth" });
  await waitFor(() => p.prompt()?.title === "playbackTranslationAuth", "AI 失败提示未显示");
  await p.menuAction({ type: "secondSubtitle", value: { kind: "track", trackKey: "fr" } });
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState().resolved.second.source)), { kind: "track", key: "fr", language: "fr" });
  assert.equal(p.prompt(), null, "来源改变必须清除旧 AI 失败提示");
  await p.menuAction({ type: "secondSubtitle", value: { kind: "ai" } });
  await waitFor(() => p.translations.length === 2, "切回 AI 后未派发");
  p.translations[1].respond({ ok: false, errorCode: "auth" });
  await waitFor(() => p.prompt()?.title === "playbackTranslationAuth", "新的 AI 失败应能再次提示");
  p.next();
  await p.advance(500);
  assert.equal(p.prompt(), null, "换片必须清除旧 AI 失败提示");
});
test.each(["ready", "timeout"])("first-cue wait resumes after asynchronous pause: %s", async (mode) => {
  const p = await page({ secondSubtitle: { kind: "ai" }, aiWaitForFirstSubtitle: true });
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  p.video.play();
  await flush();
  assert.equal(p.video.paused, true);
  assert.equal(p.video.pauseCount, 1);
  if (mode === "ready") {
    p.translations[0].respond({ items: [{ id: "0", text: "你好" }] });
    await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "你好", "首句译文未显示");
  } else {
    await p.advance(3000);
    assert.equal(p.frame().secondaryCues.length, 0);
  }
  assert.equal(p.video.paused, false, "扩展自己暂停且用户未操作，译文就绪或 3 秒到期应恢复播放");
  assert.equal(p.video.playCount, 2);
});
test("manual pause during the wait prevents automatic playback and only the waited video resumes", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, aiWaitForFirstSubtitle: true });
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  p.video.play();
  await flush();
  p.video.pause();
  await flush();
  p.translations[0].respond({ items: [{ id: "0", text: "你好" }] });
  await waitFor(() => p.translations[0].answered, "回包未结算");
  assert.equal(p.video.paused, true);
  assert.equal(p.video.playCount, 1);

  const swapped = await page({ secondSubtitle: { kind: "ai" }, aiWaitForFirstSubtitle: true });
  swapped.hold();
  swapped.report([english]);
  await waitFor(() => swapped.translations.length === 1, "AI 批次未派发");
  swapped.video.play();
  await flush();
  const next = swapped.replaceVideo();
  swapped.translations[0].respond({ items: [{ id: "0", text: "你好" }] });
  await flush();
  assert.equal(swapped.video.playCount, 1);
  assert.equal(next.playCount, 0, "只恢复自己暂停的那个 video");
});
test("the AI row reports a pending role only while a translation can still arrive", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.hold();
  p.report([english]);
  await waitFor(() => p.frame()?.pending?.secondary === true, "在途批次未报告等待角色");
  assert.equal(p.frame().secondaryCues.length, 0);
  p.translations[0].respond({ items: [{ id: "0", text: "你好。" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "你好。", "译文未显示");
  assert.deepEqual(JSON.parse(JSON.stringify(p.frame().pending)), {});

  const failing = await page({ secondSubtitle: { kind: "ai" } });
  failing.hold();
  failing.report([english]);
  await waitFor(() => failing.translations.length === 1, "AI 批次未派发");
  failing.translations[0].respond({ ok: false, errorCode: "auth" });
  await waitFor(() => failing.state().translationStatus.failure?.reason === "auth", "失败未落到状态");
  assert.deepEqual(JSON.parse(JSON.stringify(failing.frame().pending)), {});
  assert.equal(failing.state().translationStatus.failure.reason, "auth");
});
test("renaming a provider preserves accepted text for the same identity", async () => {
  // 改名不改缓存身份：重新 hydrate 同一身份的 cue 投影，不重新请求。
  const p = await page({ secondSubtitle: { kind: "ai" } }, {
    cueReader: (_message, callback) => callback({ ok: true, rows: [{ id: "0", text: "你好" }] }),
  });
  p.hold();
  p.report([english]);
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "你好", "缓存命中未直接显示");
  assert.equal(p.translations.length, 0, "缓存命中不得派发");
  p.storageChange({ providers: [{ id: "p", name: "Renamed", model: "actual" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "你好", "改名后未恢复已接受译文");
  assert.equal(p.translations.length, 0, "改名不得重新派发");
});
test("provider and model isolate translations, reject late results and restore each identity", async () => {
  // 后台 cue 缓存按身份隔离：切回已完成身份时只 hydrate，不再请求。
  const persisted = new Map();
  const p = await page({ secondSubtitle: { kind: "ai" } }, {
    deferReadiness: true,
    cueReader: (message, callback) => {
      const key = `${message.cacheIdentity.providerId}:${message.cacheIdentity.model}`;
      callback({ ok: true, rows: persisted.get(key) ?? [] });
    },
  });
  p.hold();
  p.report([english]);
  await flush();
  assert.equal(p.translations.length, 0, "身份未知前不派发");
  p.answerReadiness({
    configured: true,
    cacheIdentity: { providerId: "p", model: "m", modelParametersKey: "{}" },
  });
  await waitFor(() => p.translations.length === 1, "身份就绪后未派发");
  const base = p.translations[0];
  assert.deepEqual(JSON.parse(JSON.stringify(base.message.identity)), {
    providerId: "p",
    model: "m",
    modelParametersKey: "{}",
  });
  base.respond({ items: [{ id: "0", text: "模型一" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "模型一", "模型一译文未显示");

  p.storageChange({ providers: [] });
  await waitFor(() => p.frame()?.secondaryCues?.length === 0, "配置变化未撤下旧译文");
  p.answerReadiness({
    configured: true,
    cacheIdentity: { providerId: "p", model: "m2", modelParametersKey: "{}" },
  });
  await waitFor(() => p.translations.length === 2, "换模型后未重新派发");
  p.translations.at(-1).respond({ items: [{ id: "0", text: "模型二" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "模型二", "模型二译文未显示");

  p.storageChange({ providers: [] });
  await waitFor(() => p.frame()?.secondaryCues?.length === 0, "配置变化未撤下模型二译文");
  p.answerReadiness({
    configured: true,
    cacheIdentity: { providerId: "q", model: "m2", modelParametersKey: "{}" },
  });
  await waitFor(() => p.translations.length === 3, "换服务后未重新派发");
  // 服务二这块先不回包：换到下一个服务后它仍是真正在途的旧块。
  const stale = p.translations.at(-1);
  p.storageChange({ providers: [] });
  await waitFor(() => p.frame()?.secondaryCues?.length === 0, "配置变化未撤下在途块");
  p.answerReadiness({
    configured: true,
    cacheIdentity: { providerId: "r", model: "m2", modelParametersKey: "{}" },
  });
  await waitFor(() => p.translations.length === 4, "换服务后未重新派发第二批");
  p.translations.at(-1).respond({ items: [{ id: "0", text: "服务三" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "服务三", "服务三译文未显示");
  // 旧块的迟到接受必须被 fence 丢弃。
  stale.respond({ items: [{ id: "0", text: "迟到旧译文" }] });
  await flush();
  p.video.emit("timeupdate");
  await flush();
  assert.equal(p.frame().secondaryCues[0].text, "服务三", "迟到接受不得覆盖");

  const requests = p.translations.length;
  persisted.set("p:m2", [{ id: "0", text: "模型二" }]);
  p.storageChange({ providers: [] });
  await waitFor(() => p.frame()?.secondaryCues?.length === 0, "配置变化未撤下服务三译文");
  p.answerReadiness({
    configured: true,
    cacheIdentity: { providerId: "p", model: "m2", modelParametersKey: "{}" },
  });
  await waitFor(
    () => p.frame()?.secondaryCues?.[0]?.text === "模型二",
    "回到已完成身份未从 cue 缓存恢复",
  );
  assert.equal(p.translations.length, requests, "回到已完成身份只 hydrate，不再请求");
});
test("late persistent cache reads cannot restore a replaced model's text", async () => {
  // 读取按身份 fence：旧身份的迟到响应既不投影正文，也不启动旧块。
  const reads = [];
  const p = await page(
    { secondSubtitle: { kind: "ai" } },
    { deferReadiness: true, cueReader: (message, callback) => reads.push({ message, callback }) },
  );
  p.report([english]);
  await flush();
  assert.equal(reads.length, 0);
  p.answerReadiness({
    configured: true,
    cacheIdentity: { providerId: "p", model: "old", modelParametersKey: "{}" },
  });
  await waitFor(() => reads.length === 1, "旧模型缓存读取未发起");
  p.storageChange({ providers: [] });
  await flush();
  p.answerReadiness({
    configured: true,
    cacheIdentity: { providerId: "p", model: "new", modelParametersKey: "{}" },
  });
  await waitFor(() => reads.length === 2, "新模型缓存读取未发起");
  reads[1].callback({ ok: true, rows: [{ id: "0", text: "当前持久译文" }] });
  await waitFor(
    () => p.frame()?.secondaryCues?.[0]?.text === "当前持久译文",
    "当前模型持久译文未恢复",
  );
  reads[0].callback({ ok: true, rows: [{ id: "0", text: "旧模型持久译文" }] });
  await flush();
  p.video.emit("timeupdate");
  await flush();
  assert.equal(p.frame().secondaryCues[0].text, "当前持久译文");
  assert.equal(p.translations.length, 0, "缓存命中不得派发");
});
test("the AI source stays independent of the displayed native rows", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    aiSource: { kind: "language", language: "es" },
  });
  p.hold();
  p.report([english, french, spanish]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  assert.equal(p.translations[0].message.sourceLanguage, "es");
  assert.equal(p.pageState().resolved.aiSourceTrackKey, "es");
  assert.equal(p.pageState().resolved.first.source.key, "en");
});
test("block.open carries the planned source cue index and time bounds", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.hold();
  p.setCues("en", [
    { startMs: 1200, endMs: 2400, text: "First." },
    { startMs: 3100, endMs: 4800, text: "Second." },
  ]);
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "planned translation block was not opened");
  assert.deepEqual(JSON.parse(JSON.stringify(p.translations[0].message.subtitleRange)), {
    firstIndex: 0, lastIndex: 1, startMs: 1200, endMs: 4800,
  });
});

// ---------------------------------------------------------------------------
// 日语注音
// ---------------------------------------------------------------------------
for (const [rate, leadMs] of [[1, 60000], [2, 120000]]) {
  test(`Japanese annotation includes every cue in the ${rate}x time window`, () => {
    const timeMs = 37500;
    const future = Array.from({ length: 48 }, (_, index) => ({
      startMs: timeMs + (index + 1) * 2500,
      endMs: timeMs + (index + 1) * 2500 + 1000,
      text: `日本語の字幕${index}。`,
    }));
    const active = { startMs: timeMs - 500, endMs: timeMs + 500, text: "現在の字幕。" };
    const timeline = [
      { startMs: timeMs - 2000, endMs: timeMs - 1, text: "過去の字幕。" },
      active,
      ...future,
      { startMs: timeMs + 120001, endMs: timeMs + 121000, text: "範囲外の字幕。" },
    ];
    const settings = { ...createDefaultSettings("zh-CN"),
      secondSubtitle: { kind: "off" }, aiJapaneseRuby: true };
    const session = { ...createPlaybackSession({ mediaId: "netflix:42", contextKey: "netflix:42" }, settings),
      nativeSelection: { contextKey: "netflix:42", revision: 1, state: "selected", trackKey: japanese.key } };
    const resolved = resolveSubtitles(settings, session, [japanese], true);
    let prepared;
    renderPlayback({
      settings, session, resolved, timeMs, rate, active: true, epoch: 1, notice: null,
      timelines: { first: timeline, second: [], source: [], placeholder: [] },
      translation: {},
      annotation: { update: (input) => { prepared = input.rows; }, decorate: (cues) => cues, requestFor: () => null },
      overlay: { render() {} },
    });
    assert.deepEqual(prepared.map(({ body }) => body),
      [active, ...future.filter(({ startMs }) => startMs <= timeMs + leadMs)].map(({ text }) => text),
      "注音必须包含时间窗口内全部行（含右边界），不能被 11 组截断或越过时间上限");
  });
}

test("native Japanese annotation prepares independently while AI translation is off", async () => {
  const p = await page({ secondSubtitle: { kind: "off" }, aiJapaneseRuby: true });
  p.emit("ja");
  p.setCues("ja", [{ startMs: 0, endMs: 3000, text: "私は田中です" }]);
  p.report([japanese]);
  await waitFor(
    () => p.annotations.some(({ message }) => message.type === "BILAYER_PREPARE_JA_ANNOTATION"),
    "注音准备未发起",
  );
  const prepares = p.annotations.filter(
    ({ message }) => message.type === "BILAYER_PREPARE_JA_ANNOTATION",
  );
  assert.equal(prepares.at(-1).message.items[0].body, "私は田中です");
  assert.equal(prepares.at(-1).message.contextCount, 2);
  assert.equal(p.translations.length, 0);
});

async function pausedJapaneseAnnotationPage(stored = {}) {
  const p = await page({ secondSubtitle: { kind: "off" }, aiJapaneseRuby: true, ...stored });
  p.holdAnnotations();
  p.emit("ja");
  p.setCues("ja", [{ startMs: 0, endMs: 3000, text: "生物" }]);
  p.report([japanese]);
  return p;
}

function annotationPrepares(page) {
  return page.annotations.filter(({ message }) => message.type === "BILAYER_PREPARE_JA_ANNOTATION");
}

function answerReading(prepare, reading) {
  const [{ id, bodyVersion }] = prepare.message.items;
  prepare.respond({ items: [{ id, bodyVersion, status: "cached", selections: [
    { start: 0, end: 2, surface: "生物", reading },
  ] }] });
}

test("BIL-004 repairs failed Japanese annotation on a same-provider credential edit", async () => {
  const provider = { id: "p", model: "m", apiKey: "invalid" };
  const p = await pausedJapaneseAnnotationPage({ aiProviderId: provider.id, providers: [provider] });
  await waitFor(() => annotationPrepares(p).length === 1, "注音准备未发起");
  annotationPrepares(p)[0].respond({ ok: false, errorCode: "auth" });
  await flush();
  assert.equal(p.frame().primaryCues[0].text, "生物");
  assert.equal(p.frame().primaryCues[0].annotations, undefined);
  assert.equal(annotationPrepares(p).length, 1, "失败结果在修复前不应反复派发");

  p.storageChange({ providers: [{ ...provider, apiKey: "repaired" }] });
  await waitFor(() => annotationPrepares(p).length === 2, "凭证修复后同一句未重新准备注音");
  answerReading(annotationPrepares(p)[1], "せいぶつ");
  await waitFor(() => p.frame().primaryCues[0]?.annotations?.[0]?.reading === "せいぶつ", "修复后的读音未显示");
});

test("background clear-current cancels both streaming blocks and discards their late rows", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.hold();
  p.setCues("en", Array.from({ length: 80 }, (_, index) => ({
    startMs: index * 1000, endMs: index * 1000 + 900, text: `Line ${index}.`,
  })));
  p.report([english]);
  await waitFor(() => p.translations.length === 2, "两个翻译块未开出");
  const [first, second] = p.translations;
  const firstId = first.message.expectedIds[0];
  first.accept(firstId, "清除前的译文");
  assert.equal(p.frame().secondaryCues[0].text, "清除前的译文");
  const sourceText = p.frame().primaryCues[0].text;

  const cacheSender = { id: "self", url: "chrome-extension://self/background.js" };
  assert.equal(p.cacheAction("clear-current", cacheSender, "netflix:99"), undefined);
  assert.ok(!first.port.closed && !second.port.closed);
  assert.equal(p.cacheAction("clear-current", cacheSender, "netflix:42")?.ok, true);

  const cancellations = p.sends.filter(({ type, message }) =>
    type === "BILAYER_TRANSLATION_BLOCK" && message.type === "block.cancel");
  assert.deepEqual(cancellations.map(({ message }) => message.blockId).sort(),
    [first.message.blockId, second.message.blockId].sort());
  assert.ok(first.port.closed && second.port.closed);
  const { blockId, contextKey, generation, planRevision } = first.message;
  p.events.message({ type: "BILAYER_TRANSLATION_BLOCK_EVENT", message: {
    type: "block.accepted", blockId, contextKey, generation, planRevision,
    id: firstId, text: "迟到的旧译文", acceptedAt: Date.now(),
  } }, cacheSender, () => {});
  assert.equal(p.frame().primaryCues[0].text, sourceText);
  assert.equal(p.frame().secondaryCues[0]?.text ?? "", "");

  await waitFor(() => p.translations.length > 2, "清理后没有为本片重新开块");
  p.translations[2].accept(firstId, "清除后的译文");
  assert.equal(p.frame().secondaryCues[0].text, "清除后的译文");
});

test("retranslate bypasses the current video’s cached text and the next video still hydrates normally", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } }, {
    cueReader(message, callback) {
      const text = message.mediaId === "netflix:42" ? "本片已存译文" : "下一片已存译文";
      callback({ ok: true, rows: [{ id: "0", text }] });
    },
  });
  p.hold();
  p.report([english]);
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "本片已存译文", "本片缓存未显示");
  assert.equal(p.translations.length, 0);

  assert.equal(p.cacheAction("retranslate", undefined, "netflix:42")?.ok, true);
  await waitFor(() => p.translations.length === 1, "重译未发出真实块");
  const request = p.translations[0];
  assert.equal(request.message.mediaId, "netflix:42");
  assert.equal(request.message.replaceCachedCues, true);
  request.respond({ items: [{ id: "0", text: "本片重新翻译的字幕" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "本片重新翻译的字幕", "重新翻译的正文未显示");

  p.next();
  await p.advance(500);
  p.report([english]);
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "下一片已存译文", "换片后正常缓存未恢复");
  assert.equal(p.translations.length, 1, "重译指令不能让下一片重新付费翻译");
});

for (const action of ["clear-current", "clear-all"]) {
  test(`BIL-004 ${action} removes and reloads visible Japanese annotation`, async () => {
    const p = await pausedJapaneseAnnotationPage();
    await waitFor(() => annotationPrepares(p).length === 1, "注音准备未发起");
    answerReading(annotationPrepares(p)[0], "せいぶつ");
    await waitFor(() => p.frame().primaryCues[0]?.annotations?.[0]?.reading === "せいぶつ", "原读音未显示");

    assert.equal(p.cacheAction("clear-current", undefined, "netflix:43"), undefined);
    assert.equal(p.cacheAction("retranslate", undefined, "netflix:42")?.ok, false, "只有注音时没有可重译的字幕");
    await flush();
    assert.equal(p.frame().primaryCues[0].annotations[0].reading, "せいぶつ");
    assert.equal(annotationPrepares(p).length, 1, "异片清除和重译应保留注音");

    assert.equal(p.cacheAction(action, undefined, action === "clear-current" ? "netflix:42" : undefined)?.ok, true);
    assert.equal(p.frame().primaryCues[0].text, "生物");
    assert.equal(p.frame().primaryCues[0].annotations, undefined, "清除后暂停帧仍显示旧读音");
    await waitFor(() => annotationPrepares(p).length === 2, "清除后同一句未重新准备注音");
    answerReading(annotationPrepares(p)[1], "なまもの");
    await waitFor(() => p.frame().primaryCues[0]?.annotations?.[0]?.reading === "なまもの", "重新准备的读音未显示");
  });
}

test("Japanese source annotation and pure translation prepare in parallel", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    aiJapaneseRuby: true,
    aiSource: { kind: "language", language: "ja" },
  });
  p.hold();
  p.emit("ja");
  p.setCues("ja", [{ startMs: 0, endMs: 3000, text: "私は田中です" }]);
  p.report([japanese]);
  await waitFor(
    () =>
      p.translations.length === 1 &&
      p.annotations.some(({ message }) => message.type === "BILAYER_PREPARE_JA_ANNOTATION"),
    "翻译与注音未同时准备",
  );
  const request = p.translations[0].message;
  assert.deepEqual(Object.keys(request.items[0]).sort(), ["approxStartMs", "id", "occurrenceIndex", "text"]);
  assert.equal(Object.hasOwn(request, "annotationCapture"), false);
  assert.equal(Object.hasOwn(request, "japaneseRuby"), false);
  p.translations[0].respond({
    items: [{ id: "0", text: "我是田中", readings: ["malformed legacy data"] }],
  });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "我是田中", "译文未显示");
  assert.equal(Object.hasOwn(p.frame().secondaryCues[0], "readings"), false);
});
test("Japanese target annotation waits for an accepted translation body", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, aiJapaneseRuby: true, myLanguage: "ja" });
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  assert.equal(
    p.annotations.some(({ message }) => message.type === "BILAYER_PREPARE_JA_ANNOTATION"),
    false,
    "译文落地前不注音",
  );
  p.translations[0].respond({ items: [{ id: "0", text: "私は田中です" }] });
  await waitFor(
    () => p.annotations.some(({ message }) => message.type === "BILAYER_PREPARE_JA_ANNOTATION"),
    "译文落地后未发起注音",
  );
  const prepares = p.annotations.filter(
    ({ message }) => message.type === "BILAYER_PREPARE_JA_ANNOTATION",
  );
  assert.equal(prepares.at(-1).message.items[0].body, "私は田中です");
});
test("the annotation scheduler dispatches through the translation gate and fences stale callers", async () => {
  const live = await page({ secondSubtitle: { kind: "off" }, aiJapaneseRuby: true });
  live.holdAnnotations();
  live.emit("ja");
  live.setCues("ja", [{ startMs: 0, endMs: 3000, text: "私は田中です" }]);
  live.report([japanese]);
  await waitFor(
    () => live.annotations.some(({ message }) => message.type === "BILAYER_PREPARE_JA_ANNOTATION"),
    "注音准备未发起",
  );
  const prepare = live.annotations.find(
    ({ message }) => message.type === "BILAYER_PREPARE_JA_ANNOTATION",
  );
  prepare.respond({ dispatches: [{ nonce: "n1", cueIds: ["a0"] }] });
  await waitFor(
    () => live.annotations.some(({ message }) => message.type === "BILAYER_DISPATCH_JA_ANNOTATION"),
    "注音派发未发生",
  );
  const dispatched = live.annotations.filter(
    ({ message }) => message.type === "BILAYER_DISPATCH_JA_ANNOTATION",
  );
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].message.nonce, "n1");

  const stale = await page({ secondSubtitle: { kind: "off" }, aiJapaneseRuby: true });
  stale.holdAnnotations();
  stale.emit("ja");
  stale.setCues("ja", [{ startMs: 0, endMs: 3000, text: "私は田中です" }]);
  stale.report([japanese]);
  await waitFor(
    () => stale.annotations.some(({ message }) => message.type === "BILAYER_PREPARE_JA_ANNOTATION"),
    "注音准备未发起",
  );
  const pending = stale.annotations.find(
    ({ message }) => message.type === "BILAYER_PREPARE_JA_ANNOTATION",
  );
  stale.go("https://www.netflix.com/watch/43");
  await stale.advance(500);
  await flush();
  pending.respond({ dispatches: [{ nonce: "n2", cueIds: ["a0"] }] });
  await waitFor(
    () =>
      stale.annotations.some(
        ({ message }) => message.type === "BILAYER_CANCEL_JA_ANNOTATION" && message.nonce === "n2",
      ),
    "过期调用方未收到取消",
  );
  assert.equal(
    stale.annotations.some(({ message }) => message.type === "BILAYER_DISPATCH_JA_ANNOTATION"),
    false,
    "过期调用方不得派发",
  );
  assert.equal(
    stale.annotations.some(
      ({ message }) => message.type === "BILAYER_CANCEL_JA_ANNOTATION" && message.nonce === "n2",
    ),
    true,
  );
});

test("strict Native issues no AI requests until its missing-card AI action is explicitly chosen", async () => {
  const p = await page({ secondSubtitle: { kind: "native" }, guidance: { entrySeen: true, aiCostAcknowledged: true } });
  p.hold();
  p.report([english]);
  await flush();
  assert.equal(p.pageState().resolved.second.reason, "secondMissing");
  assert.equal(p.prompt()?.title, "playbackNativeMissingTitle:langZhHans");
  p.video.emit("timeupdate");
  await p.advance(1000);
  await flush();
  assert.equal(p.translations.length, 0);
  p.prompt().secondary.run();
  await waitFor(() => p.translations.length === 1, "显式改用 AI 后未派发");
  assert.equal(p.pageState().resolved.secondChoice.kind, "ai");
  assert.equal(p.pageState().settings.secondSubtitle.kind, "native");
  assert.equal(p.writes.length, 0);
});

test("failure recovery pins a native track matching the effective target override instead of global My language", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, guidance: { entrySeen: true, aiCostAcknowledged: true } });
  p.hold();
  await p.menuAction({ type: "targetLanguage", language: "fr" });
  p.report([english, chinese, french]);
  await waitFor(() => p.translations.length === 1, "覆盖目标后的 AI 请求未派发");
  assert.equal(p.translations[0].message.targetLanguage, "fr");
  p.translations[0].respond({ ok: false, errorCode: "auth" });
  await waitFor(() => p.prompt()?.title === "playbackTranslationAuth", "认证恢复动作未显示");
  await p.menuAction({ type: "secondSubtitle", value: { kind: "track", trackKey: "fr" } });
  await waitFor(() => p.pageState().resolved.second.source.key === "fr", "恢复误用了全局语言轨");
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState().resolved.secondChoice)), { kind: "track", trackKey: "fr" });
  assert.equal(p.pageState().settings.myLanguage, "zh-Hans");
  assert.equal(p.writes.length, 0);
  p.video.emit("seeked");
  await p.advance(1000);
  assert.equal(p.translations.length, 1);
});

test.each([
  ["human", ["site-translation", "asr", "human"]],
  ["asr", ["site-translation", "asr"]],
  ["site-translation", ["site-translation"]],
])("failure recovery uses target %s with the same platform priority as Native", async (expected, origins) => {
  const p = await page({ secondSubtitle: { kind: "ai" }, guidance: { entrySeen: true, aiCostAcknowledged: true } });
  const candidates = origins.map((origin) => ({ ...track(`recover-${origin}`, "zh-Hans", origin),
    ...(origin === "site-translation" ? { baseTrackKey: "en" } : {}) }));
  for (const candidate of candidates) p.setCues(candidate.key, [{ startMs: 0, endMs: 3000, text: "平台字幕" }]);
  p.hold();
  p.report([english, ...candidates]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  p.translations[0].respond({ ok: false, errorCode: "auth" });
  await waitFor(() => p.prompt()?.title === "playbackTranslationAuth", "认证恢复动作未显示");
  await p.menuAction({ type: "secondSubtitle", value: { kind: "track", trackKey: `recover-${expected}` } });
  await waitFor(() => p.pageState().resolved.second.source.key === `recover-${expected}`, "恢复没有按平台优先级选轨");
  await waitFor(() => p.frame()?.secondaryCues[0]?.text === "平台字幕", "恢复轨未实际显示");
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState().resolved.secondChoice)), { kind: "track", trackKey: `recover-${expected}` });
  assert.equal(p.translations.length, 1);
  assert.equal(p.writes.length, 0);
});
test("content hydration, block dispatch, and rendering share sourceVersion across edits, insertions, regrouping, and restore", async () => {
  const cacheByVersion = new Map();
  const readCalls = [];
  const cueReader = (message, callback) => {
    readCalls.push(message);
    const key = JSON.stringify([message.mediaId, message.sourceTrackKey, message.sourceVersion, message.sourceLanguage, message.targetLanguage]);
    callback({ ok: true, rows: cacheByVersion.get(key) ?? [] });
  };
  const originalCues = [
    { startMs: 0, endMs: 2000, text: "First line." },
    { startMs: 2000, endMs: 4000, text: "Second line." },
  ];
  const sameCountEdited = [
    { startMs: 0, endMs: 2000, text: "First line." },
    { startMs: 2000, endMs: 4000, text: "Second line revised." },
  ];
  const insertedShift = [
    { startMs: 0, endMs: 1000, text: "Inserted intro." },
    { startMs: 1000, endMs: 2000, text: "First line." },
    { startMs: 2000, endMs: 4000, text: "Second line." },
  ];
  const regroupedMerged = [
    { startMs: 0, endMs: 4000, text: "First line. Second line." },
  ];
  const p = await page({ cueReader });
  p.video.currentTime = 2.5;
  p.video.emit("timeupdate");
  p.hold();
  p.emit("en");
  p.setCues("en", originalCues);
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "首次原时间线块未派发");
  const firstOpen = p.translations[0].message;
  assert.match(firstOpen.sourceVersion ?? "", /^[0-9a-f]{64}$/, "block.open 必须携带 64 位十六进制 sourceVersion");
  assert.equal(readCalls.at(-1).sourceVersion, firstOpen.sourceVersion, "hydrate 与 block.open 必须共用同一 sourceVersion");
  const firstCacheKey = JSON.stringify([firstOpen.mediaId, firstOpen.sourceTrackKey, firstOpen.sourceVersion, firstOpen.sourceLanguage, firstOpen.targetLanguage]);
  cacheByVersion.set(firstCacheKey, [{ id: "0", text: "第一句" }, { id: "1", text: "第二句" }]);
  p.translations[0].respond({ items: [{ id: "0", text: "第一句" }, { id: "1", text: "第二句" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "第二句", "原时间线第二句未渲染");

  // 同轨同数量换正文、插入 cue 位置位移、合并分组变化：每次都切到新版本且不渲染旧位置译文。
  const seenVersions = new Set([firstOpen.sourceVersion]);
  for (const [label, nextCues] of [
    ["同轨同数量换正文", sameCountEdited],
    ["插入 cue 位置位移", insertedShift],
    ["合并分组变化", regroupedMerged],
  ]) {
    const prevBlocks = p.translations.length;
    p.setCues("en", nextCues);
    p.report([english, spanish]);
    p.emit("es");
    p.report([english, spanish]);
    p.emit("en");
    p.report([english]);
    await waitFor(() => p.translations.length === prevBlocks + 1, `${label} 未重新派发新块`);
    const nextOpen = p.translations.at(-1).message;
    assert.match(nextOpen.sourceVersion ?? "", /^[0-9a-f]{64}$/);
    assert.equal(seenVersions.has(nextOpen.sourceVersion), false, `${label} 必须产出新 sourceVersion`);
    seenVersions.add(nextOpen.sourceVersion);
    assert.equal(readCalls.at(-1).sourceVersion, nextOpen.sourceVersion);
    assert.equal(p.frame()?.secondaryCues?.[0]?.text ?? "", "", `${label} 不得渲染旧位置译文`);
  }

  // 恢复完全相同的旧正文与时间线：命中原缓存并直接渲染，不发新翻译块。
  const blocksBeforeRestore = p.translations.length;
  p.setCues("en", structuredClone(originalCues));
  p.report([english, spanish]);
  p.emit("es");
  p.report([english, spanish]);
  p.emit("en");
  p.report([english]);
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "第二句", "恢复原时间线后未命中原缓存并渲染");
  assert.equal(readCalls.at(-1).sourceVersion, firstOpen.sourceVersion);
  assert.equal(p.translations.length, blocksBeforeRestore, "恢复原时间线命中原缓存不得派发新翻译块");
});

test("aiTargetLanguage override changes AI target and cache identity without reloading platform tracks or clearing session overrides", async () => {
  const cacheByTarget = new Map();
  const readTargets = [];
  const p = await page(
    { myLanguage: "zh-Hans", aiTargetLanguage: "inherit", secondSubtitle: { kind: "ai" }, guidance: { entrySeen: true, aiCostAcknowledged: true } },
    {
      cueReader: (message, callback) => {
        readTargets.push(message.targetLanguage);
        callback({ ok: true, rows: cacheByTarget.get(message.targetLanguage) ?? [] });
      },
    },
  );
  p.hold();
  p.report([english, chinese]);
  await waitFor(() => p.translations.length === 1, "继承态首块未派发");
  assert.equal(p.translations[0].message.targetLanguage, "zh-Hans");
  p.translations[0].respond({ items: [{ id: "0", text: "你好" }] });
  cacheByTarget.set("zh-Hans", [{ id: "0", text: "你好" }]);
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "你好", "继承态译文未渲染");
  const loadsBeforeOverride = p.loads.length;

  // 覆盖 aiTargetLanguage：AI 目标变为 en 且发生缓存 miss，平台轨不重新加载，本片 secondOverride 不被清除。
  await p.menuAction({ type: "secondSubtitle", value: { kind: "ai" } });
  p.storageChange({ aiTargetLanguage: "en" });
  await waitFor(() => p.translations.length === 2, "覆盖 aiTargetLanguage 后未发新目标块");
  assert.equal(p.translations[1].message.targetLanguage, "en");
  assert.equal(readTargets.at(-1), "en", "覆盖后缓存读取应按新 effectiveAiTarget 查询并 miss");
  assert.equal(p.loads.length, loadsBeforeOverride, "aiTargetLanguage 变化不得触发平台轨重载");
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState().session.secondOverride)), { kind: "ai" });

  // 覆盖态改 myLanguage：AI 请求目标保持 en，不跟随 myLanguage。
  p.translations[1].respond({ items: [{ id: "0", text: "Hello EN" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "Hello EN", "覆盖态译文未渲染");
  p.storageChange({ myLanguage: "fr" });
  await flush();
  assert.equal(p.translations.length, 2, "覆盖态改 myLanguage 不得重派发 AI 请求");
  assert.equal(p.frame()?.secondaryCues?.[0]?.text, "Hello EN");

  // 回到继承态再改 myLanguage：AI 请求目标立即跟随。
  p.storageChange({ aiTargetLanguage: "inherit" });
  await waitFor(() => p.translations.length === 3, "切回继承态后未跟随 myLanguage");
  assert.equal(p.translations[2].message.targetLanguage, "fr");
});

test("firstSubtitle off suppresses AI dispatch and second line; failure notice hides batchId and yields to one-shot cards", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, guidance: { entrySeen: true, aiCostAcknowledged: true } });
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "首块未开");
  const blockId = p.translations[0].message.blockId;
  p.translations[0].respond({ ok: false, errorCode: "auth" });
  await waitFor(() => p.prompt()?.title === "playbackTranslationAuth", "认证失败提示未显示");
  assert.equal(p.prompt().batchId, blockId, "失败提示应携带隐藏 batchId");
  assert.equal(p.prompt().title.includes(blockId), false, "batchId 不得出现在可见标题中");
  assert.equal((p.prompt().message ?? "").includes(blockId), false, "batchId 不得出现在可见正文中");

  // 第一字幕关闭时：第二行不渲染，且不派发 AI 请求。
  const beforeOff = p.translations.length;
  p.emit(null, { state: "off" });
  await flush();
  assert.equal(p.frame()?.secondaryCues?.length ?? 0, 0, "第一字幕关闭时第二行必须为空");
  assert.equal(p.translations.length, beforeOff, "第一字幕关闭时不得派发 AI");
});

test("dismissing missing-provider status pill suppresses it across playback frames until source resets or video changes", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    guidance: { entrySeen: true, aiCostAcknowledged: true },
  }, { deferReadiness: true });
  p.report([english, french]);
  p.answerReadiness({ configured: false, notice: "Connect an AI service." });
  await waitFor(() => p.prompt()?.title === "promptAiDemand", "未显示连接 AI 状态胶囊");
  assert.equal(p.prompt()?.primary?.label, "promptConnect");
  assert.equal(p.prompt()?.secondary, undefined, "未连接 AI 时不提供查看原因");

  p.prompt().close();
  assert.equal(p.prompt(), null);
  p.video.emit("timeupdate");
  p.video.emit("seeked");
  await flush();
  assert.equal(p.prompt(), null, "关闭后同片后续帧不得反复弹出");

  // 切到原生轨再切回 AI：状态恢复提示资格。
  await p.menuAction({ type: "secondSubtitle", value: { kind: "track", trackKey: "fr" } });
  await p.menuAction({ type: "secondSubtitle", value: { kind: "ai" } });
  await waitFor(() => p.prompt()?.title === "promptAiDemand", "重新切回 AI 后应再次提示");

  // 再次关闭后切换下一视频：新媒体重新提示。
  p.prompt().close();
  assert.equal(p.prompt(), null);
  p.next();
  p.report([english]);
  p.answerReadiness({ configured: false, notice: "Connect an AI service." });
  await waitFor(() => p.prompt()?.title === "promptAiDemand", "换片后应重新提示");
});
