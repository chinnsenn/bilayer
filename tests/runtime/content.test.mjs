import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import {
  disposeAll,
  english,
  flush,
  french,
  identity,
  page,
  waitFor,
} from "./helpers/contentHarness.mjs";
afterEach(disposeAll);

// ---------------------------------------------------------------------------
// 显示与选轨：接管、覆盖、外部 Off、字幕源解析
// ---------------------------------------------------------------------------

test("display toggle hides both rows without selecting, clearing or redispatching AI; translationOnly is local", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.report([english]);
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "你好。en", "首行译文未落地");
  const sent = p.translations.length,
    loaded = p.loads.length;
  p.toggle();
  await flush();
  assert.equal(p.pageState().session.subtitlesVisible, false);
  assert.equal(Object.keys(p.frame()).length, 0);
  assert.equal(p.hidden.at(-1), true);
  p.toggle();
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "你好。en", "重新显示后译文未恢复");
  await p.menuAction({ type: "translationOnly", value: true });
  assert.equal(p.frame().primaryCues.length, 0);
  assert.equal(p.translations.length, sent);
  assert.equal(p.loads.length, loaded);
  assert.equal(p.selects.length, 0);
  assert.equal(p.writes.length, 0);
});
test("same-media context rebuild preserves overrides; new media and leaving restore defaults", async () => {
  const p = await page();
  p.report();
  await flush();
  await p.menuAction({ type: "visibility", value: false });
  await p.menuAction({ type: "swap" });
  await p.menuAction({ type: "timingOffset", value: 750 });
  await p.menuAction({ type: "translationOnly", value: true });
  await p.menuAction({ type: "targetLanguage", language: "ja" });
  p.rebuild();
  await p.advance(500);
  p.report();
  await flush();
  assert.equal(p.pageState().session.subtitlesVisible, false);
  assert.equal(p.pageState().session.timingOffsetMs, 750);
  assert.equal(p.pageState().session.firstSubtitleOnTop, false);
  assert.equal(p.pageState().session.targetLanguageOverride, "ja");
  p.next();
  await p.advance(500);
  p.report();
  await flush();
  assert.equal(p.pageState().session.subtitlesVisible, true);
  assert.equal(p.pageState().session.timingOffsetMs, 0);
  assert.equal(p.pageState().session.translationOnly, false);
  assert.equal(p.pageState().session.targetLanguageOverride, null);
  assert.equal(p.pageState().session.firstSubtitleOnTop, true);
  p.leave();
  await p.advance(500);
  assert.equal(p.hidden.at(-1), false);
});
test.each(["netflix", "youtube", "bilibili"])("%s external Off restores the previous track and hides both rows without a card", async (site) => {
  const p = await page({}, site);
  if (site === "bilibili") {
    p.announceBilibili("42", [english, french]);
    await p.advance(500);
  } else p.report([english, french]);
  p.emit("fr");
  await waitFor(() => p.frame()?.secondaryCues?.length > 0, "第二行未就绪");
  assert.equal(p.hidden.at(-1), true);
  p.emit(null);
  assert.equal(p.hidden.at(-1), false, "原生 Off 时立即撤掉覆盖样式");
  await p.advance(299);
  assert.equal(p.selects.length, 0);
  p.emit("en");
  await p.advance(1);
  assert.equal(p.selects.length, 0, "稳定前改选取消旧恢复");
  p.emit("fr");
  p.emit(null);
  await p.advance(300);
  await flush();
  assert.deepEqual(p.selects, ["fr"]);
  assert.equal(p.prompt(), null);
  assert.equal(p.pageState().session.subtitlesVisible, false);
  assert.equal(Object.keys(p.frame()).length, 0);
  assert.equal(p.hidden.at(-1), true, "宿主恢复轨道后仍遵守用户隐藏双层字幕的意愿");
  p.toggle();
  await waitFor(() => p.frame()?.secondaryCues?.length > 0, "切回显示未恢复双行");
  assert.equal(p.frame().primaryCues[0].text, "Hello.");
  assert.equal(p.pageState().nativeSelection.trackKey, "fr");
  await p.advance(2000);
  assert.deepEqual(p.selects, ["fr"], "自身写回不重复选轨");
  assert.equal(p.writes.length, 0);
});
test("an extension-owned temporary Off never hides or reselects the first track", async () => {
  const p = await page({ guidance: { entrySeen: true, aiCostAcknowledged: true } });
  p.report([english, french]);
  await flush();
  p.emit(null, "extension");
  await p.advance(1200);
  assert.equal(p.pageState().session.subtitlesVisible, true);
  assert.equal(p.selects.length, 0);
  assert.equal(p.prompt(), null);
  p.emit("en", "extension");
  await waitFor(() => p.frame()?.secondaryCues?.length > 0, "自身事务恢复后未显示双行");
});
test("Netflix startup Off selects the audio language without a card or saved preference", async () => {
  const p = await page({}, { initialSnapshot: { state: "off", trackKey: null, audioLanguage: "fr", recommendedTrackKey: null } });
  p.report([english, french]);
  await p.advance(999);
  assert.equal(p.selects.length, 0);
  await p.advance(1);
  await flush();
  assert.deepEqual(p.selects, ["fr"]);
  assert.equal(p.prompt(), null);
  assert.equal(p.pageState().session.subtitlesVisible, true);
  assert.equal(p.writes.length, 0);
});
test.each([
  { kind: "native" },
  { kind: "ai" },
])("first subtitle Off suppresses $kind rows and AI requests until native selection returns", async (secondSubtitle) => {
    const p = await page({ myLanguage: "fr", secondSubtitle, aiSource: { kind: "language", language: "fr" } });
    p.emit(null, "extension");
    p.report([english, french]);
    await flush();
    p.video.emit("timeupdate");
    await flush();
    assert.equal(p.frame().primaryCues.length, 0, "第一字幕 Off 不渲染第一行");
    assert.equal(p.frame().secondaryCues.length, 0, "第一字幕 Off 不渲染独立第二行");
    assert.equal(p.translations.length, 0, "第一字幕 Off 不发 AI 请求");
    p.emit("en");
    await waitFor(() => p.frame()?.secondaryCues?.length > 0, "原生选轨后双行未恢复");
    assert.equal(p.frame().primaryCues[0].text, "Hello.");
    p.dispose();
});
test.each(["netflix", "youtube", "bilibili"])("%s without text tracks shows only the no-subtitles notice", async (site) => {
  const p = await page({ guidance: { entrySeen: true } }, site);
  if (site === "bilibili") {
    p.announceBilibili("42", []);
    await p.advance(500);
  } else p.report([]);
  p.answerReadiness({ noSubtitlesNotice: "No subtitles" });
  p.emit(null, "extension");
  await p.advance(1000);
  assert.equal(p.notice().text, "playbackStatusNoneTitle");
  assert.equal(p.selects.length, 0);
  assert.equal(p.writes.length, 0);
  await p.advance(5000);
  assert.equal(p.notice(), null);
});
test("YouTube startup prefers the platform recommendation over audio language and never chooses from an unread list", async () => {
  const p = await page({}, { siteId: "youtube", initialSnapshot: {
    state: "off", trackKey: null, recommendedTrackKey: "en", audioLanguage: "fr",
  } });
  await flush();
  await p.advance(1100);
  assert.deepEqual(p.selects, []);
  p.report([english, french]);
  await p.advance(1000);
  await flush();
  assert.equal(p.selects.at(-1), "en");
});
test.each([null, "machine"])("YouTube startup excludes a leading site-translation track even when recommendation is %s", async (recommendedTrackKey) => {
  const p = await page({}, { siteId: "youtube", initialSnapshot: {
    state: "off", trackKey: null, recommendedTrackKey, audioLanguage: "zh-Hans",
  } });
  const machine = { ...english, key: "machine", language: "zh-Hans", origin: "site-translation", baseTrackKey: "fr" };
  p.report([machine, french, english]);
  await p.advance(1000);
  assert.deepEqual(p.selects, ["fr"]);
  assert.equal(p.pageState().nativeSelection.trackKey, "fr");
  assert.equal(p.prompt(), null);
});
test("same-track selection refreshes and reports do not dismiss the missing-second action card", async () => {
  const p = await page({
    myLanguage: "de", secondSubtitle: { kind: "native" },
  });
  p.report();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState().resolved.second)), { source: { kind: "none" }, status: "unavailable", reason: "secondMissing" });
  assert.equal(p.prompt().title, "playbackNativeMissingTitle:langDe");

  p.emit("en");
  assert.equal(p.prompt()?.title, "playbackNativeMissingTitle:langDe", "higher-revision same-track snapshot must preserve the card");
  await p.advance(6000);
  p.report();
  p.report();
  await flush();
  assert.equal(p.prompt()?.title, "playbackNativeMissingTitle:langDe", "repeated reports and elapsed passive-notice TTL must not consume the action card");

  p.prompt().close();
  await flush();
  assert.equal(p.pageState().resolved.second.source.kind, "none");
  assert.equal(p.writes.length, 0);
});
test("actual source and provider model parameters are carried through translation requests", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    aiSource: { kind: "language", language: "de" },
    aiCacheMode: "session",
  });
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  const request = p.translations[0].message;
  assert.deepEqual(JSON.parse(JSON.stringify(request.identity)), identity);
  assert.equal(request.sourceTrackKey, "en");
  assert.equal(request.mediaId, "netflix:42");
  assert.equal(p.pageState().resolved.aiSourceFallsBackToFirst, true);
  const count = p.translations.length;
  await p.menuAction({ type: "swap" });
  await flush();
  assert.equal(p.translations.length, count);
});
test("revision and context fences reject stale native events", async () => {
  const p = await page();
  p.report();
  await flush();
  p.emit("fr");
  await flush();
  p.emit("en", "external", { revision: 0 });
  assert.equal(p.pageState().nativeSelection.trackKey, "fr");
  p.emit("en", "external", { contextKey: "old", revision: 100 });
  assert.equal(p.pageState().nativeSelection.trackKey, "fr");
});
test("same-language auto emits one row and no translation", async () => {
  const p = await page({ myLanguage: "en" });
  p.report();
  await flush();
  assert.equal(p.frame().primaryCues[0].text, "Hello.");
  assert.equal(p.frame().secondaryCues.length, 0);
  assert.equal(p.translations.length, 0);
});
test("permission removal restores native rendering and disables display takeover", async () => {
  const p = await page();
  p.report();
  await flush();
  assert.equal(p.hidden.at(-1), true);
  p.revoke();
  await flush();
  assert.equal(p.hidden.at(-1), false);
  assert.equal(Object.keys(p.frame()).length, 0);
  p.toggle();
  assert.equal(p.pageState().session.subtitlesVisible, true);
});

test("disabling Bilayer globally or for the site releases native captions with an active cue", async () => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  p.report([english]);
  await flush();
  assert.equal(p.hidden.at(-1), true);
  for (const [disable, enable] of [
    [{ enabled: false }, { enabled: true }],
    [{ sites: { netflix: false } }, { sites: { netflix: true } }],
  ]) {
    p.storageChange(disable);
    await flush();
    assert.equal(p.hidden.at(-1), false);
    assert.deepEqual(Object.keys(p.frame()), []);
    p.storageChange(enable);
    await flush();
    assert.equal(p.hidden.at(-1), true);
    assert.equal(p.frame().primaryCues[0].text, "Hello.");
  }
});

test("source changes fence late translations with identical cue bodies", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.hold();
  p.report([english, french]);
  await waitFor(() => p.translations.length === 1, "第一来源批次未派发");
  p.emit("fr");
  await waitFor(() => p.translations.length === 2, "切源后新来源批次未派发");
  const [stale, current] = p.translations;
  assert.deepEqual(stale.message.items, current.message.items, "两条来源正文相同，fence 不能靠正文区分");
  assert.deepEqual(
    p.translations.map((entry) => entry.message.sourceTrackKey),
    ["en", "fr"],
  );
  current.respond();
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "你好。fr", "新来源译文未显示");
  stale.respond();
  await flush();
  // 旧回包即使被接受也不会自己触发绘制：显式走一次播放器时间更新，才看得见是否画错。
  p.video.emit("timeupdate");
  await flush();
  assert.equal(p.frame().secondaryCues[0].text, "你好。fr", "旧来源迟到回包不得覆盖新来源");
  assert.equal(p.translations.length, 2, "迟到回包不得触发重新派发");
});
test("an explicit per-video AI source that disappears leaves the second row empty and notifies", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, guidance: { entrySeen: true, aiCostAcknowledged: true } });
  p.report([english]);
  await flush();
  const dispatched = p.translations.length;
  await p.menuAction({ type: "aiSource", value: { kind: "track", trackKey: "fr" } });
  await flush();
  assert.equal(p.state().resolved.aiSourceTrackKey, null, "消失的显式源轨不得回落第一字幕");
  assert.equal(p.frame().secondaryCues.length, 0, "第二行必须留空");
  assert.deepEqual(JSON.parse(JSON.stringify(p.prompt())), {
    key: "status:vanished:netflix:42",
    title: "playbackSourceVanishedTitle",
    message: "playbackSourceVanishedBody",
    errorLabel: "playbackSessionChangeFailed",
    primary: { label: "playbackReselectSource" },
  });
  assert.equal(p.translations.length, dispatched, "没有可用来源时不派发翻译");
});
test("changing model parameters isolates a new translation and changing back reuses the original cache", async () => {
  // 参数摘要进入缓存身份：另一摘要必须重新请求，切回原摘要只从 cue 缓存 hydrate。
  const persisted = new Map();
  const p = await page({ secondSubtitle: { kind: "ai" } }, {
    cueReader: (message, callback) => callback({ ok: true, rows: persisted.get(message.cacheIdentity.modelParametersKey) ?? [] }),
  });
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "首个块未开");
  p.translations[0].respond({ items: [{ id: "0", text: "你好。en" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "你好。en", "首个译文未显示");
  persisted.set(identity.modelParametersKey, [{ id: "0", text: "你好。en" }]);
  p.parameters('{"temperature":1}');
  await waitFor(() => p.translations.length === 2, "参数变化后未重新派发");
  assert.equal(p.translations[1].message.identity.modelParametersKey, '{"temperature":1}');
  p.parameters(identity.modelParametersKey);
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "你好。en", "切回原参数后未复用缓存译文");
  assert.equal(p.translations.length, 2, "切回原参数只 hydrate，不得重新派发");
});

test("a complete empty startup report does not prevent selecting a later text track", async () => {
  const p = await page({ guidance: { entrySeen: true } }, { initialSnapshot: {
    state: "off", trackKey: null, audioLanguage: "fr", recommendedTrackKey: null,
  } });
  p.report([]);
  await p.advance(1000);
  assert.equal(p.selects.length, 0);
  p.report([english, french]);
  await p.advance(1000);
  assert.deepEqual(p.selects, ["fr"]);
  assert.equal(p.prompt(), null);
});

test("external Off falls back to the audio-language text when the previous track has disappeared", async () => {
  const p = await page();
  p.report([english, french]);
  p.emit("fr");
  await flush();
  p.report([english]);
  p.emit(null, "external", { audioLanguage: "en" });
  await p.advance(300);
  assert.deepEqual(p.selects, ["en"]);
  assert.equal(p.pageState().session.subtitlesVisible, false);
  assert.equal(p.prompt(), null);
});
