import { test, afterEach } from "vitest";
import assert from "node:assert/strict";
import { loadModuleGraph } from "./helpers/esm-test-loader.mjs";
import {
  defer,
  disposeAll,
  english,
  chinese,
  flush,
  french,
  page,
  waitFor,
} from "./helpers/contentHarness.mjs";
afterEach(disposeAll);

const { modules: { popup } } = await (await import("./helpers/esm-test-loader.mjs")).loadModuleGraph({
  modules: { popup: new URL("../../ui/src/popup/model.ts", import.meta.url) },
});
test.each(["first", "second"])("popup and menu agree on a failed %s subtitle body", async (role) => {
  const p = await page({ myLanguage: "fr", secondSubtitle: { kind: "native" } });
  p.queueLoad(role === "first" ? "en" : "fr", Promise.reject(new Error("body unreadable")));
  p.report([english, french]);
  await flush();
  const state = p.state();
  assert.equal(p.pageState().readiness, "bodyFailed");
  assert.equal(state.resolved[role].status, "error", "正文读取失败必须进入公开逻辑行状态");
  const model = popup.buildPopupModel("https://www.netflix.com/watch/42", { enabled: true, sites: { netflix: true } }, true, state);
  assert.equal(model.status, role === "first" ? "unavailable" : "secondUnavailable");
  assert.equal(p.frame().primaryCues[0]?.text ?? "", role === "first" ? "" : "Hello.");
});

// ---------------------------------------------------------------------------
// 安全投影：页面状态、菜单状态与诊断白名单
// ---------------------------------------------------------------------------

test("page and menu state never carry providers, credentials or header values", async () => {
  const providers = [
    {
      id: "openai",
      name: "OpenAI",
      model: "m",
      endpoint: "",
      credential: "stored-secret",
      headers: [["authorization", "Bearer head-secret"]],
    },
  ];
  const p = await page({ providers });
  p.report([english]);
  await flush();
  for (const state of [p.state(), p.pageState()]) {
    const text = JSON.stringify(state);
    assert.equal(text.includes("stored-secret"), false);
    assert.equal(text.includes("head-secret"), false);
    assert.equal(state.settings.providers, undefined);
    assert.equal("credential" in state.settings, false);
  }
  p.storageChange({ providers: [{ ...providers[0], credential: "updated-secret" }] });
  await flush();
  assert.equal(JSON.stringify(p.state()).includes("updated-secret"), false);
});
test("content startup requests explicit storage keys without providers", async () => {
  const p = await page();

  assert.ok(p.storageReads.length > 0, "content did not read playback settings");
  for (const keys of p.storageReads) {
    assert.ok(Array.isArray(keys) && keys.length > 0, "storage reads must name explicit keys");
    assert.equal(keys.includes("providers"), false, "content requested private providers");
  }
  assert.ok(p.storageReads.some((keys) => keys.includes("aiProviderId")), "content did not request the public provider ID");
});
test("provider storage notifications refresh readiness without reading provider values", async () => {
  const p = await page({ myLanguage: "en" });
  const providerValueReads = [];
  const providers = {
    get oldValue() {
      providerValueReads.push("oldValue");
      return [{ id: "previous" }];
    },
    get newValue() {
      providerValueReads.push("newValue");
      return [{ id: "current" }];
    },
  };

  const initialReadinessRequests = p.readiness.length;
  p.events.storage({ providers }, "local");
  await flush();
  assert.deepEqual(providerValueReads, [], "provider-only notification read provider values");
  assert.ok(p.readiness.length > initialReadinessRequests, "provider change did not refresh readiness");

  assert.equal(p.pageState().settings.myLanguage, "en");
  p.events.storage({ providers, myLanguage: { oldValue: "en", newValue: "fr" } }, "local");
  await flush();
  assert.deepEqual(providerValueReads, [], "mixed notification read provider values");
  assert.equal(p.pageState().settings.myLanguage, "fr");
  assert.deepEqual(p.writes, [], "storage notifications must not write playback or provider settings");
});
test("Bilibili GET_STATE carries only allowlisted read diagnostics and bounded track lookups", async () => {
  const p = await page({}, { siteId: "bilibili", href: "https://www.bilibili.com/" });
  p.go("https://www.bilibili.com/video/BV1TEST00001?p=1");
  await p.advance(500);
  p.announceBilibili(99887766, [], {
    readDiagnostic: {
      stage: "tracks",
      reason: "login_required",
      httpStatus: 200,
      subtitle_url: "https://secret.example/signed",
      response: "private",
    },
  });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(p.state().subtitleReadDiagnostic)), {
    stage: "tracks",
    reason: "login_required",
    // 读取原因带受限文案键：界面因此能区分登录限制与其他 unread 原因。
    noticeKey: "bilibiliUnreadLoginRequired",
    httpStatus: 200,
  });
  assert.equal(JSON.stringify(p.state().subtitleReadDiagnostic).includes("secret.example"), false);

  const requested = "bilibili:101:zh-CN:0-0",
    available = "bilibili:202:zh-CN:1-1";
  p.announceBilibili(99887766, [], {
    readDiagnostic: {
      stage: "tracks",
      reason: "track_unavailable",
      httpStatus: 200,
      trackLookup: {
        source: "native-wbi",
        requestedTrackKey: requested,
        availableTrackCount: 1,
        availableTrackKeys: [available, "https://secret.example/path"],
      },
      url: "https://secret.example/signed",
    },
  });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(p.state().subtitleReadDiagnostic)), {
    stage: "tracks",
    reason: "track_unavailable",
    httpStatus: 200,
    trackLookup: {
      source: "native-wbi",
      availableTrackCount: 1,
      availableTrackKeys: [available],
      requestedTrackKey: requested,
    },
  });
  assert.equal(JSON.stringify(p.state()).includes("secret.example"), false);

  p.announceBilibili(99887766, [], {
    readDiagnostic: {
      stage: "tracks",
      reason: "track_unavailable",
      httpStatus: 200,
      trackLookup: {
        source: "native-wbi",
        availableTrackCount: 900,
        availableTrackKeys: [available],
      },
    },
  });
  await flush();
  assert.equal(
    Object.hasOwn(p.state().subtitleReadDiagnostic, "trackLookup"),
    false,
    "超出计数的查找元数据被丢弃",
  );
});
test("Bilibili read failure before identity reaches the unread terminal state", async () => {
  const p = await page({}, { siteId: "bilibili", href: "https://www.bilibili.com/video/BV1TEST00001?p=1" });
  p.reportUnread([], { readDiagnostic: { stage: "player", reason: "request_failed" } });
  await flush();
  assert.equal(p.state().subtitleAvailability, "unread");
  assert.deepEqual(JSON.parse(JSON.stringify(p.state().subtitleReadDiagnostic)), {
    stage: "player",
    reason: "request_failed",
  });
});
test("role load status exposes cue counts and a bounded error plus whitelisted diagnostics", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.report([english]);
  await flush();
  assert.deepEqual(Object.keys(p.state().loadStatus).sort(), ["aiSource", "primary", "secondary"]);
  assert.deepEqual(JSON.parse(JSON.stringify(p.state().loadStatus.primary)), {
    cueCount: 1,
    error: "",
  });
  assert.equal(
    Object.hasOwn(p.state(), "subtitleReadDiagnostic"),
    false,
    "正常读取的非 Bilibili 快照不携带读轨故障诊断",
  );

  const failing = await page({ secondSubtitle: { kind: "off" } });
  failing.queueLoad(
    "en",
    Promise.reject(
      Object.assign(new Error("subtitle_http_error"), {
        readDiagnostic: {
          stage: "subtitle",
          reason: "http_error",
          httpStatus: 403,
          url: "https://secret.example/signed",
          body: "private subtitle text",
        },
      }),
    ),
  );
  failing.report([english]);
  await flush();
  const status = failing.state().loadStatus.primary;
  assert.deepEqual(JSON.parse(JSON.stringify(status)), {
    cueCount: 0,
    error: "subtitle_unavailable",
    readDiagnostic: { stage: "subtitle", reason: "http_error", httpStatus: 403 },
  });
  assert.equal(JSON.stringify(status).includes("secret.example"), false);
  assert.equal(JSON.stringify(status).includes("private subtitle text"), false);
  assert.equal(
    JSON.stringify(failing.state()).includes("subtitle_http_error"),
    false,
    "原始错误文本不外泄",
  );
});

// ---------------------------------------------------------------------------
// 菜单动作、状态轮询、规范化、缓存授权与存储竞态
// ---------------------------------------------------------------------------

test("quick-menu reload shares the BILAYER_RELOAD path and writes no storage", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.report([english]);
  await flush();
  const before = p.trackRequests.length,
    writes = p.writes.length;
  assert.equal(await p.menuAction({ type: "reload" }), true);
  assert.equal(
    p.sends.some((message) => message.type === "BILAYER_RELOAD"),
    true,
  );
  assert.equal(p.trackRequests.length, before + 1);
  assert.equal(p.trackRequests.at(-1).force, true);
  assert.equal(p.writes.length, writes, "reload 不写 storage");

  const browse = await page({}, { href: "https://www.netflix.com/browse" });
  assert.equal(await browse.menuAction({ type: "reload" }), false);
});
test("the popup state poll refreshes provider readiness", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } }, { deferReadiness: true });
  const requests = p.readiness.length;
  const state = p.state();
  assert.equal(p.readiness.length, requests + 1, "轮询顺带重问后台");
  assert.deepEqual(JSON.parse(JSON.stringify(state.providerReadiness)), { configured: false });
  p.answerReadiness({ configured: true });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(p.state().providerReadiness)), { configured: true });
});
test("unsupported target languages and stored language values use the safe default", async () => {
  const p = await page({ myLanguage: "xx", secondSubtitle: { kind: "ai" } });
  p.report([english]);
  await flush();
  assert.equal(p.state().settings.myLanguage, "zh-Hans");
  assert.equal(await p.menuAction({ type: "targetLanguage", language: "xx-evil" }), false);
  assert.equal(p.pageState().session.targetLanguageOverride, null);
  assert.equal(await p.menuAction({ type: "targetLanguage", language: "ja" }), true);
  assert.equal(p.pageState().session.targetLanguageOverride, "ja");
});
test("page state normalizes both subtitle centers through the complete content startup", async () => {
  const p = await page(
    { primaryCenterY: 400, secondaryCenterY: -5 },
    { href: "https://www.netflix.com/browse" },
  );
  assert.equal(p.state().settings.primaryCenterY, 67);
  assert.equal(p.state().settings.secondaryCenterY, 79);
  for (const value of [0, 12.5, 100]) {
    p.storageChange({ primaryCenterY: value, secondaryCenterY: value });
    assert.equal(p.state().settings.primaryCenterY, value);
    assert.equal(p.state().settings.secondaryCenterY, value);
  }
  for (const value of [-0.1, 100.1, NaN, Infinity, "50", true, {}, undefined]) {
    p.storageChange({ primaryCenterY: value, secondaryCenterY: value });
    assert.equal(p.state().settings.primaryCenterY, 67, String(value));
    assert.equal(p.state().settings.secondaryCenterY, 79, String(value));
  }
});
test("cache management actions accept only the background proxy and report the active episode", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.report([english]);
  await flush();
  assert.equal(p.state().mediaId, "netflix:42");
  assert.equal(p.state().watchId, "42");
  assert.equal(
    p.cacheAction("clear-current", {
      id: "untrusted",
      url: "chrome-extension://self/background.js",
    }),
    undefined,
  );
  assert.equal(
    p.cacheAction("clear-all", { id: "self", url: "https://example.test/background.js" }),
    undefined,
  );
  assert.equal(
    p.cacheAction("clear-all", { id: "self", url: "chrome-extension://self/background.js.evil" }),
    undefined,
  );
  assert.equal(
    p.cacheAction("clear-all", { id: "self", url: "chrome-extension://self/nested/background.js" }),
    undefined,
  );
  for (const sender of [
    { id: "self", url: "chrome-extension://other/background.js" },
    { id: "self", url: "chrome-extension://self/settings.html?drawer=1" },
    { id: "self", url: "chrome-extension://self/background.js", tab: { url: "https://www.netflix.com/watch/42" } },
    { id: "self" },
  ]) {
    assert.equal(p.cacheAction("clear-all", sender), undefined);
  }
  assert.equal(
    p.cacheAction(
      "clear-all",
      { id: "self", url: "chrome-extension://self/background.js" },
      "netflix:99",
    ),
    undefined,
  );
  assert.equal(p.cacheAction("delete-all"), undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(p.cacheAction("clear-current"))), {
    ok: true,
    mediaId: "netflix:42",
  });
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        p.cacheAction("retranslate", {
          id: "self",
          url: "chrome-extension://self/_generated_background_page.html",
        }),
      ),
    ),
    { ok: true, mediaId: "netflix:42" },
  );
});
test("unknown quota keys arriving through storage are ignored without redispatching", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  p.translations[0].respond({ items: [{ id: "0", text: "你好。" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "你好。", "译文未显示");
  const sent = p.translations.length;
  p.storageChange({
    aiRequestBudget: 1,
    aiCharacterBudget: 1,
    aiBudgetWindow: "day",
    __ai_budget_usage__: { records: {} },
  });
  await flush();
  assert.equal(p.translations.length, sent);
  assert.equal(p.frame().secondaryCues[0].text, "你好。");
  assert.equal(Object.hasOwn(p.state().settings, "aiRequestBudget"), false);
  assert.equal(Object.hasOwn(p.state().translationStatus, "budget"), false);
});
test("menu readiness follows the documented priority", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } }, { configured: false });
  p.report([english]);
  await flush();
  assert.equal(p.pageState().readiness, "providerMissing");
  p.reportUnread([english]);
  assert.equal(p.pageState().readiness, "unread");
  p.report([]);
  assert.equal(p.pageState().readiness, "noTracks");
  p.report([english]);
  p.emit(null);
  await flush();
  assert.equal(p.pageState().readiness, "firstMissing");
});
test("an ambiguous or missing AI source language falls back to the first track and says so", async () => {
  const p = await page({
    secondSubtitle: { kind: "ai" },
    aiSource: { kind: "language", language: "de" },
  });
  p.hold();
  p.report([english, french]);
  await waitFor(() => p.translations.length === 1, "AI 批次未派发");
  assert.equal(p.pageState().resolved.aiSourceFallsBackToFirst, true);
  assert.equal(p.translations[0].message.sourceLanguage, "en", "缺失源语言时不猜测另一条轨道");
  assert.equal(p.translations[0].message.sourceTrackKey, "en");
});
test("the target language reaches the adapter and re-scopes the AI row", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "首个批次未派发");
  await p.menuAction({ type: "targetLanguage", language: "ja" });
  await waitFor(
    () => p.translations.at(-1)?.message.targetLanguage === "ja",
    "目标语言未重新派发",
  );
  assert.equal(p.languageCalls.at(-1), "ja", "站点侧翻译语言同步");
  assert.equal(p.pageState().session.targetLanguageOverride, "ja");
});
test("each YouTube video keeps its own media scope for translations", async () => {
  const p = await page(
    { secondSubtitle: { kind: "ai" } },
    { siteId: "youtube", href: "https://www.youtube.com/watch?v=abcdefgh" },
  );
  p.hold();
  p.report([english]);
  await waitFor(() => p.translations.length === 1, "第一集批次未派发");
  assert.equal(p.translations[0].message.mediaId, "youtube:abcdefgh");
  p.translations[0].respond({ items: [{ id: "0", text: "第一集" }] });
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "第一集", "第一集译文未显示");

  p.go("https://www.youtube.com/watch?v=ijklmnop");
  await p.advance(500);
  await flush();
  assert.equal(p.pageState().session.mediaId, "youtube:ijklmnop");
  p.report([english]);
  await waitFor(() => p.translations.length === 2, "第二集批次未派发");
  assert.equal(p.translations.at(-1).message.mediaId, "youtube:ijklmnop");
  assert.equal(p.frame().secondaryCues.length, 0, "上一集的译文不跨视频复用");
  p.finish();
  await waitFor(() => p.frame()?.secondaryCues?.[0]?.text === "你好。en", "第二集译文未显示");
});
test("boot applies the saved target language to the adapter before page data observation", async () => {
  const p = await page({ myLanguage: "ja" }, { href: "https://www.netflix.com/watch/42" });
  const language = p.order.indexOf("language:ja"),
    observed = p.order.indexOf("observePageData");
  assert.ok(language >= 0, "保存的目标语言送达 adapter");
  assert.ok(observed > language, "目标语言先于页面数据订阅交付，缓存快照不会按旧目标重放");
});
test("switching the AI row back to its native track restores both native lines", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.setCues("fr", [{ startMs: 0, endMs: 3000, text: "Bonjour" }]);
  p.hold();
  p.report([english, french]);
  await flush();
  assert.equal(p.pageState().resolved.second.source.kind, "ai");
  await p.menuAction({
    type: "secondSubtitle",
    value: { kind: "track", trackKey: french.key },
  });
  await flush();
  assert.equal(p.frame().primaryCues[0].text, "Hello.");
  assert.equal(p.frame().secondaryCues[0].text, "Bonjour");
  assert.deepEqual(JSON.parse(JSON.stringify(p.frame().pending)), {}, "回到原生行不再等待译文");
});
test("the first-track AI source follows the host selected track across multiple tracks", async () => {
  const p = await page({ secondSubtitle: { kind: "ai" } });
  p.hold();
  p.report([english, french]);
  await waitFor(() => p.translations.length === 1, "首个批次未派发");
  assert.equal(p.translations[0].message.sourceTrackKey, "en");
  p.emit("fr");
  await waitFor(
    () => p.translations.at(-1)?.message.sourceTrackKey === "fr",
    "切轨后未按新来源派发",
  );
  assert.equal(p.pageState().resolved.aiSourceTrackKey, "fr");
});

test("playback storage never requests providers or reads provider change values", async () => {
  const { modules } = await loadModuleGraph({ modules: {
    settings: new URL("../../extension/src/content/playbackSettings.ts", import.meta.url),
    defaults: new URL("../../extension/src/settingsDefaults.ts", import.meta.url),
  } });
  const stored = { ...modules.defaults.createDefaultSettings("en"), providers: [{ credential: "secret", headers: [{ value: "header-secret" }] }] };
  const state = { settings: modules.defaults.createContentSettings({}, "en"), disposal: { disposed: false } };
  let requested;
  let listener;
  let providerChanges = 0;
  const settings = modules.settings.createPlaybackSettings({ state, browserLanguage: "en", applySettings() {}, runtime: {
    runtime: {}, storage: { local: { get(keys, callback) {
      requested = keys;
      callback(Object.fromEntries(keys.map((key) => [key, stored[key]])));
    } }, onChanged: { addListener(callback) { listener = callback; } } },
  } });
  await settings.load();
  assert.equal(requested.includes("providers"), false, "storage read must exclude the secret providers key");
  assert.equal(Object.hasOwn(state.settings, "providers"), false);
  settings.subscribe((changed) => { if (changed) providerChanges++; });
  listener({ providers: { get newValue() { throw new Error("secret change value read"); } } }, "local");
  assert.equal(providerChanges, 1);

  const providerChange = {
    get providers() { throw new Error("secret change entry read"); },
  };
  listener(providerChange, "local");
  assert.equal(providerChanges, 2);

  const mixedChange = Object.assign(providerChange, {
    myLanguage: { newValue: "fr" },
    aiProviderId: { newValue: "selected-provider" },
  });
  listener(mixedChange, "local");
  assert.equal(providerChanges, 3);
  assert.equal(state.settings.myLanguage, "fr");
  assert.equal(state.settings.aiProviderId, "selected-provider");
  assert.equal(Object.hasOwn(state.settings, "providers"), false);

  listener({ aiProviderId: { newValue: "another-provider" } }, "local");
  assert.equal(providerChanges, 4);
  assert.equal(state.settings.aiProviderId, "another-provider");
});

test("playback storage accepts all four global modes without independent native fields", async () => {
  const { modules } = await loadModuleGraph({ modules: {
    settings: new URL("../../extension/src/content/playbackSettings.ts", import.meta.url),
  } });
  const settings = modules.settings.createPlaybackSettings({ browserLanguage: "zh-CN" });
  for (const kind of ["auto", "native", "ai", "off"]) {
    assert.deepEqual(JSON.parse(JSON.stringify(settings.normalize({ secondSubtitle: { kind } }).secondSubtitle)), { kind });
  }
});

test("playback storage rejects per-video tracks and malformed global modes", async () => {
  const { modules } = await loadModuleGraph({ modules: {
    settings: new URL("../../extension/src/content/playbackSettings.ts", import.meta.url),
  } });
  const settings = modules.settings.createPlaybackSettings({ browserLanguage: "zh-CN" });
  for (const secondSubtitle of [{ kind: "track", trackKey: "fr" }, { kind: "unknown" }, {}, null, undefined, "native"]) {
    assert.deepEqual(JSON.parse(JSON.stringify(settings.normalize({ secondSubtitle }).secondSubtitle)), { kind: "auto" });
  }
});

test("approved second modes: global mode changes redraw an inherited playback without writing defaults", async () => {
  const p = await page({ myLanguage: "fr", secondSubtitle: { kind: "off" }, guidance: { entrySeen: true } });
  p.report([english, french]);
  await flush();
  assert.equal(p.pageState().resolved.second.source.kind, "none");
  p.storageChange({ secondSubtitle: { kind: "native" } });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState().resolved.second.source)), { kind: "track", key: "fr", language: "fr" });
  assert.equal(p.frame().secondaryCues[0]?.text, "Hello.");
  assert.equal(p.writes.length, 0, "inheritance does not save per-video state");
});

test.each(["auto", "native"])("inherited %s redraws the target track when My language changes", async (kind) => {
  const p = await page({ myLanguage: "fr", secondSubtitle: { kind }, guidance: { entrySeen: true } });
  p.setCues("fr", [{ startMs: 0, endMs: 3000, text: "Bonjour" }]);
  p.setCues("zh", [{ startMs: 0, endMs: 3000, text: "你好" }]);
  p.report([english, french, chinese]);
  await waitFor(() => p.frame()?.secondaryCues[0]?.text === "Bonjour", "初始目标轨未显示");
  p.storageChange({ myLanguage: "zh-Hans" });
  await waitFor(() => p.frame()?.secondaryCues[0]?.text === "你好", "最新默认语言未更新实际字幕");
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState().resolved.secondChoice)), { kind });
  assert.equal(p.pageState().resolved.second.source.key, "zh");
  assert.equal(p.pageState().nativeSelection.trackKey, "en");
  assert.equal(p.languageCalls.at(-1), "zh-Hans", "adapter 也必须收到新的共用目标语言");
  assert.equal(p.translations.length, 0);
  assert.equal(p.writes.length, 0);
});

test.each(["off", "native", "ai"])("explicit %s survives default and unrelated settings changes while using the common target", async (kind) => {
  const p = await page({ secondSubtitle: { kind: "off" }, configured: false, guidance: { entrySeen: true } });
  p.report([english, french, chinese]);
  await flush();
  await p.menuAction({ type: "secondSubtitle", value: { kind } });
  p.storageChange({ secondSubtitle: { kind: "auto" }, myLanguage: "fr", aiContextCount: 3 });
  await flush();
  const current = p.pageState();
  assert.deepEqual(JSON.parse(JSON.stringify(current.resolved.secondChoice)), { kind });
  assert.equal(current.settings.secondSubtitle.kind, "auto");
  assert.deepEqual(JSON.parse(JSON.stringify(current.resolved.second.source)), kind === "off" ? { kind: "none" }
    : kind === "ai" ? { kind: "ai", language: "fr" } : { kind: "track", key: "fr", language: "fr" });
  if (kind === "native") assert.equal(p.frame().secondaryCues[0]?.text, "Hello.");
  assert.equal(p.writes.length, 0);
});

test("a canonical track pin survives defaults, becomes unavailable on loss, restores on return and resets on media exit", async () => {
  const p = await page({ guidance: { entrySeen: true } });
  p.setCues("fr", [{ startMs: 0, endMs: 3000, text: "Bonjour" }]);
  p.report([english, french, chinese]);
  await flush();
  await p.menuAction({ type: "secondSubtitle", value: { kind: "track", trackKey: "fr" } });
  await waitFor(() => p.frame()?.secondaryCues[0]?.text === "Bonjour", "本片精确轨未显示");
  p.storageChange({ secondSubtitle: { kind: "off" }, myLanguage: "ja", aiContextCount: 3 });
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState().resolved.secondChoice)), { kind: "track", trackKey: "fr" });
  assert.equal(p.pageState().resolved.second.source.key, "fr");
  p.report([english, chinese]);
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState().resolved.secondChoice)), { kind: "track", trackKey: "fr" });
  assert.equal(p.pageState().resolved.second.reason, "secondMissing");
  assert.equal(p.frame().secondaryCues.length, 0);
  assert.equal(p.translations.length, 0, "精确轨缺失不能自动调用 AI");
  p.report([english, french, chinese]);
  await waitFor(() => p.frame()?.secondaryCues[0]?.text === "Bonjour", "精确轨回归后未恢复");
  p.next();
  await p.advance(500);
  p.report([english, french, chinese]);
  await flush();
  assert.equal(p.pageState().session.secondOverride, null);
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState().resolved.secondChoice)), { kind: "off" });
  assert.equal(p.writes.length, 0);
});

test.each(["auto", "native", "ai"])("per-video %s and target overrides survive a different global mode and language", async (kind) => {
  const p = await page({ secondSubtitle: { kind: "off" }, configured: false, guidance: { entrySeen: true } });
  p.setCues("fr", [{ startMs: 0, endMs: 3000, text: "Bonjour" }]);
  p.report([english, french, chinese]);
  await flush();
  await p.menuAction({ type: "targetLanguage", language: "fr" });
  await p.menuAction({ type: "secondSubtitle", value: { kind } });
  p.storageChange({ secondSubtitle: { kind: "off" }, myLanguage: "ja", aiContextCount: 3 });
  await flush();
  assert.equal(p.languageCalls.at(-1), "fr", "存储变化不能把 adapter 从本片目标切回全局语言");
  assert.equal(p.pageState().session.targetLanguageOverride, "fr");
  assert.equal(p.pageState().settings.myLanguage, "ja");
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState().resolved.secondChoice)), { kind });
  assert.deepEqual(JSON.parse(JSON.stringify(p.pageState().resolved.second.source)), kind === "ai"
    ? { kind: "ai", language: "fr" } : { kind: "track", key: "fr", language: "fr" });
  if (kind !== "ai") assert.equal(p.frame().secondaryCues[0]?.text, "Bonjour");
  assert.equal(p.writes.length, 0);
});
