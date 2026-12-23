import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import {
  defer,
  disposeAll,
  english,
  flush,
  french,
  page,
  spanish,
  track,
} from "./helpers/contentHarness.mjs";
afterEach(disposeAll);

// ---------------------------------------------------------------------------
// 字幕可用性：20s 兜底、迟到报告、换片边界与提示
// ---------------------------------------------------------------------------

test.each(["netflix", "youtube", "bilibili"])(
  "%s track queries recover when the player becomes ready after empty reports",
  async (siteId) => {
    const p = await page({ secondSubtitle: { kind: "off" } }, { siteId });
    if (siteId === "bilibili") p.announceBilibili(99887766);
    await flush();
    const adapter = p.result.context.adapter;
    const requestTracks = adapter.requestTracks;
    let queries = 0;
    adapter.requestTracks = () => {
      requestTracks();
      p.report(++queries < 3 ? [] : [english]);
    };
    p.report([]);
    await p.advance(7500);
    assert.equal(p.state().subtitleAvailability, "available");
    assert.equal(queries, 3);
    assert.deepEqual(p.state().tracks.map(({ key }) => key), [english.key]);
    await p.advance(60000);
    assert.equal(queries, 3, "完整非空报告后停止重查");
  },
);

test.each([false, true])("track queries stop within 20 seconds with empty reports: %s", async (emptyReports) => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  const initial = p.trackRequests.length;
  const adapter = p.result.context.adapter;
  const requestTracks = adapter.requestTracks;
  adapter.requestTracks = () => {
    requestTracks();
    if (emptyReports) p.report([]);
  };
  await p.advance(20000);
  assert.equal(p.trackRequests.length, initial + 8);
  assert.equal(p.state().subtitleAvailability, emptyReports ? "none" : "unread");
  await p.advance(60000);
  assert.equal(p.trackRequests.length, initial + 8, "到达上限后不再重查");
});

test("partial and stale complete reports cannot stop the current track queries", async () => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  const initial = p.trackRequests.length;
  p.reportPartial([english]);
  p.report([english], { contextKey: "netflix:old", mediaId: "netflix:old" });
  await p.advance(2500);
  assert.equal(p.trackRequests.length, initial + 1);
  p.report([english]);
  await p.advance(60000);
  assert.equal(p.trackRequests.length, initial + 1, "只由当前上下文的完整非空报告停止");
});

test.each(["leave", "dispose"])("track queries stop after %s", async (action) => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  await p.advance(2500);
  const queried = p.trackRequests.length;
  if (action === "leave") {
    p.leave();
    await p.advance(500);
    assert.equal(p.state().mediaId, "");
  } else {
    p.dispose();
  }
  await p.advance(60000);
  assert.equal(p.trackRequests.length, queried);
});

test.each(["media", "context"])("track queries replace the previous timer on %s changes", async (change) => {
  const p = await page({ secondSubtitle: { kind: "off" } });
  await p.advance(1000);
  if (change === "media") p.next();
  else p.rebuild();
  await p.advance(500);
  const entered = p.trackRequests.length;
  await p.advance(1000);
  assert.equal(p.trackRequests.length, entered, "旧上下文的 2500ms 定时器已取消");
  await p.advance(1499);
  assert.equal(p.trackRequests.length, entered, "新上下文从 enter 起重新计时");
  await p.advance(1);
  assert.equal(p.trackRequests.length, entered + 1, "新上下文只有一个重查定时器");
  p.report([english]);
  await p.advance(60000);
  assert.equal(p.trackRequests.length, entered + 1);
});

test("a watch page with a video and no player report is unknown until 20s then unread", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, guidance: { entrySeen: true } });
  assert.equal(p.state().subtitleAvailability, "unknown");
  await p.advance(19999);
  assert.equal(p.state().subtitleAvailability, "unknown");
  await p.advance(1);
  assert.equal(p.state().subtitleAvailability, "unread");
  p.answerReadiness({ configured: true, unreadNotice: "[tracks-unread]" });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(p.notice())), {
    text: "[tracks-unread]",
    tone: "error",
  });
});
test("a late player report moves unread to none or available and drops the stall notice", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.reportUnread([]);
  assert.equal(p.state().subtitleAvailability, "unread");
  p.report([]);
  assert.equal(p.state().subtitleAvailability, "none", "权威空清单不得停留于 unread");
  p.report([english]);
  assert.equal(p.state().subtitleAvailability, "available");
  assert.equal(p.notice(), null);
});
test("a payload before the deadline cancels the timer and available never downgrades", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.report([english]);
  assert.equal(p.state().subtitleAvailability, "available");
  await p.advance(60000);
  assert.equal(p.state().subtitleAvailability, "available", "迟到的 unread 兜底不得覆盖 available");
  p.reportPartial([]);
  assert.equal(p.state().subtitleAvailability, "available", "非权威增量空载荷不降级");
});
test("a new media resets availability and rearms the fallback timer; no timer outside playback", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, href: "https://www.netflix.com/browse" });
  await p.advance(60000);
  assert.equal(p.state().subtitleAvailability, "unknown");
  p.go("https://www.netflix.com/watch/42");
  await p.advance(500);
  await flush();
  await p.advance(20000);
  assert.equal(p.state().subtitleAvailability, "unread");
  p.report([english]);
  assert.equal(p.state().subtitleAvailability, "available");
  p.go("https://www.netflix.com/watch/43");
  await p.advance(500);
  await flush();
  assert.equal(p.state().subtitleAvailability, "unknown");
  await p.advance(20000);
  assert.equal(p.state().subtitleAvailability, "unread");
});
test("an unread page without a loadable notice shows no empty pill", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, guidance: { entrySeen: true } });
  p.answerReadiness({ configured: true, unreadNotice: "" });
  await flush();
  await p.advance(20000);
  assert.equal(p.state().subtitleAvailability, "unread");
  assert.equal(p.notice(), null);
  p.answerReadiness({ configured: false, notice: null, unreadNotice: "" });
  await flush();
  assert.equal(p.notice(), null);
});
test("the provider hint disappears once a provider becomes configured, without a reload", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" }, guidance: { entrySeen: true } }, { deferReadiness: true });
  p.hold();
  p.report([english]);
  await flush();
  assert.equal(p.notice(), null, "就绪度未回包前不显示半句话");
  p.answerReadiness({ configured: false, notice: "[provider-missing]" });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(p.notice())), {
    text: "promptAiDemand",
    tone: "error",
  });
  const requests = p.readiness.length;
  p.storageChange({
    providers: [
      {
        id: "p",
        name: "P",
        model: "m",
        endpoint: "",
        credential: "sk-live",
        headers: [],
        modelParameters: {},
      },
    ],
  });
  assert.equal(p.readiness.length, requests + 1, "凭证写入立即重问后台");
  p.answerReadiness({ configured: true, notice: null });
  await flush();
  assert.equal(p.notice(), null);
  assert.deepEqual(JSON.parse(JSON.stringify(p.state().providerReadiness)), { configured: true });
});
test("a native second row never carries a provider notice", async () => {
  const p = await page(
    { secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } },
    { deferReadiness: true, configured: false },
  );
  p.report([english]);
  await flush();
  p.answerReadiness({
    configured: false,
    notice: "[provider-missing]",
    tracksNotice: "[tracks-missing]",
    unreadNotice: "[tracks-unread]",
  });
  await flush();
  assert.equal(p.state().subtitleAvailability, "available");
  assert.equal(p.notice(), null);
});

test("no-text-tracks is neutral while a missing AI service is an error pill with settings", async () => {
  const none = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } });
  none.answerReadiness({ noSubtitlesNotice: "[no-subtitles]", tracksNotice: "[ai-tracks-missing]" });
  await flush();
  none.report([]);
  assert.deepEqual(JSON.parse(JSON.stringify(none.notice())), { text: "playbackStatusNoneTitle", tone: "neutral" });
  assert.equal(none.prompt().variant, "pill");
  assert.equal(none.prompt().primary, undefined, "无文字轨只报状态，不给动作");

  const ai = await page(
    { secondSubtitle: { kind: "ai" }, guidance: { entrySeen: true } },
    { deferReadiness: true, configured: false },
  );
  ai.report([english]);
  ai.answerReadiness({
    configured: false,
    notice: "[provider-missing]",
    tracksNotice: "[ai-tracks-missing]",
    noSubtitlesNotice: "[no-subtitles]",
  });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(ai.notice())), { text: "promptAiDemand", tone: "error" });
  assert.equal(ai.prompt().primary.label, "promptConnect", "缺服务时给设置入口");
  assert.equal(ai.prompt().primary.shortLabel, "promptConnectShort");
});

test("turning takeover off clears the status pill and never shows it again", async () => {
  const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } });
  p.answerReadiness({ unreadNotice: "[tracks-unread]" });
  await flush();
  p.reportUnread();
  assert.equal(p.notice()?.text, "[tracks-unread]");
  p.storageChange({ enabled: false });
  await flush();
  assert.equal(p.notice(), null, "未接管不得留下状态胶囊");
  p.reportUnread();
  assert.equal(p.notice(), null);
});

test("a restricted read reports the adapter reason as an error pill, never as no subtitles", async () => {
  const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } });
  p.answerReadiness({ unreadNotice: "[tracks-unread]", noSubtitlesNotice: "[no-subtitles]" });
  await flush();
  p.reportUnread([], { playerApi: true, readDiagnostic: { stage: "tracks", reason: "login_required" } });
  assert.deepEqual(JSON.parse(JSON.stringify(p.notice())), {
    text: "bilibiliUnreadLoginRequired",
    tone: "error",
  });
  assert.equal(p.state().subtitleAvailability, "unread", "读取受限不得冒充无轨");
});

// 读取受限与无字幕共享曝光规则，各自按媒体保留已展示记录。
async function unreadTracksPage() {
  const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } });
  p.answerReadiness({ unreadNotice: "[tracks-unread]", noSubtitlesNotice: "[no-subtitles]" });
  await flush();
  p.reportUnread();
  return p;
}

test("unread notice expires at five seconds despite controls, pause, play and seek", async () => {
  const p = await unreadTracksPage();
  assert.equal(p.notice()?.text, "[tracks-unread]");
  for (let n = 0; n < 4; n++) {
    await p.advance(1000);
    p.fireGeometry();
    await p.video.play();
    p.video.pause();
    p.video.currentTime += 10;
    p.video.emit("seeked");
    p.reportUnread();
    assert.equal(p.notice()?.text, "[tracks-unread]");
  }
  await p.advance(999);
  assert.equal(p.notice()?.text, "[tracks-unread]");
  await p.advance(1);
  assert.equal(p.notice(), null);
  p.fireGeometry();
  p.reportUnread();
  assert.equal(p.notice(), null);
});

test("a new unread media gets five seconds independent of the previous media timer", async () => {
  const p = await unreadTracksPage();
  await p.advance(3000);
  p.next();
  await p.advance(500);
  p.answerReadiness({ unreadNotice: "[new-unread]" });
  await flush();
  p.reportUnread();
  assert.equal(p.notice()?.text, "[new-unread]");
  await p.advance(1500);
  assert.equal(p.notice()?.text, "[new-unread]", "旧媒体到期不清新媒体提示");
  await p.advance(3499);
  assert.equal(p.notice()?.text, "[new-unread]");
  await p.advance(1);
  assert.equal(p.notice(), null);
});

test("same-media unread to available to unread never rearms an expired notice", async () => {
  const p = await unreadTracksPage();
  await p.advance(5000);
  p.report([english]);
  await flush();
  p.reportUnread();
  assert.equal(p.notice(), null);
});

test.each(["unread", "none"])("%s switches to a fresh notice kind without renewing either exposure", async (first) => {
  const p = await page({ secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } });
  p.answerReadiness({ unreadNotice: "[tracks-unread]", noSubtitlesNotice: "[no-subtitles]" });
  await flush();
  const report = (kind) => kind === "unread" ? p.reportUnread() : p.report([]);
  const wording = (kind) => kind === "unread" ? "[tracks-unread]" : "playbackStatusNoneTitle";
  const second = first === "unread" ? "none" : "unread";
  report(first);
  assert.equal(p.notice()?.text, wording(first));
  await p.advance(3000);
  report(second);
  assert.equal(p.notice()?.text, wording(second));
  await p.advance(2000);
  assert.equal(p.notice()?.text, wording(second), "旧种类到期不清新种类提示");
  await p.advance(3000);
  assert.equal(p.notice(), null);
  report(first);
  assert.equal(p.notice(), null);
  report(second);
  assert.equal(p.notice(), null);
});

test("an unread notice timeout cannot paint after content disposal", async () => {
  const p = await unreadTracksPage();
  assert.equal(p.notice()?.text, "[tracks-unread]");
  await p.advance(1000);
  p.dispose();
  const frames = p.frames.length;
  await p.advance(5000);
  assert.equal(p.frames.length, frames);
});

// 无字幕提示按媒体去重；计时只从首次有文案的 none 判定开始。
async function missingTracksPage(secondSubtitle = { kind: "auto" }) {
  const p = await page({ secondSubtitle, guidance: { entrySeen: true } });
  p.answerReadiness({ tracksNotice: "[ai-tracks-missing]", noSubtitlesNotice: "[no-subtitles]" });
  await flush();
  p.report([]);
  return p;
}
test.each([
  [{ kind: "auto" }, { kind: "ai" }, "[ai-tracks-missing]"],
  [{ kind: "ai" }, { kind: "off" }, "[no-subtitles]"],
])("missing-track wording follows session selection over saved defaults: %j -> %j", async (saved, selected, expected) => {
  const p = await missingTracksPage(saved);
  await p.menuAction({ type: "secondSubtitle", value: selected });
  assert.equal(p.notice()?.text, "playbackStatusNoneTitle", "状态标题在来源切换时保持共用");
  assert.equal(p.prompt()?.message, expected, "解释文案跟随派生 secondChoice");
  assert.equal(p.writes.length, 0);
});

test("missing-track notice expires at five seconds despite repeated controls and playback renders", async () => {
  const p = await missingTracksPage({ kind: "ai" });
  assert.equal(p.notice()?.text, "playbackStatusNoneTitle");
  for (let n = 0; n < 4; n++) {
    await p.advance(1000);
    p.fireGeometry();
    await p.video.play();
    p.video.pause();
    p.video.currentTime += 10;
    p.video.emit("seeked");
    p.report([]);
    assert.equal(p.notice()?.text, "playbackStatusNoneTitle");
  }
  await p.advance(999);
  assert.equal(p.notice()?.text, "playbackStatusNoneTitle");
  await p.advance(1);
  assert.equal(p.notice(), null);
  p.fireGeometry();
  p.report([]);
  assert.equal(p.notice(), null);
});

test("a new missing-track media gets five seconds independent of the previous media timer", async () => {
  const p = await missingTracksPage({ kind: "ai" });
  await p.advance(3000);
  p.next();
  await p.advance(500);
  p.answerReadiness({ tracksNotice: "[new-media]", noSubtitlesNotice: "[no-subtitles]" });
  await flush();
  p.report([]);
  assert.equal(p.notice()?.text, "playbackStatusNoneTitle");
  assert.equal(p.prompt()?.message, "[new-media]");
  await p.advance(1500);
  assert.equal(p.notice()?.text, "playbackStatusNoneTitle", "旧媒体到期不清新媒体状态标题");
  assert.equal(p.prompt()?.message, "[new-media]", "旧媒体到期不清新媒体提示");
  await p.advance(3499);
  assert.equal(p.notice()?.text, "playbackStatusNoneTitle");
  assert.equal(p.prompt()?.message, "[new-media]");
  await p.advance(1);
  assert.equal(p.notice(), null);
});

test("same-media none to available to none and context rebuild never rearm an expired notice", async () => {
  const p = await missingTracksPage({ kind: "ai" });
  await p.advance(5000);
  p.report([english]);
  await flush();
  p.report([]);
  assert.equal(p.notice(), null);
  p.rebuild();
  await p.advance(500);
  p.answerReadiness({ tracksNotice: "[ai-tracks-missing]", noSubtitlesNotice: "[no-subtitles]" });
  await flush();
  p.report([]);
  assert.equal(p.notice(), null);
});

test("a missing-track notice timeout cannot paint after content disposal", async () => {
  const p = await missingTracksPage({ kind: "ai" });
  assert.equal(p.notice()?.text, "playbackStatusNoneTitle");
  await p.advance(1000);
  p.dispose();
  const frames = p.frames.length;
  await p.advance(5000);
  assert.equal(p.frames.length, frames);
});

test.each(["auto", "off", "native", "ai"])("missing-track wording follows explicit second subtitle choice: %s", async (kind) => {
  const p = await missingTracksPage({ kind });
  assert.equal(p.notice()?.text, "playbackStatusNoneTitle");
  assert.equal(p.prompt()?.message, kind === "ai" ? "[ai-tracks-missing]" : "[no-subtitles]");
});

test("an explicit AI override uses AI wording over an auto default", async () => {
  const p = await missingTracksPage();
  await p.menuAction({ type: "secondSubtitle", value: { kind: "ai" } });
  assert.equal(p.notice()?.text, "playbackStatusNoneTitle");
  assert.equal(p.prompt()?.message, "[ai-tracks-missing]");
  await p.advance(5000);
  assert.equal(p.notice(), null, "更换措辞不重置本片曝光期限");
});

test("an explicit Off override uses neutral wording over an AI default", async () => {
  const p = await missingTracksPage({ kind: "ai" });
  await p.menuAction({ type: "secondSubtitle", value: { kind: "off" } });
  assert.equal(p.notice()?.text, "playbackStatusNoneTitle");
  assert.equal(p.prompt()?.message, "[no-subtitles]");
});

// ---------------------------------------------------------------------------
// 双行渲染与轨道快照 fence
// ---------------------------------------------------------------------------

test("loaded first subtitle renders before the other subtitle finishes", async () => {
  const p = await page({ myLanguage: "fr", secondSubtitle: { kind: "native" } });
  const first = defer(),
    second = defer();
  p.queueLoad("en", first.promise);
  p.queueLoad("fr", second.promise);
  p.report([english, french]);
  await flush();
  assert.equal(p.hidden.at(-1), false);
  first.resolve([{ startMs: 0, endMs: 3000, text: "Hello" }]);
  await flush();
  assert.equal(p.frame().primaryCues[0].text, "Hello");
  assert.equal(p.frame().secondaryCues.length, 0);
  assert.equal(p.hidden.at(-1), true);
  second.resolve([{ startMs: 0, endMs: 3000, text: "Bonjour" }]);
  await flush();
  assert.equal(p.frame().secondaryCues[0].text, "Bonjour");
});

test.each(["empty", "rejected"])("%s subtitle loading preserves native captions through a retry until its future cue becomes active", async (failure) => {
  const p = await page({ secondSubtitle: { kind: "off" } }, { siteId: "youtube" });
  const initial = defer();
  const retry = defer();
  p.setCues("en", initial.promise);
  p.report([english]);
  await flush();
  assert.ok(p.loads.includes("en"));
  assert.equal(p.hidden.at(-1), false);
  if (failure === "empty") initial.resolve([]);
  else initial.reject(new Error("subtitle request failed"));
  await flush();
  assert.equal(p.frame().primaryCues.length, 0);
  assert.equal(p.hidden.at(-1), false);

  p.setCues("en", retry.promise);
  await p.menuAction({ type: "reload" });
  await flush();
  assert.equal(p.hidden.at(-1), false);
  retry.resolve([{ startMs: 8000, endMs: 9000, text: "Future" }]);
  await flush();
  assert.equal(p.frame().primaryCues.length, 0);
  assert.equal(p.hidden.at(-1), false);
  p.video.currentTime = 8;
  p.video.emit("timeupdate");
  assert.equal(p.frame().primaryCues[0].text, "Future");
  assert.equal(p.hidden.at(-1), true);
  assert.deepEqual(p.selects, []);
});

test("switching tracks ignores late results without hiding the other subtitle", async () => {
  const p = await page({ myLanguage: "fr", secondSubtitle: { kind: "native" } });
  const old = defer(),
    other = defer(),
    next = defer();
  p.queueLoad("en", old.promise);
  p.queueLoad("fr", other.promise);
  p.queueLoad("es", next.promise);
  p.report([english, french, spanish]);
  await flush();
  other.resolve([{ startMs: 0, endMs: 3000, text: "Bonjour" }]);
  await flush();
  p.emit("es");
  await flush();
  old.resolve([{ startMs: 0, endMs: 3000, text: "Old" }]);
  await flush();
  assert.equal(p.frame().primaryCues.length, 0);
  assert.equal(p.frame().secondaryCues[0].text, "Bonjour");
  assert.equal(p.state().loadStatus.primary.cueCount, 0);
  next.resolve([{ startMs: 0, endMs: 3000, text: "Hola" }]);
  await flush();
  assert.equal(p.frame().primaryCues[0].text, "Hola");
});
test("complete player snapshots replace stale tracks and fence the old cue load", async () => {
  const old = defer();
  const p = await page({ secondSubtitle: { kind: "off" } });
  p.setCues("es", [{ startMs: 0, endMs: 3000, text: "Nuevo" }]);
  p.queueLoad("en", old.promise);
  p.report([english]);
  await flush();
  assert.deepEqual(
    p.state().tracks.map((entry) => entry.key),
    ["en"],
  );
  p.emit("es");
  await flush();
  p.report([spanish]);
  await flush();
  assert.deepEqual(
    p.state().tracks.map((entry) => entry.key),
    ["es"],
    "完整快照替换而不是累加",
  );
  old.resolve([{ startMs: 0, endMs: 3000, text: "Old" }]);
  await flush();
  assert.deepEqual(
    p.frame().primaryCues.map(({ text }) => text),
    ["Nuevo"],
    "旧轨的迟到 cue 不得覆盖新轨",
  );
});
test("late manifest data cannot re-add tracks removed by a complete player snapshot", async () => {
  // 播放器完整快照之后，迟到的清单载荷不得把已消失的轨道重新加回页面状态。
  const p = await page({ secondSubtitle: { kind: "off" } });
  p.report([track("ja-current", "ja")]);
  await flush();
  p.reportManifest([track("ja-stale", "ja")]);
  await flush();
  assert.deepEqual(
    p.state().tracks.map((entry) => entry.key),
    ["ja-current"],
  );
});

test("missing-card navigation closes native captions before opening the existing second picker without changing scope", async () => {
  const p = await page({ myLanguage: "de", secondSubtitle: { kind: "native" }, guidance: { entrySeen: true, aiCostAcknowledged: true } });
  p.report([english]);
  await flush();
  const before = JSON.parse(JSON.stringify(p.pageState()));
  const selects = [...p.selects];
  const targetCalls = [...p.languageCalls];
  const card = p.prompt();
  assert.equal(card.primary.label, "playbackChooseOtherSubtitle");
  assert.equal(card.secondary.label, "playbackTranslateToLanguage:langDe");
  assert.equal(card.dismiss, undefined, "only the close control dismisses the card");
  assert.equal(p.translations.length, 0);
  card.primary.run();
  assert.equal(p.prompt(), null);
  assert.deepEqual(JSON.parse(JSON.stringify(p.menuPresentation)), [{ type: "close-native" }]);
  await Promise.resolve();
  assert.equal(p.menuPresentation.length, 1, "do not open during the current click");
  await p.advance(0);
  assert.deepEqual(JSON.parse(JSON.stringify(p.menuPresentation)), [{ type: "close-native" }, { type: "open", focus: "second" }]);
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState())), before);
  assert.deepEqual(p.selects, selects);
  assert.deepEqual(p.languageCalls, targetCalls);
  assert.equal(p.translations.length, 0);
  assert.equal(p.writes.length, 0);
});

test.each(["dispose", "disabled"])("missing-card navigation does not open after %s during the handoff", async (ending) => {
  const p = await page({ secondSubtitle: { kind: "native" }, configured: false, guidance: { entrySeen: true } });
  p.report([english]);
  await flush();
  p.prompt().primary.run();
  if (ending === "dispose") p.dispose();
  else p.storageChange({ enabled: false });
  await p.advance(0);
  assert.deepEqual(JSON.parse(JSON.stringify(p.menuPresentation)), [{ type: "close-native" }]);
  assert.equal(p.translations.length, 0);
  assert.equal(p.writes.length, 0);
});
